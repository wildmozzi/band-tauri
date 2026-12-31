//! 멈춤 감지(계층 0, 시험 구성 전용): "가짜 장치 실행이 부하도 없는데 0.6초 멈췄다"(PR #388 `a4` 2라운드)를 다음에는 스스로
//! 보고하게 하는 도구. 프로브(`examples/ui_load_probe`)와 soak(`tests/soak.rs`)이 쓴다. 제품 빌드에는 없다.
//!
//! 세 조각이다:
//! - [`GapLog`]: 스레드 하나의 "진행 표식 사이가 문턱보다 길었다"를 미리 잡은 원자 칸에 적는다(할당·락·시스템 호출 없음 — 가짜
//!   장치 콜백 스레드가 부른다). 가짜 장치는 이것 둘로 **깨는 것이 늦었나(하네스·OS) / 콜백이 오래 걸렸나(엔진)**를 가른다
//!   ([`DeviceStallLog`]).
//! - [`StallWatch`]: 엔진과 무관한 감시 스레드. 서로 다른 방식으로 자는 둘(고해상도 타이머 잠 / 조건변수 시한 대기)과, 켜면 가장
//!   낮은 우선순위로 헛도는 하나. 잠자는 스레드만 멈췄으면 타이머·깨우기 쪽, 헛도는 스레드까지 멈췄으면 프로세스·PC 전체가
//!   멈춘 것이다. 잠 감시 스레드는 깰 때마다 OS 계수(프로세스 사이클, 코어별 유휴 사이클, 페이지 폴트, 벽시계, 절전 제외 시계)를
//!   읽어 두었다가 멈춤을 본 순간 그 앞뒤 차이를 남긴다.
//! - [`incidents`] · [`classify`]: 여러 스레드의 멈춤을 겹치는 것끼리 한 사건으로 묶고 갈래를 붙인다(순수 함수).
//!
//! 시각은 모두 공유 원점(`Instant`)부터의 ns다.

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use serde::Serialize;

/// 멈춤으로 적는 문턱의 기본값. 가짜 장치 한 주기는 1.3~2.7 ms이고 조용한 PC의 늦음 최대는 20 ms 아래다(#388의 66실행 17.7 ms).
pub const DEFAULT_THRESHOLD: Duration = Duration::from_millis(100);
/// 스레드 하나가 적는 멈춤의 최대 수(넘으면 버리고 센다).
const SLOTS: usize = 64;
/// 감시 스레드가 깨는 주기.
const WATCH_PERIOD: Duration = Duration::from_millis(10);

/// 스레드 하나의 멈춤 기록. 적는 쪽은 한 스레드, 읽는 쪽은 다른 스레드(끝난 뒤).
pub(crate) struct GapLog {
    threshold_ns: u64,
    last_ns: AtomicU64,
    max_ns: AtomicU64,
    /// (시작 ns, 길이 ns)
    slots: Box<[[AtomicU64; 2]]>,
    next: AtomicUsize,
}

impl GapLog {
    pub(crate) fn new(threshold: Duration) -> Self {
        Self {
            threshold_ns: threshold.as_nanos() as u64,
            last_ns: AtomicU64::new(0),
            max_ns: AtomicU64::new(0),
            slots: (0..SLOTS).map(|_| [AtomicU64::new(0), AtomicU64::new(0)]).collect(),
            next: AtomicUsize::new(0),
        }
    }

    /// 진행 표식: 직전 표식에서 지금까지가 문턱 이상이면 멈춤으로 적는다. 첫 표식은 기준만 잡는다.
    pub(crate) fn beat(&self, now_ns: u64) {
        let prev = self.last_ns.swap(now_ns.max(1), Ordering::Relaxed);
        if prev > 0 {
            self.note(prev, now_ns.saturating_sub(prev));
        }
    }

    /// 길이를 아는 구간 하나(예: "깨어야 할 때부터 실제로 깬 때까지"): 최대를 갱신하고 문턱 이상이면 적는다.
    pub(crate) fn note(&self, start_ns: u64, len_ns: u64) {
        self.max_ns.fetch_max(len_ns, Ordering::Relaxed);
        if len_ns >= self.threshold_ns {
            let i = self.next.fetch_add(1, Ordering::Relaxed);
            if let Some(s) = self.slots.get(i) {
                s[0].store(start_ns, Ordering::Relaxed);
                s[1].store(len_ns, Ordering::Relaxed);
            }
        }
    }

    /// 적힌 멈춤 (시작 ns, 길이 ns), 적힌 순서. 적는 스레드가 도는 중에 읽어도 된다 — 그 순간 적히던 칸(길이가 아직 0)은 뺀다.
    pub(crate) fn events(&self) -> Vec<(u64, u64)> {
        let n = self.next.load(Ordering::Relaxed).min(self.slots.len());
        self.slots[..n].iter().map(|s| (s[0].load(Ordering::Relaxed), s[1].load(Ordering::Relaxed))).filter(|(_, len)| *len > 0).collect()
    }

    /// 문턱과 상관없이 본 가장 긴 구간(ns).
    pub(crate) fn max_ns(&self) -> u64 {
        self.max_ns.load(Ordering::Relaxed)
    }

    /// 칸이 차서 버린 멈춤 수.
    pub(crate) fn dropped(&self) -> usize {
        self.next.load(Ordering::Relaxed).saturating_sub(self.slots.len())
    }
}

