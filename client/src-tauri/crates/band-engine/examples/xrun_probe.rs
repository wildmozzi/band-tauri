//! xrun 프로브(GOAL 2-2 "권장 설정 xrun 30분 동안 0회", GOAL-COVERAGE "새 빈틈" ④): 이 PC의 **실제 장치**를 앱과 같은 설정으로
//! N분(기본 30) 열어 두고 xrun을 세어, 작은 JSON 파일과 판정 한 줄을 낸다. 사람 확인이 "이것을 돌리고 파일을 보낸다"가 되게 하는 도구다.
//!
//! ```text
//! cd client/src-tauri
//! cargo run --release -p band-engine --example xrun_probe                                  # 권장 설정: WASAPI 독점 · 균형 프리셋 · 30분
//! cargo run --release -p band-engine --example xrun_probe -- --driver wasapi-shared        # 앱 기본 드라이버(참고 — 판정 대상 아님)
//! cargo run --release -p band-engine --example xrun_probe -- --list                        # 장치 이름(방향마다)
//! cargo run --release -p band-engine --example xrun_probe -- --input-device "마이크 이름" --output-device "스피커 이름"
//! cargo run --release -p band-engine --example xrun_probe -- --minutes 1                   # 연기 시험(30분 미만은 "판정 불가")
//! ```
//! 끝 코드: 0 통과·판정 불가(재기는 했다) · 1 실패 · 2 인자 오류 · 3 장치를 열지 못해 재지 못했다.
//!
//! 무엇을 여는가: 앱의 테스트 모드와 같은 엔진(`EngineManager::start_monitor_only` — 네트워크·방·서버 없음)이다. 입력·출력 스트림,
//! RT 콜백, 워커가 앱과 같은 코드로 돈다. **소리는 내지 않는다**: 모니터 경로는 켜 두되 게인을 시작 전에 0으로 둔다(내 입력이 스피커로 나가
//! 하울링이 나지 않게 — 경로는 그대로 돌아 그 경로의 xrun도 센다). 피어가 없으므로 수신·디코드·믹스 부하는 들어 있지 않다 —
//! 합주 중의 xrun은 진단 zip(`diag_report`)으로 본다(HUMAN-CHECKS C).
//!
//! 무엇을 세는가(새 계수 없음 — 엔진이 이미 내는 `EngineStats`를 1초마다 읽는다, 콜백 경로는 건드리지 않는다):
//! - `xruns`(출력 언더런 + 입력 오버런) — 판정 값. 시작 뒤 `--warmup-s`(기본 5초) 동안의 것은 따로 적고 판정에서 뺀다(스트림 시작 직후).
//! - `inputDiscontinuities`·`streamErrors`·`streamRestarts`·`deviceLost`·`streamFailed`
//! - 콜백 실행시간(`cpu.callbackP99Us`·`callbackMaxUs`·`callbackP99PeriodPct`)과 콜백 수 ÷ 기대(창 ÷ 장치 주기)의 최소 —
//!   콜백이 덜 불린 창(장치 스레드가 밀림)을 본다. 워커가 늦게 깬 양(`workerWakeP99Us`·`workerWakeMaxUs`).
//!
//! 판정(`judge`): 연 장치가 권장 설정(WASAPI 독점)이 아니면 "판정 불가(참고)", xrun·장치 분실·스트림 정지·재시작이 있으면 "실패",
//! 측정이 30분에 못 미치면 "판정 불가", 그 밖에는 "통과". 파일은 1분마다 덮어쓴다(`complete: false`) — 중간에 꺼도 그때까지가 남는다.

// 백엔드 없는 구성(`--no-default-features`)에서는 `main`이 비어 있고 시험만 이 코드를 쓴다.
#![cfg_attr(not(feature = "backend-cpal"), allow(dead_code, unused_imports))]

use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use band_dsp::config::{CodecKind, DriverKind, EngineConfig};
use band_engine::testing::engine::device::{device_id, AudioBackend};
use band_engine::testing::manager::EngineManager;
use serde_json::{json, Value};

/// GOAL 2-2가 요구하는 측정 길이(분).
const GOAL_MINUTES: f64 = 30.0;
/// GOAL 2-2의 권장 설정으로 열렸을 때 엔진이 보고하는 백엔드(`EngineStats.backend`).
const RECOMMENDED_BACKEND: &str = "wasapiExclusive";

