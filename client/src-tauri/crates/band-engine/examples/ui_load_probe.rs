//! 화면 부하 프로브(HUMAN-CHECKS A22의 자동 대역, GOAL-COVERAGE "화면이 연주를 방해하는가"): 가짜 장치 엔진 N개를 127.0.0.1
//! 풀메시로 이어 `--seconds`(기본 120초) 동안 연주시키고, **같은 PC에서 다른 프로세스(브라우저·앱 화면)가 일할 때 엔진이 밀리는지**를
//! 볼 수 있는 값을 JSON 한 덩이로 낸다. 판정은 없다 — 조건(화면 없음 / 화면 그림 / 무거운 화면)을 번갈아 돌려 서로 견주는 것은
//! `scripts/ui-audio-proof.mjs`가 한다(MEASURE.md 10절).
//!
//! ```text
//! cd client/src-tauri
//! cargo run --release -p band-engine --example ui_load_probe -- --seconds 120 --out probe.json
//! cargo run --release -p band-engine --example ui_load_probe -- --engines 2 --preset ultraLow --seconds 30
//! ```
//!
//! 무엇을 재는가(엔진 코드는 건드리지 않는다 — 콜백 시각은 가짜 장치의 입력 생성기 안에서, 나머지는 `EngineStats`를 1초마다 읽는다):
//! - **콜백 늦음**(`callback.latenessUs`): 가짜 장치 입력 스레드(실제 장치 콜백과 같은 MMCSS "Pro Audio" 승격)가 제 격자 시각보다
//!   얼마나 늦게 불렸나 — 다른 프로세스에 CPU를 뺏기면 여기부터 늘어난다. 그리고 콜백 간격이 주기에서 벗어난 양(`intervalDevUs`),
//!   1ms·한 주기 넘게 늦은 횟수. 가짜 장치의 무작위 기상 지연은 끈다(`wake_jitter_us = 0` — OS가 만든 늦음만 남게).
//! - xrun(출력 언더런 + 입력 오버런), 콜백 실행시간 p99·최대, 워커가 늦게 깬 양 p99·최대
//! - 은닉률(전체·5초 창 최대), 지터 버퍼 지연 p50·p99, 이탈 초
//! - 엔진 CPU: 워커 스레드(코어 1개 = 100), 프로세스 전체 ÷ 엔진 수
//! - 레벨 묶음(엔진 0의 방송 탭 — 앱과 같은 `subscribe_mix_with_levels`): 묶음 사이 간격 p50·p99·최대(기대 100ms), seq 건너뜀,
//!   받은 믹스 청크 수 대 기대 수(탭 링이 넘쳐 믹스를 잃었는지 — 엔진에는 버린 수를 세는 값이 없다). 탭 스레드의 높이는
//!   `--tap-priority raised|above|normal`(제품 10 | 9 | 올리기 전)로 바꾼다
//! - 사건 시각(`events`): xrun이 는 1초 표본, 1 ms 넘게 늦은 콜백 하나하나, 그 콜백이 직전 탭 청크에서 몇 ms 뒤였나 — 탭 스레드가
//!   소리를 늦추는지 가르는 용도
//! - 스레드 우선순위 상태(`threadPriority`): 엔진별 워커·수신 스레드가 MMCSS에 등록됐는지(`EngineStats.threadPriority`), 가짜 장치
//!   콜백 스레드의 OS 우선순위 값(`GetThreadPriority` — 보통 0, `HIGHEST` 2, `TIME_CRITICAL` 15, MMCSS에 등록된 스레드는 그 위의 값: 225H에서 17), 측정 끝에 같은 승격 경로를 탄
//!   확인 스레드가 MMCSS에 등록됐는지. 승격이 실패해 낮은 우선순위로 잰 값인지 가리는 용도다.
//!
//! - 멈춤 감지(`stall`, 늘 켜져 있다): 가짜 장치 스레드가 `--stall-ms`(기본 100 ms) 넘게 늦게 깼거나 콜백 한 번이 그만큼 걸렸거나,
//!   엔진과 무관한 감시 스레드(타이머 잠 / 조건변수 대기 / `--stall-spin`이면 헛돌기)가 그만큼 멈췄으면 사건으로 묶어 누가·언제·얼마나
//!   멈췄는지와 그 사이 OS 값(프로세스 CPU, 코어별 유휴, 페이지 폴트, 벽시계·절전 제외 시계)을 적고 stderr에 한 줄로 알린다
//!   (`band_engine::testing::sys::stall`). 갈래(`cause`)는 모양이고, 누구 쪽인지는 `side`다: `engine`(콜백이 오래 걸렸다·워커만
//!   늦었다), `idleSystem`(자는 스레드들이 같이 늦게 깬 사이 모든 코어와 이 프로세스가 놀았다 — 엔진 스레드가 CPU를 붙잡은 것이
//!   아니다), `unknown`(가를 값이 없다 — 엔진 탓이 아니라고 읽지 않는다), `watchOnly`.
//!
//! 한계: 가짜 장치는 **타이머 잠(`thread::sleep`)으로 깬다** — 보는 것은 스케줄링·타이머 지연뿐이다. 실제 WASAPI·ASIO 콜백은
//! 드라이버가 올리는 이벤트로 깨고, 화면이 소리를 끊는 흔한 길인 그래픽 드라이버의 DPC/ISR 지연과 (공유 모드의) `audiodg`는 여기서
//! 보이지 않는다(`xrun_probe`(실제 장치)와 [사람] A22의 몫). 잠자기의 바닥 때문에 늦음 p50이 어느 조건에서나 0.3ms 언저리라 그보다
//! 작은 효과도 보이지 않는다. 엔진 N개가 한 프로세스에 있어 스레드끼리 스스로 다툰다(제품은 엔진 1개) — `--engines 2`가 제품에 가깝다.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use band_dsp::config::{CodecKind, EngineConfig};
use band_dsp::mixer::MixControls;
use band_dsp::types::PeerStateKind;
use band_engine::testing::engine::device::fake::FakeBackend;
use band_engine::testing::engine::levels::MixLevels;
use band_engine::testing::engine::report::EngineStats;
use band_engine::testing::engine::Engine;
use band_engine::testing::net::peer::{Candidate, CandidateKind, LocalDescriptor};
use band_engine::testing::net::NetOptions;
use band_engine::testing::sys::cpu::{cycle_pct, process_cycles, tsc_now};
use band_engine::testing::sys::prio::{promote_current_thread, set_tap_promotion, TapPromotion};
use band_engine::testing::sys::stall::{describe, incidents, DeviceStallLog, Incident, OsGap, Stall, StallKind, StallWatch, WatchReport, DEFAULT_THRESHOLD};
use serde_json::{json, Value};

const HELP: &str = "ui_load_probe [--engines 6] [--seconds 120] [--warmup-s 8] [--preset balanced|ultraLow] [--label 이름] [--out 파일.json] [--witness] [--tap-priority raised|above|normal] [--rate 48000] [--stall-ms 100] [--stall-spin]\n가짜 장치 엔진 풀메시를 돌려 콜백 늦음·xrun·은닉률·버퍼 지연·엔진 CPU·레벨 묶음 간격을 JSON으로 낸다(판정 없음)";
/// 장치 샘플레이트 기본값(`--rate`로 바꾼다 — 48 kHz가 아니면 믹스 탭이 sinc 리샘플을 한다).
const RATE: u32 = 48_000;
/// 히스토그램 칸 너비(µs)와 칸 수: 20µs × 5000 = 100ms까지(넘으면 마지막 칸 — 최대는 따로 든다).
const BIN_US: u64 = 20;
const BINS: usize = 5000;

#[derive(Debug, Clone, PartialEq)]
struct Opts {
    engines: usize,
    seconds: f64,
    warmup_s: f64,
    preset: &'static str,
    label: String,
    out: Option<PathBuf>,
    /// 진단용 증인 스레드를 같이 돌린다(같은 타이머 잠을 우선순위만 바꿔 — 늦음이 어디서 오는지 가른다).
    witness: bool,
    /// 믹스 탭 스레드(`band-mix-tap`)의 높이: 제품(`Auto` — 평소 10) | 늘 9(`AboveNormal` — MMCSS 등록이 실패한 PC의 높이) |
    /// 올리지 않음(`Off` — 올리기 전과 견주는 용도). `sys::prio::tune_tap_thread`.
    tap: TapPromotion,
    /// 가짜 장치의 샘플레이트(Hz).
    rate: u32,
    /// 이만큼(ms) 넘게 멈춘 스레드를 멈춤 사건으로 적는다.
    stall_ms: f64,
    /// 가장 낮은 우선순위로 헛도는 감시 스레드도 돌린다(프로세스 멈춤과 타이머 늦음을 가른다 — 코어 하나를 깨워 둔다).
    stall_spin: bool,
    help: bool,
}

