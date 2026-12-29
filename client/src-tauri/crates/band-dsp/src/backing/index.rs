//! Ogg Opus 스템 하나의 검증과 색인(설계 2.1절 — 커밋 때 한 번 훑는다).
//!
//! 검사 규칙은 서버 올리기 검사기(설계 1.5절 A-5)와 같아야 한다. 두 쪽이 같은 fixture 묶음(`fixtures/backing-ogg/`,
//! 기대 판정 `manifest.json`)을 읽어 판정이 갈라지지 않게 한다. 규칙을 바꾸면 fixture와 그 README를 같이 바꾼다.
//!
//! 트랙 프레임 = 48 kHz 정수, 0 = 곡 첫 샘플. "원시 위치" = 디코더가 낸 샘플을 처음부터 센 값 = 트랙 프레임 + pre-skip.
//! Ogg Opus의 granule은 원시 위치다(RFC 7845 4절: PCM 위치 = granule − pre-skip). 시작 오프셋 0만 받으므로
//! **페이지 granule = 그 페이지까지 끝난 패킷들의 TOC 길이 합**이고, 마지막(EOS) 페이지만 그보다 작을 수 있다(끝 자르기).
//!
//! 오디오 패킷은 **CELT 전용**(TOC config 16~31)만 받는다(`ogg::is_celt_only` — SILK·하이브리드는 seek 오차 한도를 못 지킨다).
//! 구조 말고 **크기를 묶는 규칙**이 셋 있다(다른 사용자가 올린 파일이 방의 모든 엔진에 들어오므로): 패킷 바이트 한도
//! (`ogg::packet_byte_limit` — 디코더 버퍼가 상수로 묶인다), 출력 이득 ±12 dB(`MAX_GAIN_Q8`), 길이 1프레임 이상·한도 이하.

use std::sync::Arc;

use super::ogg::{self, PacketCursor, PageError, FLAG_BOS, FLAG_CONTINUED, FLAG_EOS, GRANULE_NONE};

/// `OpusHead` 출력 이득의 허용 범위: ±12 dB(Q7.8). 우리 두 출처(ffmpeg·앱 인코더)는 늘 0을 쓴다. 범위가 없으면 이득 칸만
/// 고친 파일(+128 dB까지)이 모든 연주자 엔진에서 풀스케일을 한참 넘는 샘플을 낸다.
pub(crate) const MAX_GAIN_Q8: i16 = 12 * 256;

/// 엔진이 받는 가장 긴 스템(10분 30초, 설계 2.2절). 서버 한도(10분 + 0.5초)보다 느슨하다 — 서버가 뚫려도 엔진이 막는다.
pub const MAX_TRACK_FRAMES: u64 = 630 * 48_000;