#[derive(Debug, Clone, PartialEq)]
struct Opts {
    driver: DriverKind,
    minutes: f64,
    preset: &'static str,
    buffer: u32,
    frame_ms: f32,
    /// 입력·출력 장치 이름(방향마다 따로 — WASAPI 끝점 이름은 보통 방향마다 다르다). None이면 기본 장치.
    input_device: Option<String>,
    output_device: Option<String>,
    out: Option<PathBuf>,
    warmup_s: f64,
    /// 재지 않고 장치 이름만 보여 준다(`--list`).
    list: bool,
    /// 쓰는 법만 보여 준다(`--help`).
    help: bool,
}

const HELP: &str = "xrun_probe [--driver wasapi-exclusive|wasapi-shared|asio] [--minutes 30] [--preset ultraLow|balanced|stable] [--buffer N] [--frame 2.5|5|10]\n           [--input-device 이름] [--output-device 이름] [--device 이름(입·출력이 같은 이름일 때)] [--warmup-s 5] [--out 파일.json]\nxrun_probe --list [--driver …]   장치 이름을 방향마다 보여 준다(--input-device·--output-device에 그대로 쓴다)\n끝 코드: 0 통과·판정 불가(재기는 했다) · 1 실패 · 2 인자 오류 · 3 장치를 열지 못해 재지 못했다";

/// 끝 코드(MEASURE.md 9절과 같아야 한다).
const EXIT_FAIL: i32 = 1;
const EXIT_BAD_ARGS: i32 = 2;
const EXIT_NOT_OPENED: i32 = 3;

/// 프리셋(클라이언트 `ENGINE_PRESETS`와 같은 값): (이름, 버퍼, 프레임 ms, 코덱, 채널, 지터 최소·최대 ms).
const PRESETS: [(&str, u32, f32, CodecKind, u8, f32, f32); 3] =
    [("ultraLow", 64, 2.5, CodecKind::Pcm16, 1, 0.0, 40.0), ("balanced", 128, 5.0, CodecKind::Opus, 1, 0.0, 80.0), ("stable", 256, 10.0, CodecKind::Opus, 2, 20.0, 150.0)];

fn parse_opts(args: impl IntoIterator<Item = String>) -> Result<Opts, String> {
    let mut o = Opts {
        driver: DriverKind::WasapiExclusive,
        minutes: GOAL_MINUTES,
        preset: "balanced",
        buffer: 0,
        frame_ms: 0.0,
        input_device: None,
        output_device: None,
        out: None,
        warmup_s: 5.0,
        list: false,
        help: false,
    };
    let mut it = args.into_iter();
    while let Some(k) = it.next() {
        let mut val = || it.next().ok_or_else(|| format!("{k}: 값이 없다"));
        let num = |s: String| s.parse::<f64>().ok().filter(|v| v.is_finite()).ok_or_else(|| format!("{k}: 숫자가 아니다 — {s}"));
        match k.as_str() {
            "--driver" => {
                o.driver = match val()?.as_str() {
                    "wasapi-exclusive" => DriverKind::WasapiExclusive,
                    "wasapi-shared" => DriverKind::WasapiShared,
                    "asio" => DriverKind::Asio,
                    other => return Err(format!("--driver: wasapi-exclusive | wasapi-shared | asio 가운데 하나 — {other}")),
                }
            }
            "--minutes" => o.minutes = Some(num(val()?)?).filter(|m| *m > 0.0).ok_or("--minutes: 0보다 커야 한다")?,
            "--warmup-s" => o.warmup_s = Some(num(val()?)?).filter(|s| *s >= 0.0).ok_or("--warmup-s: 0 이상")?,
            "--preset" => {
                let v = val()?;
                o.preset = PRESETS.iter().map(|p| p.0).find(|n| *n == v).ok_or_else(|| format!("--preset: ultraLow | balanced | stable 가운데 하나 — {v}"))?
            }
            "--buffer" => o.buffer = Some(num(val()?)? as u32).filter(|b| *b > 0).ok_or("--buffer: 1 이상")?,
            "--frame" => o.frame_ms = Some(num(val()?)? as f32).filter(|f| [2.5, 5.0, 10.0].contains(f)).ok_or("--frame: 2.5 | 5 | 10")?,
            "--input-device" => o.input_device = Some(val()?),
            "--output-device" => o.output_device = Some(val()?),
            // 입·출력 이름이 같은 장치(ASIO, 이름이 같은 끝점)의 줄임 꼴
            "--device" => {
                let v = val()?;
                o.input_device = Some(v.clone());
                o.output_device = Some(v);
            }
            "--out" => o.out = Some(PathBuf::from(val()?)),
            "--list" => o.list = true,
            "--help" | "-h" => o.help = true,
            other => return Err(format!("모르는 인자: {other}\n{HELP}")),
        }
    }
    Ok(o)
}