/// 프리셋(클라이언트 `ENGINE_PRESETS`·`tests/soak.rs`와 같은 값): (이름, 버퍼, 프레임 ms, 코덱, 지터 최대 ms, 프로필).
const PRESETS: [(&str, u32, f32, CodecKind, f32, f32); 2] = [("balanced", 128, 5.0, CodecKind::Opus, 80.0, 0.5), ("ultraLow", 64, 2.5, CodecKind::Pcm16, 40.0, 0.0)];

fn parse_opts(args: impl IntoIterator<Item = String>) -> Result<Opts, String> {
    let mut o = Opts { engines: 6, seconds: 120.0, warmup_s: 8.0, preset: "balanced", label: String::new(), out: None, witness: false, tap: TapPromotion::Auto, rate: RATE, stall_ms: DEFAULT_THRESHOLD.as_secs_f64() * 1000.0, stall_spin: false, help: false };
    let mut it = args.into_iter();
    while let Some(k) = it.next() {
        let mut val = || it.next().ok_or_else(|| format!("{k}: 값이 없다"));
        let num = |s: String| s.parse::<f64>().ok().filter(|v| v.is_finite()).ok_or_else(|| format!("{k}: 숫자가 아니다 — {s}"));
        match k.as_str() {
            "--engines" => o.engines = Some(num(val()?)? as usize).filter(|n| (2..=6).contains(n)).ok_or("--engines: 2..6")?,
            "--seconds" => o.seconds = Some(num(val()?)?).filter(|s| *s > 0.0).ok_or("--seconds: 0보다 커야 한다")?,
            "--warmup-s" => o.warmup_s = Some(num(val()?)?).filter(|s| *s >= 0.0).ok_or("--warmup-s: 0 이상")?,
            "--preset" => {
                let v = val()?;
                o.preset = PRESETS.iter().map(|p| p.0).find(|n| *n == v).ok_or_else(|| format!("--preset: balanced | ultraLow — {v}"))?
            }
            "--label" => o.label = val()?,
            "--out" => o.out = Some(PathBuf::from(val()?)),
            "--witness" => o.witness = true,
            "--tap-priority" => {
                o.tap = match val()?.as_str() {
                    "normal" => TapPromotion::Off,
                    "above" => TapPromotion::AboveNormal,
                    "raised" => TapPromotion::Auto,
                    v => return Err(format!("--tap-priority: raised | above | normal — {v}")),
                }
            }
            "--rate" => {
                o.rate = match val()?.parse() {
                    Ok(r @ (44_100 | 48_000 | 96_000)) => r,
                    _ => return Err("--rate: 44100 | 48000 | 96000".into()),
                }
            }
            "--stall-ms" => o.stall_ms = Some(num(val()?)?).filter(|s| *s >= 1.0).ok_or("--stall-ms: 1 이상")?,
            "--stall-spin" => o.stall_spin = true,
            "--help" | "-h" => o.help = true,
            other => return Err(format!("모르는 인자: {other}\n{HELP}")),
        }
    }
    Ok(o)
}

impl Opts {
    fn config(&self) -> EngineConfig {
        let p = PRESETS.iter().find(|p| p.0 == self.preset).unwrap_or(&PRESETS[0]);
        EngineConfig {
            buffer_size: p.1,
            frame_ms: p.2,
            codec: p.3,
            channels: 1,
            input_channels: vec![0],
            jitter_min_ms: Some(0.0),
            jitter_max_ms: Some(p.4),
            jitter_profile: Some(p.5),
            ..Default::default()
        }
    }
}

/// 콜백 스레드가 쓰는 히스토그램: 미리 잡은 원자 칸만 건드린다(할당·락 없음).
struct Hist {
    bins: Vec<AtomicU32>,
    max_us: AtomicU64,
}

/// 히스토그램을 읽은 값(µs). 분위수는 칸의 위쪽 끝(올림)이다.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Quant {
    count: u64,
    p50: u64,
    p99: u64,
    p999: u64,
    max: u64,
}

impl Hist {
    fn new() -> Self {
        Self { bins: (0..BINS).map(|_| AtomicU32::new(0)).collect(), max_us: AtomicU64::new(0) }
    }

    fn record(&self, us: u64) {
        let i = ((us / BIN_US) as usize).min(BINS - 1);
        self.bins[i].fetch_add(1, Ordering::Relaxed);
        self.max_us.fetch_max(us, Ordering::Relaxed);
    }

    fn counts(&self) -> Vec<u64> {
        self.bins.iter().map(|b| b.load(Ordering::Relaxed) as u64).collect()
    }
}

/// 칸 수 합(여러 엔진의 히스토그램을 더한 것)에서 분위수.
fn quantiles(counts: &[u64], max: u64) -> Quant {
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
                // 마지막 칸은 "그 이상"이라 최대로 답한다
                return if i == counts.len() - 1 { max } else { ((i as u64 + 1) * BIN_US).min(max.max(BIN_US)) };
            }
        }
        max
    };
    Quant { count, p50: at(0.5), p99: at(0.99), p999: at(0.999), max }
}

/// `us` 이상인 표본 수(칸 경계로 내림 — `us`는 `BIN_US`의 배수로 준다).
fn count_at_least(counts: &[u64], us: u64) -> u64 {
    counts.iter().skip((us / BIN_US) as usize).sum()
}

/// 늦은 콜백 하나하나의 기록(콜백 스레드가 쓴다): 미리 잡은 원자 칸에 번호를 받아 적는다(할당·락·시스템 호출 없음). 다 차면 버린다.
/// 한 칸 = 시각(t0부터 µs, 40비트) | 늦은 양(µs, 20비트 — 넘으면 최대값) | 엔진 번호(4비트).
struct LateLog {
    slots: Vec<AtomicU64>,
    next: AtomicUsize,
}

/// 이만큼 넘게 늦은 콜백을 하나씩 적는다(µs) — `callback.lateOver1ms`와 같은 문턱.
const LATE_EVENT_US: u64 = 1000;
const LATE_EVENTS: usize = 32_768;

impl LateLog {
    fn new() -> Self {
        Self { slots: (0..LATE_EVENTS).map(|_| AtomicU64::new(0)).collect(), next: AtomicUsize::new(0) }
    }

    fn record(&self, at_us: u64, late_us: u64, engine: usize) {
        let i = self.next.fetch_add(1, Ordering::Relaxed);
        if let Some(slot) = self.slots.get(i) {
            slot.store((at_us & ((1 << 40) - 1)) << 24 | late_us.min((1 << 20) - 1) << 4 | (engine as u64 & 15), Ordering::Relaxed);
        }
    }

    /// (시각 µs, 늦은 양 µs, 엔진) — 시각 순.
    fn events(&self) -> Vec<(u64, u64, usize)> {
        let n = self.next.load(Ordering::Relaxed).min(self.slots.len());
        let mut v: Vec<_> = self.slots[..n].iter().map(|s| s.load(Ordering::Relaxed)).map(|x| (x >> 24, x >> 4 & ((1 << 20) - 1), (x & 15) as usize)).collect();
        v.sort_unstable();
        v
    }

    fn dropped(&self) -> usize {
        self.next.load(Ordering::Relaxed).saturating_sub(self.slots.len())
    }
}

/// 사건 `at`(µs, 오름차순이 아니어도 된다)마다 "그 직전 표식(`marks`, 오름차순)에서 몇 µs 뒤였나". 앞선 표식이 없으면 None.
fn since_last_mark(marks: &[u64], at: u64) -> Option<u64> {
    let i = marks.partition_point(|m| *m <= at);
    i.checked_sub(1).map(|i| at - marks[i])
}

