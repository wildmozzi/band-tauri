//! 앱 경로 레벨 간격 측정(`scripts/app-level-gap.mjs`, MEASURE.md 11절)의 앱 — **시험 전용 실행 파일**(`level-probe` 피처가
//! 있어야 빌드된다. 배포하지 않는다). 제품과 같은 `band_lib::run()`을 띄우되, 그 전에 어댑터의 끼움 자리(`commands::probe`)에
//! 아래를 넣는다. 가짜 장치는 엔진의 시험 표면(`testing` 모듈)에 있어 앱 크레이트(`src`)는 쓸 수 없다 — 그래서 예제다.
//!
//! 환경변수 `BAND_LEVEL_PROBE=1`이 없으면 아무것도 넣지 않는다(실제 장치·기본 네트워크 설정 그대로). 있으면:
//! - 장치를 가짜 장치(`FakeBackend`, 48 kHz 사인 입력)로 바꾸고, 네트워크는 루프백만 쓴다(STUN·LAN 수집 없음).
//!   `BAND_LEVEL_PROBE_PORT`가 있으면 그 UDP 포트로 열고 `127.0.0.1:<포트>` 후보를 descriptor에 싣는다 — 측정 스크립트가 띄운
//!   상대 엔진 프로세스(`app_mesh_peers` 예제)와 실제 UDP로 이어진다.
//! - `engine_subscribe_mix`의 두 채널 보내기를 감싸 **엔진 쪽 시각**을 적는다: 레벨 묶음마다 (seq, 보내기 직전 시각 — 단조 시계, `Channel::send`가
//!   걸린 시간), 믹스 청크마다 (보내기 직전 시각, 걸린 시간). 묶음·청크의 내용과 보내는 길은 건드리지 않는다(계약 그대로).
//! - 가짜 장치 입력 콜백이 제 격자보다 얼마나 늦게 불렸는지 히스토그램으로 센다(`ui_load_probe`의 "콜백 늦음"과 같은 정의).
//! - 앱이 떠 있는 동안 감시 스레드들이 돈다(`start_watch`): ① 앱 메인 스레드(이벤트 루프)에 20 ms마다 빈 일을 부쳐 밀림을 잰다.
//!   ② 20 ms마다 `Channel::send`가 지나는 것 셋을 하나씩 해 보고 걸린 시간을 잰다 — Tauri의 웹뷰 목록 락, 메인 창에 `PostMessageW`,
//!   프로세스 힙. ③ **보내기가 300 ms 넘게 돌아오지 않으면 그 순간의 프로세스 미니덤프**(모든 스레드의 스택)를 쓰고, 그때 ②의
//!   어느 것이 같이 서 있었는지 적는다(이 스레드는 win32k 호출을 하지 않는다 — 같이 서면 덤프를 못 쓴다). ④ 맨 앞 창이 바뀐 때.
//! - 락을 쥐는 실험: `<머리말>-hold` 파일(`<종류>:<ms>`)이 생기면 웹뷰 목록 락 · 힙 락을 쥐거나 메인 스레드를 재우거나 이벤트를 emit한다(`start_hold`).
//! - `BAND_LEVEL_PROBE_PAGE`가 가리키는 스크립트를 페이지 읽기가 끝날 때마다 그 페이지에서 실행한다(원격 디버깅 없이 기록기를 심는 길).
//!
//! 구독을 해제하면(클로저가 버려질 때) `BAND_LEVEL_PROBE_OUT`이 가리키는 머리말에 `-levels.json`·`-chunks.json`을 쓴다. 감시 기록은
//! `<머리말>-flush` 파일이 생기면 `-main.json`으로 쓴다(구독이 없는 실행에서도 쓰이게).
//! 측정 구간은 레벨 묶음 seq 30(구독 뒤 약 3초)부터 구독 해제까지다 — 콜백 늦음도 그 구간만 센다.
//!
//! 적는 일은 믹스 탭 스레드(RT 아님 — 이미 채널 보내기에서 할당한다)에서 하고, 미리 잡아 둔 벡터에 넣기만 한다. 가짜 장치 콜백
//! 쪽은 원자 칸만 건드린다.

// 릴리스 빌드에서 콘솔 창 숨김(`src/main.rs`와 같다)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use band_engine::testing::manager::EngineManager;
use band_engine::testing::net::NetOptions;
use band_lib::commands::probe::{App, Chunks, Hooks, Levels};
use band_engine::testing::engine::device::fake::FakeBackend;
use band_engine::testing::engine::device::AudioBackend;
use band_engine::testing::net::peer::{Candidate, CandidateKind};

