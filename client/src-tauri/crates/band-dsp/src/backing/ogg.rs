//! Ogg 페이지 읽기·쓰기와 Opus 패킷 길이(TOC) — `&[u8]`만 받는 순수 코드(설계 2.1절).
//!
//! 페이지 = 머리 27바이트 + 세그먼트 표(lacing, 0~255개) + 본문. CRC는 머리의 CRC 칸을 0으로 두고 페이지 전체에 건다
//! (다항식 0x04C11DB7, 초기값 0, 반사·마지막 XOR 없음 — RFC 3533).

use super::index::{OggError, MAX_GAIN_Q8};

/// 페이지 머리 길이(세그먼트 표 앞까지).
pub(crate) const PAGE_HEADER_BYTES: usize = 27;
/// 앞 페이지에서 이어지는 패킷으로 시작한다.
pub(crate) const FLAG_CONTINUED: u8 = 0x01;
/// 논리 스트림의 첫 페이지.
pub(crate) const FLAG_BOS: u8 = 0x02;
/// 논리 스트림의 마지막 페이지.
pub(crate) const FLAG_EOS: u8 = 0x04;
/// 끝나는 패킷이 없는 페이지의 granule(-1).
pub(crate) const GRANULE_NONE: u64 = u64::MAX;
/// 한 패킷이 낼 수 있는 가장 긴 길이(120 ms, 48 kHz 샘플).
pub(crate) const MAX_PACKET_SAMPLES: u32 = 5760;

const CAPTURE: &[u8; 4] = b"OggS";

/// `OpusHead` 패킷(RFC 7845 5.1)에서 우리가 쓰는 칸. 저장 검사기(`index::OggOpusStem::parse`)와 엔진의 파일 변환 입력
/// (`convert/opus_track.rs` — 사용자가 올린 .opus/.ogg)이 **같은 해석기·같은 칸 규칙**을 쓴다(#309 L4: 규칙을 한 곳에 둔다).
/// 변환 결과는 입력의 머리와 상관없이 우리 인코더가 새 머리(버전 1·이득 0)로 다시 쓰므로, 입력 머리 때문에 색인이 거절하는 일은 없다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OpusHead {
    /// 버전 칸(1~15 — 상위 4비트가 0, RFC 7845 5.1).
    pub version: u8,
    /// 1~2(매핑 0만).
    pub channels: u8,
    /// 앞에서 버릴 프레임(48 kHz).
    pub pre_skip: u16,
    /// 출력 이득(Q7.8 dB), ±12 dB(`index::MAX_GAIN_Q8`) 안.
    pub gain_q8: i16,
}

impl OpusHead {
    /// 읽는다: 길이 ≥ 19·매직 `OpusHead`·버전 1~15(`OpusHead` — RFC 7845 5.1: 상위 4비트가 0인 버전은 호환이라 받는다(SHOULD),
    /// 0과 16 이상은 거절), 채널 1~2(`Channels`), 매핑 0(`Mapping`), 출력 이득 ±12 dB(`Gain`, 사용자 결정 — 엄격).
    /// 저장된 스템은 여기에 더해 버전 1만 받는다(`index::scan` — 서버 검사기·공용 fixture `head-version-2.ogg`와 같은 저장 규칙).
    pub fn parse(h: &[u8]) -> Result<Self, OggError> {
        if h.len() < 19 || &h[..8] != b"OpusHead" || h[8] == 0 || h[8] & 0xF0 != 0 {
            return Err(OggError::OpusHead);
        }
        let version = h[8];
        let channels = h[9];
        if !(1..=2).contains(&channels) {
            return Err(OggError::Channels);
        }
        if h[18] != 0 {
            return Err(OggError::Mapping);
        }
        let pre_skip = u16::from_le_bytes([h[10], h[11]]);
        let gain_q8 = i16::from_le_bytes([h[16], h[17]]);
        if !(-MAX_GAIN_Q8..=MAX_GAIN_Q8).contains(&gain_q8) {
            return Err(OggError::Gain);
        }
        Ok(Self { version, channels, pre_skip, gain_q8 })
    }
}

