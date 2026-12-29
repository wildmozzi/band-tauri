//! Opus / PCM16 인코드·디코드 (설계 문서 1.3절). 48kHz, f32 인터리브.

use crate::config::{CodecKind, INTERNAL_RATE};

/// Opus 코덱 지연(ms): 엔진 인코더(48kHz, `Application::LowDelay` = RESTRICTED_LOWDELAY)의 lookahead 120샘플. 디코더는 지연을
/// 더하지 않는다. 값은 libopus가 정한다 — 시험 `opus_delay_matches_encoder_lookahead`가 실제 인코더가 알려 주는 값과 견준다.
pub const OPUS_DELAY_MS: f32 = 2.5;

/// 받은 오디오의 코덱 지연(ms, 입→귀 추정의 한 항 — `PeerStats.remoteCodecDelayMs`): Opus면 인코더 lookahead, PCM16이면 0.
pub fn codec_delay_ms(opus: bool) -> f32 {
    if opus {
        OPUS_DELAY_MS
    } else {
        0.0
    }
}

pub enum Encoder {
    Opus { enc: opus::Encoder, channels: usize },
    Pcm16 { channels: usize },
}

impl Encoder {
    pub fn new(codec: CodecKind, channels: usize, bitrate: u32) -> Result<Self, String> {
        match codec {
            CodecKind::Pcm16 => Ok(Encoder::Pcm16 { channels }),
            CodecKind::Opus => {
                let ch = if channels == 2 { opus::Channels::Stereo } else { opus::Channels::Mono };
                // opus 크레이트의 LowDelay = OPUS_APPLICATION_RESTRICTED_LOWDELAY(2051)
                let mut enc = opus::Encoder::new(INTERNAL_RATE, ch, opus::Application::LowDelay)
                    .map_err(|e| format!("Opus 인코더 생성 실패: {e}"))?;
                enc.set_bitrate(opus::Bitrate::Bits(bitrate as i32))
                    .map_err(|e| format!("Opus 비트레이트 설정 실패: {e}"))?;
                enc.set_inband_fec(true).map_err(|e| format!("Opus FEC 설정 실패: {e}"))?;
                enc.set_packet_loss_perc(5).map_err(|e| format!("Opus 손실률 설정 실패: {e}"))?;
                Ok(Encoder::Opus { enc, channels })
            }
        }
    }

    pub fn is_opus(&self) -> bool {
        matches!(self, Encoder::Opus { .. })
    }

    /// 인코더 상태를 처음으로 되돌린다(새 스트림 시작). 할당 없음.
    pub fn reset(&mut self) {
        if let Encoder::Opus { enc, .. } = self {
            let _ = enc.reset_state();
        }
    }

    /// Opus 예상 손실(%, `OPUS_SET_PACKET_LOSS_PERC`). 할당 없음(인코더 ctl). PCM16이면 무시.
    pub fn set_loss_perc(&mut self, pct: u8) -> Result<(), String> {
        match self {
            Encoder::Opus { enc, .. } => {
                enc.set_packet_loss_perc(pct.min(100) as i32).map_err(|e| format!("Opus 손실률 설정 실패: {e}"))
            }
            Encoder::Pcm16 { .. } => Ok(()),
        }
    }

    /// `frame`(인터리브)을 인코딩해 `out`에 쓰고 바이트 수를 반환.
    pub fn encode(&mut self, frame: &[f32], out: &mut [u8]) -> Result<usize, String> {
        match self {
            Encoder::Opus { enc, .. } => {
                enc.encode_float(frame, out).map_err(|e| format!("Opus 인코드 실패: {e}"))
            }
            Encoder::Pcm16 { .. } => {
                let need = frame.len() * 2;
                if out.len() < need {
                    return Err("PCM16 출력 버퍼 부족".into());
                }
                for (s, o) in frame.iter().zip(out.as_chunks_mut::<2>().0.iter_mut()) {
                    let v = (s.clamp(-1.0, 1.0) * 32767.0).round() as i16;
                    *o = v.to_le_bytes();
                }
                Ok(need)
            }
        }
    }
}