impl Opts {
    /// 앱이 엔진에 넘기는 것과 같은 꼴의 설정: 프리셋 값 위에 `--buffer`·`--frame`을 덮는다.
    fn config(&self) -> EngineConfig {
        let p = PRESETS.iter().find(|p| p.0 == self.preset).unwrap_or(&PRESETS[1]);
        let id = |name: &Option<String>| name.as_ref().map(|n| device_id(self.driver, n));
        EngineConfig {
            input_driver: self.driver,
            output_driver: self.driver,
            input_device: id(&self.input_device),
            output_device: id(&self.output_device),
            buffer_size: if self.buffer > 0 { self.buffer } else { p.1 },
            frame_ms: if self.frame_ms > 0.0 { self.frame_ms } else { p.2 },
            codec: p.3,
            channels: p.4,
            input_channels: (0..p.4 as u16).collect(),
            jitter_min_ms: Some(p.5),
            jitter_max_ms: Some(p.6),
            ..Default::default()
        }
    }
}

fn driver_name(d: DriverKind) -> &'static str {
    match d {
        DriverKind::WasapiExclusive => "wasapi-exclusive",
        DriverKind::WasapiShared => "wasapi-shared",
        DriverKind::Asio => "asio",
    }
}

/// `--list`: 고른 드라이버 계열(WASAPI 공유·독점은 같은 끝점이다)의 장치 이름을 방향마다. 앱의 장치 목록과 같은 열거를 쓴다.
fn device_lines(backend: &dyn AudioBackend, driver: DriverKind) -> Result<Vec<String>, String> {
    let asio = driver == DriverKind::Asio;
    let devices = backend.list_devices()?;
    let mut out = Vec::new();
    for (is_input, title, flag) in [(true, "입력", "--input-device"), (false, "출력", "--output-device")] {
        out.push(format!("{title} ({flag} \"이름\"):"));
        // 같은 끝점을 백엔드 둘(WASAPI 직접·cpal)이 각각 알려 준다 — 이름으로 합친다(채널은 큰 쪽, 레이트는 합집합)
        let mut seen: Vec<(String, u16, Vec<u32>)> = Vec::new();
        for d in devices.iter().filter(|d| d.is_input == is_input && (d.driver == DriverKind::Asio) == asio) {
            let i = seen.iter().position(|s| s.0 == d.name).unwrap_or_else(|| {
                seen.push((d.name.clone(), 0, Vec::new()));
                seen.len() - 1
            });
            seen[i].1 = seen[i].1.max(d.channels);
            seen[i].2.extend(&d.sample_rates);
        }
        for (name, channels, mut rates) in seen.clone() {
            rates.sort_unstable();
            rates.dedup();
            out.push(format!("  \"{name}\" — {channels}채널, {}", rates.iter().map(|r| format!("{r}Hz")).collect::<Vec<_>>().join("·")));
        }
        if seen.is_empty() {
            out.push("  (없음)".into());
        }
    }
    Ok(out)
}

/// 소리가 나지 않게 엔진을 연다. 테스트 모드(`start_monitor_only`)는 모니터(내 입력 → 내 출력)를 켠다 — 경로는 그대로 돌게 두고
/// 게인을 **시작 전에** 0으로 둔다(게인은 엔진 밖 `controls`에 남고 시작이 바꾸는 것은 켬/끔뿐이다). 시작 뒤에 내리면 그 사이
/// 내 입력이 게인 1.0으로 스피커에 나간다(#381 M2).
fn open_silent(m: &EngineManager, cfg: EngineConfig) -> Result<(), String> {
    m.set_monitor(true, 0.0);
    m.start_monitor_only(cfg)
}

/// 1분 몫의 집계.
#[derive(Debug, Clone, Default, PartialEq)]
struct Minute {
    xruns: u64,
    callback_p99_us: f32,
    callback_max_us: f32,
    callback_p99_period_pct: f32,
    /// 콜백 수 ÷ 기대(창 ÷ 장치 주기)의 최소(%). 창이 없었으면 None.
    callback_rate_min_pct: Option<f32>,
    worker_wake_max_us: f32,
}

/// 판정에 쓰는 사실.
#[derive(Debug, Clone, Default, PartialEq)]
struct Facts {
    /// 엔진이 보고한 백엔드(`wasapiExclusive` | `wasapiShared3` | `cpalWasapi` | `cpalAsio` | `fake`, 입·출력이 다르면 `입력/출력`).
    backend: String,
    measured_s: f64,
    /// 판정 구간(예열 뒤)의 xrun.
    xruns: u64,
    stream_restarts: u32,
    device_lost: bool,
    stream_failed: bool,
    /// 엔진이 멈춰 측정을 일찍 끝냈다.
    ended_early: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Pass,
    Fail,
    Inconclusive,
}