const CRC_TABLE: [u32; 256] = {
    let mut t = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut r = (i as u32) << 24;
        let mut k = 0;
        while k < 8 {
            r = if r & 0x8000_0000 != 0 { (r << 1) ^ 0x04C1_1DB7 } else { r << 1 };
            k += 1;
        }
        t[i] = r;
        i += 1;
    }
    t
};

fn crc_update(mut crc: u32, bytes: &[u8]) -> u32 {
    for &b in bytes {
        crc = (crc << 8) ^ CRC_TABLE[(((crc >> 24) as u8) ^ b) as usize];
    }
    crc
}

/// 페이지 CRC. `page`는 페이지 전체(머리 + 세그먼트 표 + 본문)이고 CRC 칸(22..26)은 0으로 본다.
pub(super) fn page_crc(page: &[u8]) -> u32 {
    let crc = crc_update(0, &page[..22]);
    let crc = crc_update(crc, &[0; 4]);
    crc_update(crc, &page[26..])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PageError {
    /// 페이지 머리·세그먼트 표·본문이 다 들어오기 전에 데이터가 끝났다.
    Truncated,
    /// `OggS`로 시작하지 않는다.
    Capture,
    /// 스트림 구조 버전이 0이 아니다.
    Version,
    /// 머리 플래그에 정의되지 않은 비트(0x07 밖)가 있다.
    Flags,
    /// CRC 불일치.
    Crc,
}

/// 읽은 페이지 하나(빌린 조각).
#[derive(Debug, Clone, Copy)]
pub(crate) struct Page<'a> {
    pub(crate) flags: u8,
    pub(crate) granule: u64,
    pub(crate) serial: u32,
    /// 세그먼트 표. 값 255는 "패킷이 다음 세그먼트로 이어짐", 255 미만은 패킷의 마지막 세그먼트.
    pub(crate) lacing: &'a [u8],
    pub(crate) body: &'a [u8],
    /// 페이지 전체 바이트 수.
    pub(crate) len: usize,
}

/// `data`의 맨 앞에서 페이지 하나를 읽는다. 검사 순서: 캡처 → 버전 → 플래그 → 길이 → (`check_crc`면) CRC.
pub(crate) fn read_page(data: &[u8], check_crc: bool) -> Result<Page<'_>, PageError> {
    let n = data.len().min(4);
    if data[..n] != CAPTURE[..n] {
        return Err(PageError::Capture);
    }
    if data.len() < PAGE_HEADER_BYTES {
        return Err(PageError::Truncated);
    }
    if data[4] != 0 {
        return Err(PageError::Version);
    }
    let flags = data[5];
    if flags & !(FLAG_CONTINUED | FLAG_BOS | FLAG_EOS) != 0 {
        return Err(PageError::Flags);
    }
    let nseg = data[26] as usize;
    let body_at = PAGE_HEADER_BYTES + nseg;
    let lacing = data.get(PAGE_HEADER_BYTES..body_at).ok_or(PageError::Truncated)?;
    let body_len: usize = lacing.iter().map(|&l| l as usize).sum();
    let len = body_at + body_len;
    let body = data.get(body_at..len).ok_or(PageError::Truncated)?;
    if check_crc {
        let stored = u32::from_le_bytes([data[22], data[23], data[24], data[25]]);
        if page_crc(&data[..len]) != stored {
            return Err(PageError::Crc);
        }
    }
    let granule = u64::from_le_bytes([data[6], data[7], data[8], data[9], data[10], data[11], data[12], data[13]]);
    let serial = u32::from_le_bytes([data[14], data[15], data[16], data[17]]);
    Ok(Page { flags, granule, serial, lacing, body, len })
}