const ENV_ON: &str = "BAND_LEVEL_PROBE";
const ENV_PORT: &str = "BAND_LEVEL_PROBE_PORT";
const ENV_OUT: &str = "BAND_LEVEL_PROBE_OUT";
const ENV_PAGE: &str = "BAND_LEVEL_PROBE_PAGE";
const ENV_STUCK_MS: &str = "BAND_LEVEL_PROBE_STUCK_MS";
const RATE: u32 = 48_000;
/// 이 seq부터 잰다(구독 직후의 채우는 구간을 뺀다).
const FIRST_MEASURED_SEQ: u32 = 30;
const BIN_US: u64 = 20;
const BINS: usize = 5000;

fn enabled() -> bool {
    std::env::var(ENV_ON).is_ok_and(|v| v == "1")
}

/// 가짜 장치 입력 콜백의 늦음(원자 칸만 — 콜백 스레드가 쓴다).
struct Lateness {
    t0: Instant,
    armed: AtomicBool,
    bins: Vec<AtomicU32>,
    max_us: AtomicU64,
}

impl Lateness {
    fn tick(&self, start: u64, frames: usize) {
        if !self.armed.load(Ordering::Relaxed) {
            return;
        }
        let grid = Duration::from_secs_f64((start + frames as u64) as f64 / RATE as f64);
        let late_us = self.t0.elapsed().saturating_sub(grid).as_micros() as u64;
        self.bins[((late_us / BIN_US) as usize).min(BINS - 1)].fetch_add(1, Ordering::Relaxed);
        self.max_us.fetch_max(late_us, Ordering::Relaxed);
    }

    fn json(&self) -> serde_json::Value {
        let counts: Vec<u64> = self.bins.iter().map(|b| b.load(Ordering::Relaxed) as u64).collect();
        let max = self.max_us.load(Ordering::Relaxed);
        let (count, p50, p99) = quantiles(&counts, max);
        serde_json::json!({ "count": count, "p50Us": p50, "p99Us": p99, "maxUs": max, "over1ms": counts.iter().skip((1000 / BIN_US) as usize).sum::<u64>() })
    }
}

/// 칸 수에서 (표본 수, p50, p99) — 분위수는 칸의 위쪽 끝, 마지막 칸은 최대값.
fn quantiles(counts: &[u64], max: u64) -> (u64, u64, u64) {
    let count: u64 = counts.iter().sum();
    let at = |p: f64| -> u64 {
        if count == 0 {
            return 0;
        }
        let rank = ((p * count as f64).ceil() as u64).clamp(1, count);
        let mut acc = 0;
        for (i, c) in counts.iter().enumerate() {
            acc += c;
            if acc >= rank {
                return if i == counts.len() - 1 { max } else { ((i as u64 + 1) * BIN_US).min(max.max(BIN_US)) };
            }
        }
        max
    };
    (count, at(0.5), at(0.99))
}

static LATENESS: OnceLock<Arc<Lateness>> = OnceLock::new();

/// 측정 스위치가 켜져 있으면 (가짜 장치, 루프백 네트워크 설정). 꺼져 있으면 None — 앱은 실제 장치로 뜬다.
fn engine_parts() -> Option<(Arc<dyn AudioBackend>, NetOptions)> {
    if !enabled() {
        return None;
    }
    let late = LATENESS.get_or_init(|| Arc::new(Lateness { t0: Instant::now(), armed: AtomicBool::new(false), bins: (0..BINS).map(|_| AtomicU32::new(0)).collect(), max_us: AtomicU64::new(0) })).clone();
    let t0 = late.t0;
    let mut b = FakeBackend::new(
        RATE,
        Arc::new(move |start: u64, ch: usize, buf: &mut [f32]| {
            late.tick(start, buf.len() / ch.max(1));
            for (k, frame) in buf.chunks_exact_mut(ch.max(1)).enumerate() {
                let t = (start + k as u64) as f64 / RATE as f64;
                frame.fill((t * 220.0 * std::f64::consts::TAU).sin() as f32 * 0.3);
            }
        }),
    );
    b.record_output = false;
    b.wake_jitter_us = 0;
    b.t0 = Some(t0);
    let port: u16 = std::env::var(ENV_PORT).ok().and_then(|p| p.parse().ok()).unwrap_or(0);
    let extra = if port > 0 { vec![Candidate { kind: CandidateKind::Lan, addr: format!("127.0.0.1:{port}") }] } else { Vec::new() };
    log::warn!("level-probe: 가짜 장치와 루프백 네트워크로 뜹니다(시험 전용, UDP 포트 {port})");
    Some((Arc::new(b), NetOptions { port, stun_servers: Vec::new(), gather_lan: false, extra_candidates: extra, allow_loopback_candidates: true, cancel: None }))
}

