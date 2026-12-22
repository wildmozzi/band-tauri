//! 올릴 음원을 Ogg Opus로 바꾸는 인코더(설계 1.5절 A-3). `band-backing-convert` 스레드(비RT, 엔진 `backing/convert`)가 쓴다.
//!
//! 실시간 전송용 `codec::Encoder`(LowDelay + FEC)와 다르다: `Application::Audio`, 160 kbps VBR, 20 ms 프레임, FEC 없음.
//! 이 설정에서 libopus는 **CELT 전용 패킷만** 낸다(무음·말소리 같은 신호에서도 — `tests::encoder_output_is_celt_only`).
//! 검사기가 SILK·하이브리드 패킷을 거부하므로 이 성질이 깨지면 쓰기(`OggOpusWriter::push_packet`)가 먼저 거부한다.
//! VBR은 libopus 기본인 **제약 VBR**(`vbr_constraint` = 1)이다. 서버 `stemEncoder`의 ffmpeg `-vbr on`은 제약을 끄므로
//! 두 출처의 VBR 모드는 같지 않다(프레임별 비트 배분만 다르고 평균 비트레이트·형식·검사 규칙은 같다).
//! pre-skip = 인코더 lookahead. 입력은 48 kHz 2채널 인터리브 f32다. 길이는 처음에 알려 주거나(`new` — 정확히 그만큼 넣어야
//! 한다) 상한만 주고 넣은 만큼으로 끝낸다(`open` — 엔진의 스트리밍 변환은 해독이 끝나야 길이를 안다).

use super::ogg::OggOpusWriter;

const FRAME: usize = 960;
const BITRATE: i32 = 160_000;
/// 인코더 출력 버퍼(libopus 권장 4000바이트). 20 ms 프레임 하나라 실제 패킷은 1,276바이트를 넘지 않는다.
const MAX_PACKET: usize = 4000;

pub struct OggOpusEncoder {
    enc: opus::Encoder,
    writer: OggOpusWriter,
    /// 아직 프레임 하나가 안 된 입력(2채널 인터리브, 최대 `FRAME`).
    pending: Vec<f32>,
    packet: Vec<u8>,
    /// 넣을 수 있는 프레임 수 상한. `exact`면 정확히 이만큼 넣어야 끝낼 수 있다.
    total_frames: u64,
    exact: bool,
    pushed: u64,
    pre_skip: u16,
    /// 인코더에 넣은 프레임 수(끝에 입력 + lookahead를 덮을 때까지 0을 넣는다).
    fed: u64,
}

impl OggOpusEncoder {
    /// `total_frames` = 곡 길이(48 kHz 프레임, 1 이상 — 길이 0은 검사기(`index`)도 거부한다). `serial`은 Ogg 스트림 번호(아무 값).
    pub fn new(total_frames: u64, serial: u32) -> Result<Self, String> {
        if total_frames == 0 {
            return Err("빈 음원".into());
        }
        Self::build(total_frames, true, total_frames, serial)
    }

    /// 길이를 모르는 인코딩: `max_frames`까지 받고 `finish`가 넣은 만큼으로 끝낸다. `expected_frames`는 결과 버퍼 어림(0이면 1분).
    pub fn open(max_frames: u64, expected_frames: u64, serial: u32) -> Result<Self, String> {
        let hint = if expected_frames == 0 { 60 * 48_000 } else { expected_frames.min(max_frames) };
        Self::build(max_frames, false, hint, serial)
    }

    fn build(total_frames: u64, exact: bool, hint_frames: u64, serial: u32) -> Result<Self, String> {
        let mut enc = opus::Encoder::new(48_000, opus::Channels::Stereo, opus::Application::Audio)
            .map_err(|e| format!("Opus 인코더 생성 실패: {e}"))?;
        enc.set_bitrate(opus::Bitrate::Bits(BITRATE)).map_err(|e| format!("Opus 비트레이트 설정 실패: {e}"))?;
        enc.set_vbr(true).map_err(|e| format!("Opus VBR 설정 실패: {e}"))?;
        let lookahead = enc.get_lookahead().map_err(|e| format!("Opus lookahead 읽기 실패: {e}"))?;
        let pre_skip = u16::try_from(lookahead).map_err(|_| "Opus lookahead가 범위 밖".to_string())?;
        // 160 kbps = 초당 20,000바이트 + 페이지 머리 여유
        let capacity = (hint_frames / 48_000 + 1) as usize * 21_000;
        Ok(Self {
            enc,
            writer: OggOpusWriter::new(2, pre_skip, serial, capacity),
            pending: Vec::with_capacity(FRAME * 2),
            packet: vec![0; MAX_PACKET],
            total_frames,
            exact,
            pushed: 0,
            pre_skip,
            fed: 0,
        })
    }

    /// 지금까지 받은 프레임 수.
    pub fn pushed(&self) -> u64 {
        self.pushed
    }

    /// PCM 조각(2채널 인터리브). 상한(`total_frames`·`max_frames`)을 넘거나 길이가 홀수면 거부한다. 받은 프레임 수를 돌려준다.
    pub fn push(&mut self, pcm: &[f32]) -> Result<usize, String> {
        if !pcm.len().is_multiple_of(2) {
            return Err("PCM 길이가 2채널 프레임 단위가 아님".into());
        }
        let frames = pcm.len() / 2;
        if self.pushed + frames as u64 > self.total_frames {
            return Err("알린 길이보다 PCM이 많음".into());
        }
        self.pushed += frames as u64;
        let mut rest = pcm;
        while !rest.is_empty() {
            let take = (FRAME * 2 - self.pending.len()).min(rest.len());
            self.pending.extend_from_slice(&rest[..take]);
            rest = &rest[take..];
            if self.pending.len() == FRAME * 2 {
                self.encode_pending()?;
            }
        }
        Ok(frames)
    }

    fn encode_pending(&mut self) -> Result<(), String> {
        let n = self.enc.encode_float(&self.pending, &mut self.packet).map_err(|e| format!("Opus 인코드 실패: {e}"))?;
        self.writer.push_packet(&self.packet[..n])?;
        self.pending.clear();
        self.fed += FRAME as u64;
        Ok(())
    }

    /// 남은 입력을 0으로 채워 마저 인코딩하고 파일 바이트를 돌려준다. `new`로 알린 길이만큼 받지 못했거나 아무것도 받지
    /// 못했으면 거부한다.
    pub fn finish(mut self) -> Result<Vec<u8>, String> {
        if self.exact && self.pushed != self.total_frames {
            return Err("알린 길이보다 PCM이 적음".into());
        }
        if self.pushed == 0 {
            return Err("빈 음원".into());
        }
        // 디코더가 pre-skip만큼 앞을 버리므로 입력 + lookahead만큼 인코더에 넣어야 끝까지 나온다.
        let need = self.pushed + u64::from(self.pre_skip);
        while self.fed < need {
            self.pending.resize(FRAME * 2, 0.0);
            self.encode_pending()?;
        }
        Ok(self.writer.finish(self.pushed)?)
    }
}