/// 가짜 장치 콜백 스레드 하나(입력 또는 출력)의 기록.
pub(crate) struct DeviceThreadLog {
    /// 타이머 잠에서 늦게 깬 양: (깨어야 할 때, 늦은 양). 하네스·OS 쪽 멈춤이다 — 엔진 코드는 이 구간에 돌지 않는다.
    pub(crate) wake: GapLog,
    /// 콜백 한 번이 걸린 시간: (콜백 시작, 걸린 시간). 엔진의 RT 경로가 막힌 것이다.
    pub(crate) exec: GapLog,
}

/// 가짜 장치 하나의 멈춤 기록(`FakeBackend::stall_log`). 여러 장치가 같은 `origin`을 쓰면 사건을 한 시간축에 놓을 수 있다.
pub struct DeviceStallLog {
    pub(crate) origin: Instant,
    pub(crate) input: DeviceThreadLog,
    pub(crate) output: DeviceThreadLog,
}

impl DeviceStallLog {
    pub fn new(origin: Instant, threshold: Duration) -> Arc<Self> {
        let thread = || DeviceThreadLog { wake: GapLog::new(threshold), exec: GapLog::new(threshold) };
        Arc::new(Self { origin, input: thread(), output: thread() })
    }

    /// 이 장치의 멈춤을 `who` 접두사(예: `"dev0"`)를 붙여 사건 묶기용 목록으로.
    pub fn stalls(&self, who: &str) -> Vec<Stall> {
        let mut out = Vec::new();
        for (name, t) in [("in", &self.input), ("out", &self.output)] {
            out.extend(t.wake.events().into_iter().map(|(s, l)| Stall::new(format!("{who}.{name}.wake"), StallKind::DeviceWake, s, l)));
            out.extend(t.exec.events().into_iter().map(|(s, l)| Stall::new(format!("{who}.{name}.callback"), StallKind::Callback, s, l)));
        }
        out
    }

    /// (깨기 늦음 최대, 콜백 실행 최대) µs — 입력·출력 가운데 큰 쪽.
    pub fn max_us(&self) -> (u64, u64) {
        let m = |f: fn(&DeviceThreadLog) -> &GapLog| f(&self.input).max_ns().max(f(&self.output).max_ns()) / 1000;
        (m(|t| &t.wake), m(|t| &t.exec))
    }

    pub fn dropped(&self) -> usize {
        [&self.input, &self.output].iter().map(|t| t.wake.dropped() + t.exec.dropped()).sum()
    }
}

/// 멈춘 것이 무엇이었나.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StallKind {
    /// 가짜 장치 스레드가 타이머 잠에서 늦게 깼다.
    DeviceWake,
    /// 장치 콜백(엔진 RT 경로) 한 번이 오래 걸렸다.
    Callback,
    /// 엔진 워커가 늦게 깼다(`EngineStats.cpu.worker_wake_max_us` — 1초 표본이라 시각은 그 1초 안 어딘가).
    WorkerWake,
    /// 감시 스레드(타이머 잠).
    WatchSleep,
    /// 감시 스레드(조건변수 시한 대기 — 타이머 잠과 다른 커널 타이머).
    WatchPark,
    /// 감시 스레드(헛돌기 — 자지 않는다).
    WatchSpin,
    /// 그 밖(프로브의 탭 청크·레벨 묶음·1초 표본 루프 등).
    Other,
}

/// 스레드 하나의 멈춤 하나.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stall {
    pub who: String,
    pub kind: StallKind,
    /// 마지막으로 진행한 때(원점부터 ns). `approx`면 이 값은 "이르면 이때"다.
    pub start_ns: u64,
    /// 다시 진행한 때.
    pub end_ns: u64,
    /// 멈춘 길이(ns). `approx`면 `end − start`보다 짧다(창 안 어딘가의 길이).
    pub len_ns: u64,
    /// 시각이 표본 창까지만 알려진 멈춤(1초 표본에서 온 것).
    pub approx: bool,
}

impl Stall {
    pub fn new(who: String, kind: StallKind, start_ns: u64, len_ns: u64) -> Self {
        Self { who, kind, start_ns, end_ns: start_ns + len_ns, len_ns, approx: false }
    }

    /// 표본 창 `[window_start, window_end]` 안 어딘가에서 `len`만큼 멈췄다.
    pub fn in_window(who: String, kind: StallKind, window_start_ns: u64, window_end_ns: u64, len_ns: u64) -> Self {
        Self { who, kind, start_ns: window_start_ns, end_ns: window_end_ns.max(window_start_ns), len_ns, approx: true }
    }
}

/// 감시 스레드가 멈춤을 본 순간 남긴 OS 쪽 값(멈춤 앞 마지막 표본 → 멈춤 뒤 첫 표본의 차이). 못 읽은 값은 None.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsGap {
    /// 멈춤 앞 마지막 표본(원점부터 ns)과 그 사이 길이.
    pub start_ns: u64,
    pub len_ns: u64,
    /// 멈춤이 끝난 때의 벽시계(Unix ms) — 이벤트 로그와 맞춰 보는 용도.
    pub end_unix_ms: u64,
    /// 같은 사이 벽시계가 간 양(ms). 단조 시계와 크게 다르면 시계가 맞춰진 것이다.
    pub wall_ms: Option<f64>,
    /// 같은 사이 "절전 제외 시계"(`QueryUnbiasedInterruptTime`)가 간 양(ms). 단조 시계보다 훨씬 짧으면 PC가 잠들었던 것이다.
    pub unbiased_ms: Option<f64>,
    /// 이 프로세스가 그 사이 쓴 CPU(%, 코어 1개 = 100). 뒤 표본은 보통 우선순위 감시 스레드가 깬 뒤에 읽으므로, 멈춤 뒤에 더 높은
    /// 우선순위의 장치·워커 스레드가 밀린 일을 따라잡은 몫이 섞인다(0이 되지 않는다). 어떤 스레드가 멈춤 내내 CPU를 붙잡고 있었다면
    /// 100 언저리나 그 위다.
    pub process_cpu_pct: Option<f32>,
    /// 논리 프로세서별 유휴 비율(%). 100에 가까우면 그 코어는 쉬고 있었다(다른 프로그램이 차지한 것이 아니다).
    pub idle_pct_per_cpu: Vec<f32>,
    /// 그 사이 프로세스 페이지 폴트 수.
    pub page_faults: Option<u32>,
}