/// 보내기 시각의 원점(이 프로세스에서 처음 부른 때). 웹뷰의 `performance.now()`와 같은 단조 시계(QPC)라 둘 사이에 흐름이 없다 —
/// 원점 차이(상수)는 모르므로 스크립트는 "그 실행에서 가장 빨리 닿은 묶음보다 얼마나 더 걸렸나"로만 쓴다. 벽시계는 쓰지 않는다
/// (웹뷰의 `Date.now()`는 1분마다 다시 맞추는 거친 시계라 묶음마다의 지연을 잴 수 없다).
static EPOCH: OnceLock<(Instant, u64)> = OnceLock::new();

/// (원점, 그 순간의 벽시계 — 유닉스 µs). 벽시계는 원점을 시스템 이벤트 로그와 맞추는 데만 쓴다.
fn epoch() -> &'static (Instant, u64) {
    EPOCH.get_or_init(|| (Instant::now(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_micros() as u64)))
}

fn mono_us() -> u64 {
    epoch().0.elapsed().as_micros() as u64
}

fn out_path(suffix: &str) -> Option<std::path::PathBuf> {
    std::env::var_os(ENV_OUT).map(|p| {
        let mut s = p;
        s.push(suffix);
        s.into()
    })
}

/// 보낸 기록. 버려질 때(구독 해제) 파일로 쓴다.
/// 지금 돌고 있는 보내기가 시작한 시각(`mono_us`, 0 = 보내는 중 아님). 감시 스레드가 "안 돌아오는 보내기"를 본다.
static CHUNK_SEND_AT: AtomicU64 = AtomicU64::new(0);
static LEVEL_SEND_AT: AtomicU64 = AtomicU64::new(0);

struct SendLog {
    suffix: &'static str,
    in_flight: &'static AtomicU64,
    /// (seq 또는 순번, 보내기 직전 시각 — `mono_us` µs, 보내기에 걸린 µs)
    rows: Vec<(u32, u64, u32)>,
    with_lateness: bool,
}

impl SendLog {
    fn new(suffix: &'static str, capacity: usize, with_lateness: bool, in_flight: &'static AtomicU64) -> Self {
        Self { suffix, in_flight, rows: Vec::with_capacity(capacity), with_lateness }
    }

    fn timed(&mut self, id: u32, send: impl FnOnce()) {
        let at = mono_us();
        self.in_flight.store(at.max(1), Ordering::Relaxed);
        send();
        self.in_flight.store(0, Ordering::Relaxed);
        let took = mono_us().saturating_sub(at);
        // 미리 잡은 만큼만 적는다(120초 실행의 몇 배 — 넘으면 버린다: 탭 스레드에서 다시 할당하지 않는다)
        if self.rows.len() < self.rows.capacity() {
            self.rows.push((id, at, took.min(u32::MAX as u64) as u32));
        }
    }
}

impl Drop for SendLog {
    fn drop(&mut self) {
        let lateness = LATENESS.get().filter(|_| self.with_lateness);
        if let Some(l) = lateness {
            l.armed.store(false, Ordering::SeqCst);
        }
        let Some(path) = out_path(self.suffix) else { return };
        let body = serde_json::json!({
            "firstMeasuredSeq": FIRST_MEASURED_SEQ,
            "rows": self.rows.iter().map(|(id, at, dur)| serde_json::json!([id, at, dur])).collect::<Vec<_>>(),
            "callbackLateness": lateness.map(|l| l.json()),
        });
        if let Err(e) = std::fs::write(&path, body.to_string()) {
            log::warn!("level-probe: 기록을 쓰지 못했습니다({}): {e}", path.display());
        }
    }
}

/// 레벨 묶음 보내기를 감싼다(스위치가 꺼져 있으면 그대로 돌려준다).
fn time_levels(mut send: Levels) -> Levels {
    if !enabled() {
        return send;
    }
    let mut log = SendLog::new("-levels.json", 8192, true, &LEVEL_SEND_AT);
    Box::new(move |l| {
        let seq = l.seq;
        if seq == FIRST_MEASURED_SEQ {
            if let Some(late) = LATENESS.get() {
                late.armed.store(true, Ordering::SeqCst);
            }
        }
        log.timed(seq, || send(l));
    })
}