/// 페이지 하나를 `out` 끝에 쓴다(CRC 계산 포함). `lacing`은 255개 이하이고 합이 `body` 길이와 같아야 한다.
pub(crate) fn write_page(out: &mut Vec<u8>, flags: u8, granule: u64, serial: u32, seq: u32, lacing: &[u8], body: &[u8]) {
    debug_assert!(lacing.len() <= 255);
    debug_assert_eq!(lacing.iter().map(|&l| l as usize).sum::<usize>(), body.len());
    let at = out.len();
    out.extend_from_slice(CAPTURE);
    out.push(0);
    out.push(flags);
    out.extend_from_slice(&granule.to_le_bytes());
    out.extend_from_slice(&serial.to_le_bytes());
    out.extend_from_slice(&seq.to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    out.push(lacing.len() as u8);
    out.extend_from_slice(lacing);
    out.extend_from_slice(body);
    let crc = page_crc(&out[at..]);
    out[at + 22..at + 26].copy_from_slice(&crc.to_le_bytes());
}

/// Opus 패킷이 내는 샘플 수(48 kHz)를 TOC로 계산한다(RFC 6716 3.1절). `first`는 TOC 바이트, `second`는 그다음 바이트
/// (프레임 수 코드 3일 때만 읽는다). 프레임 수 0, 코드 3인데 둘째 바이트 없음, 합계 120 ms 초과는 `None`.
///
/// 서버 검사기(설계 1.5절 A-5)와 **같은 규칙**이다 — 패킷 안쪽(프레임 길이·패딩)은 보지 않는다.
pub(crate) fn packet_samples(first: u8, second: Option<u8>) -> Option<u32> {
    let config = first >> 3;
    let frame = match config {
        0..=11 => [480, 960, 1920, 2880][(config & 3) as usize],
        12..=15 => [480, 960][(config & 1) as usize],
        _ => [120, 240, 480, 960][(config & 3) as usize],
    };
    let count = match first & 3 {
        0 => 1,
        1 | 2 => 2,
        _ => u32::from(second? & 0x3F),
    };
    let total = frame * count;
    (count > 0 && total <= MAX_PACKET_SAMPLES).then_some(total)
}

/// TOC가 CELT 전용 구성(config 16~31)인가. SILK(0~11)·하이브리드(12~15) 패킷은 검사기가 거부한다 — 우리 두 출처
/// (앱 인코더·ffmpeg 160k `-application audio`)는 CELT만 내고, SILK·하이브리드는 seek 뒤 디코더 상태가 pre-roll로
/// 수렴하지 않아 오차 한도를 못 지킨다(설계 2.1절). 서버 검사기와 **같은 규칙**이다.
pub(crate) fn is_celt_only(toc: u8) -> bool {
    toc >> 3 >= 16
}

/// 어떤 패킷도 넘을 수 없는 바이트 수(`packet_byte_limit`의 최댓값 = 120 ms × 20 ms당 1,500바이트). 디코더의 이어 붙이기
/// 버퍼가 이 값으로 묶인다.
pub(crate) const MAX_PACKET_BYTES: usize = 9000;

/// 이 TOC의 패킷이 가질 수 있는 가장 긴 바이트 수(TOC가 틀리면 `None`). 둘 중 작은 값이다:
///
/// 1. RFC 6716 3.2절의 프레임 수 코드별 최대(프레임 하나 ≤ 1,275바이트, 패딩 없음): 코드 0 = 1,276, 코드 1 = 2,551,
///    코드 2 = 2,553, 코드 3(프레임 M개) = 1,277 × M(= 2 + 2(M − 1) + 1,275 M — VBR·패딩 비트와 무관하게 이 값).
/// 2. 소리 20 ms당 1,500바이트(약 600 kbps): `⌊샘플 수 × 25 / 16⌋` — 2.5 ms 187, 5 ms 375, 10 ms 750, 20 ms 1,500, …,
///    120 ms 9,000.
///
/// 서버 검사기와 **같은 규칙**이다. 우리 인코더(160 kbps, 20 ms당 약 400바이트)와 ffmpeg 스템은 한참 아래다.
pub(crate) fn packet_byte_limit(first: u8, second: Option<u8>) -> Option<usize> {
    let samples = packet_samples(first, second)? as usize;
    let rfc = match first & 3 {
        0 => 1276,
        1 => 2551,
        2 => 2553,
        _ => 1277 * usize::from(second? & 0x3F),
    };
    Some(rfc.min(samples * 25 / 16))
}

/// 페이지 안의 한 세그먼트 자리(패킷이 시작하는 곳)를 가리킨다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct PacketCursor {
    /// 페이지가 시작하는 바이트 위치.
    pub(crate) page: u32,
    /// 그 페이지의 세그먼트 번호.
    pub(crate) seg: u8,
}

