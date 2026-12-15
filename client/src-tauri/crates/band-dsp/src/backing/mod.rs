//! 음원 함께 재생(P2-38)의 결정적 부분. 설계: `docs/overhaul/backing-track-design.md`, 계약: `native-engine-design.md` 1.6절.
//!
//! - `ogg`·`index`: Ogg 페이지 읽기·쓰기, 스템 검증(granule 일치·패킷 바이트 한도·출력 이득)과 색인(설계 2.1절)
//! - `decoder`: 스템 디코더(seek·pre-roll, 2채널 출력), `encoder`: 올리기 인코더(설계 1.5절 A-3)
//! - `varispeed`: 음원 전용 가변 비율 리샘플러(입력 위치를 직접 세는 창 씌운 sinc 다상 보간기, 설계 2.5절 (1))
//! - `timeline`: 기울기를 보정한 장치 프레임 ↔ 벽시계 추정기(설계 2.5절 (2))
//! - `plan`: 귀 시각 사상과 계획 → 트랙 위치·시작 프레임 계산(설계 2.4절)
//! - `servo`: 블록마다의 속도 서보(피드포워드 + PI, 설계 2.5절 (3))
//!
//! 스레드·I/O·시계 읽기가 없다. `varispeed`는 `band-backing` 스레드(비RT), `timeline`은 워커(1.5 ms 마감)에서 돈다 — 둘 다
//! 생성 뒤에는 할당하지 않는다(시험이 센다).
//!
//! 쓰는 쪽은 `band-engine/src/engine/backing`(스레드)과 `engine/worker/backing_stage.rs`(시간축 발행)다. 공개 표면 래칫
//! (`band-engine/tests/architecture.rs`)이 밖에서 안 쓰는 `pub`을 막으므로 엔진이 부르는 항목만 `pub`이고 나머지는 `pub(crate)`다.

pub mod decoder;
pub mod encoder;
pub mod index;
pub(crate) mod ogg;
pub mod plan;
pub mod servo;
pub mod timeline;
pub mod varispeed;

#[cfg(test)]
mod tests;

/// 트랙 프레임의 샘플레이트(Hz). 음원은 Ogg Opus 48 kHz뿐이고 위치(`posFrames`)도 이 단위다.
pub(crate) const TRACK_RATE: f64 = 48_000.0;

/// 시험용 할당 세기(이 스레드가 한 할당 횟수). `band-dsp` 단위 시험 실행 파일의 전역 할당기를 세는 것으로 바꾼다 —
/// 세는 일은 스레드 지역 칸 하나를 올리는 것뿐이라 다른 시험에 영향이 없다.
#[cfg(test)]
pub(crate) mod alloc_probe {
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::cell::Cell;

    thread_local! {
        static ALLOCS: Cell<u64> = const { Cell::new(0) };
    }

    struct Counting;

    // SAFETY: 모든 호출을 `System`에 그대로 넘긴다. 더하는 것은 소멸자 없는 스레드 지역 칸 갱신뿐이다.
    unsafe impl GlobalAlloc for Counting {
        unsafe fn alloc(&self, l: Layout) -> *mut u8 {
            let _ = ALLOCS.try_with(|c| c.set(c.get() + 1));
            System.alloc(l)
        }
        unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
            System.dealloc(p, l)
        }
        unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
            let _ = ALLOCS.try_with(|c| c.set(c.get() + 1));
            System.realloc(p, l, n)
        }
    }

    #[global_allocator]
    static GLOBAL: Counting = Counting;

    /// 이 스레드가 지금까지 한 할당(재할당 포함) 횟수.
    pub(crate) fn count() -> u64 {
        ALLOCS.with(|c| c.get())
    }
}