/// 거부 사유. `code()`는 fixture 기대 판정 표(`manifest.json`의 `rule`)에 쓰는 고정 문자열이다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OggError {
    /// 페이지 중간에서 데이터가 끝남(빈 파일 포함).
    Truncated,
    /// 페이지가 `OggS`로 시작하지 않음(Ogg가 아닌 파일 포함).
    Capture,
    /// 스트림 구조 버전 ≠ 0.
    PageVersion,
    /// 머리 플래그에 정의되지 않은 비트.
    PageFlags,
    /// 페이지 CRC 불일치.
    Crc,
    /// 논리 스트림이 둘 이상(serial이 다른 페이지).
    Serial,
    /// 첫 페이지에 BOS가 없거나 다른 페이지에 BOS가 있음.
    Bos,
    /// 첫 페이지가 `OpusHead` 패킷 하나가 아님(매직·길이 < 19·버전 ≠ 1 포함).
    OpusHead,
    /// 채널 수가 1~2가 아님.
    Channels,
    /// 채널 매핑이 0이 아님.
    Mapping,
    /// `OpusHead` 출력 이득이 ±12 dB(Q7.8 ±3072) 밖.
    Gain,
    /// 둘째 페이지가 `OpusTags` 패킷 하나가 아님.
    OpusTags,
    /// 머리 페이지(첫 두 페이지)의 granule ≠ 0.
    HeaderGranule,
    /// continued 플래그가 "앞 페이지의 패킷이 이어지는가"와 다름(첫 오디오 페이지의 continued 포함).
    Continued,
    /// 빈 패킷이거나 TOC로 길이를 셀 수 없음(프레임 수 0, 120 ms 초과).
    Packet,
    /// 패킷이 CELT 전용(TOC config 16~31)이 아님 — SILK·하이브리드.
    OpusMode,
    /// 패킷이 그 TOC의 바이트 한도(`ogg::packet_byte_limit` — RFC 6716 최대와 20 ms당 1,500바이트 가운데 작은 값)를 넘음.
    PacketSize,
    /// granule ≠ 그 페이지까지 끝난 패킷 길이 합(끝나는 패킷이 있는데 -1, 없는데 값이 있음, 음수, 마지막 페이지가 합보다 큼 포함).
    Granule,
    /// 마지막이 아닌 페이지에 EOS(EOS 뒤에 페이지가 더 있음).
    Eos,
    /// 마지막 페이지에 EOS가 없음(페이지 경계에서 잘린 파일).
    NoEos,
    /// 마지막 페이지의 끝 자르기가 그 페이지에서 끝나는 패킷 길이 합 이상(끝나는 패킷이 없는 EOS 페이지 포함).
    EndTrim,
    /// 마지막 granule < pre-skip(곡 길이가 음수).
    PreSkip,
    /// 마지막 granule = pre-skip(곡 길이 0).
    ZeroLength,
    /// 마지막 페이지가 끝나지 않은 패킷으로 끝남.
    DanglingPacket,
    /// EOS 페이지 뒤에 페이지가 아닌 바이트가 남음.
    TrailingBytes,
    /// 오디오 페이지가 없음(머리 페이지에 EOS).
    NoAudio,
    /// 길이가 한도를 넘음.
    TooLong,
}

impl OggError {
    pub fn code(self) -> &'static str {
        match self {
            OggError::Truncated => "truncated",
            OggError::Capture => "capture",
            OggError::PageVersion => "page-version",
            OggError::PageFlags => "page-flags",
            OggError::Crc => "crc",
            OggError::Serial => "serial",
            OggError::Bos => "bos",
            OggError::OpusHead => "opus-head",
            OggError::Channels => "channels",
            OggError::Mapping => "mapping",
            OggError::Gain => "output-gain",
            OggError::OpusTags => "opus-tags",
            OggError::HeaderGranule => "header-granule",
            OggError::Continued => "continued",
            OggError::Packet => "packet",
            OggError::OpusMode => "opus-mode",
            OggError::PacketSize => "packet-size",
            OggError::Granule => "granule",
            OggError::Eos => "eos",
            OggError::NoEos => "no-eos",
            OggError::EndTrim => "end-trim",
            OggError::PreSkip => "pre-skip",
            OggError::ZeroLength => "zero-length",
            OggError::DanglingPacket => "dangling-packet",
            OggError::TrailingBytes => "trailing-bytes",
            OggError::NoAudio => "no-audio",
            OggError::TooLong => "too-long",
        }
    }

    /// 계약의 오류 코드에서 `backing-`을 뗀 것: 길이 초과만 `too-long`, 나머지는 `unsupported-format`.
    pub fn verdict(self) -> &'static str {
        match self {
            OggError::TooLong => "too-long",
            _ => "unsupported-format",
        }
    }
}

impl From<PageError> for OggError {
    fn from(e: PageError) -> Self {
        match e {
            PageError::Truncated => OggError::Truncated,
            PageError::Capture => OggError::Capture,
            PageError::Version => OggError::PageVersion,
            PageError::Flags => OggError::PageFlags,
            PageError::Crc => OggError::Crc,
        }
    }
}