/// `cur`에서 시작하는 패킷 하나를 읽고 `cur`를 다음 패킷 자리로 옮긴다. 한 페이지 안에 다 있으면 `data`의 조각을 그대로,
/// 페이지를 넘어 이어지면 `scratch`에 이어 붙여 돌려준다(`scratch`는 가장 긴 패킷 이상이어야 한다 — 색인이 알려 주고
/// `MAX_PACKET_BYTES`를 넘지 않는다).
/// 페이지 CRC는 다시 보지 않는다(색인을 만들 때 봤다). 더 읽을 패킷이 없거나 구조가 어긋나면 `None`. 할당 없음.
pub(crate) fn next_packet<'a>(data: &'a [u8], cur: &mut PacketCursor, scratch: &'a mut [u8]) -> Option<&'a [u8]> {
    let mut page_at = cur.page as usize;
    let mut seg = cur.seg as usize;
    let mut copied = 0usize;
    let mut spans = false;
    loop {
        let page = read_page(data.get(page_at..)?, false).ok()?;
        if seg >= page.lacing.len() {
            // 페이지 끝: 다음 페이지 첫 세그먼트로(패킷을 시작하기 전이든 이어 붙이는 중이든).
            page_at += page.len;
            seg = 0;
            continue;
        }
        let start: usize = page.lacing[..seg].iter().map(|&l| l as usize).sum();
        let mut end = start;
        let mut done = false;
        while seg < page.lacing.len() {
            let l = page.lacing[seg] as usize;
            end += l;
            seg += 1;
            if l < 255 {
                done = true;
                break;
            }
        }
        let piece = &page.body[start..end];
        if done && !spans {
            *cur = advance(page_at, seg, &page);
            return Some(piece);
        }
        spans = true;
        scratch.get_mut(copied..copied + piece.len())?.copy_from_slice(piece);
        copied += piece.len();
        if done {
            *cur = advance(page_at, seg, &page);
            return Some(&scratch[..copied]);
        }
        page_at += page.len;
        seg = 0;
    }
}

fn advance(page_at: usize, seg: usize, page: &Page<'_>) -> PacketCursor {
    if seg >= page.lacing.len() {
        PacketCursor { page: (page_at + page.len) as u32, seg: 0 }
    } else {
        PacketCursor { page: page_at as u32, seg: seg as u8 }
    }
}

/// 패킷을 세그먼트 표 값으로 나눈 것을 `lacing` 끝에 더한다(길이가 255의 배수면 마지막에 0이 붙는다).
pub(crate) fn push_lacing(lacing: &mut Vec<u8>, packet_len: usize) {
    lacing.extend(std::iter::repeat_n(255u8, packet_len / 255));
    lacing.push((packet_len % 255) as u8);
}

/// Ogg Opus 파일 쓰기(설계 1.5절 A-3의 쓰기 규칙). 머리 두 페이지(`OpusHead`·`OpusTags`, granule 0) 뒤에 오디오 페이지를
/// 쓴다: 페이지당 패킷 `PACKETS_PER_PAGE`개, granule = 그 페이지까지 끝난 패킷들의 샘플 수 합(RFC 7845 4절 — pre-skip으로
/// 버릴 샘플도 센다. 시작 오프셋 0), 마지막 페이지만 EOS이고 granule = pre-skip + 실제 샘플 수(끝 자르기). 이 규칙은
/// `index`의 granule 검사와 같다.
pub(crate) struct OggOpusWriter {
    out: Vec<u8>,
    serial: u32,
    seq: u32,
    pre_skip: u16,
    /// 지금까지 넣은 패킷들의 샘플 수 합.
    cum: u64,
    lacing: Vec<u8>,
    body: Vec<u8>,
    page_packets: usize,
    page_samples: u64,
}

/// 페이지당 패킷 수(20 ms 패킷이면 200 ms).
pub(crate) const PACKETS_PER_PAGE: usize = 10;