/// 믹스 청크 보내기를 감싼다(스위치가 꺼져 있으면 그대로 돌려준다).
fn time_chunks(mut send: Chunks) -> Chunks {
    if !enabled() {
        return send;
    }
    let mut log = SendLog::new("-chunks.json", 32_768, false, &CHUNK_SEND_AT);
    let mut n = 0u32;
    Box::new(move |bytes| {
        log.timed(n, || send(bytes));
        n = n.wrapping_add(1);
    })
}

const TICK: Duration = Duration::from_millis(20);
/// 메인 스레드에 부친 일이 이보다 늦게 돌면 적는다.
const MAIN_SLOW_US: u64 = 50_000;
/// 감시 하나의 시도가 이보다 오래 걸리면 적는다.
const PROBE_SLOW_US: u64 = 5_000;
/// 감시 스레드 자신이 이보다 늦게 깨면 적는다(부하에 굶은 것 — 그동안은 아무것도 못 본다).
const WATCH_LATE_US: u64 = 50_000;
/// 실행 하나에 쓰는 미니덤프 수의 상한(보내기 하나에 둘까지: 시한을 넘은 때, 그 두 배를 넘은 때).
const MAX_DUMPS: usize = 4;

/// 20 ms마다 한 가지를 해 보고 걸린 시간을 적는 감시. 보내기(`Channel::send`)가 지나는 것 하나씩을 따로 잰다 — 보내기가 서 있는
/// 순간 어느 감시가 같이 서 있는지가 "무엇이 막았나"의 답이다. 감시마다 스레드가 따로다(하나가 서도 나머지는 돈다).
struct Probe {
    /// 지금 하고 있는 시도가 시작한 시각(0 = 하는 중 아님).
    at: AtomicU64,
    log: Mutex<ProbeLog>,
}

struct ProbeLog {
    probes: u64,
    max_us: u64,
    /// (시작한 시각, 걸린 µs)
    slow: Vec<(u64, u64)>,
}

impl Probe {
    const fn new() -> Self {
        Self { at: AtomicU64::new(0), log: Mutex::new(ProbeLog { probes: 0, max_us: 0, slow: Vec::new() }) }
    }

    /// 지금 하고 있는 시도가 기다린 시간(None = 하는 중 아님 = 막혀 있지 않다).
    fn waiting_us(&self, now: u64) -> Option<u64> {
        match self.at.load(Ordering::Relaxed) {
            0 => None,
            at => Some(now.saturating_sub(at)),
        }
    }

    fn json(&self) -> serde_json::Value {
        let l = self.log.lock().unwrap_or_else(|e| e.into_inner());
        serde_json::json!({ "probes": l.probes, "maxUs": l.max_us, "slowOverUs": PROBE_SLOW_US, "slow": pairs(&l.slow) })
    }
}

/// Tauri의 웹뷰 목록 락(`get_webview_window`) — 큰 채널 메시지의 `send`가 `insert_if` 안에서 잡는다.
static LIST_LOCK: Probe = Probe::new();
/// `PostMessageW`(메인 창에 `WM_NULL`) — 모든 `send`의 마지막 걸음(`eval` → tao `send_event`)이 부르는 win32k 호출.
static POST_MSG: Probe = Probe::new();
/// 프로세스 힙(8 KB를 잡았다 놓기) — `send`가 문자열·벡터를 만들 때 지난다.
static HEAP: Probe = Probe::new();
/// 메인 스레드에서 마지막으로 돈 빈 일이 부쳐진 시각.
static MAIN_LAST_RAN: AtomicU64 = AtomicU64::new(0);
/// 시한을 넘겨 안 돌아온 보내기(덤프 스레드가 적는다).
static STUCK: Mutex<Vec<serde_json::Value>> = Mutex::new(Vec::new());
/// 락을 쥐는 실험의 기록(`-hold` 파일).
static HOLDS: Mutex<Vec<serde_json::Value>> = Mutex::new(Vec::new());
/// 맨 앞 창이 바뀐 기록 [시각, pid, 창 클래스, 실행 파일 이름] — 창 제목은 적지 않는다.
static FOREGROUND: Mutex<Vec<serde_json::Value>> = Mutex::new(Vec::new());

