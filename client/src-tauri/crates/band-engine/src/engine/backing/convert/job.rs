//! 올릴 파일 변환 하나의 수명: 원본 바이트 받기 → 열기(머리 확인·경고) → `band-backing-convert` 스레드(비RT, 낮은 우선순위)에서
//! 변환 → 결과 받기. 엔진이 꺼져 있어도 된다. 버리면(취소·새 변환) 스레드가 다음 조각에서 멈추고 스스로 끝난다.

use std::sync::Arc;
use std::thread::JoinHandle;

use band_dsp::backing::index::MAX_TRACK_FRAMES;

use super::pipeline::{self, Control};
use super::source::{self, AudioSource};
use crate::engine::backing::types::{BackingConvertProbe, BackingConvertState, BackingConvertStatus, MAX_CONVERT_CHUNK_BYTES, MAX_SOURCE_BYTES};

enum Stage {
    Receiving(Vec<u8>),
    Ready(Box<dyn AudioSource>),
    Running(Arc<Control>, JoinHandle<Result<Vec<u8>, String>>),
}

pub(crate) struct ConvertJob {
    stage: Stage,
    total: u64,
}

fn wrong_stage(what: &str) -> String {
    format!("backing-invalid: 지금은 {what}할 수 없습니다")
}

impl ConvertJob {
    /// `source_bytes` = 고른 파일 크기(50 MB까지). 그만큼 미리 잡는다.
    pub(crate) fn begin(source_bytes: u64) -> Result<Self, String> {
        if source_bytes == 0 {
            return Err("backing-invalid: 빈 파일".into());
        }
        if source_bytes > MAX_SOURCE_BYTES {
            return Err(format!("backing-file-too-large: {source_bytes}바이트({MAX_SOURCE_BYTES}바이트까지)"));
        }
        Ok(Self { stage: Stage::Receiving(Vec::with_capacity(source_bytes as usize)), total: source_bytes })
    }

    /// 원본 조각을 붙이고 받은 바이트 수를 돌려준다. 빈 조각은 아무것도 바꾸지 않는다(앱의 raw 확인용).
    pub(crate) fn push(&mut self, body: &[u8]) -> Result<u64, String> {
        check_chunk(body)?;
        let Stage::Receiving(buf) = &mut self.stage else {
            return if body.is_empty() { Ok(self.total) } else { Err(wrong_stage("원본을 받을")) };
        };
        if buf.len() as u64 + body.len() as u64 > self.total {
            return Err(format!("backing-invalid: 알린 크기({}바이트)보다 많이 받았습니다", self.total));
        }
        buf.extend_from_slice(body);
        Ok(buf.len() as u64)
    }

    /// 다 받은 원본을 열어 모양을 알려 준다. 길이가 머리로 이미 10분 30초를 넘으면 해독하지 않고 거부한다.
    pub(crate) fn open(&mut self) -> Result<BackingConvertProbe, String> {
        let Stage::Receiving(buf) = &mut self.stage else {
            return Err(wrong_stage("열"));
        };
        if buf.len() as u64 != self.total {
            return Err(format!("backing-invalid: 원본을 {}/{}바이트만 받았습니다", buf.len(), self.total));
        }
        let src = source::open(std::mem::take(buf))?;
        let info = src.info();
        let duration_frames = info.frames.map(|f| pipeline::out_frames(f, info.rate));
        if duration_frames.is_some_and(|f| f > MAX_TRACK_FRAMES) {
            return Err("backing-too-long: 10분 30초를 넘습니다".into());
        }
        let probe = BackingConvertProbe {
            container: info.container.to_string(),
            codec: info.codec.to_string(),
            sample_rate: info.rate,
            channels: info.layout.len() as u32,
            duration_frames,
            warning: info.warning.map(|w| w.code().to_string()),
        };
        self.stage = Stage::Ready(src);
        Ok(probe)
    }

    /// 변환 스레드를 띄운다.
    pub(crate) fn start(&mut self) -> Result<(), String> {
        if !matches!(self.stage, Stage::Ready(_)) {
            return Err(wrong_stage("변환을 시작"));
        }
        let Stage::Ready(mut src) = std::mem::replace(&mut self.stage, Stage::Receiving(Vec::new())) else { unreachable!() };
        let ctl = Arc::new(Control::default());
        let thread_ctl = ctl.clone();
        // Ogg 스트림 번호는 아무 값이면 된다
        let serial = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0x4241_434B, |d| d.subsec_nanos() ^ d.as_secs() as u32);
        let handle = std::thread::Builder::new()
            .name("band-backing-convert".into())
            .spawn(move || {
                crate::sys::prio::lower_current_thread();
                pipeline::run(src.as_mut(), &thread_ctl, serial)
            })
            .map_err(|e| format!("음원 변환 스레드 생성 실패: {e}"))?;
        self.stage = Stage::Running(ctl, handle);
        Ok(())
    }

    pub(crate) fn status(&self) -> BackingConvertStatus {
        let (state, progress, frames) = match &self.stage {
            Stage::Receiving(buf) => (BackingConvertState::Receiving, buf.len() as f64 / self.total as f64, 0),
            Stage::Ready(_) => (BackingConvertState::Ready, 0.0, 0),
            Stage::Running(ctl, h) => (if h.is_finished() { BackingConvertState::Finished } else { BackingConvertState::Running }, ctl.progress(), ctl.frames()),
        };
        BackingConvertStatus { state, progress, frames }
    }

    /// 끝난 변환의 결과(실패면 그 에러). 아직 도는 중이거나 시작 전이면 job을 그대로 돌려준다.
    pub(crate) fn take_result(mut self) -> Result<Result<Vec<u8>, String>, Self> {
        if !matches!(&self.stage, Stage::Running(_, h) if h.is_finished()) {
            return Err(self);
        }
        let Stage::Running(_, h) = std::mem::replace(&mut self.stage, Stage::Receiving(Vec::new())) else { unreachable!() };
        Ok(h.join().unwrap_or_else(|_| Err("음원 변환 스레드가 멈췄습니다".into())))
    }
}

impl Drop for ConvertJob {
    fn drop(&mut self) {
        if let Stage::Running(ctl, _) = &self.stage {
            ctl.cancel();
        }
    }
}

/// 원본 조각 크기 검사(복사하기 전).
pub(crate) fn check_chunk(body: &[u8]) -> Result<(), String> {
    if body.len() > MAX_CONVERT_CHUNK_BYTES {
        return Err(format!("backing-too-large: 원본 조각 {}바이트(조각당 {MAX_CONVERT_CHUNK_BYTES}바이트까지)", body.len()));
    }
    Ok(())
}
