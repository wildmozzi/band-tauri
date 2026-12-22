//! Ogg Opus 트랙 해독(Symphonia 0.6에는 Opus 해독기가 없다): 패킷은 Symphonia Ogg 디먹서가 주고, 해독은 엔진이 이미 쓰는
//! `opus`(libopus)가 한다. 매핑 0(1~2채널)만 받는다. 출력은 늘 48 kHz 2채널(모노 파일은 libopus가 양쪽에 같은 소리를 낸다).
//! 끝 자르기는 디먹서가 패킷에 적은 trim으로 한다. 앞의 pre-skip은 Symphonia 0.6 Ogg 디먹서가 패킷 trim에 적지 않으므로
//! (트랙 `delay`로만 알린다) 여기서 `OpusHead`의 값만큼 버린다 — 디먹서가 앞 trim을 적은 패킷이 오면 그쪽을 따른다(두 번 버리지
//! 않는다). `OpusHead` 출력 이득(Q7.8 dB)은 곱해서 반영한다.
//! `OpusHead`는 저장 검사기와 같은 `band_dsp::backing::ogg::OpusHead::parse`로 엄격하게 읽는다(버전 1·채널 1~2·매핑 0·이득 ±12 dB,
//! #309 L4 — 사용자 결정). 밖이면 `backing-unsupported-format`.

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
            let why = match e {
                band_dsp::backing::index::OggError::Channels | band_dsp::backing::index::OggError::Mapping => "채널 매핑 0·1~2채널만",
                band_dsp::backing::index::OggError::Gain => "출력 이득 ±12 dB 밖",
                _ => "OpusHead가 틀림(버전 1만)",
            };
            format!("backing-unsupported-format: Opus {why} ({})", e.code())
        })?;
        let skip = usize::from(h.pre_skip);
        let gain = 10f32.powf(f32::from(h.gain_q8) / 256.0 / 20.0);
        let dec = opus::Decoder::new(48_000, opus::Channels::Stereo).map_err(|e| format!("Opus 해독기 생성 실패: {e}"))?;
        Ok(Self { dec, gain, skip, pcm: vec![0.0; MAX_FRAMES * 2] })
    }

    /// 패킷 하나 → 인터리브 스테레오(pre-skip을 버린 뒤, 끝 자르기 전). `demuxer_trims` = 이 패킷에 디먹서의 앞 trim이 있다.
    /// 해독 실패는 `Err`(부른 쪽이 그 패킷을 건너뛴다).
    pub(crate) fn decode(&mut self, packet: &[u8], demuxer_trims: bool) -> Result<&[f32], String> {
        let n = self.dec.decode_float(packet, &mut self.pcm, false).map_err(|e| format!("Opus 해독 실패: {e}"))?;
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
        for (h, code) in [
            (head(2, 2, 0, 0), "opus-head"),
            (head(1, 2, 12 * 256 + 1, 0), "output-gain"),
            (head(1, 3, 0, 0), "channels"),
            (head(1, 2, 0, 1), "mapping"),
            (head(1, 2, 0, 0)[..18].to_vec(), "opus-head"),
        ] {
            let err = OpusTrack::new(&h).err().unwrap_or_default();
            assert!(err.starts_with("backing-unsupported-format: ") && err.ends_with(&format!("({code})")), "{err}");
        }
    }
}