fn pairs(v: &[(u64, u64)]) -> Vec<serde_json::Value> {
    v.iter().map(|(a, b)| serde_json::json!([a, b])).collect()
}

fn spawn_probe(name: &'static str, probe: &'static Probe, mut step: impl FnMut() + Send + 'static) {
    let _ = std::thread::Builder::new().name(name.into()).spawn(move || {
        // 부하에 굶지 않게(보통보다 한 단계 위 — 탭 스레드와 같은 쪽)
        sys::raise_priority(1);
        loop {
            let at = mono_us();
            probe.at.store(at.max(1), Ordering::Relaxed);
            step();
            probe.at.store(0, Ordering::Relaxed);
            let took = mono_us().saturating_sub(at);
            if let Ok(mut l) = probe.log.lock() {
                l.probes += 1;
                l.max_us = l.max_us.max(took);
                if took > PROBE_SLOW_US && l.slow.len() < 10_000 {
                    l.slow.push((at, took));
                }
            }
            std::thread::sleep(TICK);
        }
    });
}

#[derive(Default)]
struct WatchLog {
    posted: u64,
    ran: Arc<AtomicU64>,
    /// (부친 시각, 돌 때까지 걸린 µs) — 메인 스레드
    main_slow: Arc<Mutex<Vec<(u64, u64)>>>,
    /// (깬 시각, 늦은 µs) — 감시 스레드 자신
    watch_late: Vec<(u64, u64)>,
}

