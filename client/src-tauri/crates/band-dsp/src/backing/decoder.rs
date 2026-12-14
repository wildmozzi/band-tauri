//! 스템 디코더: 압축본을 재생하면서 디코드한다(설계 2.1절). `band-backing` 스레드(비RT)가 쓴다.
//!
//! - 출력은 늘 48 kHz **2채널** 인터리브 f32다(1채널 파일은 libopus가 양쪽에 같은 소리를 낸다).
//! - 위치는 디코드한 패킷의 TOC 길이 합으로 나아간다. seek는 색인(페이지 granule)으로 묶음을 찾고 그 안에서 패킷 길이를
//!   세어 시작 패킷을 정한다. 색인을 만들 때의 granule 검사가 두 근거가 같은 값을 냄을 보장한다.
//! - seek는 목표 − 240 ms(`PRE_ROLL`)부터 디코드해 버린다. 디코더 상태가 **수렴**할 뿐 처음부터 디코드한 것과 비트 단위로
//!   같지는 않다. 보장하는 것은 위치(같은 트랙 프레임에 같은 패킷의 소리)다.
//! - libopus가 패킷을 거부하면 그 패킷 길이만큼 무음을 낸다(위치는 TOC 길이로 나아간다).
//! - 만든 뒤에는 할당하지 않는다(PCM·이어 붙이기 버퍼는 생성 때 잡는다. libopus 디코더 상태도 생성 때 한 번).
//!   두 버퍼의 크기는 파일과 무관한 상수로 묶인다: PCM 46,080바이트(120 ms 스테레오 f32), 이어 붙이기 ≤ 9,000바이트
//!   (`ogg::MAX_PACKET_BYTES` — 검사기가 더 긴 패킷을 거부한다).
//! - 출력 이득은 검사기가 ±12 dB로 묶는다(`index::MAX_GAIN_Q8`) — 디코더는 받은 값을 그대로 곱한다.

use std::sync::Arc;

use super::index::OggOpusStem;
use super::ogg::{self, PacketCursor, MAX_PACKET_SAMPLES};

/// seek 때 미리 디코드해 버리는 양: 240 ms. RFC 7845 권장값 80 ms로는 처음부터 디코드한 것과의 차이가 목표 직후 20 ms에서
/// -31.7 dBFS까지 남아(설계 5절 한도 -50 dBFS 밖) 늘렸다 — 240 ms면 -75 dBFS(실측은 `tests::seek_matches_sequential_decode`).
pub(crate) const PRE_ROLL: u64 = 11_520;

/// 디코더 하나가 잡는 버퍼의 상한(바이트): PCM(120 ms 스테레오 f32) + 가장 긴 패킷.
pub(crate) const DECODER_BUFFER_BYTES_MAX: usize = MAX_PACKET_SAMPLES as usize * 2 * 4 + ogg::MAX_PACKET_BYTES;

pub(crate) struct StemDecoder {
    stem: Arc<OggOpusStem>,
    dec: opus::Decoder,
    /// `OpusHead` 출력 이득(선형, 0.25~3.98 — 검사기가 ±12 dB로 묶는다).
    gain: f32,
    /// 다음에 읽을 패킷.
    cur: PacketCursor,
    /// 다음 패킷 첫 샘플의 원시 위치.
    raw_next: u64,
    /// 디코드해 둔 패킷(2채널 인터리브)과 그 안에서 쓴 프레임 수.
    pcm: Vec<f32>,
    pcm_frames: usize,
    pcm_used: usize,
    /// 디코드 결과에서 더 버릴 프레임 수(pre-skip·pre-roll).
    discard: u64,
    /// 다음에 낼 트랙 프레임.
    pos: u64,
    /// 페이지를 넘는 패킷을 이어 붙이는 자리.
    scratch: Vec<u8>,
}

impl StemDecoder {
    /// 위치 0에 맞춘 디코더.
    pub(crate) fn new(stem: Arc<OggOpusStem>) -> Result<Self, String> {
        let dec = opus::Decoder::new(48_000, opus::Channels::Stereo).map_err(|e| format!("Opus 디코더 생성 실패: {e}"))?;
        let gain = 10f32.powf(f32::from(stem.gain_q8()) / (20.0 * 256.0));
        let scratch = vec![0u8; stem.max_packet_bytes()];
        let mut d = Self {
            stem,
            dec,
            gain,
            cur: PacketCursor { page: 0, seg: 0 },
            raw_next: 0,
            pcm: vec![0.0; MAX_PACKET_SAMPLES as usize * 2],
            pcm_frames: 0,
            pcm_used: 0,
            discard: 0,
            pos: 0,
            scratch,
        };
        d.seek(0);
        Ok(d)
    }