/// 만든 Opus 디코더 수(진단·시험, 엔진 ③c). libopus는 C `malloc`으로 할당해 Rust 할당자 계수(`tests/rt_alloc.rs`)에 안 잡히므로
/// 워커에서 디코더를 만들지 않음을 이 값으로 확인한다.
static OPUS_DECODERS_CREATED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(any(test, feature = "test-support"))]
pub fn opus_decoders_created() -> u64 {
    OPUS_DECODERS_CREATED.load(std::sync::atomic::Ordering::Relaxed)
}

pub(crate) enum Decoder {
    Opus { dec: opus::Decoder, channels: usize },
    Pcm16 { channels: usize },
}

impl Decoder {
    pub(crate) fn is_opus(&self) -> bool {
        matches!(self, Decoder::Opus { .. })
    }

    pub(crate) fn new(opus: bool, channels: usize) -> Result<Self, String> {
        if opus {
            let ch = if channels == 2 { opus::Channels::Stereo } else { opus::Channels::Mono };
            let dec = opus::Decoder::new(INTERNAL_RATE, ch)
                .map_err(|e| format!("Opus 디코더 생성 실패: {e}"))?;
            OPUS_DECODERS_CREATED.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(Decoder::Opus { dec, channels })
        } else {
            Ok(Decoder::Pcm16 { channels })
        }
    }

    /// 새로 만든 디코더와 같은 상태로(Opus `OPUS_RESET_STATE`, 할당 없음 — 지터 버퍼 디코더 풀, 엔진 ③c).
    /// 실패하면 false — 옛 상태가 남았을 수 있으니 부르는 쪽이 버린다(#124 리뷰 L-2).
    #[must_use]
    pub(crate) fn reset(&mut self) -> bool {
        match self {
            Decoder::Opus { dec, .. } => dec.reset_state().is_ok(),
            Decoder::Pcm16 { .. } => true,
        }
    }

    pub(crate) fn matches(&self, opus: bool, channels: usize) -> bool {
        match self {
            Decoder::Opus { channels: c, .. } => opus && *c == channels,
            Decoder::Pcm16 { channels: c } => !opus && *c == channels,
        }
    }

    pub(crate) fn channels(&self) -> usize {
        match self {
            Decoder::Opus { channels, .. } | Decoder::Pcm16 { channels } => *channels,
        }
    }

    /// 패킷 디코드. `out`은 정확히 한 프레임(frame_samples × channels) 크기여야 한다.
    /// 반환값은 채널당 샘플 수.
    pub(crate) fn decode(&mut self, payload: &[u8], out: &mut [f32]) -> Result<usize, String> {
        match self {
            Decoder::Opus { dec, .. } => {
                dec.decode_float(payload, out, false).map_err(|e| format!("Opus 디코드 실패: {e}"))
            }
            Decoder::Pcm16 { channels } => {
                let n = (payload.len() / 2).min(out.len());
                for (o, b) in out[..n].iter_mut().zip(payload.as_chunks::<2>().0) {
                    *o = i16::from_le_bytes(*b) as f32 / 32768.0;
                }
                out[n..].fill(0.0);
                Ok(n / *channels)
            }
        }
    }

    /// Opus 전용: 다음 패킷의 in-band FEC로 손실 프레임 복원.
    pub(crate) fn decode_fec(&mut self, next_payload: &[u8], out: &mut [f32]) -> Result<usize, String> {
        match self {
            Decoder::Opus { dec, .. } => {
                dec.decode_float(next_payload, out, true).map_err(|e| format!("Opus FEC 실패: {e}"))
            }
            Decoder::Pcm16 { .. } => Err("PCM은 FEC 없음".into()),
        }
    }

