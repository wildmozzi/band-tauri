//! Ogg Opus 트랙 해독(Symphonia 0.6에는 Opus 해독기가 없다): 패킷은 Symphonia Ogg 디먹서가 주고, 해독은 엔진이 이미 쓰는
//! `opus`(libopus)가 한다. 매핑 0(1~2채널)만 받는다. 출력은 늘 48 kHz 2채널(모노 파일은 libopus가 양쪽에 같은 소리를 낸다).
//! 끝 자르기는 디먹서가 패킷에 적은 trim으로 한다. 앞의 pre-skip은 Symphonia 0.6 Ogg 디먹서가 패킷 trim에 적지 않으므로
//! (트랙 `delay`로만 알린다) 여기서 `OpusHead`의 값만큼 버린다 — 디먹서가 앞 trim을 적은 패킷이 오면 그쪽을 따른다(두 번 버리지
//! 않는다). `OpusHead` 출력 이득(Q7.8 dB)은 곱해서 반영한다.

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
        let bad = || "backing-unsupported-format: OpusHead가 틀림".to_string();
        if head.len() < 19 || &head[..8] != b"OpusHead" {
            return Err(bad());
        }
        let channels = head[9];
        let family = head[18];
        if family != 0 || !(1..=2).contains(&channels) {
            return Err(format!("backing-unsupported-format: Opus 채널 매핑 {family}·{channels}채널(1~2채널만)"));
        }
        let skip = usize::from(u16::from_le_bytes([head[10], head[11]]));
        let q78 = i16::from_le_bytes([head[16], head[17]]);
        let gain = 10f32.powf(f32::from(q78) / 256.0 / 20.0);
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