/// 색인 한 칸: granule이 있는 오디오 페이지 하나("묶음" = 앞 granule 페이지 다음부터 이 페이지까지에서 끝나는 패킷들).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct IndexEntry {
    /// 이 묶음까지 디코드했을 때의 원시 위치(패킷 길이 합). 마지막 묶음만 페이지 granule보다 클 수 있다(끝 자르기).
    pub(crate) end: u64,
    /// 묶음의 첫 패킷이 **시작하는** 자리(앞 페이지에서 시작해 이어진 패킷이면 그 앞 페이지).
    pub(crate) start: PacketCursor,
}

/// 검증을 통과한 스템: 압축 바이트 + 색인.
#[derive(Debug)]
pub struct OggOpusStem {
    data: Arc<[u8]>,
    entries: Vec<IndexEntry>,
    /// 파일의 채널 수(1~2). 디코더는 늘 2채널로 내므로 엔진은 읽지 않는다(시험이 본다).
    #[allow(dead_code)]
    channels: u8,
    pre_skip: u16,
    /// `OpusHead` 출력 이득(Q7.8 dB).
    gain_q8: i16,
    /// 곡 길이(트랙 프레임) = 마지막 granule − pre-skip. 1 이상.
    frames: u64,
    /// 가장 긴 오디오 패킷(`ogg::MAX_PACKET_BYTES` 이하).
    max_packet_bytes: usize,
}

impl OggOpusStem {
    /// `data`를 끝까지 훑어 검증하고 색인을 만든다. `max_frames`를 넘으면 `TooLong`(엔진은 `MAX_TRACK_FRAMES`).
    pub fn parse(data: Arc<[u8]>, max_frames: u64) -> Result<Self, OggError> {
        let scan = scan(&data, max_frames)?;
        Ok(Self {
            data,
            entries: scan.entries,
            channels: scan.channels,
            pre_skip: scan.pre_skip,
            gain_q8: scan.gain_q8,
            frames: scan.frames,
            max_packet_bytes: scan.max_packet_bytes,
        })
    }

    pub(crate) fn data(&self) -> &[u8] {
        &self.data
    }

    #[cfg(test)]
    pub(crate) fn entries(&self) -> &[IndexEntry] {
        &self.entries
    }

    /// 파일의 채널 수(1~2). 디코더는 늘 2채널로 낸다.
    #[cfg(test)]
    pub(crate) fn channels(&self) -> u8 {
        self.channels
    }

    pub(crate) fn pre_skip(&self) -> u16 {
        self.pre_skip
    }

    pub(crate) fn gain_q8(&self) -> i16 {
        self.gain_q8
    }

    pub fn frames(&self) -> u64 {
        self.frames
    }

    pub(crate) fn max_packet_bytes(&self) -> usize {
        self.max_packet_bytes
    }

    /// 압축 바이트 + 색인이 차지하는 메모리(통계 `memoryBytes`용 — 디코더 쪽 버퍼는 `StemDecoder::memory_bytes`가 센다).
    /// 색인은 보통 압축본의 0.1% 아래지만(쪽이 200 ms~1초) 끝나는 패킷이 하나뿐인 작은 쪽으로 채운 파일에서는 압축본의
    /// 55%까지 커질 수 있다(쪽 최소 29바이트에 색인 한 칸 16바이트) — 그래서 어림이 아니라 실제 크기를 센다.
    pub fn memory_bytes(&self) -> usize {
        self.data.len() + self.entries.capacity() * std::mem::size_of::<IndexEntry>()
    }

    /// 원시 위치 `raw`를 디코드하려면 어디서 시작해야 하는가: (그 위치가 든 묶음의 첫 패킷 자리, 그 패킷의 원시 위치).
    /// `raw`가 끝을 넘으면 마지막 묶음.
    pub(crate) fn locate(&self, raw: u64) -> (PacketCursor, u64) {
        let i = self.entries.partition_point(|e| e.end <= raw).min(self.entries.len() - 1);
        let base = if i == 0 { 0 } else { self.entries[i - 1].end };
        (self.entries[i].start, base)
    }
}

struct Scan {
    entries: Vec<IndexEntry>,
    channels: u8,
    pre_skip: u16,
    gain_q8: i16,
    frames: u64,
    max_packet_bytes: usize,
}