impl Outcome {
    fn id(self) -> &'static str {
        match self {
            Outcome::Pass => "pass",
            Outcome::Fail => "fail",
            Outcome::Inconclusive => "inconclusive",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Outcome::Pass => "통과",
            Outcome::Fail => "실패",
            Outcome::Inconclusive => "판정 불가",
        }
    }
}

/// GOAL 2-2 판정: (결과, 까닭). 까닭은 판정 줄에 그대로 붙는다.
fn judge(f: &Facts) -> (Outcome, String) {
    // 권장 설정이 아니면 GOAL 2-2의 대상이 아니다 — 숫자는 참고로 남기되 통과·실패를 말하지 않는다.
    if f.backend != RECOMMENDED_BACKEND {
        return (Outcome::Inconclusive, format!("연 장치가 권장 설정(WASAPI 독점)이 아니다 — {} (참고: xrun {})", if f.backend.is_empty() { "열지 못함" } else { &f.backend }, f.xruns));
    }
    let mut bad = Vec::new();
    if f.xruns > 0 {
        bad.push(format!("xrun {}회", f.xruns));
    }
    if f.device_lost {
        bad.push("장치를 잃음".into());
    }
    if f.stream_failed {
        bad.push("스트림이 멈춤".into());
    }
    if f.stream_restarts > 0 {
        bad.push(format!("스트림 재시작 {}회", f.stream_restarts));
    }
    if f.ended_early && bad.is_empty() {
        bad.push("엔진이 측정 도중 멈춤".into());
    }
    if !bad.is_empty() {
        return (Outcome::Fail, bad.join(", "));
    }
    if f.measured_s < GOAL_MINUTES * 60.0 {
        return (Outcome::Inconclusive, format!("측정 {:.1}분 — 30분에 못 미친다(그동안 xrun 0)", f.measured_s / 60.0));
    }
    (Outcome::Pass, format!("{:.1}분 동안 xrun 0", f.measured_s / 60.0))
}

/// 측정 결과.
#[derive(Debug, Clone, Default)]
struct Report {
    facts: Facts,
    sample_rate: u32,
    device_buffer: u32,
    device_period_ms: f32,
    est_latency_ms: f32,
    warmup_xruns: u64,
    input_discontinuities: u64,
    stream_errors: u32,
    minutes: Vec<Minute>,
    /// 마지막 `EngineStats`(JSON).
    last_stats: Value,
}

/// 돌고 있는 엔진을 `minutes`분 지켜본다(`tick`마다 통계를 읽는다). 예열 `warmup_s`초의 xrun은 판정에서 뺀다.
/// `on_minute`는 1분이 찰 때마다(와 끝에) 그때까지의 결과로 불린다.
fn watch(m: &EngineManager, minutes: f64, warmup_s: f64, tick: Duration, mut on_minute: impl FnMut(&Report, bool)) -> Report {
    std::thread::sleep(Duration::from_secs_f64(warmup_s));
    let s0 = m.stats();
    let mut r = Report {
        facts: Facts { backend: s0.backend.clone(), ..Default::default() },
        sample_rate: s0.sample_rate,
        device_buffer: s0.device_buffer,
        device_period_ms: s0.device_period_ms,
        est_latency_ms: s0.est_latency_ms,
        warmup_xruns: s0.xruns,
        ..Default::default()
    };
    let (disc0, err0, restarts0) = (s0.input_discontinuities, s0.stream_errors, s0.stream_restarts);
    let mut prev_xruns = s0.xruns;
    let t0 = Instant::now();
    let total = Duration::from_secs_f64(minutes * 60.0);
    let mut next = t0 + tick;
    let mut cur = Minute::default();
    loop {
        let now = Instant::now();
        if next > now {
            std::thread::sleep(next - now);
        }
        next += tick;
        let s = m.stats();
        let elapsed = t0.elapsed();
        cur.xruns += s.xruns.saturating_sub(prev_xruns);
        prev_xruns = s.xruns;
        let c = &s.cpu;
        if c.callbacks > 0 && c.window_ms > 0.0 {
            cur.callback_p99_us = cur.callback_p99_us.max(c.callback_p99_us);
            cur.callback_max_us = cur.callback_max_us.max(c.callback_max_us);
            cur.callback_p99_period_pct = cur.callback_p99_period_pct.max(c.callback_p99_period_pct);
            if s.device_period_ms > 0.0 {
                let rate = c.callbacks as f32 / (c.window_ms / s.device_period_ms) * 100.0;
                cur.callback_rate_min_pct = Some(cur.callback_rate_min_pct.map_or(rate, |x| x.min(rate)));
            }
        }
        cur.worker_wake_max_us = cur.worker_wake_max_us.max(c.worker_wake_max_us);
        r.facts.measured_s = elapsed.as_secs_f64().min(total.as_secs_f64());
        r.facts.xruns = s.xruns.saturating_sub(r.warmup_xruns);
        r.facts.stream_restarts = s.stream_restarts.saturating_sub(restarts0);
        r.facts.device_lost |= s.device_lost;
        r.facts.stream_failed |= s.stream_failed;
        r.input_discontinuities = s.input_discontinuities.saturating_sub(disc0);
        r.stream_errors = s.stream_errors.saturating_sub(err0);
        // 엔진이 멈췄으면(장치 분실·스트림 정지) 더 볼 것이 없다
        let stopped = !s.running;
        let done = elapsed >= total || stopped;
        r.facts.ended_early = stopped && elapsed < total;
        let minute_full = elapsed.as_secs_f64() >= (r.minutes.len() + 1) as f64 * 60.0;
        if minute_full || done {
            r.minutes.push(std::mem::take(&mut cur));
            r.last_stats = serde_json::to_value(&s).unwrap_or(Value::Null);
            on_minute(&r, done);
        }
        if done {
            return r;
        }
    }
}