/// 가짜 장치 입력 콜백의 시각 기록(엔진마다 하나). `armed`가 서야 센다(예열 제외).
struct CallbackClock {
    t0: Instant,
    /// 장치 시계 오차를 넣은 프레임당 초.
    frame_s: f64,
    armed: Arc<AtomicBool>,
    /// 직전 콜백 시각(t0부터 ns, 0 = 없음).
    last_ns: AtomicU64,
    late: Hist,
    dev: Hist,
    /// 1 ms 넘게 늦은 콜백의 시각(모든 엔진이 같이 쓴다)과 이 시계의 엔진 번호.
    events: Arc<LateLog>,
    engine: usize,
    /// 이 콜백 스레드의 OS 우선순위(`GetThreadPriority`), 예열 중 첫 콜백에서 한 번 읽는다. `PRIO_UNKNOWN`이면 아직·읽지 못함.
    os_priority: AtomicI32,
    /// `--witness`: 측정 구간의 콜백마다 읽은 OS 우선순위 값의 분포(MMCSS가 우선순위를 내린 순간이 있는지).
    prio: Option<PrioCounts>,
}

/// OS 우선순위 값(−15..31)별 횟수. 원자 칸만 쓴다.
struct PrioCounts([AtomicU32; 48]);

impl PrioCounts {
    fn new() -> Self {
        Self(std::array::from_fn(|_| AtomicU32::new(0)))
    }

    fn sample(&self) {
        if let Some(p) = current_thread_priority() {
            self.0[(p + 16).clamp(0, 47) as usize].fetch_add(1, Ordering::Relaxed);
        }
    }

    /// {"우선순위 값": 횟수} — 0인 칸은 뺀다.
    fn json(&self) -> Value {
        Value::Object(self.0.iter().enumerate().map(|(i, c)| (i as i32 - 16, c.load(Ordering::Relaxed))).filter(|(_, c)| *c > 0).map(|(p, c)| (p.to_string(), json!(c))).collect())
    }
}

/// 증인 스레드의 종류: 가짜 장치와 같은 격자·같은 타이머 잠을 우선순위만 바꿔 돈다(엔진 일은 하지 않는다).
#[derive(Debug, Clone, Copy, PartialEq)]
enum WitnessKind {
    /// 가짜 장치·실제 스트림 스레드와 같은 승격(`promote_current_thread` — MMCSS "Pro Audio").
    Mmcss,
    /// MMCSS 없이 `THREAD_PRIORITY_TIME_CRITICAL`.
    TimeCritical,
    /// 보통 우선순위(승격 없음).
    Normal,
    /// MMCSS + 격자 0.5ms 앞에서 깨어 바쁘게 기다린다: 타이머가 늦게 깨우는 몫을 빼고 "돌던 스레드가 밀려나는가"만 본다.
    MmcssSpin,
}

const WITNESS_KINDS: [(WitnessKind, &str); 4] = [(WitnessKind::Mmcss, "mmcss"), (WitnessKind::TimeCritical, "timeCritical"), (WitnessKind::Normal, "normal"), (WitnessKind::MmcssSpin, "mmcssSpin")];
const SPIN_LEAD: Duration = Duration::from_micros(500);

struct Witness {
    late: Hist,
    prio: PrioCounts,
}

/// 증인 하나를 돌린다: `period`마다 `t0 + offset + k·period`에 깨어 늦은 양을 적는다(`armed`인 동안만).
fn spawn_witness(kind: WitnessKind, t0: Instant, period: Duration, offset: Duration, armed: Arc<AtomicBool>, stop: Arc<AtomicBool>) -> (Arc<Witness>, std::thread::JoinHandle<()>) {
    let w = Arc::new(Witness { late: Hist::new(), prio: PrioCounts::new() });
    let out = w.clone();
    let h = std::thread::Builder::new()
        .name(format!("witness-{kind:?}"))
        .spawn(move || {
            let _guard = matches!(kind, WitnessKind::Mmcss | WitnessKind::MmcssSpin).then(promote_current_thread);
            #[cfg(windows)]
            if kind == WitnessKind::TimeCritical {
                use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL};
                // SAFETY: 현재 스레드의 우선순위만 바꾼다.
                unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL) };
            }
            let mut k = (t0.elapsed().as_secs_f64() / period.as_secs_f64()) as u32 + 2;
            while !stop.load(Ordering::Relaxed) {
                let due = t0 + offset + period * k;
                k += 1;
                let lead = if kind == WitnessKind::MmcssSpin { SPIN_LEAD } else { Duration::ZERO };
                let now = Instant::now();
                if due > now + lead {
                    std::thread::sleep(due - now - lead);
                }
                while Instant::now() < due && kind == WitnessKind::MmcssSpin {
                    std::hint::spin_loop();
                }
                let now = Instant::now();
                if armed.load(Ordering::Relaxed) {
                    w.late.record(now.saturating_duration_since(due).as_micros() as u64);
                    w.prio.sample();
                }
            }
        })
        .expect("증인 스레드");
    (out, h)
}

/// `os_priority`의 "모름" 값(실제 값은 −15..15).
const PRIO_UNKNOWN: i32 = i32::MIN;

/// 지금 스레드의 OS 우선순위(Windows `GetThreadPriority`). 다른 OS는 None.
fn current_thread_priority() -> Option<i32> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, GetThreadPriority};
        // SAFETY: 현재 스레드의 가짜 핸들로 값을 읽기만 한다.
        let p = unsafe { GetThreadPriority(GetCurrentThread()) };
        (p != 0x7fff_ffff).then_some(p)
    }
    #[cfg(not(windows))]
    None
}

impl CallbackClock {
    #[cfg(test)]
    fn new(t0: Instant, frame_s: f64, armed: Arc<AtomicBool>) -> Self {
        Self::with_events(t0, frame_s, armed, Arc::new(LateLog::new()), 0)
    }

    fn with_events(t0: Instant, frame_s: f64, armed: Arc<AtomicBool>, events: Arc<LateLog>, engine: usize) -> Self {
        Self { t0, frame_s, armed, last_ns: AtomicU64::new(0), late: Hist::new(), dev: Hist::new(), events, engine, os_priority: AtomicI32::new(PRIO_UNKNOWN), prio: None }
    }

    /// 측정 구간의 콜백마다 우선순위도 읽는다(진단용 — 콜백마다 시스템 호출이 하나 든다).
    fn with_priority_sampling(mut self) -> Self {
        self.prio = Some(PrioCounts::new());
        self
    }

    /// 입력 콜백 안에서 부른다: 블록 `[start, start + frames)`의 콜백은 격자 `t0 + (start + frames) × frame_s`에 불려야 한다
    /// (`engine::device::fake` 입력 루프).
    fn tick(&self, start: u64, frames: usize) {
        let now_ns = self.t0.elapsed().as_nanos() as u64;
        let prev = self.last_ns.swap(now_ns.max(1), Ordering::Relaxed);
        if !self.armed.load(Ordering::Relaxed) {
            // 예열 중 한 번: 이 스레드가 어떤 우선순위로 도는지(측정 구간에서는 시스템 호출을 하지 않는다)
            if self.os_priority.load(Ordering::Relaxed) == PRIO_UNKNOWN {
                self.os_priority.store(current_thread_priority().unwrap_or(PRIO_UNKNOWN + 1), Ordering::Relaxed);
            }
            return;
        }
        let grid_ns = ((start + frames as u64) as f64 * self.frame_s * 1e9) as u64;
        let late_us = now_ns.saturating_sub(grid_ns) / 1000;
        self.late.record(late_us);
        if late_us >= LATE_EVENT_US {
            self.events.record(now_ns / 1000, late_us, self.engine);
        }
        if let Some(p) = &self.prio {
            p.sample();
        }
        if prev > 0 {
            let period_ns = (frames as f64 * self.frame_s * 1e9) as u64;
            self.dev.record(now_ns.saturating_sub(prev).abs_diff(period_ns) / 1000);
        }
    }
}

fn test_net() -> NetOptions {
    NetOptions { port: 0, stun_servers: vec![], gather_lan: false, extra_candidates: vec![], allow_loopback_candidates: true, cancel: None }
}

/// 엔진 i의 가짜 장치: 엔진마다 다른 사인 입력·장치 시계(−50..+50ppm, soak와 같다). 무작위 기상 지연은 없다.
fn backend(i: usize, n: usize, rate: u32, clock: Arc<CallbackClock>, stall_log: Option<Arc<DeviceStallLog>>) -> FakeBackend {
    let hz = 220.0 * (i + 1) as f64;
    let mut b = FakeBackend::new(
        rate,
        Arc::new(move |start: u64, ch: usize, buf: &mut [f32]| {
            clock.tick(start, buf.len() / ch.max(1));
            for (k, frame) in buf.chunks_exact_mut(ch).enumerate() {
                let t = (start + k as u64) as f64 / rate as f64;
                frame.fill((t * hz * 2.0 * std::f64::consts::PI).sin() as f32 * 0.3);
            }
        }),
    );
    b.record_output = false;
    let ppm = drift_ppm(i, n);
    b.in_drift_ppm = ppm;
    b.out_drift_ppm = ppm;
    b.wake_jitter_us = 0;
    b.seed = 0x7a10 + i as u64;
    b.stall_log = stall_log;
    b
}