fn scan(data: &[u8], max_frames: u64) -> Result<Scan, OggError> {
    // 색인의 바이트 위치는 u32다. 엔진 한도는 스템당 24 MB라 닿지 않는다(부르는 쪽이 크기를 먼저 본다).
    if data.len() > u32::MAX as usize {
        return Err(OggError::TooLong);
    }
    // 머리 1: `OpusHead` 패킷 하나만 든 BOS 페이지.
    let head = ogg::read_page(data, true)?;
    if head.flags & FLAG_BOS == 0 {
        return Err(OggError::Bos);
    }
    if head.flags & FLAG_CONTINUED != 0 {
        return Err(OggError::Continued);
    }
    if !single_packet(head.lacing) {
        return Err(OggError::OpusHead);
    }
    // 머리 칸 규칙은 엔진의 파일 변환과 같은 `OpusHead::parse` 하나다(#309 L4). 저장 스템은 버전 1만: 서버 검사기
    // (`server/src/lib/backingOgg.ts`)와 공용 fixture(`head-version-2.ogg` → opus-head)가 같은 규칙이고, 스템은 늘 우리 인코더·ffmpeg가 쓴다.
    // 버전은 채널·매핑·이득보다 **먼저** 본다(설계 1.5절 A-5·fixture README 2의 순서 = 서버 검사 순서). `parse` 뒤에 보면 버전 2 + 채널 3이
    // `channels`가 되어 서버(`opus-head`)와 사유가 갈렸다(차등 퍼징 `tests/ogg_differential.rs`가 찾음 — `bad/head-version-2-channels-3.ogg`).
    // 짧은 본문·매직이 틀린 본문도 여기서 `OpusHead`다 — `parse`가 낼 사유와 같다.
    if head.body.get(8) != Some(&1) {
        return Err(OggError::OpusHead);
    }
    let ogg::OpusHead { channels, pre_skip, gain_q8, .. } = ogg::OpusHead::parse(head.body)?;
    if head.granule != 0 {
        return Err(OggError::HeaderGranule);
    }
    if head.flags & FLAG_EOS != 0 {
        return Err(OggError::NoAudio);
    }
    let serial = head.serial;
    let mut pos = head.len;

    // 머리 2: `OpusTags` 패킷 하나만 든 페이지.
    if pos >= data.len() {
        return Err(OggError::NoEos);
    }
    let tags = ogg::read_page(&data[pos..], true)?;
    check_stream(&tags, serial)?;
    if tags.flags & FLAG_CONTINUED != 0 {
        return Err(OggError::Continued);
    }
    if !single_packet(tags.lacing) || tags.body.len() < 8 || &tags.body[..8] != b"OpusTags" {
        return Err(OggError::OpusTags);
    }
    if tags.granule != 0 {
        return Err(OggError::HeaderGranule);
    }
    if tags.flags & FLAG_EOS != 0 {
        return Err(OggError::NoAudio);
    }
    pos += tags.len;

    // 오디오 페이지.
    let mut entries = Vec::with_capacity(data.len() / 4096 + 1);
    let mut cum: u64 = 0; // 끝난 패킷들의 길이 합
    let mut last_granule: u64 = 0;
    let mut eos = false;
    // 진행 중인 패킷: 시작 자리, 지금까지 바이트 수, 앞 두 바이트
    let mut pkt_start = PacketCursor { page: 0, seg: 0 };
    let mut pkt_len = 0usize;
    let mut pkt_head = [0u8; 2];
    let mut in_packet = false;
    let mut group_start: Option<PacketCursor> = None;
    let mut max_packet_bytes = 0usize;

    while pos < data.len() {
        if eos {
            // EOS 뒤: 온전한 페이지면 "마지막이 아닌 EOS", 아니면 남는 바이트.
            return Err(if ogg::read_page(&data[pos..], true).is_ok() { OggError::Eos } else { OggError::TrailingBytes });
        }
        let page = ogg::read_page(&data[pos..], true)?;
        check_stream(&page, serial)?;
        if (page.flags & FLAG_CONTINUED != 0) != in_packet {
            return Err(OggError::Continued);
        }
        let mut ended_samples: u64 = 0;
        let mut ended = 0usize;
        let mut at = 0usize;
        for (seg, &l) in page.lacing.iter().enumerate() {
            let l = l as usize;
            if !in_packet {
                in_packet = true;
                pkt_start = PacketCursor { page: pos as u32, seg: seg as u8 };
                pkt_len = 0;
            }
            // 길이를 세는 데는 패킷의 앞 두 바이트(TOC, 프레임 수)만 있으면 된다.
            for (k, &b) in page.body[at..at + l].iter().take(2usize.saturating_sub(pkt_len)).enumerate() {
                pkt_head[pkt_len + k] = b;
            }
            pkt_len += l;
            at += l;
            // 끝나지 않은 패킷도 여기서 끊는다(수천 쪽에 걸친 패킷 하나를 끝까지 따라가지 않는다).
            if pkt_len > ogg::MAX_PACKET_BYTES {
                return Err(OggError::PacketSize);
            }
            if l < 255 {
                in_packet = false;
                let second = (pkt_len >= 2).then_some(pkt_head[1]);
                let samples = if pkt_len == 0 { None } else { ogg::packet_samples(pkt_head[0], second) };
                ended_samples += u64::from(samples.ok_or(OggError::Packet)?);
                if !ogg::is_celt_only(pkt_head[0]) {
                    return Err(OggError::OpusMode);
                }
                if ogg::packet_byte_limit(pkt_head[0], second).is_none_or(|max| pkt_len > max) {
                    return Err(OggError::PacketSize);
                }
                ended += 1;
                max_packet_bytes = max_packet_bytes.max(pkt_len);
                group_start.get_or_insert(pkt_start);
            }
        }
        cum += ended_samples;
        let is_eos = page.flags & FLAG_EOS != 0;
        if ended == 0 {
            if is_eos {
                return Err(OggError::EndTrim);
            }
            if page.granule != GRANULE_NONE {
                return Err(OggError::Granule);
            }
        } else {
            let want = cum;
            if page.granule > i64::MAX as u64 || page.granule > want || (!is_eos && page.granule != want) {
                return Err(OggError::Granule);
            }
            if want - page.granule >= ended_samples {
                // EOS 페이지만 여기 올 수 있다(아니면 want == granule이고 ended_samples > 0).
                return Err(OggError::EndTrim);
            }
            last_granule = page.granule;
            if let Some(start) = group_start.take() {
                entries.push(IndexEntry { end: cum, start });
            }
        }
        if is_eos {
            if in_packet {
                return Err(OggError::DanglingPacket);
            }
            eos = true;
        }
        pos += page.len;
    }
    if !eos {
        return Err(OggError::NoEos);
    }
    // 여기까지 왔으면 granule이 있는 오디오 페이지가 하나 이상이다(EOS 페이지는 끝나는 패킷이 있어야 한다).
    let frames = last_granule.checked_sub(u64::from(pre_skip)).ok_or(OggError::PreSkip)?;
    if frames == 0 {
        return Err(OggError::ZeroLength);
    }
    if frames > max_frames {
        return Err(OggError::TooLong);
    }
    entries.shrink_to_fit();
    Ok(Scan { entries, channels, pre_skip, gain_q8, frames, max_packet_bytes })
}

/// 세그먼트 표가 "패킷 하나, 페이지 안에서 끝남"인가.
fn single_packet(lacing: &[u8]) -> bool {
    matches!(lacing.split_last(), Some((&last, rest)) if last < 255 && rest.iter().all(|&l| l == 255))
}

/// 첫 페이지가 아닌 페이지의 공통 검사: serial 같음, BOS 없음.
fn check_stream(page: &ogg::Page<'_>, serial: u32) -> Result<(), OggError> {
    if page.serial != serial {
        return Err(OggError::Serial);
    }
    if page.flags & FLAG_BOS != 0 {
        return Err(OggError::Bos);
    }
    Ok(())
}