fn verdict_line(r: &Report) -> String {
    let (outcome, why) = judge(&r.facts);
    format!(
        "판정(GOAL 2-2 권장 설정 xrun 30분 0회): {} — {why} [{} {}Hz 버퍼 {} · 주기 {:.2}ms]",
        outcome.label(),
        if r.facts.backend.is_empty() { "?" } else { &r.facts.backend },
        r.sample_rate,
        r.device_buffer,
        r.device_period_ms
    )
}

fn to_json(o: &Opts, r: &Report, started_unix: u64, complete: bool) -> Value {
    let (outcome, why) = judge(&r.facts);
    let cfg = o.config();
    json!({
        "tool": "xrun_probe",
        "version": 1,
        "startedAtUnix": started_unix,
        "complete": complete,
        "requested": {
            "driver": driver_name(o.driver), "preset": o.preset, "bufferSize": cfg.buffer_size, "frameMs": cfg.frame_ms,
            "inputDevice": o.input_device, "outputDevice": o.output_device, "minutes": o.minutes, "warmupS": o.warmup_s,
        },
        "opened": {
            "backend": r.facts.backend, "sampleRate": r.sample_rate, "deviceBuffer": r.device_buffer,
            "devicePeriodMs": r.device_period_ms, "estLatencyMs": r.est_latency_ms,
        },
        "measuredS": r.facts.measured_s,
        "xruns": r.facts.xruns,
        "warmupXruns": r.warmup_xruns,
        "inputDiscontinuities": r.input_discontinuities,
        "streamErrors": r.stream_errors,
        "streamRestarts": r.facts.stream_restarts,
        "deviceLost": r.facts.device_lost,
        "streamFailed": r.facts.stream_failed,
        "endedEarly": r.facts.ended_early,
        "perMinute": r.minutes.iter().map(|m| json!({
            "xruns": m.xruns, "callbackP99Us": m.callback_p99_us, "callbackMaxUs": m.callback_max_us,
            "callbackP99PeriodPct": m.callback_p99_period_pct, "callbackRateMinPct": m.callback_rate_min_pct, "workerWakeMaxUs": m.worker_wake_max_us,
        })).collect::<Vec<_>>(),
        "verdict": { "goal": "2-2", "result": outcome.id(), "reason": why, "line": verdict_line(r) },
        "lastStats": r.last_stats,
    })
}

