//! `band-backing` 스레드의 밀림 계측(P1-14d): 링이 비는(언더런) 까닭을 가른다.
//!
//! 스레드가 한 번 도는 것을 세 값으로 잰다(재생 계획이 살아 있는 동안만):
//! - **늦게 깸**(`wake_late`): 자겠다고 한 시간(`TICK`)보다 늦게 돌기 시작한 양. 길면 스레드가 CPU를 못 받았다(우선순위·타이머).
//! - **도는 시간**(`tick`): `Run::tick` 한 번의 벽시계 시간(디코드·섞기·리샘플·링에 넣기).
//! - **CPU 밖**(`off_cpu`): 도는 시간 가운데 이 스레드가 CPU를 쓰지 않은 양(벽시계 − 스레드 사이클). 길면 도는 도중에 밀려났거나
//!   (선점) 막혔다(페이지를 다시 읽음, 락). 스레드 사이클을 못 읽는 플랫폼에서는 세지 않는다.
//! - **페이지 폴트**(`faults`): 한 번 도는 동안 프로세스 전체에서 난 페이지 폴트 수(스레드별 값은 OS가 주지 않는다 — 엔진 하나인
//!   앱에서는 압축 음원을 읽어 나가는 이 스레드가 거의 전부다). 가장 오래 돈 때의 값을 따로 남긴다.
//!
//! 값은 원자값 칸에만 적는다(락·할당 없음). 적는 쪽은 음원 스레드 하나, 읽는 쪽은 통계·진단이다. RT 콜백과 무관하다.
//! `Run`은 시계를 읽지 않으므로(가상 시간 시뮬레이션이 같은 코드를 돈다) 시각은 스레드 루프(`Feeder::spawn`)가 `TickClock`으로 잰다.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::time::{Duration, Instant};

use crate::sys;

/// 칸의 아래 끝(ms). 칸 i = [끝[i−1], 끝[i]), 첫 칸 = 1 ms 미만, 마지막 칸 = 500 ms 이상.
pub const STALL_BIN_EDGES_MS: [u32; 9] = [1, 2, 5, 10, 20, 50, 100, 200, 500];
pub const STALL_BINS: usize = STALL_BIN_EDGES_MS.len() + 1;

fn bin_of(us: u64) -> usize {
    STALL_BIN_EDGES_MS.iter().position(|&e| us < e as u64 * 1000).unwrap_or(STALL_BINS - 1)
}

/// 값 하나의 누적: 칸별 횟수와 최대(µs).
#[derive(Default)]
struct Hist {
    bins: [AtomicU32; STALL_BINS],
    max_us: AtomicU64,
}

impl Hist {
    fn note(&self, us: u64) {
        self.bins[bin_of(us)].fetch_add(1, Ordering::Relaxed);
        self.max_us.fetch_max(us, Ordering::Relaxed);
    }
    fn read(&self) -> StallHist {
        StallHist { bins: std::array::from_fn(|i| self.bins[i].load(Ordering::Relaxed)), max_us: self.max_us.load(Ordering::Relaxed) }
    }
    fn reset(&self) {
        for b in &self.bins {
            b.store(0, Ordering::Relaxed);
        }
        self.max_us.store(0, Ordering::Relaxed);
    }
}

/// 값 하나의 누적 복사(진단).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StallHist {
    pub bins: [u32; STALL_BINS],
    pub max_us: u64,
}

impl StallHist {
    /// 앞 누적과의 차에서 가장 높은 칸의 아래 끝(ms). 그 구간에 센 것이 없으면 None, 첫 칸(1 ms 미만)이면 0.
    pub fn top_ms_since(&self, prev: &StallHist) -> Option<u32> {
        (0..STALL_BINS).rev().find(|&i| self.bins[i] > prev.bins[i]).map(|i| if i == 0 { 0 } else { STALL_BIN_EDGES_MS[i - 1] })
    }
}

/// 음원 스레드 밀림의 누적(`BackingDiag::feeder`) — 곡을 적재한 뒤.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FeederDiag {
    /// 잰 횟수(재생 계획이 살아 있는 동안 스레드가 돈 횟수).
    pub ticks: u64,
    pub wake_late: StallHist,
    pub tick: StallHist,
    pub off_cpu: StallHist,
    /// 한 번 도는 동안 난 프로세스 페이지 폴트의 최대.
    pub faults_max: u32,
    /// 가장 오래 돈 때(`tick.max_us`)의 CPU 밖 시간(µs)과 페이지 폴트 수.
    pub worst_off_cpu_us: u64,
    pub worst_faults: u32,
}

/// 스레드가 적는 칸(`Ctl`이 든다).
#[derive(Default)]
pub(crate) struct FeederTiming {
    ticks: AtomicU64,
    wake_late: Hist,
    tick: Hist,
    off_cpu: Hist,
    faults_max: AtomicU32,
    worst_off_cpu_us: AtomicU64,
    worst_faults: AtomicU32,
}

impl FeederTiming {
    pub(crate) fn read(&self) -> FeederDiag {
        FeederDiag {
            ticks: self.ticks.load(Ordering::Relaxed),
            wake_late: self.wake_late.read(),
            tick: self.tick.read(),
            off_cpu: self.off_cpu.read(),
            faults_max: self.faults_max.load(Ordering::Relaxed),
            worst_off_cpu_us: self.worst_off_cpu_us.load(Ordering::Relaxed),
            worst_faults: self.worst_faults.load(Ordering::Relaxed),
        }
    }