    /// Opus 전용: 디코더 PLC.
    pub(crate) fn decode_plc(&mut self, out: &mut [f32]) -> Result<usize, String> {
        match self {
            Decoder::Opus { dec, .. } => {
                dec.decode_float(&[], out, false).map_err(|e| format!("Opus PLC 실패: {e}"))
            }
            Decoder::Pcm16 { .. } => Err("PCM은 디코더 PLC 없음".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opus_delay_matches_encoder_lookahead() {
        for ch in [1, 2] {
            let Encoder::Opus { mut enc, .. } = Encoder::new(CodecKind::Opus, ch, 96_000).unwrap() else { panic!("Opus 인코더가 아님") };
            let lookahead = enc.get_lookahead().unwrap();
            assert_eq!(lookahead as f32 * 1000.0 / INTERNAL_RATE as f32, OPUS_DELAY_MS, "채널 {ch}");
        }
        assert_eq!((codec_delay_ms(true), codec_delay_ms(false)), (OPUS_DELAY_MS, 0.0));
    }

    fn sine(n: usize, ch: usize, phase0: usize) -> Vec<f32> {
        let mut v = Vec::with_capacity(n * ch);
        for i in 0..n {
            let s = (2.0 * std::f32::consts::PI * 440.0 * (i + phase0) as f32 / 48000.0).sin() * 0.5;
            for _ in 0..ch {
                v.push(s);
            }
        }
        v
    }

    #[test]
    fn pcm16_roundtrip_mono_sends_one_channel() {
        let mut e = Encoder::new(CodecKind::Pcm16, 1, 0).unwrap();
        let mut d = Decoder::new(false, 1).unwrap();
        let f = sine(240, 1, 0);
        let mut buf = [0u8; 1200];
        let n = e.encode(&f, &mut buf).unwrap();
        assert_eq!(n, 480, "모노는 1채널만(복제 금지)");
        let mut out = vec![0.0; 240];
        assert_eq!(d.decode(&buf[..n], &mut out).unwrap(), 240);
        for (a, b) in f.iter().zip(&out) {
            assert!((a - b).abs() < 1e-4);
        }
    }

    #[test]
    fn opus_all_frame_sizes() {
        for &(ch, n) in &[(1usize, 120usize), (1, 240), (1, 480), (2, 120), (2, 240), (2, 480)] {
            let mut e = Encoder::new(CodecKind::Opus, ch, if ch == 2 { 160_000 } else { 96_000 }).unwrap();
            let mut d = Decoder::new(true, ch).unwrap();
            let mut buf = [0u8; 1166];
            let mut out = vec![0.0; n * ch];
            let mut energy = 0.0;
            for k in 0..20 {
                let f = sine(n, ch, k * n);
                let len = e.encode(&f, &mut buf).unwrap();
                assert!(len > 0 && len <= 1166);
                assert_eq!(d.decode(&buf[..len], &mut out).unwrap(), n);
                energy += out.iter().map(|x| x * x).sum::<f32>();
            }
            assert!(energy > 1.0, "디코드 결과가 무음이면 안 됨 ch={ch} n={n}");
            assert_eq!(d.decode_plc(&mut out).unwrap(), n);
        }
    }

    /// 엔진 ③c: `reset`한 디코더는 새로 만든 디코더와 비트 단위로 같은 출력(디코드·PLC·FEC)을 낸다.
    #[test]
    fn opus_reset_equals_fresh_decoder() {
        for ch in [1usize, 2] {
            let n = 240;
            let mut e = Encoder::new(CodecKind::Opus, ch, 96_000).unwrap();
            let mut buf = [0u8; 1166];
            let pkts: Vec<Vec<u8>> = (0..40)
                .map(|k| {
                    let len = e.encode(&sine(n, ch, k * n), &mut buf).unwrap();
                    buf[..len].to_vec()
                })
                .collect();
            let mut used = Decoder::new(true, ch).unwrap();
            let mut out = vec![0.0; n * ch];
            for p in &pkts[..20] {
                used.decode(p, &mut out).unwrap();
            }
            assert!(used.reset());
            let mut fresh = Decoder::new(true, ch).unwrap();
            let (mut a, mut b) = (vec![0.0; n * ch], vec![0.0; n * ch]);
            for (k, p) in pkts[20..].iter().enumerate() {
                match k % 7 {
                    3 => {
                        used.decode_plc(&mut a).unwrap();
                        fresh.decode_plc(&mut b).unwrap();
                    }
                    5 => {
                        used.decode_fec(p, &mut a).unwrap();
                        fresh.decode_fec(p, &mut b).unwrap();
                    }
                    _ => {
                        used.decode(p, &mut a).unwrap();
                        fresh.decode(p, &mut b).unwrap();
                    }
                }
                assert_eq!(a, b, "ch {ch} k {k}");
            }
        }
    }
}
