//! Ogg Opus 트랙 해독(Symphonia 0.6에는 Opus 해독기가 없다): 패킷은 Symphonia Ogg 디먹서가 주고, 해독은 엔진이 이미 쓰는
//! `opus`(libopus)가 한다. 매핑 0(1~2채널)만 받는다. 출력은 늘 48 kHz 2채널(모노 파일은 libopus가 양쪽에 같은 소리를 낸다).
//! 끝 자르기는 디먹서가 패킷에 적은 trim으로 한다. 앞의 pre-skip은 Symphonia 0.6 Ogg 디먹서가 패킷 trim에 적지 않으므로
//! (트랙 `delay`로만 알린다) 여기서 `OpusHead`의 값만큼 버린다 — 디먹서가 앞 trim을 적은 패킷이 오면 그쪽을 따른다(두 번 버리지
//! 않는다). `OpusHead` 출력 이득(Q7.8 dB)은 곱해서 반영한다.
//! `OpusHead`는 저장 검사기와 같은 `band_dsp::backing::ogg::OpusHead::parse`로 읽는다(버전 1~15(RFC 7845)·채널 1~2·매핑 0·
//! 이득 ±12 dB, #309 L4 — 규칙을 한 곳에 두고 올린 파일에도 같은 기준). 밖이면 `backing-unsupported-format`. 변환 결과는 우리
//! 인코더가 새 머리로 쓰므로 입력 머리의 버전·이득은 저장 색인에 닿지 않는다.

use crate::error::Code;
use band_dsp::backing::index::OggError;
use band_dsp::backing::ogg::OpusHead;

/// 패킷 하나의 최대 길이(120 ms).
const MAX_FRAMES: usize = 5760;

pub(crate) struct OpusTrack {
    dec: opus::Decoder,
    gain: f32,
    /// 아직 버릴 pre-skip(프레임).
    skip: usize,
    pcm: Vec<f32>,
}

impl OpusTrack {
    /// `head` = `OpusHead` 패킷(디먹서의 extra data).
    pub(crate) fn new(head: &[u8]) -> Result<Self, String> {
        let h = OpusHead::parse(head).map_err(|e| {
            // 채널·매핑·이득 오류면 길이 ≥ 19는 이미 확인됐다 — 실제 값을 보여 준다(#311 리뷰 L3).
            let byte = |i: usize| head.get(i).copied().unwrap_or(0);
            let why = match e {
                OggError::Channels | OggError::Mapping => format!("채널 매핑 {}·{}채널(매핑 0·1~2채널만)", byte(18), byte(9)),
                OggError::Gain => format!("출력 이득 {} dB(±12 dB만)", f32::from(i16::from_le_bytes([byte(16), byte(17)])) / 256.0),
                _ => format!("OpusHead가 틀림(버전 {}, 1~15만)", byte(8)),
            };
            Code::BackingUnsupportedFormat.err(format!("Opus {why} ({})", e.code()))
        })?;
        let skip = usize::from(h.pre_skip);
        let gain = 10f32.powf(f32::from(h.gain_q8) / 256.0 / 20.0);
        let dec = opus::Decoder::new(48_000, opus::Channels::Stereo).map_err(|e| Code::EngineInternal.err(format!("Opus 해독기 생성 실패: {e}")))?;
        Ok(Self { dec, gain, skip, pcm: vec![0.0; MAX_FRAMES * 2] })
    }

    /// 패킷 하나 → 인터리브 스테레오(pre-skip을 버린 뒤, 끝 자르기 전). `demuxer_trims` = 이 패킷에 디먹서의 앞 trim이 있다.
    /// 해독 실패는 `Err`(부른 쪽이 그 패킷을 건너뛴다).
    pub(crate) fn decode(&mut self, packet: &[u8], demuxer_trims: bool) -> Result<&[f32], String> {
        let n = self.dec.decode_float(packet, &mut self.pcm, false).map_err(|e| Code::BackingUnsupportedFormat.err(format!("Opus 해독 실패: {e}")))?;
        if demuxer_trims {
            self.skip = 0;
        }
        let drop = self.skip.min(n);
        self.skip -= drop;
        let out = &mut self.pcm[drop * 2..n * 2];
        if self.gain != 1.0 {
            for s in out.iter_mut() {
                *s *= self.gain;
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(version: u8, channels: u8, gain_q8: i16, family: u8) -> Vec<u8> {
        let mut h = b"OpusHead".to_vec();
        h.extend_from_slice(&[version, channels]);
        h.extend_from_slice(&312u16.to_le_bytes());
        h.extend_from_slice(&48_000u32.to_le_bytes());
        h.extend_from_slice(&gain_q8.to_le_bytes());
        h.push(family);
        h
    }

    /// 변환 경로도 저장 검사기와 같은 엄격한 규칙(#309 L4): 버전 1·이득 ±12 dB 밖이면 `backing-unsupported-format`.
    #[test]
    fn opus_head_is_strict_like_the_store_index() {
        let t = OpusTrack::new(&head(1, 2, 256, 0)).unwrap();
        assert_eq!(t.skip, 312);
        assert!((t.gain - 10f32.powf(1.0 / 20.0)).abs() < 1e-6, "이득 +1 dB");
        assert!(OpusTrack::new(&head(2, 2, 0, 0)).is_ok(), "RFC 7845: 버전 2(상위 4비트 0)는 받는다");
        for (h, code) in [
            (head(16, 2, 0, 0), "opus-head"),
            (head(0, 2, 0, 0), "opus-head"),
            (head(1, 2, 12 * 256 + 1, 0), "output-gain"),
            (head(1, 3, 0, 0), "channels"),
            (head(1, 2, 0, 1), "mapping"),
            (head(1, 2, 0, 0)[..18].to_vec(), "opus-head"),
        ] {
            let err = OpusTrack::new(&h).err().unwrap_or_default();
            assert!(err.starts_with("backing-unsupported-format: ") && err.ends_with(&format!("({code})")), "{err}");
        }
        // 실제 값이 메시지에 남는다(#311 리뷰 L3)
        assert!(OpusTrack::new(&head(1, 3, 0, 0)).err().unwrap_or_default().contains("채널 매핑 0·3채널"));
        assert!(OpusTrack::new(&head(1, 2, 0, 1)).err().unwrap_or_default().contains("채널 매핑 1·2채널"));
        assert!(OpusTrack::new(&head(1, 2, 13 * 256, 0)).err().unwrap_or_default().contains("출력 이득 13 dB"));
        assert!(OpusTrack::new(&head(16, 2, 0, 0)).err().unwrap_or_default().contains("버전 16"));
    }
}
