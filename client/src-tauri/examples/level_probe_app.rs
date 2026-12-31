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
//! - 앱이 떠 있는 동안 감시 스레드 둘이 돈다(`start_watch`): ① 앱 메인 스레드(이벤트 루프)에 20 ms마다 빈 일을 부쳐 밀림을 재고,
//!   **보내기가 300 ms 넘게 돌아오지 않으면 그 순간의 프로세스 미니덤프**(모든 스레드의 스택)를 쓴다. ② 20 ms마다 Tauri의 웹뷰
//!   목록 락을 잡았다 놓는 데 걸린 시간을 잰다(큰 채널 메시지의 `send`가 지나는 락).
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
static EPOCH: OnceLock<Instant> = OnceLock::new();

fn mono_us() -> u64 {
    EPOCH.get_or_init(Instant::now).elapsed().as_micros() as u64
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
/// 웹뷰 목록 락을 잡는 데 이보다 오래 걸리면 적는다.
const LOCK_SLOW_US: u64 = 5_000;
/// 감시 스레드 자신이 이보다 늦게 깨면 적는다(부하에 굶은 것 — 그동안은 아무것도 못 본다).
const WATCH_LATE_US: u64 = 50_000;
/// 실행 하나에 쓰는 미니덤프 수의 상한.
const MAX_DUMPS: usize = 3;

/// 락 감시가 지금 락을 기다리기 시작한 시각(0 = 기다리는 중 아님).
static LOCK_PROBE_AT: AtomicU64 = AtomicU64::new(0);
/// 메인 스레드에서 마지막으로 돈 빈 일이 부쳐진 시각.
static MAIN_LAST_RAN: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
struct WatchLog {
    posted: u64,
    ran: Arc<AtomicU64>,
    /// (부친 시각, 돌 때까지 걸린 µs) — 메인 스레드
    main_slow: Arc<Mutex<Vec<(u64, u64)>>>,
    /// (깬 시각, 늦은 µs) — 감시 스레드 자신
    watch_late: Vec<(u64, u64)>,
    stuck: Vec<serde_json::Value>,
}

#[derive(Default)]
struct LockLog {
    probes: u64,
    max_us: u64,
    /// (잡기 시작한 시각, 걸린 µs)
    slow: Vec<(u64, u64)>,
}

/// 감시 스레드 둘을 띄운다(앱이 끝날 때까지 돈다).
fn start_watch(app: App) {
    let App { run_on_main, touch_webview_list } = app;
    let locks: Arc<Mutex<LockLog>> = Arc::default();
    let locks_in = locks.clone();
    // ② 락 감시: 락에 걸려 오래 설 수 있으므로 따로 돈다(①이 같이 서면 미니덤프를 못 쓴다)
    let _ = std::thread::Builder::new().name("level-probe-lock-watch".into()).spawn(move || loop {
        let at = mono_us();
        LOCK_PROBE_AT.store(at.max(1), Ordering::Relaxed);
        touch_webview_list();
        LOCK_PROBE_AT.store(0, Ordering::Relaxed);
        let took = mono_us().saturating_sub(at);
        if let Ok(mut l) = locks_in.lock() {
            l.probes += 1;
            l.max_us = l.max_us.max(took);
            if took > LOCK_SLOW_US && l.slow.len() < 10_000 {
                l.slow.push((at, took));
            }
        }
        std::thread::sleep(TICK);
    });
    let stuck_us = std::env::var(ENV_STUCK_MS).ok().and_then(|v| v.parse::<u64>().ok()).unwrap_or(300) * 1000;
    // ① 메인 스레드 감시 + 안 돌아오는 보내기 감시
    let _ = std::thread::Builder::new().name("level-probe-watch".into()).spawn(move || {
        let mut log = WatchLog::default();
        let mut last = mono_us();
        let mut dumped_for = [0u64; 2];
        let mut dumps = 0usize;
        let mut ticks = 0u64;
        loop {
            let now = mono_us();
            let late = now.saturating_sub(last).saturating_sub(TICK.as_micros() as u64);
            if late > WATCH_LATE_US && log.watch_late.len() < 10_000 {
                log.watch_late.push((now, late));
            }
            last = now;
            let (slow, ran) = (log.main_slow.clone(), log.ran.clone());
            let posted = run_on_main(Box::new(move || {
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
            for (k, (name, mark)) in [("chunk", &CHUNK_SEND_AT), ("level", &LEVEL_SEND_AT)].into_iter().enumerate() {
                let started = mark.load(Ordering::Relaxed);
                if started == 0 || started == dumped_for[k] || now.saturating_sub(started) < stuck_us {
                    continue;
                }
                dumped_for[k] = started;
                let lock_wait = match LOCK_PROBE_AT.load(Ordering::Relaxed) {
                    0 => None,
                    at => Some(now.saturating_sub(at)),
                };
                let main_lag = now.saturating_sub(MAIN_LAST_RAN.load(Ordering::Relaxed));
                let dump = (dumps < MAX_DUMPS).then(|| out_path(&format!("-stuck-{}.dmp", dumps + 1))).flatten();
                let wrote = dump.as_deref().is_some_and(write_minidump);
                if wrote {
                    dumps += 1;
                }
                log.stuck.push(serde_json::json!({
                    "send": name,
                    "sendStartedUs": started,
                    "detectedAfterUs": now.saturating_sub(started),
                    // 그 순간 락 감시가 웹뷰 목록 락을 기다리던 시간(null = 기다리지 않았다 = 그 락은 비어 있었다)
                    "listLockWaitUs": lock_wait,
                    // 그 순간, 메인 스레드에서 마지막으로 돈 빈 일이 부쳐진 뒤로 지난 시간(크면 메인 스레드가 돌지 않고 있다)
                    "mainLagUs": main_lag,
                    "dump": dump.filter(|_| wrote).map(|p| p.display().to_string()),
                    "dumpTookUs": mono_us().saturating_sub(now),
                }));
            }
            ticks += 1;
            // 멈춤 실험: `<머리말>-block-main` 파일(안에 ms)이 생기면 메인 스레드를 그만큼 재운다(락은 쥐지 않는다)
            if ticks.is_multiple_of(5) {
                if let Some(flag) = out_path("-block-main").filter(|p| p.exists()) {
                    let ms = std::fs::read_to_string(&flag).ok().and_then(|t| t.trim().parse::<u64>().ok()).unwrap_or(0);
                    let _ = std::fs::remove_file(flag);
                    run_on_main(Box::new(move || std::thread::sleep(std::time::Duration::from_millis(ms.min(10_000)))));
                }
            }
            if ticks.is_multiple_of(25) {
                if let Some(flag) = out_path("-flush").filter(|p| p.exists()) {
                    write_watch(&log, &locks);
                    let _ = std::fs::remove_file(flag);
                }
            }
            std::thread::sleep(TICK);
        }
    });
}

fn write_watch(log: &WatchLog, locks: &Mutex<LockLog>) {
    let Some(path) = out_path("-main.json") else { return };
    let pairs = |v: &[(u64, u64)]| v.iter().map(|(a, b)| serde_json::json!([a, b])).collect::<Vec<_>>();
    let slow = log.main_slow.lock().map(|v| v.clone()).unwrap_or_default();
    let (probes, lock_max, lock_slow) = locks.lock().map(|l| (l.probes, l.max_us, l.slow.clone())).unwrap_or_default();
    let body = serde_json::json!({
        "tickMs": TICK.as_millis() as u64,
        "slowOverUs": MAIN_SLOW_US,
        "posted": log.posted,
        "ran": log.ran.load(Ordering::Relaxed),
        "slow": pairs(&slow),
        "watchLate": pairs(&log.watch_late),
        "listLock": { "probes": probes, "maxUs": lock_max, "slowOverUs": LOCK_SLOW_US, "slow": pairs(&lock_slow) },
        "stuck": log.stuck,
    });
    if let Err(e) = std::fs::write(&path, body.to_string()) {
        log::warn!("level-probe: 기록을 쓰지 못했습니다({}): {e}", path.display());
    }
}

/// 이 프로세스의 미니덤프(모든 스레드의 스택)를 쓴다. `cdb -z <파일> -c "~*k;q"`로 읽는다(MEASURE.md 11절).
#[cfg(windows)]
fn write_minidump(path: &std::path::Path) -> bool {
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
    }
    const WITH_THREAD_INFO: u32 = 0x1000;
    let Ok(file) = std::fs::File::create(path) else { return false };
    // SAFETY: 핸들은 `file`이 살아 있는 동안 유효하고, 나머지 인자는 문서가 허용하는 null이다(예외 정보·사용자 스트림·콜백 없음).
    unsafe { MiniDumpWriteDump(GetCurrentProcess(), GetCurrentProcessId(), file.as_raw_handle(), WITH_THREAD_INFO, std::ptr::null(), std::ptr::null(), std::ptr::null()) != 0 }
}

#[cfg(not(windows))]
fn write_minidump(_path: &std::path::Path) -> bool {
    false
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