/// 감시 스레드 묶음. `finish`로 멈추고 기록을 받는다.
pub struct StallWatch {
    stop: Arc<AtomicBool>,
    wake: Arc<(Mutex<()>, Condvar)>,
    threads: Vec<JoinHandle<()>>,
    shared: Arc<WatchShared>,
}

struct WatchShared {
    origin: Instant,
    armed: AtomicBool,
    sleep: GapLog,
    park: GapLog,
    spin: Option<GapLog>,
    os: Mutex<Vec<OsGap>>,
}

/// `StallWatch::finish`가 돌려주는 것.
pub struct WatchReport {
    pub stalls: Vec<Stall>,
    pub os: Vec<OsGap>,
    /// (타이머 잠, 조건변수 대기, 헛돌기) 감시 스레드가 본 가장 긴 간격(µs). 헛돌기는 켰을 때만.
    pub max_us: (u64, u64, Option<u64>),
    pub dropped: usize,
}

impl StallWatch {
    /// `origin`을 시간축으로 감시를 시작한다. `spin`이면 가장 낮은 우선순위로 헛도는 스레드도 돌린다(코어 하나를 깨워 둔다 —
    /// 재는 조건이 바뀌므로 진단할 때만). `arm`을 부르기 전의 멈춤은 적지 않는다(예열).
    pub fn start(origin: Instant, threshold: Duration, spin: bool) -> Self {
        let shared = Arc::new(WatchShared {
            origin,
            armed: AtomicBool::new(false),
            sleep: GapLog::new(threshold),
            park: GapLog::new(threshold),
            spin: spin.then(|| GapLog::new(threshold)),
            os: Mutex::new(Vec::with_capacity(SLOTS)),
        });
        let stop = Arc::new(AtomicBool::new(false));
        let wake = Arc::new((Mutex::new(()), Condvar::new()));
        let mut threads = Vec::new();
        let spawn = |name: &str, f: Box<dyn FnOnce() + Send>| std::thread::Builder::new().name(name.into()).spawn(f).expect("감시 스레드");

        let (sh, st) = (shared.clone(), stop.clone());
        threads.push(spawn(
            "stall-watch-sleep",
            Box::new(move || {
                let mut prev = OsSample::read(sh.origin);
                let mut cur = OsSample::empty();
                while !st.load(Ordering::Relaxed) {
                    std::thread::sleep(WATCH_PERIOD);
                    cur.fill(sh.origin);
                    if sh.armed.load(Ordering::Relaxed) {
                        sh.sleep.beat(cur.ns);
                        if cur.ns - prev.ns >= sh.sleep.threshold_ns {
                            let mut os = sh.os.lock();
                            if os.len() < SLOTS {
                                os.push(OsGap::between(&prev, &cur));
                            }
                        }
                    }
                    std::mem::swap(&mut prev, &mut cur);
                }
            }),
        ));
        let (sh, st, wk) = (shared.clone(), stop.clone(), wake.clone());
        threads.push(spawn(
            "stall-watch-park",
            Box::new(move || {
                let mut g = wk.0.lock();
                while !st.load(Ordering::Relaxed) {
                    wk.1.wait_for(&mut g, WATCH_PERIOD);
                    if sh.armed.load(Ordering::Relaxed) {
                        sh.park.beat(sh.origin.elapsed().as_nanos() as u64);
                    }
                }
            }),
        ));
        if spin {
            let (sh, st) = (shared.clone(), stop.clone());
            threads.push(spawn(
                "stall-watch-spin",
                Box::new(move || {
                    lowest_priority();
                    let log = sh.spin.as_ref().expect("헛돌기 기록");
                    while !st.load(Ordering::Relaxed) {
                        if sh.armed.load(Ordering::Relaxed) {
                            log.beat(sh.origin.elapsed().as_nanos() as u64);
                        }
                        std::hint::spin_loop();
                    }
                }),
            ));
        }
        Self { stop, wake, threads, shared }
    }

    /// 여기서부터 적는다.
    pub fn arm(&self) {
        self.shared.armed.store(true, Ordering::SeqCst);
    }

    pub fn finish(mut self) -> WatchReport {
        self.shared.armed.store(false, Ordering::SeqCst);
        self.stop.store(true, Ordering::SeqCst);
        self.wake.1.notify_all();
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
        let sh = &self.shared;
        let mut stalls = Vec::new();
        let mut add = |log: &GapLog, who: &str, kind| stalls.extend(log.events().into_iter().map(|(s, l)| Stall::new(who.into(), kind, s, l)));
        add(&sh.sleep, "watch.sleep", StallKind::WatchSleep);
        add(&sh.park, "watch.park", StallKind::WatchPark);
        if let Some(s) = &sh.spin {
            add(s, "watch.spin", StallKind::WatchSpin);
        }
        WatchReport {
            stalls,
            os: std::mem::take(&mut *sh.os.lock()),
            max_us: (sh.sleep.max_ns() / 1000, sh.park.max_ns() / 1000, sh.spin.as_ref().map(|s| s.max_ns() / 1000)),
            dropped: sh.sleep.dropped() + sh.park.dropped() + sh.spin.as_ref().map_or(0, GapLog::dropped),
        }
    }
}

