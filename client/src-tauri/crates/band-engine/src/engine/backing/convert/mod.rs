//! 올릴 음원 변환(P2-38 C1b, 설계 `backing-track-design.md` 1.5절): 고른 파일(mp3·wav·flac·ogg·m4a) → Ogg Opus 160k를 엔진에서
//! 스트리밍으로 한다(웹뷰 `decodeAudioData`는 10분 5.1에서 렌더러 정점 2.5 GB였다). RT 경로와 무관한 별도 스레드다.
//!
//! - `source`: 해독기 경계(트레이트) — `sym`(Symphonia) 구현, Opus는 `opus_track`(libopus), AAC 머리는 `aac`(HE-AAC 경고)
//! - `media`: 메모리 원본 → Symphonia 입력
//! - `downmix`: 여러 채널 → 스테레오(계수표)
//! - `pipeline`: 해독 → 다운믹스 → 리샘플 → 인코드
//! - `job`: 받기·열기·스레드·결과

mod aac;
mod downmix;
pub(crate) mod job;
mod media;
mod opus_track;
mod pipeline;
mod source;
mod sym;