    /// 이 디코더가 잡은 버퍼(PCM + 이어 붙이기)의 바이트 수 — 통계 `memoryBytes`에 스템(`OggOpusStem::memory_bytes`)과
    /// 같이 더한다. `DECODER_BUFFER_BYTES_MAX` 이하다. libopus 디코더 상태(스테레오 수십 KB, `opus` 크레이트가 크기를
    /// 알려 주지 않는다)는 세지 않는다.
    pub(crate) fn memory_bytes(&self) -> usize {
        std::mem::size_of_val(&self.pcm[..]) + self.scratch.len()
    }

    /// 다음에 낼 트랙 프레임.
    pub(crate) fn position(&self) -> u64 {
        self.pos
    }

    /// 다음 `read`가 트랙 프레임 `frame`(곡 길이로 자름)부터 내게 한다. 디코더 상태를 리셋하고 pre-roll을 건다.
    pub(crate) fn seek(&mut self, frame: u64) {
        let frame = frame.min(self.stem.frames());
        let target = frame + u64::from(self.stem.pre_skip());
        let from = target.saturating_sub(PRE_ROLL);
        let (mut cur, mut raw) = self.stem.locate(from);
        // 묶음 안에서 `from`이 든 패킷까지 길이만 세며 건너뛴다(디코드하지 않는다).
        loop {
            let mut peek = cur;
            let Some(samples) = ogg::next_packet(self.stem.data(), &mut peek, &mut self.scratch).and_then(toc_samples) else { break };
            if raw + u64::from(samples) > from {
                break;
            }
            raw += u64::from(samples);
            cur = peek;
        }
        // 리셋이 실패해도(libopus가 인자 오류만 낸다 — 일어나지 않는다) 위치는 맞다.
        let _ = self.dec.reset_state();
        self.cur = cur;
        self.raw_next = raw;
        self.pcm_frames = 0;
        self.pcm_used = 0;
        self.discard = target - raw;
        self.pos = frame;
    }

    /// `out`(2채널 인터리브)에 트랙 프레임을 이어서 채우고 채운 프레임 수를 돌려준다. 곡 끝에서만 요청보다 적다
    /// (나머지는 건드리지 않는다 — 짧은 스템의 뒤를 무음으로 보는 것은 부르는 쪽이다).
    pub(crate) fn read(&mut self, out: &mut [f32]) -> usize {
        let want = out.len() / 2;
        let mut done = 0usize;
        while done < want && self.pos < self.stem.frames() {
            let avail = self.pcm_frames - self.pcm_used;
            if avail == 0 {
                if !self.decode_next() {
                    break;
                }
                continue;
            }
            if self.discard > 0 {
                let n = (avail as u64).min(self.discard) as usize;
                self.pcm_used += n;
                self.discard -= n as u64;
                continue;
            }
            let n = avail.min(want - done).min((self.stem.frames() - self.pos) as usize);
            let src = &self.pcm[self.pcm_used * 2..(self.pcm_used + n) * 2];
            for (o, s) in out[done * 2..(done + n) * 2].iter_mut().zip(src) {
                *o = s * self.gain;
            }
            self.pcm_used += n;
            self.pos += n as u64;
            done += n;
        }
        done
    }

    /// 다음 패킷을 `pcm`에 디코드한다. 더 없으면 false.
    fn decode_next(&mut self) -> bool {
        let Some(packet) = ogg::next_packet(self.stem.data(), &mut self.cur, &mut self.scratch) else { return false };
        let Some(samples) = toc_samples(packet) else { return false };
        let n = samples as usize;
        match self.dec.decode_float(packet, &mut self.pcm, false) {
            Ok(got) if got == n => {}
            // 거부됐거나 TOC와 다른 길이: 그 패킷 자리를 무음으로 둔다.
            _ => self.pcm[..n * 2].fill(0.0),
        }
        self.pcm_frames = n;
        self.pcm_used = 0;
        self.raw_next += u64::from(samples);
        true
    }

    /// 다음에 디코드할 패킷 첫 샘플의 원시 위치(시험: 색인으로 잡은 위치 = 처음부터 센 위치).
    #[cfg(test)]
    pub(crate) fn raw_next(&self) -> u64 {
        self.raw_next
    }
}

fn toc_samples(packet: &[u8]) -> Option<u32> {
    ogg::packet_samples(*packet.first()?, packet.get(1).copied())
}