impl Drop for StallWatch {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.wake.1.notify_all();
        for t in self.threads.drain(..) {
            let _ = t.join();
        }
    }
}

/// 지금 스레드를 가장 낮은 우선순위로(헛도는 감시 스레드가 엔진의 CPU를 뺏지 않게). Windows 밖에서는 아무것도 하지 않는다.
fn lowest_priority() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_IDLE};
        // SAFETY: 현재 스레드의 우선순위만 바꾼다.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_IDLE) };
    }
}

/// 감시 스레드가 깰 때마다 읽는 OS 값.
struct OsSample {
    ns: u64,
    unix_us: u64,
    unbiased_100ns: Option<u64>,
    tsc: Option<u64>,
    process_cycles: Option<u64>,
    /// 논리 프로세서별 누적 유휴 사이클(읽지 못했으면 빈 채).
    idle_cycles: Vec<u64>,
    page_faults: Option<u32>,
}

impl OsSample {
    fn empty() -> Self {
        Self { ns: 0, unix_us: 0, unbiased_100ns: None, tsc: None, process_cycles: None, idle_cycles: Vec::with_capacity(256), page_faults: None }
    }

    fn read(origin: Instant) -> Self {
        let mut s = Self::empty();
        s.fill(origin);
        s
    }

    /// 제자리에서 다시 읽는다(유휴 사이클 버퍼를 다시 쓴다 — 깰 때마다 할당하지 않는다).
    fn fill(&mut self, origin: Instant) {
        self.ns = origin.elapsed().as_nanos() as u64;
        self.unix_us = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_micros() as u64).unwrap_or(0);
        self.tsc = super::cpu::tsc_now();
        self.process_cycles = super::cpu::process_cycles();
        self.page_faults = super::mem::process_page_faults();
        self.unbiased_100ns = unbiased_interrupt_time();
        read_idle_cycles(&mut self.idle_cycles);
    }
}

impl OsGap {
    fn between(a: &OsSample, b: &OsSample) -> Self {
        let len_ns = b.ns.saturating_sub(a.ns);
        let tsc = b.tsc.zip(a.tsc).and_then(|(b, a)| b.checked_sub(a)).filter(|d| *d > 0);
        Self {
            start_ns: a.ns,
            len_ns,
            end_unix_ms: b.unix_us / 1000,
            wall_ms: (a.unix_us > 0 && b.unix_us > 0).then_some((b.unix_us as f64 - a.unix_us as f64) / 1000.0),
            unbiased_ms: b.unbiased_100ns.zip(a.unbiased_100ns).map(|(b, a)| b.saturating_sub(a) as f64 / 1e4),
            process_cpu_pct: super::cpu::cycle_pct(b.process_cycles, a.process_cycles, b.tsc, a.tsc),
            idle_pct_per_cpu: match tsc {
                Some(dt) if a.idle_cycles.len() == b.idle_cycles.len() => {
                    a.idle_cycles.iter().zip(&b.idle_cycles).map(|(a, b)| (b.saturating_sub(*a) as f64 / dt as f64 * 100.0).min(100.0) as f32).collect()
                }
                _ => Vec::new(),
            },
            page_faults: b.page_faults.zip(a.page_faults).map(|(b, a)| b.wrapping_sub(a)),
        }
    }
}

/// 절전(잠자기·최대 절전) 시간을 뺀 부팅 뒤 시간(100 ns 단위). Windows 밖은 None.
fn unbiased_interrupt_time() -> Option<u64> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::WindowsProgramming::QueryUnbiasedInterruptTime;
        let mut t = 0u64;
        // SAFETY: 출력은 지역 변수.
        (unsafe { QueryUnbiasedInterruptTime(&mut t) } != 0).then_some(t)
    }
    #[cfg(not(windows))]
    None
}

/// 논리 프로세서별 누적 유휴 사이클을 `out`에 채운다(현재 프로세서 그룹, 최대 `out`의 용량만큼). 못 읽으면 비운다.
fn read_idle_cycles(out: &mut Vec<u64>) {
    out.clear();
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::WindowsProgramming::QueryIdleProcessorCycleTime;
        let cap = out.capacity();
        let mut bytes = (cap * std::mem::size_of::<u64>()) as u32;
        // SAFETY: `out`의 용량(cap 칸)만큼의 버퍼와 그 바이트 수를 준다. 성공하면 OS가 쓴 바이트 수가 `bytes`에 오고, 그 칸까지만
        // 길이로 삼는다.
        unsafe {
            if QueryIdleProcessorCycleTime(&mut bytes, out.as_mut_ptr()) != 0 {
                out.set_len((bytes as usize / std::mem::size_of::<u64>()).min(cap));
            }
        }
    }
}

/// 겹치는 멈춤끼리 묶은 사건 하나.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Incident {
    /// 사건에 든 멈춤 가운데 가장 이른 시작·가장 늦은 끝(원점부터 ns). 시각이 창까지만 알려진 멈춤(`approx`)은 넣지 않는다.
    pub start_ns: u64,
    pub end_ns: u64,
    /// 가장 긴 멈춤(ns).
    pub max_len_ns: u64,
    pub cause: Cause,
    /// 누구 쪽 일로 볼 값이 있는가. `cause`만으로는 엔진 밖의 일이라고 말하지 않는다.
    pub side: Side,
    pub stalls: Vec<Stall>,
}