#[cfg(feature = "backend-cpal")]
fn main() {
    use band_engine::testing::engine::device::system::SystemBackend;
    use band_engine::testing::net::NetOptions;
    use std::sync::Arc;

    let o = match parse_opts(std::env::args().skip(1)) {
        Ok(o) => o,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(EXIT_BAD_ARGS);
        }
    };
    if o.help {
        println!("{HELP}");
        return;
    }
    let backend = Arc::new(SystemBackend::new());
    if o.list {
        match device_lines(backend.as_ref(), o.driver) {
            Ok(lines) => lines.iter().for_each(|l| println!("{l}")),
            Err(e) => {
                eprintln!("장치 목록을 읽지 못했다: {e}");
                std::process::exit(EXIT_NOT_OPENED);
            }
        }
        return;
    }
    let started_unix = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let out = o.out.clone().unwrap_or_else(|| PathBuf::from(format!("xrun-probe-{started_unix}.json")));
    let out_abs = std::env::current_dir().map(|d| d.join(&out)).unwrap_or_else(|_| out.clone());
    let cfg = o.config();
    println!("# xrun 프로브: {} · 프리셋 {} (버퍼 {} · {}ms) · {}분 — 소리는 나지 않는다", driver_name(o.driver), o.preset, cfg.buffer_size, cfg.frame_ms, o.minutes);
    let m = EngineManager::new(backend, NetOptions::default());
    if let Err(e) = open_silent(&m, cfg) {
        eprintln!("엔진 시작 실패: {e}");
        eprintln!("장치 이름은 `--list`로 본다(입력·출력 이름이 다르면 --input-device·--output-device를 따로 준다).");
        eprintln!("판정(GOAL 2-2 권장 설정 xrun 30분 0회): 판정 불가 — 장치를 열지 못해 재지 못했다");
        std::process::exit(EXIT_NOT_OPENED);
    }
    let write = |r: &Report, complete: bool| {
        let body = serde_json::to_string_pretty(&to_json(&o, r, started_unix, complete)).unwrap_or_default();
        if let Err(e) = std::fs::write(&out, body) {
            eprintln!("결과 파일을 쓰지 못했다({}): {e}", out_abs.display());
        }
    };
    println!("| 분 | xrun | 콜백 p99 µs | 콜백 최대 µs | p99 ÷ 주기 % | 콜백 수 ÷ 기대 최소 % | 워커 늦게 깸 최대 µs |");
    println!("|---|---|---|---|---|---|---|");
    let r = watch(&m, o.minutes, o.warmup_s, Duration::from_secs(1), |r, done| {
        if let Some(mi) = r.minutes.last() {
            println!(
                "| {} | {} | {:.0} | {:.0} | {:.1} | {} | {:.0} |",
                r.minutes.len(),
                mi.xruns,
                mi.callback_p99_us,
                mi.callback_max_us,
                mi.callback_p99_period_pct,
                mi.callback_rate_min_pct.map_or("—".into(), |p| format!("{p:.1}")),
                mi.worker_wake_max_us
            );
        }
        write(r, done);
    });
    m.stop();
    println!("\n열린 장치: {} {}Hz 버퍼 {} (주기 {:.2}ms, estLatencyMs {:.2})", r.facts.backend, r.sample_rate, r.device_buffer, r.device_period_ms, r.est_latency_ms);
    println!("예열 {}초의 xrun {}(판정 제외) · 입력 끊김 {} · 스트림 오류 {} · 재시작 {}", o.warmup_s, r.warmup_xruns, r.input_discontinuities, r.stream_errors, r.facts.stream_restarts);
    println!("{}", verdict_line(&r));
    println!("결과 파일: {}", out_abs.display());
    if judge(&r.facts).0 == Outcome::Fail {
        std::process::exit(EXIT_FAIL);
    }
}

#[cfg(not(feature = "backend-cpal"))]
fn main() {}

#[cfg(test)]
mod tests {
    use super::*;
    use band_engine::testing::engine::device::fake::FakeBackend;
    use band_engine::testing::net::NetOptions;
    use std::sync::Arc;

    fn args(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }

    fn good() -> Facts {
        Facts { backend: RECOMMENDED_BACKEND.into(), measured_s: 1800.0, ..Default::default() }
    }

    #[test]
    fn defaults_are_the_recommended_setting_for_thirty_minutes() {
        let o = parse_opts(args("")).unwrap();
        assert_eq!((o.driver, o.minutes, o.preset, o.warmup_s), (DriverKind::WasapiExclusive, 30.0, "balanced", 5.0));
        let c = o.config();
        // 균형 프리셋(클라이언트 `ENGINE_PRESETS.balanced`)
        assert_eq!((c.buffer_size, c.frame_ms, c.codec, c.channels), (128, 5.0, CodecKind::Opus, 1));
        assert_eq!((c.input_driver, c.output_driver, c.input_device.clone(), c.jitter_max_ms), (DriverKind::WasapiExclusive, DriverKind::WasapiExclusive, None, Some(80.0)));
        c.validate().unwrap();
    }

