//! 합주실 음원 함께 재생(P2-38)의 결정적 코어 — E1a: Ogg 읽기·쓰기, 색인·granule 검사, 스템 디코더·seek, 올리기 인코더.
//! 설계: `docs/overhaul/backing-track-design.md` 1.5절 A·2.1절. 스레드·I/O·시계 없음.
//!
//! **아직 크레이트 밖에 쓰는 곳이 없다**(쓰는 쪽은 E2a의 `band-engine/src/engine/backing`). 공개 표면 래칫
//! (`dsp_public_surface_is_used_outside`·`public_surface_is_fixed_and_used_outside`)이 밖에서 안 쓰는 `pub`을 막으므로,
//! E2a가 쓰기 시작할 때까지 모듈은 비공개(`mod backing`)이고 항목은 `pub(crate)`다. E2a가 쓰는 항목을 `pub`으로 올리고
//! 아래 `allow(dead_code)`를 지운다. 그래서 Ogg 파서 퍼징도 통합 시험(`tests/fuzz_parsers.rs`)이 아니라 `tests.rs`에 있다.
#![allow(dead_code)]

pub(crate) mod decoder;
pub(crate) mod encoder;
pub(crate) mod index;
pub(crate) mod ogg;

#[cfg(test)]
mod tests;