fn drift_ppm(i: usize, n: usize) -> f64 {
    (i as f64 - (n as f64 - 1.0) / 2.0) * 20.0
}

fn addr(e: &Engine) -> SocketAddr {
    format!("127.0.0.1:{}", e.local_port().unwrap()).parse().unwrap()
}

fn with_candidate(d: &LocalDescriptor, a: SocketAddr) -> LocalDescriptor {
    LocalDescriptor { candidates: vec![Candidate { kind: CandidateKind::Lan, addr: a.to_string() }], ..d.clone() }
}

/// 정렬된 표본의 분위수(최근접 순위). 비었으면 None.
fn q(sorted: &[f32], p: f64) -> Option<f32> {
    if sorted.is_empty() {
        return None;
    }
    let rank = ((p * sorted.len() as f64).ceil() as usize).clamp(1, sorted.len());
    Some(sorted[rank - 1])
}

fn sorted(mut v: Vec<f32>) -> Vec<f32> {
    v.retain(|x| x.is_finite());
    v.sort_by(|a, b| a.total_cmp(b));
    v
}

/// 레벨 묶음 받은 기록(탭 스레드가 쓴다 — RT 아님).
#[derive(Default)]
struct LevelLog {
    last_at: Option<Instant>,
    last_seq: Option<u32>,
    gaps_ms: Vec<f32>,
    /// `gaps_ms`와 같은 순서로, 그 간격이 끝난 때(그 묶음이 온 때)
    gap_ends: Vec<Instant>,
    /// 가장 긴 간격과 그것이 끝난 때(그 묶음이 온 때) — 실행의 어느 때 밀렸는지 본다
    longest: Option<(f32, Instant)>,
    seq_breaks: u64,
    bundles: u64,
}

impl LevelLog {
    fn add(&mut self, l: &MixLevels, now: Instant, armed: bool) {
        let prev_at = self.last_at.replace(now);
        let prev_seq = self.last_seq.replace(l.seq);
        if !armed {
            return;
        }
        self.bundles += 1;
        if let Some(at) = prev_at {
            let gap = now.duration_since(at).as_secs_f32() * 1000.0;
            self.gaps_ms.push(gap);
            self.gap_ends.push(now);
            if self.longest.is_none_or(|(g, _)| gap > g) {
                self.longest = Some((gap, now));
            }
        }
        if prev_seq.is_some_and(|p| l.seq != p.wrapping_add(1)) {
            self.seq_breaks += 1;
        }
    }
}

/// 1초 표본에서 모은 값.
#[derive(Default)]
struct Ticks {
    buffer_ms: Vec<f32>,
    target_ms: Vec<f32>,
    conceal_win_max: f32,
    off_secs: u32,
    worker_pct: Vec<f32>,
    callback_load_pct: Vec<f32>,
    cb_p99_us: Vec<f32>,
    cb_max_us: f32,
    wake_p99_us: Vec<f32>,
    wake_max_us: f32,
    ticks: u32,
    late_ticks: u32,
}

impl Ticks {
    fn add(&mut self, stats: &[EngineStats]) {
        self.ticks += 1;
        for s in stats {
            for p in &s.peers {
                if p.state != PeerStateKind::Connected {
                    self.off_secs += 1;
                }
                self.buffer_ms.push(p.buffer_ms);
                self.target_ms.push(p.target_ms);
                self.conceal_win_max = self.conceal_win_max.max(p.conceal_pct);
            }
            let c = &s.cpu;
            if let Some(w) = c.worker_pct {
                self.worker_pct.push(w);
            }
            if c.callbacks > 0 {
                self.callback_load_pct.push(c.callback_load_pct);
                self.cb_p99_us.push(c.callback_p99_us);
                self.cb_max_us = self.cb_max_us.max(c.callback_max_us);
            }
            if c.window_ms > 0.0 {
                self.wake_p99_us.push(c.worker_wake_p99_us);
                self.wake_max_us = self.wake_max_us.max(c.worker_wake_max_us);
            }
        }
    }
}

fn mean(v: &[f32]) -> Option<f32> {
    (!v.is_empty()).then(|| v.iter().sum::<f32>() / v.len() as f32)
}

fn max(v: &[f32]) -> Option<f32> {
    v.iter().copied().reduce(f32::max)
}

/// 전체 은닉률(%): 누적 은닉 프레임 ÷ (측정 시간 × 프레임률 × 쌍 수).
fn conceal_all_pct(concealed: u64, elapsed_s: f64, frame_ms: f32, links: usize) -> f64 {
    let frames = elapsed_s * 1000.0 / frame_ms as f64 * links as f64;
    if frames > 0.0 {
        concealed as f64 / frames * 100.0
    } else {
        0.0
    }
}

fn quant_json(x: Quant) -> Value {
    json!({ "p50": x.p50, "p99": x.p99, "p999": x.p999, "max": x.max })
}

