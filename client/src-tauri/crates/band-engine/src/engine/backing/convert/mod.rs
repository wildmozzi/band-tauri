//! 올릴 음원 변환(P2-38 C1b, 설계 `backing-track-design.md` 1.5절): 고른 파일(mp3·wav·flac·ogg·m4a) → Ogg Opus 160k를 엔진에서
//! 스트리밍으로 한다(웹뷰 `decodeAudioData`는 10분 5.1에서 렌더러 정점 2.5 GB였다). RT 경로와 무관한 별도 스레드다.
//!
//! - `source`: 해독기 경계(트레이트) — `sym`(Symphonia) 구현, Opus는 `opus_track`(libopus), AAC 머리는 `aac`(HE-AAC 경고)
//! - `media`: 메모리 원본 → Symphonia 입력
//! - `downmix`: 여러 채널 → 스테레오(계수표)
//! - `pipeline`: 해독 → 다운믹스 → 리샘플 → 인코드
//! - `worker`: 작업자 쪽(받기·열기·변환) — 제품은 **자식 프로세스**(해독기 panic이 앱을 끝내지 않게, `worker` 머리 주석)
//! - `proto`: 작업자 ↔ 엔진 바이트 약속
//! - `job`: 엔진 쪽(작업자 띄우기·조각 나르기·결과)

mod aac;
mod downmix;
pub(crate) mod job;
mod media;
mod opus_track;
mod pipeline;
mod proto;
mod source;
mod sym;
pub(crate) mod worker;

/// 시험 입구(`band_engine::testing`): 작업자 쪽 코드를 부르는 스레드에서 그대로.
#[cfg(any(test, feature = "test-support"))]
pub(crate) mod testing {
    use std::io::{self, Read, Write};
    use std::sync::atomic::AtomicBool;

    use crate::engine::backing::types::BackingConvertProbe;

    /// 원본 바이트 → (모양, Ogg Opus). 작업자의 `open` + 파이프라인을 이 스레드에서 돈다.
    pub fn convert_bytes(bytes: Vec<u8>) -> Result<(BackingConvertProbe, Vec<u8>), String> {
        let (probe, mut src) = super::worker::open(bytes)?;
        let ogg = super::pipeline::run(src.as_mut(), &super::pipeline::Control::default(), 1)?;
        Ok((probe, ogg))
    }

    /// 작업자 한 번(시험용 작업자 실행 파일 `band-convert-worker`가 쓴다).
    pub fn serve(input: impl Read, output: impl Write + Send) -> io::Result<()> {
        super::worker::serve(input, output, &AtomicBool::new(false))
    }
}