    #[test]
    fn parses_options_and_rejects_bad_ones() {
        let o = parse_opts(args("--driver wasapi-shared --minutes 1.5 --preset ultraLow --buffer 96 --frame 5 --device Mic --warmup-s 0 --out x.json")).unwrap();
        assert_eq!((o.driver, o.minutes, o.preset, o.buffer, o.frame_ms, o.warmup_s), (DriverKind::WasapiShared, 1.5, "ultraLow", 96, 5.0, 0.0));
        assert_eq!((o.input_device.as_deref(), o.output_device.as_deref(), o.out.clone()), (Some("Mic"), Some("Mic"), Some(PathBuf::from("x.json"))));
        assert!(!o.list && !o.help);
        let c = o.config();
        assert_eq!((c.buffer_size, c.frame_ms, c.codec), (96, 5.0, CodecKind::Pcm16), "프리셋 위에 --buffer·--frame을 덮는다");
        assert!(c.input_device.is_some() && c.input_device == c.output_device, "--device는 입·출력에 같은 이름");
        // 방향마다 따로(#381 M1): WASAPI 끝점 이름은 보통 방향마다 다르다. 한쪽만 주면 다른 쪽은 기본 장치
        let o = parse_opts(args("--input-device Mic --output-device Spk")).unwrap();
        let c = o.config();
        assert_eq!((c.input_device, c.output_device), (Some(device_id(DriverKind::WasapiExclusive, "Mic")), Some(device_id(DriverKind::WasapiExclusive, "Spk"))));
        let c = parse_opts(args("--output-device Spk")).unwrap().config();
        assert_eq!((c.input_device, c.output_device), (None, Some(device_id(DriverKind::WasapiExclusive, "Spk"))));
        let j = to_json(&o, &Report::default(), 0, false);
        assert_eq!((j["requested"]["inputDevice"].as_str(), j["requested"]["outputDevice"].as_str()), (Some("Mic"), Some("Spk")));
        // --help·--list는 오류가 아니다
        assert!(parse_opts(args("--help")).unwrap().help && parse_opts(args("-h")).unwrap().help);
        assert!(parse_opts(args("--list --driver asio")).unwrap().list);
        for p in ["ultraLow", "balanced", "stable"] {
            parse_opts(args(&format!("--preset {p}"))).unwrap().config().validate().unwrap_or_else(|e| panic!("{p}: {e}"));
        }
        for bad in ["--driver wasapi", "--minutes 0", "--minutes x", "--minutes", "--preset fast", "--buffer 0", "--frame 3", "--warmup-s -1", "--frobnicate", "--input-device", "--device"] {
            assert!(parse_opts(args(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn verdict_follows_goal_2_2() {
        // 권장 설정 · 30분 · xrun 0 → 통과
        assert_eq!(judge(&good()).0, Outcome::Pass);
        // 30분에 못 미치면 판정 불가(xrun이 없어도 통과라 하지 않는다)
        let (o, why) = judge(&Facts { measured_s: 1799.0, ..good() });
        assert_eq!(o, Outcome::Inconclusive);
        assert!(why.contains("30분"), "{why}");
        // xrun 하나면 실패 — 짧은 실행이어도
        for f in [Facts { xruns: 1, ..good() }, Facts { xruns: 1, measured_s: 60.0, ..good() }] {
            let (o, why) = judge(&f);
            assert_eq!(o, Outcome::Fail);
            assert!(why.contains("xrun 1회"), "{why}");
        }
        // 장치 분실·스트림 정지·재시작·도중 멈춤도 실패
        for f in [
            Facts { device_lost: true, ..good() },
            Facts { stream_failed: true, ..good() },
            Facts { stream_restarts: 2, ..good() },
            Facts { ended_early: true, measured_s: 100.0, ..good() },
        ] {
            assert_eq!(judge(&f).0, Outcome::Fail, "{f:?}");
        }
        // 권장 설정이 아닌 장치(공유·폴백·ASIO·가짜·입출력이 다름)는 xrun이 0이든 아니든 통과·실패를 말하지 않는다
        for backend in ["wasapiShared3", "cpalWasapi", "cpalAsio", "fake", "wasapiExclusive/cpalWasapi", ""] {
            for xruns in [0, 7] {
                let (o, why) = judge(&Facts { backend: backend.into(), xruns, ..good() });
                assert_eq!(o, Outcome::Inconclusive, "{backend} xrun {xruns}");
                assert!(why.contains("권장 설정"), "{why}");
            }
        }
    }

    fn manager(backend: FakeBackend) -> EngineManager {
        let m = EngineManager::new(Arc::new(backend), NetOptions::default());
        open_silent(&m, parse_opts(args("")).unwrap().config()).unwrap();
        m
    }

    /// 입력에 큰 소리가 들어와도 스트림이 열린 첫 콜백부터 출력은 0이다(#381 M2).
    /// 이 시험이 잡는 것: 게인을 내리지 않거나 한참 뒤에 내리는 것(해 봄: 내리지 않으면 최대 0.5로 실패). 잡지 못하는 것: "시작 직후
    /// 바로 내리는" 옛 순서 — 가짜 장치에서는 모니터 소리가 출력에 닿기 전에 내려져 보이지 않는다. 그 순서는 `open_silent` 한 곳이 정한다.
    #[test]
    fn output_is_silent_from_the_first_callback() {
        let b = FakeBackend::new(48_000, Arc::new(|_, _, buf: &mut [f32]| buf.fill(0.5)));
        let sink = b.sink.clone();
        let m = manager(b);
        std::thread::sleep(Duration::from_millis(400));
        m.stop();
        let out = sink.lock();
        assert!(out.len() > 4_800, "출력이 기록되지 않았다: {}", out.len());
        let peak = out.iter().fold(0.0_f32, |p, v| p.max(v.abs()));
        assert_eq!(peak, 0.0, "출력에 소리가 샜다(최대 {peak})");
    }

    /// `--list`: 방향마다 이름을 보여 준다(그 이름을 --input-device·--output-device에 쓴다).
    #[test]
    fn lists_device_names_per_direction() {
        let lines = device_lines(&FakeBackend::silence(48_000), DriverKind::WasapiExclusive).unwrap();
        assert_eq!(lines.len(), 4, "{lines:?}");
        assert!(lines[0].starts_with("입력 (--input-device") && lines[2].starts_with("출력 (--output-device"), "{lines:?}");
        assert!(lines[1].contains("\"Fake\"") && lines[1].contains("48000Hz") && lines[3].contains("\"Fake\""), "{lines:?}");
        // 가짜 장치는 WASAPI 계열이다 — ASIO를 고르면 없다
        let asio = device_lines(&FakeBackend::silence(48_000), DriverKind::Asio).unwrap();
        assert_eq!((asio[1].as_str(), asio[3].as_str()), ("  (없음)", "  (없음)"));
    }

    /// 가짜 장치로 끝까지: 엔진을 열어 지켜보고, 집계·판정·JSON이 나온다. 가짜 장치는 권장 설정이 아니므로 "판정 불가"다.
    #[test]
    fn watches_a_fake_device_and_reports() {
        let m = manager(FakeBackend::silence(48_000));
        let mut calls = Vec::new();
        let r = watch(&m, 1.5 / 60.0, 0.3, Duration::from_millis(100), |r, done| calls.push((r.minutes.len(), done)));
        m.stop();
        assert_eq!(calls, [(1, true)], "1분이 안 되는 실행은 끝에서 한 번");
        assert_eq!((r.facts.backend.as_str(), r.sample_rate, r.device_buffer), ("fake", 48_000, 128));
        assert!((r.facts.measured_s - 1.5).abs() < 0.01 && !r.facts.ended_early, "{:?}", r.facts);
        assert!((r.device_period_ms - 128.0 / 48.0).abs() < 0.05 && r.est_latency_ms > 0.0);
        assert_eq!(judge(&r.facts).0, Outcome::Inconclusive);
        let j = to_json(&parse_opts(args("--minutes 0.025")).unwrap(), &r, 1_700_000_000, true);
        assert_eq!((j["tool"].as_str(), j["complete"].as_bool(), j["verdict"]["goal"].as_str(), j["verdict"]["result"].as_str()), (Some("xrun_probe"), Some(true), Some("2-2"), Some("inconclusive")));
        assert_eq!((j["requested"]["driver"].as_str(), j["opened"]["backend"].as_str()), (Some("wasapi-exclusive"), Some("fake")));
        assert_eq!(j["perMinute"].as_array().map(|a| a.len()), Some(1));
        assert!(j["lastStats"]["xruns"].is_u64() && j["verdict"]["line"].as_str().is_some_and(|l| l.starts_with("판정(GOAL 2-2")), "{j}");
    }

    /// 출력 콜백이 0.2초마다 60 ms씩 멎는 가짜 장치: xrun이 세어지고, 그 값이 권장 설정이었다면 "실패"다.
    #[test]
    fn stalling_device_is_counted_and_would_fail() {
        let mut b = FakeBackend::silence(48_000);
        b.out_stall = Some((Duration::from_millis(200), Duration::from_millis(60)));
        let m = manager(b);
        let r = watch(&m, 2.0 / 60.0, 0.3, Duration::from_millis(100), |_, _| {});
        m.stop();
        assert!(r.facts.xruns > 0, "멎는 장치에서 xrun이 세어지지 않았다: {:?}", r.facts);
        assert_eq!(r.minutes.iter().map(|m| m.xruns).sum::<u64>(), r.facts.xruns, "분 단위 합 = 전체");
        let (o, why) = judge(&Facts { backend: RECOMMENDED_BACKEND.into(), measured_s: 1800.0, ..r.facts.clone() });
        assert_eq!(o, Outcome::Fail, "{why}");
    }
}