fn main() {
    let o = match parse_opts(std::env::args().skip(1)) {
        Ok(o) => o,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
    };
    if o.help {
        println!("{HELP}");
        return;
    }
    let cfg = o.config();
    let n = o.engines;
    let started_unix = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    eprintln!("# 화면 부하 프로브: 엔진 {n} · {} (버퍼 {} · {}ms) · 예열 {}초 + {}초", o.preset, cfg.buffer_size, cfg.frame_ms, o.warmup_s, o.seconds);

    let armed = Arc::new(AtomicBool::new(false));
    let t0 = Instant::now();
    let late_log = Arc::new(LateLog::new());
    let clocks: Vec<Arc<CallbackClock>> = (0..n)
        .map(|i| {
            let c = CallbackClock::with_events(t0, 1.0 / o.rate as f64 / (1.0 + drift_ppm(i, n) * 1e-6), armed.clone(), late_log.clone(), i);
            Arc::new(if o.witness { c.with_priority_sampling() } else { c })
        })
        .collect();
    // 멈춤 감지: 장치마다 기록 하나, 엔진과 무관한 감시 스레드 묶음 하나 — 모두 t0를 시간축으로
    let stall_threshold = Duration::from_secs_f64(o.stall_ms / 1000.0);
    let device_logs: Vec<Arc<DeviceStallLog>> = (0..n).map(|_| DeviceStallLog::new(t0, stall_threshold)).collect();
    let watch = StallWatch::start(t0, stall_threshold, o.stall_spin);
    let mut engines: Vec<Engine> = (0..n)
        .map(|i| {
            let mut b = backend(i, n, o.rate, clocks[i].clone(), Some(device_logs[i].clone()));
            b.t0 = Some(t0);
            Engine::start(cfg.clone(), Arc::new(b), Arc::new(MixControls::default()), Some((format!("p{i}"), test_net()))).expect("엔진 시작")
        })
        .collect();
    for (i, e) in engines.iter().enumerate() {
        for (j, other) in engines.iter().enumerate() {
            if i != j {
                e.add_peer(format!("p{j}"), &with_candidate(other.descriptor().unwrap(), addr(other))).expect("피어 추가");
            }
        }
    }
    let t_conn = Instant::now();
    while !engines.iter().all(|e| {
        let s = e.stats();
        s.peers.len() == n - 1 && s.peers.iter().all(|p| p.state == PeerStateKind::Connected)
    }) {
        if t_conn.elapsed() > Duration::from_secs(30) {
            eprintln!("풀메시 연결 실패");
            std::process::exit(3);
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    // 엔진 0의 방송 탭을 앱과 같은 경로로(믹스 20ms 청크 + 레벨 묶음 100ms)
    set_tap_promotion(o.tap);
    let levels = Arc::new(parking_lot::Mutex::new(LevelLog::default()));
    let mix_chunks = Arc::new(AtomicU64::new(0));
    // 탭 스레드가 믹스 청크를 낸 시각(t0부터 µs)과 그 스레드의 OS 우선순위 값 — 탭 스레드가 쓴다(RT 아님). 미리 넉넉히 잡아 둔다.
    let tap_marks = Arc::new(parking_lot::Mutex::new(Vec::<u64>::with_capacity(((o.seconds + o.warmup_s) * 100.0) as usize + 1024)));
    let tap_os_priority = Arc::new(AtomicI32::new(PRIO_UNKNOWN));
    {
        let (lv, chunks, on, on2, marks, tp) = (levels.clone(), mix_chunks.clone(), armed.clone(), armed.clone(), tap_marks.clone(), tap_os_priority.clone());
        engines[0]
            .subscribe_mix_with_levels(
                Box::new(move |_| {
                    if on.load(Ordering::Relaxed) {
                        chunks.fetch_add(1, Ordering::Relaxed);
                        marks.lock().push(t0.elapsed().as_micros() as u64);
                    } else if tp.load(Ordering::Relaxed) == PRIO_UNKNOWN {
                        tp.store(current_thread_priority().unwrap_or(PRIO_UNKNOWN + 1), Ordering::Relaxed);
                    }
                }),
                Some(Box::new(move |l| lv.lock().add(&l, Instant::now(), on2.load(Ordering::Relaxed)))),
            )
            .expect("방송 탭 구독");
    }
    std::thread::sleep(Duration::from_secs_f64(o.warmup_s));

    // 측정 시작
    let s0: Vec<EngineStats> = engines.iter().map(|e| e.stats()).collect();
    let x0: u64 = s0.iter().map(|s| s.xruns).sum();
    let conc0: u64 = s0.iter().flat_map(|s| s.peers.iter().map(|p| p.concealed)).sum();
    let late0: u64 = s0.iter().flat_map(|s| s.peers.iter().map(|p| p.late)).sum();
    // 증인: 콜백과 같은 주기, 서로·콜백과 어긋난 자리(주기의 1/8씩)에서 깬다
    let witness_stop = Arc::new(AtomicBool::new(false));
    let witness_period = Duration::from_secs_f64(cfg.buffer_size as f64 / o.rate as f64);
    let witnesses: Vec<_> = if o.witness {
        WITNESS_KINDS.iter().enumerate().map(|(i, (kind, name))| (*name, spawn_witness(*kind, t0, witness_period, witness_period * (2 * i as u32 + 1) / 8, armed.clone(), witness_stop.clone()))).collect()
    } else {
        Vec::new()
    };
    armed.store(true, Ordering::SeqCst);
    watch.arm();
    let (pc0, tsc0) = (process_cycles(), tsc_now());
    let m0 = Instant::now();
    let m0_unix_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let since_t0 = |i: Instant| i.saturating_duration_since(t0).as_nanos() as u64;
    // 이 루프(보통 우선순위, 1초 잠)와 워커가 본 멈춤 — 장치·감시 스레드의 것과 함께 사건으로 묶는다
    let mut probe_stalls: Vec<Stall> = Vec::new();
    let mut tick_late_max = Duration::ZERO;
    let mut wake_seen = vec![0f32; n];
    let total = Duration::from_secs_f64(o.seconds);
    let tick = Duration::from_secs(1);
    let mut next = m0 + tick;
    let mut t = Ticks::default();
    let mut last = s0;
    // xrun이 는 초: (그 표본을 읽은 때 — 재기 시작부터 초, 엔진, 는 수). 1초 표본이라 "그 앞 1초 안"까지만 안다.
    let mut xrun_ticks: Vec<(f64, usize, u64)> = Vec::new();
    while m0.elapsed() < total {
        let now = Instant::now();
        if next > now {
            let until = now + (next - now).min(total.saturating_sub(m0.elapsed()).max(Duration::from_millis(1)));
            std::thread::sleep(until - now);
            let late = until.elapsed();
            tick_late_max = tick_late_max.max(late);
            if late >= stall_threshold {
                probe_stalls.push(Stall::new("probe.tick".into(), StallKind::Other, since_t0(until), late.as_nanos() as u64));
            }
        } else if now - next > tick / 2 {
            t.late_ticks += 1;
        }
        next += tick;
        let now_stats: Vec<EngineStats> = engines.iter().map(|e| e.stats()).collect();
        let at = m0.elapsed().as_secs_f64();
        for (i, (a, b)) in last.iter().zip(&now_stats).enumerate() {
            if b.xruns > a.xruns {
                xrun_ticks.push((at, i, b.xruns - a.xruns));
            }
            // 워커가 늦게 깬 최대: 엔진이 2초 창으로 내는 값이라 같은 값이 두 번 읽힌다(한 번만 적는다). 시각은 그 창 안 어딘가다.
            let wake = b.cpu.worker_wake_max_us;
            if wake != wake_seen[i] {
                wake_seen[i] = wake;
                if Duration::from_secs_f64(wake as f64 / 1e6) >= stall_threshold {
                    let end = since_t0(Instant::now());
                    probe_stalls.push(Stall::in_window(format!("worker{i}"), StallKind::WorkerWake, end.saturating_sub(WORKER_WINDOW_NS), end, (wake as f64 * 1000.0) as u64));
                }
            }
        }
        last = now_stats;
        t.add(&last);
    }
    armed.store(false, Ordering::SeqCst);
    let elapsed_s = m0.elapsed().as_secs_f64();
    let watched: WatchReport = watch.finish();
    witness_stop.store(true, Ordering::SeqCst);
    let witness_json: Value = Value::Object(
        witnesses
            .into_iter()
            .map(|(name, (w, h))| {
                let _ = h.join();
                let counts = w.late.counts();
                let max = w.late.max_us.load(Ordering::Relaxed);
                (name.to_string(), json!({ "latenessUs": quant_json(quantiles(&counts, max)), "lateOver1ms": count_at_least(&counts, 1000), "priority": w.prio.json() }))
            })
            .collect(),
    );
    // 엔진 스레드가 도는 지금, 같은 승격 경로(가짜 장치·실제 스트림 스레드와 같은 `promote_current_thread`)가 MMCSS에 등록되는가
    let probe_mmcss = std::thread::spawn(|| promote_current_thread().is_mmcss()).join().ok();
    let (pc1, tsc1) = (process_cycles(), tsc_now());

    let links = n * (n - 1);
    let xruns = last.iter().map(|s| s.xruns).sum::<u64>().saturating_sub(x0);
    let concealed = last.iter().flat_map(|s| s.peers.iter().map(|p| p.concealed)).sum::<u64>().saturating_sub(conc0);
    let late_pkts = last.iter().flat_map(|s| s.peers.iter().map(|p| p.late)).sum::<u64>().saturating_sub(late0);
    let not_running = last.iter().filter(|s| !s.running).count();
    let sum_counts = |pick: fn(&CallbackClock) -> &Hist| -> (Vec<u64>, u64) {
        let mut acc = vec![0u64; BINS];
        let mut mx = 0;
        for c in &clocks {
            let h = pick(c);
            acc.iter_mut().zip(h.counts()).for_each(|(a, b)| *a += b);
            mx = mx.max(h.max_us.load(Ordering::Relaxed));
        }
        (acc, mx)
    };
    let (late_counts, late_max) = sum_counts(|c| &c.late);
    let (dev_counts, dev_max) = sum_counts(|c| &c.dev);
    let period_us = (cfg.buffer_size as f64 / o.rate as f64 * 1e6).round() as u64;
    let lv = levels.lock();
    let gaps = sorted(lv.gaps_ms.clone());
    // 사건: 늦은 콜백이 "탭 스레드가 청크를 낸 직후"에 몰리는가 — 탭 스레드가 콜백을 늦춘다면 직후 칸이 고른 분포보다 많아야 한다
    let m0_us = m0.duration_since(t0).as_micros() as u64;
    let marks = tap_marks.lock().clone();
    let late_events = late_log.events();
    let mut after_tap_ms = [0u32; 21];
    for (at, _, _) in &late_events {
        if let Some(d) = since_last_mark(&marks, *at) {
            after_tap_ms[((d / 1000) as usize).min(20)] += 1;
        }
    }
    let tap_gaps_ms = sorted(marks.windows(2).map(|w| (w[1] - w[0]) as f32 / 1000.0).collect());
    let buffer = sorted(t.buffer_ms.clone());

    // 멈춤 사건: 장치(깨기 늦음·콜백 실행) + 감시 + 워커·이 루프 + 탭 청크·레벨 묶음 간격. 재기 전(예열)의 것은 뺀다.
    let m0_ns = since_t0(m0);
    let mut stalls: Vec<Stall> = device_logs.iter().enumerate().flat_map(|(i, l)| l.stalls(&format!("dev{i}"))).collect();
    stalls.extend(watched.stalls.iter().cloned());
    stalls.extend(probe_stalls);
    stalls.extend(marks.windows(2).filter(|w| Duration::from_micros(w[1] - w[0]) >= stall_threshold).map(|w| Stall::new("tap.chunk".into(), StallKind::Other, w[0] * 1000, (w[1] - w[0]) * 1000)));
    // 레벨 묶음은 100 ms마다 온다 — 한 주기를 뺀 것이 멈춘 길이다
    stalls.extend(lv.gaps_ms.iter().zip(&lv.gap_ends).filter(|(g, _)| **g as f64 - LEVEL_PERIOD_MS >= o.stall_ms).map(|(g, end)| {
        let len = ((*g as f64 - LEVEL_PERIOD_MS) * 1e6) as u64;
        Stall::new("tap.levels".into(), StallKind::Other, since_t0(*end).saturating_sub(len), len)
    }));
    stalls.retain(|s| s.end_ns >= m0_ns);
    let found = incidents(stalls, STALL_SLACK, o.stall_spin, &watched.os);
    let device_max = device_logs.iter().map(|l| l.max_us()).fold((0, 0), |a, b| (a.0.max(b.0), a.1.max(b.1)));
    let stall_json = json!({
        "thresholdMs": o.stall_ms,
        "spin": o.stall_spin,
        // 문턱과 상관없이 본 가장 긴 것(µs): 장치 스레드가 늦게 깬 양·콜백 한 번(예열 포함), 감시 스레드의 간격(주기 10 ms 포함), 이 루프의 늦음
        "maxUs": { "deviceWake": device_max.0, "callbackExec": device_max.1, "watchSleep": watched.max_us.0, "watchPark": watched.max_us.1, "watchSpin": watched.max_us.2, "probeTick": tick_late_max.as_micros() as u64 },
        "incidents": found.iter().map(|i| incident_json(i, &watched.os, m0_ns, m0_unix_ms)).collect::<Vec<_>>(),
        "dropped": watched.dropped + device_logs.iter().map(|l| l.dropped()).sum::<usize>(),
    });

    let out = json!({
        "tool": "ui_load_probe",
        "version": 1,
        "label": o.label,
        "startedAtUnix": started_unix,
        "engines": n,
        "preset": o.preset,
        "bufferSize": cfg.buffer_size,
        "frameMs": cfg.frame_ms,
        "warmupS": o.warmup_s,
        "measuredS": elapsed_s,
        "ticks": t.ticks,
        "lateTicks": t.late_ticks,
        "enginesNotRunning": not_running,
        "disconnectedPeerSeconds": t.off_secs,
        "xruns": xruns,
        "xrunsWarmup": x0,
        "callback": {
            "periodUs": period_us,
            "count": quantiles(&late_counts, late_max).count,
            "latenessUs": quant_json(quantiles(&late_counts, late_max)),
            "intervalDevUs": quant_json(quantiles(&dev_counts, dev_max)),
            "lateOver1ms": count_at_least(&late_counts, 1000),
            "lateOverPeriod": count_at_least(&late_counts, period_us.div_ceil(BIN_US) * BIN_US),
            "execP99UsMax": max(&t.cb_p99_us),
            "execMaxUs": t.cb_max_us,
        },
        "workerWake": { "p99UsMean": mean(&t.wake_p99_us), "p99UsMax": max(&t.wake_p99_us), "maxUs": t.wake_max_us },
        "conceal": {
            "allPct": conceal_all_pct(concealed, elapsed_s, cfg.frame_ms, links),
            "winMaxPct": t.conceal_win_max,
            "concealedFrames": concealed,
            "latePackets": late_pkts,
        },
        "bufferMs": { "p50": q(&buffer, 0.5), "p99": q(&buffer, 0.99), "max": buffer.last(), "targetMean": mean(&t.target_ms) },
        "cpu": {
            "workerPctMean": mean(&t.worker_pct),
            "workerPctMax": max(&t.worker_pct),
            "callbackLoadPctMean": mean(&t.callback_load_pct),
            "processPctPerEngine": cycle_pct(pc1, pc0, tsc1, tsc0).map(|p| p / n as f32),
        },
        "threadPriority": {
            "engines": last.iter().map(|s| serde_json::to_value(s.thread_priority).unwrap_or(Value::Null)).collect::<Vec<_>>(),
            "callbackThreadOsPriority": clocks.iter().map(|c| Some(c.os_priority.load(Ordering::Relaxed)).filter(|p| *p > PRIO_UNKNOWN + 1)).collect::<Vec<_>>(),
            "probeThreadMmcss": probe_mmcss,
            "callbackThreadPrioritySamples": clocks.iter().map(|c| c.prio.as_ref().map(PrioCounts::json)).collect::<Vec<_>>(),
        },
        "witness": if o.witness { witness_json } else { Value::Null },
        "stall": stall_json,
        "levels": {
            // 믹스 탭 스레드의 높이: "raised"(제품 — 보통 앱보다 위) | "normal"(올리기 전)
            "tapPriority": match o.tap {
                TapPromotion::Off => "normal",
                TapPromotion::AboveNormal => "above",
                TapPromotion::Auto => "raised",
            },
            // 탭 스레드의 OS 우선순위 값(`GetThreadPriority`: 보통 0, 9 = 1, 10 = 2) — 예열 중 한 번 읽는다
            "tapThreadOsPriority": Some(tap_os_priority.load(Ordering::Relaxed)).filter(|p| *p > PRIO_UNKNOWN + 1),
            "bundles": lv.bundles,
            "mixChunks": mix_chunks.load(Ordering::Relaxed),
            "expectedBundles": (elapsed_s * 10.0).floor(),
            "gapMsP50": q(&gaps, 0.5),
            "gapMsP99": q(&gaps, 0.99),
            "gapMsMax": gaps.last(),
            // 가장 긴 간격이 끝난 때(재기 시작부터 초)와 긴 간격의 수 — 한 번의 일인지 내내 그런지
            "gapMaxAtS": lv.longest.map(|(_, at)| at.saturating_duration_since(m0).as_secs_f64()),
            "gapsOver200ms": gaps.iter().filter(|g| **g > 200.0).count(),
            "gapsOver500ms": gaps.iter().filter(|g| **g > 500.0).count(),
            "seqBreaks": lv.seq_breaks,
            // 탭 링이 넘쳐 믹스를 잃었는가: 받은 청크 수(위 `mixChunks`) 대 기대 수(20 ms마다 1개). 엔진에는 버린 수를 세는 값이 없다.
            "expectedMixChunks": (elapsed_s * 50.0).floor(),
        },
        // xrun·늦은 콜백의 시각과 탭 스레드가 일한 시각(재기 시작부터). 탭 스레드가 깬 시각은 **청크를 낸 반복만** 보인다(20 ms마다 —
        // 그 사이의 빈 반복은 엔진 밖에서 볼 수 없다).
        "events": {
            "sampleRate": o.rate,
            "xrunTicks": xrun_ticks.iter().map(|(at, e, n)| json!([(at * 1000.0).round() / 1000.0, e, n])).collect::<Vec<_>>(),
            "lateCallbacks": late_events.iter().map(|(at, late, e)| json!([at.saturating_sub(m0_us) / 1000, late, e])).collect::<Vec<_>>(),
            "lateCallbacksDropped": late_log.dropped(),
            // 늦은 콜백(1 ms 넘게)이 직전 탭 청크에서 몇 ms 뒤였나: 칸 0 = 0~1 ms … 칸 20 = 20 ms 이상
            "lateAfterTapChunkMs": after_tap_ms.to_vec(),
            "tapChunkGapMs": { "p50": q(&tap_gaps_ms, 0.5), "p99": q(&tap_gaps_ms, 0.99), "max": tap_gaps_ms.last() },
        },
    });
    drop(lv);
    for e in engines.iter_mut() {
        e.stop();
    }
    let body = serde_json::to_string_pretty(&out).unwrap_or_default();
    match &o.out {
        Some(p) => {
            if let Err(e) = std::fs::write(p, &body) {
                eprintln!("결과 파일을 쓰지 못했다({}): {e}", p.display());
                std::process::exit(1);
            }
            eprintln!("결과 파일: {}", p.display());
        }
        None => println!("{body}"),
    }
    eprintln!(
        "xrun {xruns} · 콜백 늦음 p99 {}µs 최대 {}µs · 은닉 {:.4}% · 버퍼 p50 {:.2}ms · 레벨 간격 최대 {:.0}ms",
        quantiles(&late_counts, late_max).p99,
        late_max,
        conceal_all_pct(concealed, elapsed_s, cfg.frame_ms, links),
        q(&buffer, 0.5).unwrap_or(f32::NAN),
        gaps.last().copied().unwrap_or(f32::NAN)
    );
    for i in &found {
        eprintln!("멈춤 감지: {}", describe(i, m0_ns));
    }
}

/// 레벨 묶음의 주기(ms).
const LEVEL_PERIOD_MS: f64 = 100.0;
/// 이만큼 떨어진 멈춤까지 한 사건으로 묶는다.
const STALL_SLACK: Duration = Duration::from_millis(50);
/// 워커가 늦게 깬 최대(`worker_wake_max_us`)가 가리킬 수 있는 가장 이른 때: 2초 창이 닫히고 다음 1초 표본에서 읽힌다.
const WORKER_WINDOW_NS: u64 = 4_000_000_000;

/// 사건 하나를 JSON으로: 시각은 재기 시작부터 초, 길이는 ms. 사건과 겹치는 OS 표본(감시 스레드가 멈춤 앞뒤로 읽은 차이)을 붙인다.
fn incident_json(i: &Incident, os: &[OsGap], m0_ns: u64, m0_unix_ms: u64) -> Value {
    let s = |ns: u64| ((ns as f64 - m0_ns as f64) / 1e6).round() / 1e3;
    let ms = |ns: u64| (ns as f64 / 1e3).round() / 1e3;
    let os: Vec<Value> = os
        .iter()
        .filter(|g| g.start_ns <= i.end_ns + STALL_SLACK.as_nanos() as u64 && g.start_ns + g.len_ns + STALL_SLACK.as_nanos() as u64 >= i.start_ns)
        .map(|g| {
            json!({
                "startS": s(g.start_ns), "gapMs": ms(g.len_ns), "endUnixMs": g.end_unix_ms, "wallMs": g.wall_ms, "unbiasedMs": g.unbiased_ms,
                "processCpuPct": g.process_cpu_pct.map(|p| (p as f64 * 10.0).round() / 10.0), "idlePctPerCpu": g.idle_pct_per_cpu.iter().map(|p| (*p as f64 * 10.0).round() / 10.0).collect::<Vec<_>>(), "pageFaults": g.page_faults,
            })
        })
        .collect();
    json!({
        "startS": s(i.start_ns),
        "endS": s(i.end_ns),
        "startUnixMs": m0_unix_ms as f64 + (i.start_ns as f64 - m0_ns as f64) / 1e6,
        "maxLenMs": ms(i.max_len_ns),
        "cause": i.cause,
        // engine: 엔진 쪽을 볼 것 · idleSystem: 그 사이 모든 코어와 이 프로세스가 놀았다(엔진 스레드가 CPU를 붙잡은 것이 아니다) ·
        // unknown: 가를 값이 없다(엔진 탓이 아니라고 읽지 않는다) · watchOnly: 감시 스레드만
        "side": i.side,
        "stalls": i.stalls.iter().map(|x| json!({ "who": x.who, "kind": x.kind, "startS": s(x.start_ns), "lenMs": ms(x.len_ns), "approx": x.approx })).collect::<Vec<_>>(),
        "os": os,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn defaults_and_options() {
        let o = parse_opts(args("")).unwrap();
        assert_eq!((o.engines, o.seconds, o.warmup_s, o.preset), (6, 120.0, 8.0, "balanced"));
        let c = o.config();
        assert_eq!((c.buffer_size, c.frame_ms, c.codec, c.jitter_max_ms), (128, 5.0, CodecKind::Opus, Some(80.0)));
        c.validate().unwrap();
        let o = parse_opts(args("--engines 2 --seconds 30 --warmup-s 0 --preset ultraLow --label x --out a.json")).unwrap();
        assert_eq!((o.engines, o.seconds, o.warmup_s, o.preset, o.label.as_str(), o.out.clone()), (2, 30.0, 0.0, "ultraLow", "x", Some(PathBuf::from("a.json"))));
        let c = o.config();
        assert_eq!((c.buffer_size, c.frame_ms, c.codec), (64, 2.5, CodecKind::Pcm16));
        c.validate().unwrap();
        for bad in ["--engines 1", "--engines 7", "--seconds 0", "--warmup-s -1", "--preset fast", "--seconds", "--nope"] {
            assert!(parse_opts(args(bad)).is_err(), "{bad}");
        }
        assert!(parse_opts(args("--help")).unwrap().help);
    }

    /// 증인 스레드: 격자에 맞춰 깨어 늦음과 우선순위를 적고, 멈추라면 멈춘다.
    #[test]
    fn witness_records_lateness_and_priority_while_armed() {
        let armed = Arc::new(AtomicBool::new(true));
        let stop = Arc::new(AtomicBool::new(false));
        let t0 = Instant::now();
        let spawned: Vec<_> = WITNESS_KINDS.iter().map(|(k, _)| spawn_witness(*k, t0, Duration::from_millis(3), Duration::from_millis(1), armed.clone(), stop.clone())).collect();
        std::thread::sleep(Duration::from_millis(300));
        stop.store(true, Ordering::SeqCst);
        for ((w, h), (kind, name)) in spawned.into_iter().zip(WITNESS_KINDS) {
            h.join().unwrap();
            let q = quantiles(&w.late.counts(), w.late.max_us.load(Ordering::Relaxed));
            assert!(q.count > 20, "0.3초에 3ms마다: {q:?}");
            #[cfg(windows)]
            {
                let prio = w.prio.json();
                let seen: Vec<&str> = prio.as_object().unwrap().keys().map(String::as_str).collect();
                assert!(!seen.is_empty(), "우선순위를 적는다");
                // 종류가 서로 바뀌지 않았는지: 보통은 0, TIME_CRITICAL은 15뿐이다(MMCSS는 등록에 실패할 수 있어 값을 못 박지 않는다).
                match kind {
                    WitnessKind::Normal => assert_eq!(seen, ["0"], "{name}"),
                    WitnessKind::TimeCritical => assert_eq!(seen, ["15"], "{name}"),
                    WitnessKind::Mmcss | WitnessKind::MmcssSpin => {}
                }
            }
            #[cfg(not(windows))]
            let _ = (kind, name);
        }
        assert!(parse_opts(args("--witness")).unwrap().witness);
        assert_eq!(parse_opts(args("--tap-priority normal")).unwrap().tap, TapPromotion::Off);
        assert_eq!(parse_opts(args("--tap-priority above")).unwrap().tap, TapPromotion::AboveNormal);
        assert_eq!((parse_opts(args("--tap-priority raised")).unwrap().tap, parse_opts(args("")).unwrap().tap), (TapPromotion::Auto, TapPromotion::Auto));
        assert!(parse_opts(args("--tap-priority high")).is_err());
        assert_eq!((parse_opts(args("")).unwrap().rate, parse_opts(args("--rate 44100")).unwrap().rate), (48_000, 44_100));
        assert!(parse_opts(args("--rate 22050")).is_err());
    }

    /// 늦은 콜백 기록: 시각 순으로 돌려주고, 다 차면 버린 수를 센다. 직전 표식에서 지난 시간.
    #[test]
    fn late_log_keeps_events_in_time_order_and_counts_overflow() {
        let log = LateLog::new();
        log.record(5_000_000, 1500, 1);
        log.record(2_000_000, 9_999_999, 0);
        assert_eq!(log.events(), [(2_000_000, (1 << 20) - 1, 0), (5_000_000, 1500, 1)]);
        assert_eq!(log.dropped(), 0);
        (0..LATE_EVENTS).for_each(|i| log.record(i as u64, 1000, 0));
        assert_eq!((log.events().len(), log.dropped()), (LATE_EVENTS, 2));
        assert_eq!([since_last_mark(&[10, 30], 5), since_last_mark(&[10, 30], 10), since_last_mark(&[10, 30], 29), since_last_mark(&[10, 30], 99)], [None, Some(0), Some(19), Some(69)]);
    }

    #[test]
    fn histogram_quantiles_round_up_to_the_bin_edge() {
        let h = Hist::new();
        // 0..99µs가 99번(0~4번 칸), 5000µs가 1번
        for us in 0..99 {
            h.record(us);
        }
        h.record(5000);
        let x = quantiles(&h.counts(), h.max_us.load(Ordering::Relaxed));
        assert_eq!(x.count, 100);
        assert_eq!(x.p50, 60, "50번째 표본(49µs)은 2번 칸(40..60) — 위쪽 끝");
        assert_eq!(x.p99, 100, "99번째 표본(98µs)은 4번 칸");
        assert_eq!((x.p999, x.max), (5000, 5000), "분위수는 최대를 넘지 않는다");
        assert_eq!(count_at_least(&h.counts(), 1000), 1);
        assert_eq!(count_at_least(&h.counts(), 80), 20, "80..99µs 19개 + 5000µs");
        assert_eq!(quantiles(&[0; 4], 0), Quant::default());
    }

    #[test]
    fn overflow_bin_reports_the_true_max() {
        let h = Hist::new();
        h.record(250_000);
        let x = quantiles(&h.counts(), h.max_us.load(Ordering::Relaxed));
        assert_eq!((x.p50, x.max), (250_000, 250_000));
    }

    #[test]
    fn callback_clock_measures_lateness_against_its_grid_and_skips_warmup() {
        let armed = Arc::new(AtomicBool::new(false));
        // 원점을 50ms 전으로: 지금은 프레임 2400(=50ms) 언저리다
        let t0 = Instant::now() - Duration::from_millis(50);
        let c = CallbackClock::new(t0, 1.0 / RATE as f64, armed.clone());
        c.tick(0, 128);
        assert_eq!(quantiles(&c.late.counts(), 0).count, 0, "예열 중에는 세지 않는다");
        assert_ne!(c.os_priority.load(Ordering::Relaxed), PRIO_UNKNOWN, "예열 중 첫 콜백에서 우선순위를 읽어 둔다");
        armed.store(true, Ordering::SeqCst);
        // 격자가 10ms 지점인 블록(프레임 352..480)을 50ms 넘어 불렀다 → 40ms 넘게 늦음
        c.tick(352, 128);
        let late = quantiles(&c.late.counts(), c.late.max_us.load(Ordering::Relaxed));
        assert_eq!(late.count, 1);
        assert!((40_000..60_000).contains(&late.max), "{late:?}");
        // 격자가 아직 오지 않은 블록 → 늦음 0. 간격 편차는 직전 콜백이 있을 때만 센다(두 번)
        c.tick(48_000, 128);
        assert_eq!(c.late.counts()[0], 1);
        assert_eq!(quantiles(&c.dev.counts(), 0).count, 2);
    }

    #[test]
    fn level_log_counts_gaps_and_sequence_breaks_only_when_armed() {
        let t = Instant::now();
        let l = |seq| MixLevels { seq, levels: vec![] };
        let mut log = LevelLog::default();
        log.add(&l(0), t, false);
        log.add(&l(1), t + Duration::from_millis(100), true);
        log.add(&l(2), t + Duration::from_millis(350), true);
        log.add(&l(4), t + Duration::from_millis(450), true);
        assert_eq!((log.bundles, log.seq_breaks), (3, 1));
        assert_eq!(log.gaps_ms.iter().map(|g| g.round() as u32).collect::<Vec<_>>(), [100, 250, 100]);
        let (longest, at) = log.longest.expect("가장 긴 간격");
        assert_eq!((longest.round() as u32, at), (250, t + Duration::from_millis(350)));
    }

    #[test]
    fn conceal_rate_is_per_link_frame() {
        // 5ms 프레임 · 10초 · 2쌍 = 4000프레임, 그중 4개
        assert!((conceal_all_pct(4, 10.0, 5.0, 2) - 0.1).abs() < 1e-9);
        assert_eq!(conceal_all_pct(4, 0.0, 5.0, 2), 0.0);
        assert_eq!(drift_ppm(0, 6), -50.0);
        assert_eq!(drift_ppm(5, 6), 50.0);
        assert_eq!(drift_ppm(0, 2), -10.0);
    }

    /// 짧은 실제 실행: 엔진 하나(피어 없음)를 0.6초 돌려 콜백 히스토그램이 채워지는지(가짜 장치·실제 시계).
    #[test]
    fn a_running_engine_fills_the_callback_histogram() {
        let armed = Arc::new(AtomicBool::new(true));
        let t0 = Instant::now();
        let clock = Arc::new(CallbackClock::new(t0, 1.0 / RATE as f64, armed));
        let log = DeviceStallLog::new(t0, Duration::from_millis(1));
        let mut b = backend(0, 1, RATE, clock.clone(), Some(log.clone()));
        b.t0 = Some(t0);
        let cfg = parse_opts(args("")).unwrap().config();
        let mut e = Engine::start(cfg, Arc::new(b), Arc::new(MixControls::default()), None).unwrap();
        std::thread::sleep(Duration::from_millis(600));
        e.stop();
        let late = quantiles(&clock.late.counts(), clock.late.max_us.load(Ordering::Relaxed));
        // 600ms ÷ 2.67ms ≈ 225 콜백 — 느린 CI를 생각해 넉넉히
        assert!(late.count > 50, "{late:?}");
        assert!(late.p50 < 50_000, "늦음 중앙값이 50ms를 넘을 수 없다(격자 계산이 틀렸다): {late:?}");
        assert_eq!(quantiles(&clock.dev.counts(), 0).count, late.count - 1);
        // 멈춤 기록: 장치 스레드 둘 다 깨기 늦음·콜백 실행시간을 쟀다(0이 아니다). 콜백 한 번이 1ms(이 시험의 문턱) 넘게 걸리지 않는다
        let (wake, exec) = log.max_us();
        assert!(wake > 0 && exec > 0 && exec < 100_000, "깨기 늦음 {wake}µs · 콜백 {exec}µs");
        assert!(log.stalls("dev0").iter().all(|s| s.who.starts_with("dev0.") && s.kind != StallKind::WorkerWake));
    }

    #[test]
    fn stall_options_and_incident_json() {
        let o = parse_opts(args("")).unwrap();
        assert_eq!((o.stall_ms, o.stall_spin), (100.0, false));
        let o = parse_opts(args("--stall-ms 50 --stall-spin")).unwrap();
        assert_eq!((o.stall_ms, o.stall_spin), (50.0, true));
        assert!(parse_opts(args("--stall-ms 0")).is_err());
        // 재기 시작(10초) 뒤 5초에 장치 스레드와 감시 스레드가 같이 600ms 멈춘 사건
        let ms = 1_000_000u64;
        let stalls = vec![Stall::new("dev0.in.wake".into(), StallKind::DeviceWake, 15_000 * ms, 600 * ms), Stall::new("watch.sleep".into(), StallKind::WatchSleep, 14_995 * ms, 607 * ms)];
        let os = [OsGap { start_ns: 14_995 * ms, len_ns: 607 * ms, end_unix_ms: 1_700_000_005_602, wall_ms: Some(607.0), unbiased_ms: Some(607.0), process_cpu_pct: Some(0.2), idle_pct_per_cpu: vec![99.96, 3.0], page_faults: Some(0) }];
        // 코어 하나가 차 있었다(유휴 3%) → 엔진 밖의 일이라고 적지 않는다
        let found = incidents(stalls.clone(), STALL_SLACK, false, &os);
        let j = incident_json(&found[0], &os, 10_000 * ms, 1_700_000_000_000);
        assert_eq!((j["startS"].as_f64(), j["endS"].as_f64(), j["maxLenMs"].as_f64()), (Some(4.995), Some(5.602), Some(607.0)));
        assert_eq!((j["cause"].as_str(), j["side"].as_str(), j["startUnixMs"].as_f64()), (Some("sleepersLate"), Some("unknown"), Some(1_700_000_004_995.0)));
        let idle = [OsGap { idle_pct_per_cpu: vec![99.96, 93.0], ..os[0].clone() }];
        assert_eq!(incident_json(&incidents(stalls, STALL_SLACK, false, &idle)[0], &idle, 10_000 * ms, 0)["side"].as_str(), Some("idleSystem"));
        assert_eq!((j["stalls"][0]["who"].as_str(), j["stalls"][0]["kind"].as_str(), j["stalls"][1]["lenMs"].as_f64()), (Some("watch.sleep"), Some("watchSleep"), Some(600.0)));
        assert_eq!((j["os"][0]["processCpuPct"].as_f64().map(|v| (v * 10.0).round()), j["os"][0]["idlePctPerCpu"][0].as_f64().map(|v| (v * 10.0).round())), (Some(2.0), Some(1000.0)));
        // 사건과 겹치지 않는 OS 표본은 붙지 않는다
        let far = [OsGap { start_ns: 60_000 * ms, ..os[0].clone() }];
        assert_eq!(incident_json(&found[0], &far, 10_000 * ms, 0)["os"].as_array().map(Vec::len), Some(0));
    }
}