    /// 곡을 적재했다: 0부터 다시 센다.
    pub(crate) fn reset(&self) {
        self.ticks.store(0, Ordering::Relaxed);
        self.wake_late.reset();
        self.tick.reset();
        self.off_cpu.reset();
        self.faults_max.store(0, Ordering::Relaxed);
        self.worst_off_cpu_us.store(0, Ordering::Relaxed);
        self.worst_faults.store(0, Ordering::Relaxed);
    }

    fn note_wake_late(&self, us: u64) {
        self.wake_late.note(us);
    }

    fn note_tick(&self, wall_us: u64, off_cpu_us: Option<u64>, faults: Option<u32>) {
        self.ticks.fetch_add(1, Ordering::Relaxed);
        let worst = wall_us > self.tick.max_us.load(Ordering::Relaxed);
        self.tick.note(wall_us);
        if let Some(off) = off_cpu_us {
            self.off_cpu.note(off);
        }
        if let Some(f) = faults {
            self.faults_max.fetch_max(f, Ordering::Relaxed);
        }
        if worst {
            self.worst_off_cpu_us.store(off_cpu_us.unwrap_or(0), Ordering::Relaxed);
            self.worst_faults.store(faults.unwrap_or(0), Ordering::Relaxed);
        }
    }
}

/// 스레드 루프가 드는 시계: 한 번 도는 앞뒤와 자고 깬 때를 재서 `FeederTiming`에 적는다. 음원 스레드에서만 쓴다.
pub(crate) struct TickClock {
    start: Instant,
    tsc: Option<u64>,
    cycles: Option<u64>,
    faults: Option<u32>,
}

impl TickClock {
    /// 돌기 직전.
    pub(crate) fn begin() -> Self {
        Self { start: Instant::now(), tsc: sys::cpu::tsc_now(), cycles: sys::cpu::current_thread_cycles(), faults: sys::mem::process_page_faults() }
    }

    /// 돈 직후. `busy` = 재생 계획이 살아 있다(그때만 센다). 돌려주는 값 = 지금 시각(자기 시작).
    pub(crate) fn end(self, busy: bool, timing: &FeederTiming) -> Instant {
        let now = Instant::now();
        if busy {
            let wall_us = now.saturating_duration_since(self.start).as_micros() as u64;
            // 스레드 사이클과 TSC는 같은 틱이다(`engine::cpuprof` 머리 주석): CPU를 쓴 비율 = 사이클 증분 / TSC 증분
            let off_cpu_us = match (sys::cpu::tsc_now(), self.tsc, sys::cpu::current_thread_cycles(), self.cycles) {
                (Some(t1), Some(t0), Some(c1), Some(c0)) if t1 > t0 => {
                    let on = (c1.saturating_sub(c0) as f64 / (t1 - t0) as f64).min(1.0);
                    Some((wall_us as f64 * (1.0 - on)) as u64)
                }
                _ => None,
            };
            let faults = sys::mem::process_page_faults().zip(self.faults).map(|(a, b)| a.wrapping_sub(b));
            timing.note_tick(wall_us, off_cpu_us, faults);
        }
        now
    }

    /// 자고 깼다: `slept_from`에 `asked`만큼 자겠다고 했다. 명령이 일찍 깨운 것은 0이다.
    pub(crate) fn woke(slept_from: Instant, asked: Duration, timing: &FeederTiming) {
        let slept = Instant::now().saturating_duration_since(slept_from);
        timing.note_wake_late(slept.saturating_sub(asked).as_micros() as u64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bins_follow_the_edges_and_the_window_top_is_the_lower_edge() {
        assert_eq!([0, 999, 1_000, 4_999, 5_000, 99_999, 100_000, 499_999, 500_000, 9_000_000].map(bin_of), [0, 0, 1, 2, 3, 6, 7, 8, 9, 9]);
        let t = FeederTiming::default();
        let a = t.read();
        t.note_wake_late(300);
        t.note_wake_late(120_000);
        t.note_tick(60_000, Some(55_000), Some(40));
        t.note_tick(2_000, Some(100), Some(90));
        let b = t.read();
        assert_eq!((b.ticks, b.wake_late.max_us, b.tick.max_us, b.off_cpu.max_us), (2, 120_000, 60_000, 55_000));
        assert_eq!((b.faults_max, b.worst_off_cpu_us, b.worst_faults), (90, 55_000, 40), "가장 오래 돈 때의 값은 따로 남는다");
        assert_eq!((b.wake_late.top_ms_since(&a.wake_late), b.tick.top_ms_since(&a.tick), b.off_cpu.top_ms_since(&a.off_cpu)), (Some(100), Some(50), Some(50)));
        assert_eq!(b.tick.top_ms_since(&b.tick), None, "구간에 센 것이 없다");
        t.note_wake_late(10);
        assert_eq!(t.read().wake_late.top_ms_since(&b.wake_late), Some(0));
        t.reset();
        assert_eq!(t.read(), FeederDiag::default());
    }
}