/// 사건이 누구 쪽 일인가. **엔진 밖의 일이라고 적는 것은 OS 값이 받쳐 줄 때뿐이다.**
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    /// 엔진 쪽을 볼 것(콜백이 오래 걸렸다, 워커만 늦게 깼다).
    Engine,
    /// 자는 스레드들이 같이 늦게 깬 사이 **모든 코어가 놀았고 이 프로세스도 CPU를 거의 쓰지 않았다** — 엔진의 어떤 스레드가 CPU를
    /// 붙잡아 다른 스레드를 굶긴 것이 아니다. 무엇이 깨우기를 늦췄는지는 말하지 않는다.
    IdleSystem,
    /// 가를 값이 없다(OS 값을 못 읽었다, 감시 스레드는 제때 돌았다, 코어가 차 있었다, 프로세스가 CPU를 쓰고 있었다). 엔진의 다른
    /// 스레드가 장치 스레드를 민 것일 수 있다 — 엔진 탓이 아니라고 읽지 않는다.
    Unknown,
    /// 감시 스레드만 밀렸다 — 소리와 무관하다.
    WatchOnly,
}

/// `Side::IdleSystem`으로 적는 문턱: 멈춤 사이 모든 논리 프로세서의 유휴가 이 값(%) 이상이고,
const IDLE_MIN_PCT: f32 = 75.0;
/// 이 프로세스가 쓴 CPU가 이 값(%, 코어 1개 = 100) 이하일 때. 한 스레드가 멈춤 내내 CPU를 붙잡았다면 유휴 0%인 코어가 하나 있고
/// 프로세스 CPU가 100 언저리다. 멈춤 뒤 따라잡기 몫은 재현한 8번에서 8~28%였다.
const PROCESS_CPU_MAX_PCT: f32 = 50.0;

/// 사건과 겹치는 OS 값이 "코어도 프로세스도 놀았다"를 보여 주는가. 겹치는 값이 없거나 못 읽은 값이 있으면 아니다.
fn idle_evidence(i: &Incident, os: &[OsGap], slack: u64) -> bool {
    let mut hit = os.iter().filter(|g| g.start_ns <= i.end_ns + slack && g.start_ns + g.len_ns + slack >= i.start_ns).peekable();
    hit.peek().is_some()
        && hit.all(|g| {
            !g.idle_pct_per_cpu.is_empty()
                && g.idle_pct_per_cpu.iter().all(|p| *p >= IDLE_MIN_PCT)
                && g.process_cpu_pct.is_some_and(|p| p <= PROCESS_CPU_MAX_PCT)
        })
}

/// 사건의 갈래. 값으로 말할 수 있는 데까지만 가른다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Cause {
    /// 장치 콜백(엔진 RT 경로)이 오래 걸렸다 — 엔진 쪽 버그 후보다.
    EngineCallback,
    /// 장치 스레드가 멈췄고 헛도는 스레드도 같이, 견줄 만한 길이로 멈췄다 — 돌던 스레드도 돌지 못했다.
    ProcessFrozen,
    /// 자는 스레드들은 같이 늦게 깼는데 헛도는 스레드는 (거의) 돌았다 — 깨우기가 늦었다.
    TimerWake,
    /// 자는 스레드들(장치 + 감시)이 같이 늦게 깼다. 헛도는 감시를 켜지 않아 돌던 스레드도 멈췄는지는 모른다. 콜백이 막힌 것은
    /// 아니지만, 엔진의 다른 스레드가 CPU를 붙잡아 모두를 굶긴 것일 수 있다 — `Incident::side`가 OS 값으로 가른다.
    SleepersLate,
    /// 장치 스레드는 늦게 깼는데 감시 스레드는 제때 돌았다 — 그 스레드들만 밀렸다. 엔진의 다른 스레드가 민 것일 수 있다.
    DeviceOnly,
    /// 워커만 늦게 깼다(장치·감시는 멀쩡) — 엔진 워커 쪽을 볼 것.
    WorkerOnly,
    /// 감시 스레드만 멈췄다(장치·워커는 멀쩡) — 보통 우선순위 스레드가 밀린 것이라 소리와 무관하다.
    WatchOnly,
    /// 그 밖.
    Other,
}

/// 한 사건의 멈춤들로 갈래를 붙인다.
pub(crate) fn classify(stalls: &[Stall]) -> Cause {
    let has = |k: StallKind| stalls.iter().any(|s| s.kind == k);
    let (dev, worker) = (has(StallKind::DeviceWake), has(StallKind::WorkerWake));
    let sleepers = has(StallKind::WatchSleep) || has(StallKind::WatchPark);
    // 헛도는 감시는 가장 낮은 우선순위라 부하가 없어도 저 혼자 0.1초쯤 밀린다(20실행에 5번). 자는 스레드의 멈춤과 견줄 만한
    // 길이(절반 이상)일 때만 "돌던 스레드도 멈췄다"로 본다.
    let longest = |pick: &dyn Fn(StallKind) -> bool| stalls.iter().filter(|s| pick(s.kind)).map(|s| s.len_ns).max().unwrap_or(0);
    let slept = longest(&|k| matches!(k, StallKind::DeviceWake | StallKind::WatchSleep | StallKind::WatchPark));
    let spun = longest(&|k| k == StallKind::WatchSpin);
    if has(StallKind::Callback) {
        Cause::EngineCallback
    } else if dev && spun > 0 && spun >= slept / 2 {
        // 장치 스레드가 멈추지 않았으면 감시 스레드끼리의 일이다(바깥 부하에 헛도는 감시가 굶고 자는 감시가 0.1초 밀린 실행이
        // `ProcessFrozen`으로 적힌 적이 있다 — 2026-12-31 spin-030).
        Cause::ProcessFrozen
    } else if dev && sleepers {
        // 헛도는 감시가 있었는데 그것은 멈추지 않았다 → 타이머. 없었다 → 가르지 못한다.
        Cause::SleepersLate
    } else if dev {
        Cause::DeviceOnly
    } else if worker {
        Cause::WorkerOnly
    } else if sleepers || has(StallKind::WatchSpin) {
        Cause::WatchOnly
    } else {
        Cause::Other
    }
}