impl OggOpusWriter {
    /// `capacity`는 결과 바이트 수 어림(미리 잡는다). 곡의 실제 샘플 수는 `finish`에 준다.
    pub(crate) fn new(channels: u8, pre_skip: u16, serial: u32, capacity: usize) -> Self {
        let mut out = Vec::with_capacity(capacity);
        let mut head = Vec::with_capacity(19);
        head.extend_from_slice(b"OpusHead");
        head.push(1);
        head.push(channels);
        head.extend_from_slice(&pre_skip.to_le_bytes());
        head.extend_from_slice(&48_000u32.to_le_bytes());
        head.extend_from_slice(&0i16.to_le_bytes());
        head.push(0);
        write_page(&mut out, FLAG_BOS, 0, serial, 0, &[head.len() as u8], &head);
        let mut tags = Vec::with_capacity(20);
        tags.extend_from_slice(b"OpusTags");
        tags.extend_from_slice(&4u32.to_le_bytes());
        tags.extend_from_slice(b"band");
        tags.extend_from_slice(&0u32.to_le_bytes());
        write_page(&mut out, 0, 0, serial, 1, &[tags.len() as u8], &tags);
        Self {
            out,
            serial,
            seq: 2,
            pre_skip,
            cum: 0,
            lacing: Vec::with_capacity(255),
            body: Vec::with_capacity(PACKETS_PER_PAGE * 1500),
            page_packets: 0,
            page_samples: 0,
        }
    }

    /// Opus 패킷 하나. 길이는 TOC로 센다. 빈 패킷·TOC가 틀린 패킷·CELT 전용이 아닌 패킷·바이트 한도(`packet_byte_limit`)를 넘는 패킷은 거부한다
    /// (검사기가 거부할 파일을 쓰지 않는다).
    pub(crate) fn push_packet(&mut self, packet: &[u8]) -> Result<(), &'static str> {
        let (first, second) = (packet.first().copied().ok_or("빈 Opus 패킷")?, packet.get(1).copied());
        let samples = packet_samples(first, second).ok_or("Opus 패킷 TOC가 틀림")?;
        if !is_celt_only(first) {
            return Err("Opus 패킷이 CELT 전용이 아님");
        }
        if packet_byte_limit(first, second).is_none_or(|max| packet.len() > max) {
            return Err("Opus 패킷이 바이트 한도를 넘음");
        }
        // 한도(9,000바이트)가 한 페이지(255 × 255바이트)보다 작으므로 패킷은 늘 한 페이지에 든다.
        let segs = packet.len() / 255 + 1;
        if self.page_packets >= PACKETS_PER_PAGE || self.lacing.len() + segs > 255 {
            self.flush(0, self.cum);
        }
        push_lacing(&mut self.lacing, packet.len());
        self.body.extend_from_slice(packet);
        self.page_packets += 1;
        self.page_samples += u64::from(samples);
        self.cum += u64::from(samples);
        Ok(())
    }

    fn flush(&mut self, flags: u8, granule: u64) {
        write_page(&mut self.out, flags, granule, self.serial, self.seq, &self.lacing, &self.body);
        self.seq += 1;
        self.lacing.clear();
        self.body.clear();
        self.page_packets = 0;
        self.page_samples = 0;
    }

    /// 마지막 페이지를 쓰고 파일 바이트를 돌려준다. `total_frames` = 곡의 실제 샘플 수(48 kHz). 길이가 0이거나(검사기도
    /// 길이 0을 거부한다), 넣은 패킷이 pre-skip + `total_frames`를 덮지 못하거나, 잘라낼 양이
    /// 마지막 페이지의 패킷 길이 합 이상이면(패킷을 너무 많이 넣음) 거부한다.
    pub(crate) fn finish(mut self, total_frames: u64) -> Result<Vec<u8>, &'static str> {
        let end = self.pre_skip as u64 + total_frames;
        if total_frames == 0 || self.cum < end {
            return Err("패킷이 곡 길이를 덮지 못함");
        }
        if self.cum - end >= self.page_samples {
            return Err("곡 길이보다 패킷이 많음");
        }
        self.flush(FLAG_EOS, end);
        Ok(self.out)
    }
}