/// 감시 스레드들을 띄운다(앱이 끝날 때까지 돈다).
fn start_watch(app: App) {
    let app = Arc::new(app);
    // 창 손잡이는 한 번만 찾는다(찾는 일이 웹뷰 목록 락을 잡는다)
    let hwnd = (app.main_hwnd)();
    let a = app.clone();
    spawn_probe("level-probe-lock-watch", &LIST_LOCK, move || (a.touch_webview_list)());
    spawn_probe("level-probe-post-watch", &POST_MSG, move || sys::post_null(hwnd));
    spawn_probe("level-probe-heap-watch", &HEAP, || {
        std::hint::black_box(Vec::<u8>::with_capacity(8192));
    });
    start_dump_watch();
    // 맨 앞 창이 바뀌는 것을 적는다(다른 프로그램이 창을 띄우고 닫는 때를 사건과 맞춰 보려고). win32k 호출이라 따로 돈다
    let _ = std::thread::Builder::new().name("level-probe-fg-watch".into()).spawn(|| {
        let mut last = 0isize;
        loop {
            if let Some((hwnd, pid, class, exe)) = sys::foreground() {
                if hwnd != last {
                    last = hwnd;
                    if let Ok(mut v) = FOREGROUND.lock() {
                        if v.len() < 5000 {
                            v.push(serde_json::json!([mono_us(), pid, class, exe]));
                        }
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
    // 메인 스레드 감시 + 실험 파일 + 기록 쓰기. 메인에 부치는 일이 `PostMessageW`라 이 스레드도 설 수 있다 — 덤프는 여기서 쓰지 않는다
    let _ = std::thread::Builder::new().name("level-probe-watch".into()).spawn(move || {
        let mut log = WatchLog::default();
        let mut last = mono_us();
        let mut ticks = 0u64;
        loop {
            let now = mono_us();
            let late = now.saturating_sub(last).saturating_sub(TICK.as_micros() as u64);
            if late > WATCH_LATE_US && log.watch_late.len() < 10_000 {
                log.watch_late.push((now, late));
            }
            last = now;
            let (slow, ran) = (log.main_slow.clone(), log.ran.clone());
            let posted = (app.run_on_main)(Box::new(move || {
                let took = mono_us().saturating_sub(now);
                ran.fetch_add(1, Ordering::Relaxed);
                MAIN_LAST_RAN.store(now, Ordering::Relaxed);
                if took > MAIN_SLOW_US {
                    if let Ok(mut v) = slow.lock() {
                        v.push((now, took));
                    }
                }
            }));
            if posted {
                log.posted += 1;
            }
            ticks += 1;
            // 실험: `<머리말>-hold` 파일(`<종류>:<ms>`)이 생기면 그 일을 한다
            if let Some(flag) = out_path("-hold").filter(|p| p.exists()) {
                let text = std::fs::read_to_string(&flag).unwrap_or_default();
                let _ = std::fs::remove_file(flag);
                start_hold(&app, &text);
            }
            if ticks.is_multiple_of(25) {
                if let Some(flag) = out_path("-flush").filter(|p| p.exists()) {
                    write_watch(&log);
                    let _ = std::fs::remove_file(flag);
                }
            }
            std::thread::sleep(TICK);
        }
    });
}

/// 안 돌아오는 보내기를 보고 미니덤프를 쓰는 스레드. **win32k 호출도, 메인 스레드에 부치는 일도 하지 않는다** — 보내기를 막은 것이
/// 그쪽이면 이 스레드까지 같이 서서 덤프를 못 쓰기 때문이다(앞의 감시는 메인에 부친 뒤에야 보내기를 봤다). 원자값만 읽고 잔다.
fn start_dump_watch() {
    let stuck_us = std::env::var(ENV_STUCK_MS).ok().and_then(|v| v.parse::<u64>().ok()).unwrap_or(300) * 1000;
    // 덤프 파일 이름은 미리 만든다(사건 순간에 할 일을 줄인다)
    let paths: Vec<Option<std::path::PathBuf>> = (1..=MAX_DUMPS).map(|n| out_path(&format!("-stuck-{n}.dmp"))).collect();
    let _ = std::thread::Builder::new().name("level-probe-dump".into()).spawn(move || {
        sys::raise_priority(2);
        // 보내기마다 (그 보내기가 시작한 시각, 이미 쓴 덤프 수)
        let mut seen = [(0u64, 0u64); 2];
        let mut dumps = 0usize;
        loop {
            let now = mono_us();
            for (k, (name, mark)) in [("chunk", &CHUNK_SEND_AT), ("level", &LEVEL_SEND_AT)].into_iter().enumerate() {
                let started = mark.load(Ordering::Relaxed);
                if started == 0 {
                    continue;
                }
                if seen[k].0 != started {
                    seen[k] = (started, 0);
                }
                let waited = now.saturating_sub(started);
                if seen[k].1 >= 2 || waited < stuck_us * (seen[k].1 + 1) {
                    continue;
                }
                seen[k].1 += 1;
                // 그 순간 다른 감시들이 서 있었는가(null = 그쪽은 막혀 있지 않았다)
                let (list, post, heap) = (LIST_LOCK.waiting_us(now), POST_MSG.waiting_us(now), HEAP.waiting_us(now));
                let main_lag = now.saturating_sub(MAIN_LAST_RAN.load(Ordering::Relaxed));
                let dump = paths.get(dumps).cloned().flatten();
                let wrote = dump.as_deref().is_some_and(sys::write_minidump);
                if wrote {
                    dumps += 1;
                }
                let dump_took = mono_us().saturating_sub(now);
                // 맨 앞 창은 따로 도는 감시가 마지막으로 적은 것을 쓴다(여기서 win32k를 부르면 이 스레드도 선다)
                let fg = FOREGROUND.lock().ok().and_then(|v| v.last().cloned());
                if let Ok(mut v) = STUCK.lock() {
                    v.push(serde_json::json!({
                        "send": name,
                        "nth": seen[k].1,
                        "sendStartedUs": started,
                        "detectedAfterUs": waited,
                        "listLockWaitUs": list,
                        "postMsgWaitUs": post,
                        "heapWaitUs": heap,
                        // 메인 스레드에서 마지막으로 돈 빈 일이 부쳐진 뒤로 지난 시간(크면 메인 스레드가 돌지 않고 있다)
                        "mainLagUs": main_lag,
                        "dump": dump.filter(|_| wrote).map(|p| p.display().to_string()),
                        "dumpTookUs": dump_took,
                        "foreground": fg,
                    }));
                }
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    });
}

/// 락을 쥐는 실험 하나(`<종류>:<ms>`). `-main`으로 끝나는 종류와 `main`은 앱 메인 스레드에서, 나머지는 새 스레드에서 한다.
/// - `main`: 메인 스레드를 재운다(락 없이) · `list` · `list-main`: 웹뷰 목록 락을 쥔 채 잔다
/// - `emit` · `emit-main`: `level-probe-slow` 이벤트를 emit한다(페이지의 리스너가 그만큼 헛돈다 — 길이는 페이지가 정한다)
/// - `heap`: 프로세스 힙의 락을 쥔 채 잔다
fn start_hold(app: &Arc<App>, text: &str) {
    let Some((kind, ms)) = text.trim().split_once(':').map(|(k, v)| (k.to_string(), v.parse::<u64>().unwrap_or(0).min(10_000))) else { return };
    let on_main = kind == "main" || kind.ends_with("-main");
    let a = app.clone();
    let job = move || {
        let at = mono_us();
        let ok = match kind.as_str() {
            "main" => {
                std::thread::sleep(Duration::from_millis(ms));
                true
            }
            "list" | "list-main" => (a.hold_webview_list)(ms),
            "emit" | "emit-main" => {
                (a.emit)("level-probe-slow");
                true
            }
            "heap" => sys::hold_heap(ms),
            _ => false,
        };
        let took = mono_us().saturating_sub(at);
        if let Ok(mut v) = HOLDS.lock() {
            v.push(serde_json::json!({ "kind": kind, "ms": ms, "atUs": at, "tookUs": took, "ok": ok }));
        }
    };
    if on_main {
        (app.run_on_main)(Box::new(job));
    } else {
        let _ = std::thread::Builder::new().name("level-probe-hold".into()).spawn(job);
    }
}

fn write_watch(log: &WatchLog) {
    let Some(path) = out_path("-main.json") else { return };
    let slow = log.main_slow.lock().map(|v| v.clone()).unwrap_or_default();
    let taken = |m: &Mutex<Vec<serde_json::Value>>| m.lock().map(|v| v.clone()).unwrap_or_default();
    let body = serde_json::json!({
        "tickMs": TICK.as_millis() as u64,
        "slowOverUs": MAIN_SLOW_US,
        // 이 기록의 시각(`mono_us`) 0이 벽시계로 언제인가 — 시스템 이벤트 로그(화면 전원 등)와 맞춰 보는 데 쓴다
        "epochUnixUs": epoch().1,
        "posted": log.posted,
        "ran": log.ran.load(Ordering::Relaxed),
        "slow": pairs(&slow),
        "watchLate": pairs(&log.watch_late),
        "listLock": LIST_LOCK.json(),
        "postMsg": POST_MSG.json(),
        "heap": HEAP.json(),
        "stuck": taken(&STUCK),
        "holds": taken(&HOLDS),
        "foreground": taken(&FOREGROUND),
    });
    if let Err(e) = std::fs::write(&path, body.to_string()) {
        log::warn!("level-probe: 기록을 쓰지 못했습니다({}): {e}", path.display());
    }
}

/// 감시가 쓰는 Windows 호출(시험 전용 실행 파일 안 — 엔진·앱 코드는 건드리지 않는다).
#[cfg(windows)]
mod sys {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;

    #[link(name = "dbghelp")]
    extern "system" {
        fn MiniDumpWriteDump(process: *mut c_void, pid: u32, file: *mut c_void, kind: u32, exception: *const c_void, user: *const c_void, callback: *const c_void) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn GetCurrentProcessId() -> u32;
        fn GetCurrentThread() -> *mut c_void;
        fn SetThreadPriority(thread: *mut c_void, priority: i32) -> i32;
        fn GetProcessHeap() -> *mut c_void;
        fn HeapLock(heap: *mut c_void) -> i32;
        fn HeapUnlock(heap: *mut c_void) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn QueryFullProcessImageNameW(process: *mut c_void, flags: u32, name: *mut u16, size: *mut u32) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn PostMessageW(hwnd: isize, msg: u32, w: usize, l: isize) -> i32;
        fn GetForegroundWindow() -> isize;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
        fn GetClassNameW(hwnd: isize, name: *mut u16, max: i32) -> i32;
    }

    /// 이 프로세스의 미니덤프(모든 스레드의 스택)를 쓴다. `cdb -z <파일> -c "~*k;q"`로 읽는다(MEASURE.md 11절).
    pub fn write_minidump(path: &std::path::Path) -> bool {
        const WITH_THREAD_INFO: u32 = 0x1000;
        let Ok(file) = std::fs::File::create(path) else { return false };
        // SAFETY: 핸들은 `file`이 살아 있는 동안 유효하고, 나머지 인자는 문서가 허용하는 null이다(예외 정보·사용자 스트림·콜백 없음).
        unsafe { MiniDumpWriteDump(GetCurrentProcess(), GetCurrentProcessId(), file.as_raw_handle(), WITH_THREAD_INFO, std::ptr::null(), std::ptr::null(), std::ptr::null()) != 0 }
    }

    /// 부른 스레드의 우선순위를 올린다(1 = 보통보다 위, 2 = 높음).
    pub fn raise_priority(level: i32) {
        // SAFETY: 의사 핸들(지금 스레드)과 문서가 허용하는 우선순위 값이다.
        unsafe { SetThreadPriority(GetCurrentThread(), level) };
    }

    /// 창에 `WM_NULL`을 부친다(아무 일도 일으키지 않는 메시지 — 부치는 호출이 걸리는 시간만 본다).
    pub fn post_null(hwnd: isize) {
        if hwnd != 0 {
            // SAFETY: 창 손잡이가 죽었으면 호출이 실패할 뿐이다.
            unsafe { PostMessageW(hwnd, 0, 0, 0) };
        }
    }

    /// 프로세스 힙의 락을 쥔 채 잔다. 쥐었으면 true.
    pub fn hold_heap(ms: u64) -> bool {
        // SAFETY: 프로세스 힙 손잡이는 늘 유효하다. 락을 쥔 동안 이 스레드는 자기만 하고(할당 없음) 반드시 푼다.
        unsafe {
            let heap = GetProcessHeap();
            if HeapLock(heap) == 0 {
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(ms));
            HeapUnlock(heap) != 0
        }
    }

    /// 맨 앞 창의 (손잡이, pid, 창 클래스, 실행 파일 이름). 창 제목은 읽지 않는다.
    pub fn foreground() -> Option<(isize, u32, String, String)> {
        // SAFETY: 버퍼 길이를 그대로 넘기고, 돌려받은 길이만큼만 읽는다. 연 핸들은 닫는다.
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd == 0 {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            let mut class = [0u16; 128];
            let n = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32).max(0) as usize;
            let mut exe = String::new();
            const QUERY_LIMITED: u32 = 0x1000;
            let process = OpenProcess(QUERY_LIMITED, 0, pid);
            if !process.is_null() {
                let mut path = [0u16; 512];
                let mut len = path.len() as u32;
                if QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len) != 0 {
                    let full = String::from_utf16_lossy(&path[..len as usize]);
                    exe = full.rsplit(['\\', '/']).next().unwrap_or_default().to_string();
                }
                CloseHandle(process);
            }
            Some((hwnd, pid, String::from_utf16_lossy(&class[..n]), exe))
        }
    }
}

#[cfg(not(windows))]
mod sys {
    pub fn write_minidump(_path: &std::path::Path) -> bool {
        false
    }
    pub fn raise_priority(_level: i32) {}
    pub fn post_null(_hwnd: isize) {}
    pub fn hold_heap(_ms: u64) -> bool {
        false
    }
    pub fn foreground() -> Option<(isize, u32, String, String)> {
        None
    }
}

fn main() {
    band_lib::commands::probe::run_convert_worker_if_asked();
    if enabled() {
        band_lib::commands::probe::install(Hooks {
            manager: Box::new(|| engine_parts().map(|(backend, net)| EngineManager::new(backend, net))),
            wrap_mix: Box::new(|chunks, levels| (time_chunks(chunks), levels.map(time_levels))),
            on_setup: Box::new(start_watch),
            page_script: Box::new(|_url| std::env::var_os(ENV_PAGE).and_then(|p| std::fs::read_to_string(p).ok())),
        });
    }
    band_lib::run();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantiles_use_bin_tops_and_max_for_the_last_bin() {
        let mut counts = vec![0u64; BINS];
        counts[0] = 98;
        counts[10] = 1;
        counts[BINS - 1] = 1;
        assert_eq!(quantiles(&counts, 250_000), (100, 20, 220));
        assert_eq!(quantiles(&vec![0; BINS], 0), (0, 0, 0));
    }

    /// 스위치가 꺼져 있으면(환경변수 없음) 감싸지 않고, 실제 장치로 뜬다.
    #[test]
    fn off_without_the_env_switch() {
        assert!(!enabled());
        assert!(engine_parts().is_none());
        let hits = Arc::new(AtomicU32::new(0));
        let h = hits.clone();
        let send: Box<dyn FnMut(Vec<u8>) + Send> = Box::new(move |_| {
            h.fetch_add(1, Ordering::Relaxed);
        });
        let mut f = time_chunks(send);
        f(vec![0; 4]);
        assert_eq!(hits.load(Ordering::Relaxed), 1);
    }

    /// 보낸 기록은 미리 잡은 만큼만 적는다.
    #[test]
    fn send_log_keeps_rows_within_capacity() {
        let mut log = SendLog::new("-x.json", 2, false, &CHUNK_SEND_AT);
        let cap = log.rows.capacity();
        for i in 0..(cap as u32 + 3) {
            log.timed(i, || {});
        }
        assert_eq!(log.rows.len(), cap);
        assert_eq!(log.rows[0].0, 0);
    }
}