/// 멈춤을 시간이 겹치는 것끼리(`slack`만큼 떨어져도 같은 사건) 묶는다. 시각이 창까지만 알려진 멈춤(`approx`)은 사건을 만들지도
/// 늘리지도 않고, 그 창이 닿는 사건에 붙는다(닿는 사건이 없으면 저희끼리 묶는다). `spin_watched`면 헛도는 감시가 돌고 있었다는
/// 뜻이라, "자는 스레드만 멈춘" 사건을 타이머 늦음으로 가른다. `os`는 감시 스레드가 남긴 OS 값(`WatchReport::os`)이다 — 사건이
/// 엔진 밖의 일인지(`Side::IdleSystem`)는 이것으로만 적는다.
pub fn incidents(mut stalls: Vec<Stall>, slack: Duration, spin_watched: bool, os: &[OsGap]) -> Vec<Incident> {
    let slack = slack.as_nanos() as u64;
    stalls.sort_by_key(|s| (s.approx, s.start_ns));
    let mut out: Vec<Incident> = Vec::new();
    let touches = |i: &Incident, s: &Stall| s.start_ns <= i.end_ns + slack && s.end_ns + slack >= i.start_ns;
    for s in stalls {
        match out.iter_mut().find(|i| touches(i, &s)) {
            Some(i) => {
                if !s.approx || i.stalls.iter().all(|x| x.approx) {
                    i.start_ns = i.start_ns.min(s.start_ns);
                    i.end_ns = i.end_ns.max(s.end_ns);
                }
                i.max_len_ns = i.max_len_ns.max(s.len_ns);
                i.stalls.push(s);
            }
            None => out.push(Incident { start_ns: s.start_ns, end_ns: s.end_ns, max_len_ns: s.len_ns, cause: Cause::Other, side: Side::Unknown, stalls: vec![s] }),
        }
    }
    for i in &mut out {
        i.cause = match classify(&i.stalls) {
            Cause::SleepersLate if spin_watched => Cause::TimerWake,
            c => c,
        };
        i.side = match i.cause {
            Cause::EngineCallback | Cause::WorkerOnly => Side::Engine,
            Cause::WatchOnly => Side::WatchOnly,
            Cause::ProcessFrozen | Cause::TimerWake | Cause::SleepersLate if idle_evidence(i, os, slack) => Side::IdleSystem,
            _ => Side::Unknown,
        };
    }
    out.sort_by_key(|i| i.start_ns);
    out
}

/// 사건 하나를 사람이 읽는 한 줄로(프로브·soak의 stderr·리포트). `t0_ns`를 0초로 쓴다.
pub fn describe(i: &Incident, t0_ns: u64) -> String {
    let mut kinds: Vec<(StallKind, usize, u64)> = Vec::new();
    for s in &i.stalls {
        match kinds.iter_mut().find(|k| k.0 == s.kind) {
            Some(k) => {
                k.1 += 1;
                k.2 = k.2.max(s.len_ns);
            }
            None => kinds.push((s.kind, 1, s.len_ns)),
        }
    }
    let parts: Vec<String> = kinds.iter().map(|(k, n, len)| format!("{k:?}×{n} 최대 {:.0}ms", *len as f64 / 1e6)).collect();
    format!("{:.3}초에 {:.0}ms 멈춤 [{:?} · {:?}] — {}", i.start_ns.saturating_sub(t0_ns) as f64 / 1e9, i.max_len_ns as f64 / 1e6, i.cause, i.side, parts.join(" · "))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: u64 = 1_000_000;

    #[test]
    fn gap_log_records_only_gaps_over_the_threshold_and_counts_overflow() {
        let log = GapLog::new(Duration::from_millis(100));
        log.beat(10 * MS);
        log.beat(20 * MS);
        log.beat(170 * MS);
        log.beat(180 * MS);
        assert_eq!(log.events(), [(20 * MS, 150 * MS)], "첫 표식은 기준만, 10ms 간격은 적지 않는다");
        assert_eq!(log.max_ns(), 150 * MS);
        log.note(500 * MS, 99 * MS);
        log.note(500 * MS, 100 * MS);
        assert_eq!(log.events().len(), 2, "문턱과 같으면 적는다");
        (0..SLOTS).for_each(|i| log.note(i as u64, 200 * MS));
        assert_eq!((log.events().len(), log.dropped()), (SLOTS, 2));
    }

    fn stall(who: &str, kind: StallKind, start_ms: u64, len_ms: u64) -> Stall {
        Stall::new(who.into(), kind, start_ms * MS, len_ms * MS)
    }

    /// #388의 0.6초 멈춤 모양: 장치 스레드 열둘과 감시 스레드가 같은 때 같이 멈춘다 → 한 사건, 하네스·OS 쪽.
    #[test]
    fn simultaneous_sleeper_stalls_form_one_harness_incident() {
        let mut v: Vec<Stall> = (0..6).flat_map(|i| [stall(&format!("dev{i}.in.wake"), StallKind::DeviceWake, 40_000, 607), stall(&format!("dev{i}.out.wake"), StallKind::DeviceWake, 40_001, 606)]).collect();
        v.push(stall("watch.sleep", StallKind::WatchSleep, 39_995, 612));
        v.push(stall("watch.park", StallKind::WatchPark, 39_998, 609));
        // 워커는 1초 표본: 40~41초 창 안에서 607ms
        v.push(Stall::in_window("worker0".into(), StallKind::WorkerWake, 40_000 * MS, 41_000 * MS, 607 * MS));
        // 한참 뒤의 다른 사건: 감시 스레드만
        v.push(stall("watch.sleep", StallKind::WatchSleep, 90_000, 120));
        let slack = Duration::from_millis(20);
        let got = incidents(v.clone(), slack, false, &[]);
        assert_eq!(got.len(), 2);
        assert_eq!((got[0].stalls.len(), got[0].cause, got[0].max_len_ns), (15, Cause::SleepersLate, 612 * MS));
        assert_eq!((got[0].start_ns, got[0].end_ns), (39_995 * MS, 40_607 * MS), "1초 표본 창은 사건의 범위를 늘리지 않는다");
        assert_eq!((got[0].side, got[1].cause, got[1].side), (Side::Unknown, Cause::WatchOnly, Side::WatchOnly), "OS 값이 없으면 엔진 밖의 일이라고 적지 않는다");
        // 헛도는 감시가 돌고 있었는데 멈추지 않았다 → 타이머 늦음
        assert_eq!(incidents(v.clone(), slack, true, &[])[0].cause, Cause::TimerWake);
        // 헛도는 감시가 저 혼자 잠깐 밀린 것(자는 스레드 멈춤의 절반 미만)은 "돌던 스레드도 멈췄다"가 아니다
        let mut brief = v.clone();
        brief.push(stall("watch.spin", StallKind::WatchSpin, 40_450, 120));
        assert_eq!(incidents(brief, slack, true, &[])[0].cause, Cause::TimerWake);
        // 헛도는 감시까지 견줄 만한 길이로 멈췄다 → 돌던 스레드도 돌지 못했다
        v.push(stall("watch.spin", StallKind::WatchSpin, 40_000, 607));
        assert_eq!(incidents(v, slack, true, &[])[0].cause, Cause::ProcessFrozen);
        // 감시 스레드만(자는 감시 + 헛도는 감시) 밀린 것은 장치가 멀쩡하니 `WatchOnly`다
        let watch = vec![stall("watch.park", StallKind::WatchPark, 374, 125), stall("watch.spin", StallKind::WatchSpin, 1_459, 1_572)];
        let got_watch = incidents(watch, Duration::from_secs(2), true, &[]);
        assert_eq!((got_watch.len(), got_watch[0].cause, got_watch[0].side), (1, Cause::WatchOnly, Side::WatchOnly));
        let line = describe(&got[0], 30_000 * MS);
        assert!(line.starts_with("9.995초에 612ms 멈춤 [SleepersLate · Unknown]") && line.contains("DeviceWake×12 최대 607ms"), "{line}");
    }

    /// 엔진 밖의 일(`IdleSystem`)이라고 적는 것은 그 사이의 OS 값이 "모든 코어가 놀았고 프로세스도 CPU를 거의 쓰지 않았다"일
    /// 때뿐이다. 엔진의 한 스레드가 CPU를 붙잡아 자는 스레드들을 굶긴 모양(유휴 0%인 코어, 프로세스 CPU 100%)은 가르지 못함이다.
    #[test]
    fn only_idle_os_evidence_marks_an_incident_as_outside_the_engine() {
        let slack = Duration::from_millis(20);
        let v = vec![stall("dev0.in.wake", StallKind::DeviceWake, 40_000, 600), stall("watch.sleep", StallKind::WatchSleep, 39_995, 612)];
        let os = |idle: Vec<f32>, cpu: Option<f32>, start_ms: u64| OsGap {
            start_ns: start_ms * MS,
            len_ns: 612 * MS,
            end_unix_ms: 0,
            wall_ms: None,
            unbiased_ms: None,
            process_cpu_pct: cpu,
            idle_pct_per_cpu: idle,
            page_faults: None,
        };
        let side = |os: &[OsGap]| incidents(v.clone(), slack, false, os)[0].side;
        assert_eq!(side(&[os(vec![97.0, 93.0, 99.0, 92.3], Some(27.5), 39_995)]), Side::IdleSystem, "재현한 8번의 모양");
        assert_eq!(side(&[os(vec![97.0, 2.0, 99.0, 98.0], Some(27.5), 39_995)]), Side::Unknown, "코어 하나가 차 있었다");
        assert_eq!(side(&[os(vec![97.0, 93.0, 99.0, 98.0], Some(101.0), 39_995)]), Side::Unknown, "프로세스가 CPU를 쓰고 있었다");
        assert_eq!(side(&[os(Vec::new(), Some(5.0), 39_995)]), Side::Unknown, "유휴 값을 못 읽었다(Windows 밖)");
        assert_eq!(side(&[os(vec![99.0], None, 39_995)]), Side::Unknown, "프로세스 CPU를 못 읽었다");
        assert_eq!(side(&[os(vec![99.0], Some(5.0), 80_000)]), Side::Unknown, "다른 때의 OS 값은 쓰지 않는다");
        // 장치 스레드만 늦은 사건은 OS 값이 좋아도 가르지 못함이다(감시는 제때 돌았다 — 엔진의 다른 스레드가 밀었을 수 있다)
        let dev_only = vec![stall("dev0.in.wake", StallKind::DeviceWake, 40_000, 600)];
        let got = incidents(dev_only, slack, false, &[os(vec![99.0], Some(5.0), 39_995)]);
        assert_eq!((got[0].cause, got[0].side), (Cause::DeviceOnly, Side::Unknown));
    }

    /// 적는 스레드가 도는 중에 읽어도, 그 순간 적히던 칸(시작만 쓰이고 길이는 아직 0)은 멈춤으로 세지 않는다.
    #[test]
    fn half_written_slot_is_not_an_event() {
        let log = GapLog::new(Duration::from_millis(100));
        log.note(5 * MS, 150 * MS);
        log.next.fetch_add(1, Ordering::Relaxed);
        log.slots[1][0].store(9 * MS, Ordering::Relaxed);
        assert_eq!(log.events(), [(5 * MS, 150 * MS)]);
    }

    /// 엔진 쪽 멈춤은 하네스 멈춤으로 가려지지 않는다: 콜백이 오래 걸렸으면 감시·장치가 같이 멈췄어도 엔진 콜백이고, 워커만
    /// 늦었으면 워커다.
    #[test]
    fn engine_side_stalls_are_labelled_engine_whatever_else_stalled() {
        let blocked = vec![stall("dev0.out.callback", StallKind::Callback, 5_000, 300), stall("dev0.out.wake", StallKind::DeviceWake, 5_300, 290), stall("watch.sleep", StallKind::WatchSleep, 5_000, 300)];
        let got = incidents(blocked, Duration::from_millis(20), true, &[]);
        assert_eq!((got.len(), got[0].cause, got[0].side), (1, Cause::EngineCallback, Side::Engine));
        let worker = vec![Stall::in_window("worker2".into(), StallKind::WorkerWake, 7_000 * MS, 8_000 * MS, 250 * MS)];
        let got = incidents(worker, Duration::from_millis(20), false, &[]);
        assert_eq!((got[0].cause, got[0].side), (Cause::WorkerOnly, Side::Engine));
        assert_eq!(classify(&[stall("dev1.in.wake", StallKind::DeviceWake, 0, 200)]), Cause::DeviceOnly);
        assert_eq!(classify(&[stall("tap", StallKind::Other, 0, 200)]), Cause::Other);
        assert!(incidents(Vec::new(), Duration::ZERO, false, &[]).is_empty());
    }

    #[test]
    fn os_gap_reports_deltas_between_two_samples() {
        let a = OsSample { ns: 1_000 * MS, unix_us: 5_000_000, unbiased_100ns: Some(10_000_000), tsc: Some(1_000), process_cycles: Some(100), idle_cycles: vec![0, 500], page_faults: Some(u32::MAX), };
        let b = OsSample { ns: 1_600 * MS, unix_us: 5_600_000, unbiased_100ns: Some(16_000_000), tsc: Some(2_000), process_cycles: Some(150), idle_cycles: vec![1_000, 500], page_faults: Some(2), };
        let g = OsGap::between(&a, &b);
        assert_eq!((g.start_ns, g.len_ns, g.end_unix_ms), (1_000 * MS, 600 * MS, 5_600));
        assert_eq!((g.wall_ms, g.unbiased_ms, g.process_cpu_pct), (Some(600.0), Some(600.0), Some(5.0)));
        assert_eq!((g.idle_pct_per_cpu.as_slice(), g.page_faults), ([100.0, 0.0].as_slice(), Some(3)), "페이지 폴트 수는 32비트로 돈다");
        let none = OsGap::between(&OsSample::empty(), &OsSample::empty());
        assert_eq!((none.wall_ms, none.process_cpu_pct, none.idle_pct_per_cpu.len()), (None, None, 0));
    }

    /// 실제 스레드: 감시가 돌고, 무장한 뒤에만 적고, 멈추라면 멈춘다. OS 값을 읽을 수 있다(Windows).
    #[test]
    fn watch_threads_run_and_stop() {
        let origin = Instant::now();
        // 문턱을 감시 주기보다 짧게 잡아 "간격"이 반드시 적히게 한다
        let w = StallWatch::start(origin, Duration::from_millis(1), true);
        std::thread::sleep(Duration::from_millis(60));
        w.arm();
        std::thread::sleep(Duration::from_millis(150));
        let r = w.finish();
        let armed_at = 60 * MS;
        assert!(r.stalls.iter().any(|s| s.kind == StallKind::WatchSleep) && r.stalls.iter().any(|s| s.kind == StallKind::WatchPark), "{:?}", r.max_us);
        assert!(r.stalls.iter().all(|s| s.end_ns >= armed_at), "무장 전의 간격은 적지 않는다");
        assert!(r.max_us.0 >= 5_000 && r.max_us.1 >= 5_000 && r.max_us.2.is_some());
        assert!(!r.os.is_empty());
        #[cfg(all(windows, target_arch = "x86_64"))]
        {
            let g = &r.os[0];
            assert!(g.process_cpu_pct.is_some() && g.unbiased_ms.is_some() && g.page_faults.is_some() && !g.idle_pct_per_cpu.is_empty(), "{g:?}");
            assert!(g.idle_pct_per_cpu.iter().all(|p| (0.0..=100.0).contains(p)));
        }
        // 버려도(finish 없이) 스레드가 남지 않는다
        drop(StallWatch::start(origin, DEFAULT_THRESHOLD, false));
    }
}
