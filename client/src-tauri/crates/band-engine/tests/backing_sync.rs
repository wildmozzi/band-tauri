//! 음원 함께 재생 2피어 정렬 시뮬레이션(P2-38 E2b + E3 뼈대, 설계 `docs/overhaul/backing-track-design.md` 2.4·2.5·5절) — 가상
//! 시간, 결정적.
//!
//! 실제 구성요소를 그대로 쓴다(`BackingSyncProbe`): 출력 콜백(`OutputRt` + `BackingRt`), 워커의 시간축 단계(`BackingStage` —
//! `DeviceTimeline`·`EarMap` 발행), 기준 피어 시계(`ClockSync`), 계획(`Backing::set_transport`), `band-backing` 스레드 본문(자리
//! 잡기·서보·리샘플러·링). 가상인 것은 시간·장치·회선과 디코더뿐이다.
//!
//! - **소리 = 위치**: 음원의 L은 주기 4096프레임, R은 주기 2^19프레임 톱니다. 장치 출력 샘플에서 트랙 위치를 소수까지 되읽는다
//!   (리샘플러 커널은 직선을 그대로 지나고, 톱니가 꺾이는 자리는 보지 않는다).
//! - **장치 모델**은 `tests/metronome.rs`와 같다: 프레임 J가 귀에 닿는 참 시각 = 원점 + (J + n)/참 레이트 + 숨은 출력 지연. 콜백은
//!   공칭 시각보다 0..지터만큼 늦게 불린다. 공백은 원점을 민다.
//! - **정렬 오차** = 같은 트랙 프레임이 두 기기에서 귀에 닿는 참 시각의 차(따르는 쪽 − 기준).
//!
//! 시나리오는 `Scenario`(피어 사양·회선·사건 목록), 판정 값은 `Outcome`이다. 10분 드리프트·합류·공백·시계 뜀·회선 계단·기준 이탈(E3)은
//! `backing_sync/e3.rs`에 있다.
//!
//! 표(PR·설계 문서 수치): `cargo test --release -p band-engine --test backing_sync -- --ignored --nocapture --test-threads 1`.

#[path = "backing_sync/e3.rs"]
mod e3;

use std::collections::VecDeque;
use std::sync::Arc;

use band_dsp::mixer::MixControls;
use band_engine::testing::engine::backing::types::{BackingAction, BackingControl, BackingState, BackingStats, BackingTransport};
use band_engine::testing::engine::rt::{output_path, OutputRt};
use band_engine::testing::engine::worker::BackingSyncProbe;
use band_engine::testing::diag::Diagnostics;
use band_engine::testing::diag::timeline::stats_with_peer;
use band_engine::testing::engine::report::EngineSnapshot;
use band_engine::testing::engine::backing::types::BackingDiag;

/// 진단 기록의 시각 원점(유닉스 ms) — 가상 시간 0.
const DIAG_T0: u64 = 1_794_388_000_000;

/// 수락 기준(GOAL·설계 5절): 기기 사이 ≤ 2 ms.
const ALIGN_MS: f64 = 2.0;

const TRACK_FRAMES: u64 = 630 * 48_000;
const FINE: i64 = 4096;
const COARSE: i64 = 1 << 19;

fn saw(f: i64) -> [f32; 2] {
    let ramp = |p: i64| (f.rem_euclid(p) as f32 + 0.5) / p as f32 * 0.5;
    [ramp(FINE), ramp(COARSE)]
}

/// 이어진 두 출력 프레임에서 첫 프레임의 트랙 위치(주기 2^19프레임 안, 소수). `step` = 명목 비율. 톱니가 꺾이는 자리(커널 폭 안)는
/// 두 프레임의 차가 `step`과 달라 걸러진다.
fn read_pos(a: [f32; 2], b: [f32; 2], step: f64) -> Option<f64> {
    let at = |v: f32, period: i64| v as f64 / 0.5 * period as f64 - 0.5;
    let straight = |c: usize, period: i64, tol: f64| (at(b[c], period) - at(a[c], period) - step).abs() < tol;
    if !straight(0, FINE, 0.02) || !straight(1, COARSE, 0.3) {
        return None;
    }
    let (fine, coarse) = (at(a[0], FINE), at(a[1], COARSE));
    let p = fine + ((coarse - fine) / FINE as f64).round() * FINE as f64;
    ((p - coarse).abs() < 100.0).then_some(p)
}

struct Rng(u64);
impl Rng {
    fn f(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
    fn exp(&mut self, mean: f64) -> f64 {
        -mean * (1.0 - self.f()).max(1e-12).ln()
    }
}

#[derive(Clone, Copy)]
struct PeerSpec {
    /// 시스템 시계(참 시간 대비 ppm, 원점 차이 µs).
    sys_ppm: f64,
    sys_offset_us: f64,
    rate: u32,
    /// 장치 레이트(참 시간 대비 ppm). 장치–벽시계 어긋남 = `dev_ppm − sys_ppm`.
    dev_ppm: f64,
    buffer: usize,
    /// 엔진을 켠 참 시각(µs) = 첫 콜백.
    start_us: f64,
    /// 콜백 지터: 공칭보다 [0, 최대) 늦음(µs).
    jitter_us: f64,
    /// 숨은 출력 지연(µs). 보정값으로도 같은 값을 준다.
    hidden_us: f64,
}

/// 시나리오의 사건(참 시각 µs).
#[derive(Clone, Copy)]
enum Event {
    /// 기준이 재생을 누른다(트랙 위치). 따르는 쪽은 `signal_us` 뒤에 계획을 받는다.
    Play { at: f64, pos: u64 },
    /// `who`가 재생을 누른다: 그 사람이 새 기준이 되고 상대는 `signal_us` 뒤에 계획을 받는다. 위치가 없으면 지금 위치.
    PlayBy { who: usize, at: f64, pos: Option<u64> },
    /// 서버가 방을 이 위치에 멈춘다(기준 이탈, 설계 3.3절). 남은 사람이 `signal_us / 2` 뒤에 받는다.
    ServerPause { at: f64, pos: u64 },
    /// 한쪽 장치가 이만큼 멈춘다(원점이 밀린다). `who` 0 = 기준, 1 = 따르는 쪽.
    Gap { who: usize, at: f64, len_us: f64 },
    /// 한쪽 엔진 시계가 이만큼 뛴다(장치·소리는 그대로).
    ClockJump { who: usize, at: f64, us: f64 },
    /// 한쪽이 방을 나간다(엔진 정지). `back`(참 시각 µs)이 있으면 그때 새 엔진으로 다시 들어온다(새 시간축·새 `ClockSync`).
    Leave { who: usize, at: f64, back: Option<f64> },
    /// 따르는 쪽이 기준 피어를 잃는다(피어 제거). 기준의 장치는 참값으로 계속 돈다.
    LoseRef { at: f64 },
    /// 한쪽 `band-backing` 스레드가 이만큼 멈춘다.
    Stall { who: usize, at: f64, len_us: f64 },
}

impl Event {
    fn at(&self) -> f64 {
        match *self {
            Event::Play { at, .. }
            | Event::PlayBy { at, .. }
            | Event::ServerPause { at, .. }
            | Event::Gap { at, .. }
            | Event::ClockJump { at, .. }
            | Event::Leave { at, .. }
            | Event::LoseRef { at }
            | Event::Stall { at, .. } => at,
        }
    }
}

/// `[from, to)` 동안 회선이 바뀐다: 방향마다 더해지는 지연(µs — 따르는 쪽 → 기준, 기준 → 따르는 쪽), 또는 끊김(Ping이 모두 사라진다).
#[derive(Clone, Copy)]
struct Detour {
    from: f64,
    to: f64,
    out_us: f64,
    back_us: f64,
    cut: bool,
}

struct Scenario {
    reference: PeerSpec,
    follower: PeerSpec,
    /// 참 시각 τ에서의 기본 편도 지연(µs)과 큐잉 평균(방향별 지수 분포).
    one_way: fn(f64) -> f64,
    queue_us: f64,
    detours: Vec<Detour>,
    signal_us: f64,
    /// 시각 순서.
    events: Vec<Event>,
    /// 기준도 따르는 쪽의 시계를 잰다(기준이 바뀌는 시나리오).
    both_ways: bool,
    track_frames: u64,
    secs: f64,
    seed: u64,
}

struct SimPeer {
    spec: PeerSpec,
    probe: BackingSyncProbe,
    out: OutputRt,
    buf: Vec<f32>,
    rng: Rng,
    /// 지금까지 뛴 엔진 시계(µs).
    jumped_us: f64,
    /// 나갔다(다시 들어올 때까지 아무것도 돌지 않는다).
    gone: bool,
    track_frames: u64,
    origin_us: f64,
    frames: u64,
    next_cb: f64,
    next_poll: f64,
    next_feed: f64,
    gap: Option<(f64, f64)>,
    /// 이어서 소리가 난 프레임 수(시작 램프를 건너뛴다).
    loud: u64,
    /// 콜백마다 하나: (귀에 닿는 참 시각 µs, 트랙 위치).
    heard: Vec<(f64, f64)>,
    /// 소리가 한 번 난 뒤의 무음: 콜백마다 (귀에 닿는 참 시각 µs, 무음 길이 ms).
    silent: Vec<(f64, f64)>,
    /// (참 시각, 서보 오차 ms).
    servo: Vec<(f64, f64)>,
    /// 명목 대비 속도의 최소·최대(ppm).
    speed: (f64, f64),
    /// 앞서 채우는 양이 바뀐 때(참 시각 µs, ms).
    lead: Vec<(f64, u32)>,
    /// 진단 기록(앱의 1초 기록기와 같은 `Diagnostics::record`, 참 시각 1초마다) — 진단 zip → 결과표 시험. 다시 들어오면 세션이 오른다.
    diag: Diagnostics,
    session: u64,
    next_diag: f64,
    /// 마지막으로 기록한 음원 진단 누적.
    last_diag: Option<BackingDiag>,
    /// 진단에 남길 내 peerId(`selfPeer`)와 피어 목록의 상대 — 기준 "ref", 따르는 쪽 "follower"(결과표 `--pair`가 두 zip을 짝짓는다).
    me: &'static str,
}

impl SimPeer {
    fn new(spec: PeerSpec, seed: u64, track_frames: u64) -> Self {
        let mut probe = BackingSyncProbe::new(&["ref"], spec.rate, spec.buffer, track_frames, saw).unwrap();
        let (mut out, _feed) = output_path(probe.counters(), Arc::new(MixControls::default()));
        out.attach_backing(probe.take_rt().unwrap());
        Self {
            spec,
            probe,
            out,
            buf: vec![0.0; spec.buffer * 2],
            rng: Rng(seed | 1),
            jumped_us: 0.0,
            gone: false,
            track_frames,
            origin_us: spec.start_us,
            frames: 0,
            next_cb: spec.start_us,
            next_poll: spec.start_us,
            next_feed: spec.start_us,
            gap: None,
            loud: 0,
            heard: Vec::new(),
            silent: Vec::new(),
            servo: Vec::new(),
            speed: (0.0, 0.0),
            lead: Vec::new(),
            diag: Diagnostics::new(3600),
            session: 1,
            next_diag: spec.start_us + 1e6,
            last_diag: None,
            me: "ref",
        }
    }

    /// 새 엔진으로 다시 들어온다(`back` = 첫 콜백의 참 시각). 들은 것은 이어서 쌓는다.
    fn rejoin(&mut self, back: f64) {
        let seed = self.rng.0.wrapping_mul(0xBF58_476D_1CE4_E5B9);
        let spec = PeerSpec { start_us: back, ..self.spec };
        let mut new = Self::new(spec, seed, self.track_frames);
        new.jumped_us = self.jumped_us;
        (new.heard, new.silent, new.servo) = (std::mem::take(&mut self.heard), std::mem::take(&mut self.silent), std::mem::take(&mut self.servo));
        (new.speed, new.lead) = (self.speed, std::mem::take(&mut self.lead));
        new.diag = std::mem::take(&mut self.diag);
        (new.session, new.next_diag, new.me) = (self.session + 1, self.next_diag, self.me);
        *self = new;
    }

    /// 내 엔진 시계(µs).
    fn clock(&self, tau: f64) -> f64 {
        tau * (1.0 + self.spec.sys_ppm * 1e-6) + self.spec.sys_offset_us + self.jumped_us
    }

    fn next(&self) -> f64 {
        if self.gone {
            return f64::INFINITY;
        }
        self.next_cb.min(self.next_poll).min(self.next_feed)
    }

    fn stats(&self) -> BackingStats {
        self.probe.backing().stats().unwrap()
    }

    /// 앱의 진단 기록기가 1초마다 하는 것: 엔진 스냅샷(상대 피어 하나 — 이름만, 릴레이 없음, 음원 통계·진단 누적)을 타임라인에 넣는다.
    fn record(&mut self, tau: f64) {
        let mut stats = stats_with_peer();
        (stats.relay, stats.xruns) = (None, 0);
        stats.peers[0].peer_id = if self.me == "ref" { "follower" } else { "ref" }.into();
        stats.backing = self.probe.backing().stats();
        self.last_diag = self.probe.backing().diag();
        let snap = EngineSnapshot {
            stats,
            config: Default::default(),
            network: true,
            session: self.session,
            conn_events: Vec::new(),
            nat: None,
            self_peer: Some(self.me.into()),
            backing_diag: self.last_diag.clone(),
        };
        self.diag.record(DIAG_T0 + (tau / 1e3) as u64, Some(snap));
    }

    fn callback(&mut self, tau: f64) {
        let n = self.spec.buffer;
        let rate = self.spec.rate as f64 * (1.0 + self.spec.dev_ppm * 1e-6);
        self.out.process(&mut self.buf, 2);
        let step = 48_000.0 / self.spec.rate as f64;
        let ramp = (self.spec.rate / 250) as u64;
        let mut seen = false;
        if !self.heard.is_empty() {
            let zeros = self.buf.as_chunks::<2>().0.iter().filter(|f| f[0] == 0.0).count();
            if zeros > 0 {
                self.silent.push((self.origin_us + (self.frames + n as u64) as f64 * 1e6 / rate, zeros as f64 * 1e3 / rate));
            }
        }
        for (i, w) in self.buf.as_chunks::<2>().0.windows(2).enumerate() {
            if w[0][0] == 0.0 {
                self.loud = 0;
                continue;
            }
            self.loud += 1;
            if self.loud <= ramp || seen {
                continue;
            }
            if let Some(p) = read_pos(w[0], w[1], step) {
                seen = true;
                let ear = self.origin_us + (self.frames + (i + n) as u64) as f64 * 1e6 / rate + self.spec.hidden_us;
                self.heard.push((ear, p));
            }
        }
        self.frames += n as u64;
        let mut nominal = self.origin_us + self.frames as f64 * 1e6 / rate;
        if let Some((at, len)) = self.gap.filter(|g| nominal >= g.0) {
            let _ = at;
            self.gap = None;
            self.origin_us += len;
            nominal += len;
        }
        self.next_cb = (nominal + self.rng.f() * self.spec.jitter_us).max(tau + 1.0);
    }

    /// 다음 사건 하나(콜백 → 워커 → 스레드).
    fn step(&mut self, tau: f64) {
        if tau == self.next_cb {
            self.callback(tau);
        } else if tau == self.next_poll {
            self.probe.worker(self.clock(tau), self.spec.hidden_us);
            self.next_poll = tau + 500.0 + self.rng.f() * 700.0;
        } else {
            self.probe.feed();
            let st = self.stats();
            if let (Some(e), Some(v)) = (st.sync_error_ms, st.speed_ppm) {
                self.servo.push((tau, e as f64));
                self.speed = (self.speed.0.min(v as f64), self.speed.1.max(v as f64));
            }
            if tau >= self.next_diag {
                self.record(tau);
                self.next_diag += 1e6;
            }
            let lead = self.probe.backing().lead_ms();
            if self.lead.last().is_none_or(|l| l.1 != lead) {
                self.lead.push((tau, lead));
            }
            // 10 ms 수면 + 기상 지연, 가끔 15.6 ms 격자만큼
            self.next_feed = tau + 10_000.0 + if self.rng.f() < 0.02 { 15_600.0 } else { self.rng.f() * 1_000.0 };
        }
    }
}

/// 한 구간의 |오차| 요약(ms).
#[derive(Clone, Copy, Debug, Default)]
struct Summary {
    mean: f64,
    mean_abs: f64,
    p95: f64,
    max: f64,
}

fn summarize(v: impl Iterator<Item = f64>) -> Summary {
    let v: Vec<f64> = v.collect();
    if v.is_empty() {
        return Summary::default();
    }
    let mut a: Vec<f64> = v.iter().map(|x| x.abs()).collect();
    a.sort_by(f64::total_cmp);
    let n = a.len();
    Summary { mean: v.iter().sum::<f64>() / n as f64, mean_abs: a.iter().sum::<f64>() / n as f64, p95: a[(n * 95 / 100).min(n - 1)], max: a[n - 1] }
}

struct Outcome {
    /// (따르는 쪽에서 귀에 닿은 참 시각 µs, 정렬 오차 ms).
    errs: Vec<(f64, f64)>,
    servo: [Vec<(f64, f64)>; 2],
    stats: [BackingStats; 2],
    silent: [Vec<(f64, f64)>; 2],
    /// 콜백마다 (귀에 닿는 참 시각 µs, 트랙 위치) — `SimPeer::heard`.
    heard: [Vec<(f64, f64)>; 2],
    speed: [(f64, f64); 2],
    lead: [Vec<(f64, u32)>; 2],
    /// 1초 진단 기록과 마지막으로 기록한 음원 진단 누적.
    diag: [(Diagnostics, Option<BackingDiag>); 2],
}

impl Outcome {
    /// `from_us` 뒤 첫 소리의 시각.
    fn first_sound(&self, from_us: f64) -> f64 {
        self.errs.iter().find(|e| e.0 >= from_us).expect("소리가 없다").0
    }

    /// `from_us` 뒤 첫 소리부터, `to_us`까지 마지막으로 `limit` ms를 넘은 때까지의 시간(초). 한 번도 안 넘으면 0.
    fn settle_s(&self, from_us: f64, to_us: f64, limit: f64) -> f64 {
        let t0 = self.first_sound(from_us);
        self.errs.iter().filter(|e| e.0 >= t0 && e.0 < to_us && e.1.abs() > limit).map(|e| (e.0 - t0) / 1e6).next_back().unwrap_or(0.0)
    }
}

/// 공백 `at` 뒤 정렬 오차가 2 ms 안으로 돌아와 머물기까지(초).
fn back_within(o: &Outcome, at: f64) -> f64 {
    o.errs.iter().filter(|e| e.0 >= at && e.1.abs() > ALIGN_MS).map(|e| (e.0 - at) / 1e6).next_back().unwrap_or(0.0)
}

/// 참 시각 `at` 뒤 다시 맞춤이 소리에 닿은 시각: 0.5초 안에서 마지막으로 2 ms를 넘은 소리의 바로 다음 소리. 다시 맞춤은 이어 붙이기라
/// 무음이 없고(설계 2.5절 (10)), 재생 위치 약 30 ms 앞의 블록부터 새 자리다((11) — 그 전에는 이미 채운 약 0.1초가 옛 자리에서
/// 다 나간 뒤였고, 더 전에는 가장 긴 무음이 끝난 때였다).
fn resumed_after(o: &Outcome, at: f64) -> f64 {
    let last = o.errs.iter().rposition(|e| e.0 >= at && e.0 < at + 0.5e6 && e.1.abs() > ALIGN_MS);
    last.map_or(at, |i| o.errs.get(i + 1).map_or(o.errs[i].0 + 1.0, |e| e.0))
}

/// 두 기기가 같은 트랙 위치를 낸 참 시각의 차(따르는 쪽 − 기준). 기준 쪽은 이웃한 두 관측 사이를 잇는다.
fn align(reference: &[(f64, f64)], follower: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut out = Vec::with_capacity(follower.len());
    let mut i = 0;
    for &(t, p) in follower {
        // 위치는 2^19프레임(10.9초)마다 되풀이된다: 같은 시각 근처(±1초)의 기준 관측에서 찾는다
        while i + 1 < reference.len() && reference[i].0 < t - 1e6 {
            i += 1;
        }
        let hit = reference[i..].windows(2).take_while(|w| w[0].0 < t + 1e6).find(|w| w[0].1 <= p && p < w[1].1 && w[1].0 - w[0].0 < 200_000.0);
        if let Some(w) = hit {
            let ta = w[0].0 + (p - w[0].1) / (w[1].1 - w[0].1) * (w[1].0 - w[0].0);
            out.push((t, (t - ta) / 1000.0));
        }
    }
    out
}

/// 제어 스레드가 피어를 보는 간격(µs, `control_loop`의 수면).
const CTRL_TICK_US: f64 = 20_000.0;

/// 피어 하나가 상대 시계를 재는 Ping/Pong. 제어 스레드처럼 틱마다 "마지막 Ping에서 간격이 지났나"를 본다 — 간격은 엔진의 규칙
/// (`ping_interval`: 기준 피어·막 연결한 피어는 약 125 ms, 아니면 500 ms)이고 `BAND_SYNC_PING_MS`를 주면 그 고정 간격이다(견줄 때).
struct Pinger {
    /// 다음 틱(참 시각). 연결 전·나간 뒤는 무한대.
    next: f64,
    /// 연결된 때와 마지막으로 Ping을 보낸 때(참 시각).
    linked: f64,
    last: f64,
    /// (도착 참 시각, 보낸 때의 내 시계, 상대 시계).
    pongs: VecDeque<(f64, f64, f64)>,
    rng: Rng,
}

impl Pinger {
    fn new(linked: f64, rng: Rng) -> Self {
        Self { next: linked, linked, last: f64::NEG_INFINITY, pongs: VecDeque::new(), rng }
    }

    fn arrival(&self) -> f64 {
        self.pongs.iter().map(|p| p.0).fold(f64::INFINITY, f64::min)
    }

    /// `at`에 (다시) 연결된다. 무한대면 끊긴 채로 둔다.
    fn link(&mut self, at: f64) {
        (self.next, self.linked, self.last) = (at, at, f64::NEG_INFINITY);
        self.pongs.clear();
    }

    /// 이 틱에 Ping을 보내는가.
    fn due(&mut self, tau: f64, me: &SimPeer, fixed_us: Option<f64>) -> bool {
        self.next = tau + CTRL_TICK_US;
        let every = fixed_us.or_else(|| me.probe.ping_interval_us("ref", me.clock(tau), tau - self.linked)).unwrap_or(f64::INFINITY);
        let due = tau - self.last >= every;
        if due {
            self.last = tau;
        }
        due
    }
}

fn run(sc: &Scenario) -> Outcome {
    let net = |k: u64| Rng(sc.seed.wrapping_add(k).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut peers = [
        SimPeer::new(sc.reference, sc.seed.wrapping_mul(0xD1B5_4A32_D192_ED03), sc.track_frames),
        SimPeer::new(sc.follower, sc.seed.wrapping_mul(0x94D0_49BB_1331_11EB), sc.track_frames),
    ];
    peers[1].me = "follower";
    // 피어 연결 0.3초 뒤부터 Ping. [0] = 기준이 재는 것(`both_ways`만), [1] = 따르는 쪽이 재는 것
    let linked = sc.reference.start_us.max(sc.follower.start_us) + 300_000.0;
    let ping0 = if sc.both_ways { linked + 170_000.0 } else { f64::INFINITY };
    let mut pings = [ping0, linked].into_iter().zip([1 << 40, 0]).map(|(at, k)| Pinger::new(at, net(k))).collect::<Vec<_>>();
    let fixed_us = std::env::var("BAND_SYNC_PING_MS").ok().and_then(|v| v.parse::<f64>().ok()).map(|ms| ms * 1e3);
    // 한 방향 지연. `from` = 보내는 쪽(1 = 따르는 쪽 → 기준)
    let path = |tau: f64, from: usize| {
        let extra = |d: &Detour| if from == 1 { d.out_us } else { d.back_us };
        (sc.one_way)(tau) + sc.detours.iter().filter(|d| (d.from..d.to).contains(&tau)).map(extra).sum::<f64>()
    };
    let cut = |tau: f64| sc.detours.iter().any(|d| d.cut && (d.from..d.to).contains(&tau));
    let mut events: VecDeque<Event> = sc.events.iter().copied().collect();
    // 방의 상태: (기준의 자리, 계획). 닿을 계획: (참 시각, 받는 쪽, 계획)
    let mut room: Option<(usize, BackingTransport)> = None;
    let mut pending: Vec<(f64, usize, BackingTransport)> = Vec::new();
    let end = sc.secs * 1e6;
    loop {
        let ev = events.front().map_or(f64::INFINITY, Event::at);
        let plan = pending.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
        let ping = pings[0].next.min(pings[1].next);
        let pong = pings[0].arrival().min(pings[1].arrival());
        let tau = peers[0].next().min(peers[1].next()).min(ping).min(pong).min(ev).min(plan);
        if tau > end {
            break;
        }
        if tau == ev {
            match events.pop_front().unwrap() {
                e @ (Event::Play { .. } | Event::PlayBy { .. }) => {
                    let (who, pos) = match e {
                        Event::PlayBy { who, pos, .. } => (who, pos),
                        Event::Play { pos, .. } => (0, Some(pos)),
                        _ => unreachable!(),
                    };
                    let now = peers[who].clock(tau);
                    let back = peers[who].probe.backing();
                    let c = back.plan_transport("sim", BackingAction::Play, pos, now).unwrap();
                    let t = BackingTransport { playing: c.playing, pos_frames: c.pos_frames, start_us: c.start_us, ref_peer_id: None };
                    back.set_transport("sim", &t, now).unwrap();
                    let t = BackingTransport { ref_peer_id: Some("ref".into()), ..t };
                    room = Some((who, t.clone()));
                    // 받는 쪽 엔진이 아직 안 켜졌으면 켜진 뒤(입장)
                    let to = 1 - who;
                    if !peers[to].gone {
                        pending.retain(|p| p.1 != to);
                        pending.push(((tau + sc.signal_us).max(peers[to].spec.start_us + sc.signal_us), to, t));
                    }
                }
                Event::ServerPause { pos, .. } => {
                    let t = BackingTransport { playing: false, pos_frames: pos, start_us: None, ref_peer_id: None };
                    room = Some((0, t.clone()));
                    pending = (0..2).filter(|w| !peers[*w].gone).map(|w| (tau + sc.signal_us / 2.0, w, t.clone())).collect();
                }
                Event::Gap { who, len_us, .. } => peers[who].gap = Some((tau, len_us)),
                Event::ClockJump { who, us, .. } => peers[who].jumped_us += us,
                Event::Leave { who, back, .. } => {
                    pending.retain(|p| p.1 != who);
                    for p in &mut pings {
                        p.link(f64::INFINITY);
                    }
                    // 남은 쪽의 피어 객체도 새로 만들어진다(새 ssrc) — 시계 추정을 이어 쓰지 않는다
                    peers[1 - who].probe.reset_peer("ref");
                    peers[who].gone = true;
                    if let Some(back) = back {
                        peers[who].rejoin(back);
                        pings[1].link(back + 300_000.0);
                        if sc.both_ways {
                            pings[0].link(back + 470_000.0);
                        }
                        // 들어오면 서버가 지금 상태를 보낸다(3.4절). 그사이 조작이 있으면 아래 `plan`에서 그 상태를 준다
                        if let Some((_, t)) = &room {
                            pending.push((back + sc.signal_us, who, t.clone()));
                        }
                    }
                }
                Event::LoseRef { .. } => {
                    peers[1].probe.remove_peer("ref");
                    pings[1].link(f64::INFINITY);
                }
                Event::Stall { who, len_us, .. } => peers[who].next_feed = peers[who].next_feed.max(tau + len_us),
            }
        } else if tau == plan {
            let i = pending.iter().position(|p| p.0 == plan).unwrap();
            let (_, who, _) = pending.remove(i);
            let (owner, t) = room.clone().unwrap();
            assert!(!t.playing || owner != who, "자기가 기준인 계획을 받았다(엔진이 새것이면 서버가 멈췄어야 한다)");
            let now = peers[who].clock(tau);
            peers[who].probe.backing().set_transport("sim", &t, now).unwrap();
        } else if tau == ping {
            let me = if tau == pings[1].next { 1 } else { 0 };
            if pings[me].due(tau, &peers[me], fixed_us) {
                let d1 = path(tau, me) + pings[me].rng.exp(sc.queue_us);
                let remote = peers[1 - me].clock(tau + d1);
                let d2 = path(tau + d1, 1 - me) + pings[me].rng.exp(sc.queue_us);
                if !cut(tau) {
                    let t0 = peers[me].clock(tau);
                    pings[me].pongs.push_back((tau + d1 + d2, t0, remote));
                }
            }
        } else if tau == pong {
            let me = if tau == pings[1].arrival() { 1 } else { 0 };
            let i = pings[me].pongs.iter().position(|p| p.0 == pong).unwrap();
            let (arr, t0, remote) = pings[me].pongs.remove(i).unwrap();
            assert!(peers[me].probe.clock_sample("ref", t0, peers[me].clock(arr), remote));
        } else if tau == peers[0].next() {
            peers[0].step(tau);
        } else {
            peers[1].step(tau);
        }
    }
    let [a, b] = peers;
    Outcome {
        errs: align(&a.heard, &b.heard),
        stats: [a.stats(), b.stats()],
        servo: [a.servo, b.servo],
        silent: [a.silent, b.silent],
        heard: [a.heard, b.heard],
        speed: [a.speed, b.speed],
        lead: [a.lead, b.lead],
        diag: [(a.diag, a.last_diag), (b.diag, b.last_diag)],
    }
}

fn peer(rate: u32, buffer: usize, sys_ppm: f64, dev_vs_sys_ppm: f64) -> PeerSpec {
    PeerSpec {
        sys_ppm,
        sys_offset_us: 3_000_000.0,
        rate,
        dev_ppm: sys_ppm + dev_vs_sys_ppm,
        buffer,
        start_us: 0.0,
        jitter_us: 300.0,
        hidden_us: 0.0,
    }
}

fn lan(_: f64) -> f64 {
    8_000.0
}

/// 20초에 편도가 15 ms 늘었다가 35초에 돌아온다(대칭).
fn rtt_step(tau: f64) -> f64 {
    if (20e6..35e6).contains(&tau) {
        23_000.0
    } else {
        8_000.0
    }
}

fn scenario(reference: PeerSpec, follower: PeerSpec, secs: f64) -> Scenario {
    Scenario { reference, follower, one_way: lan, queue_us: 1_000.0, detours: Vec::new(), signal_us: 150_000.0, events: vec![Event::Play { at: 2e6, pos: 0 }], both_ways: false, track_frames: TRACK_FRAMES, secs, seed: 1 }
}

/// 소리 시작(합류·다시 맞춤) 뒤 구간별로 모은 판정 값.
#[derive(Default)]
struct Tally {
    /// 첫 1초 / 1~10초 / 10초 뒤의 정렬 오차(ms).
    phases: [Vec<f64>; 3],
    /// 2 ms·0.5 ms 안에 들어와 머물기까지(초)의 최악.
    settle: [f64; 2],
    /// 10초 뒤 서보 오차(ms): 기준, 따르는 쪽.
    servo: [Vec<f64>; 2],
    resyncs: u64,
    underruns: u64,
}

impl Tally {
    /// `from_us` 뒤 첫 소리부터 `to_us`까지를 더한다.
    fn add(&mut self, o: &Outcome, from_us: f64, to_us: f64) {
        let t0 = o.first_sound(from_us);
        for &(t, e) in o.errs.iter().filter(|x| x.0 >= t0 && x.0 < to_us) {
            let k = if t < t0 + 1e6 { 0 } else if t < t0 + 10e6 { 1 } else { 2 };
            self.phases[k].push(e);
        }
        for (s, limit) in self.settle.iter_mut().zip([ALIGN_MS, 0.5]) {
            *s = s.max(o.settle_s(from_us, to_us, limit));
        }
        for who in 0..2 {
            self.servo[who].extend(o.servo[who].iter().filter(|e| e.0 >= t0 + 10e6 && e.0 < to_us).map(|e| e.1));
        }
        self.resyncs += o.stats.iter().map(|s| s.resyncs).sum::<u64>();
        self.underruns += o.stats.iter().map(|s| s.underrun_frames).sum::<u64>();
    }

    fn print(&self, name: &str) {
        let f = |k: usize| {
            let s = summarize(self.phases[k].iter().copied());
            format!("{:+.3} {:.3} {:.3} {:.3}", s.mean, s.mean_abs, s.p95, s.max)
        };
        let all = summarize(self.phases.iter().flatten().copied());
        let [sa, sb] = [0, 1].map(|w| summarize(self.servo[w].iter().copied()));
        println!(
            "{name} | 전체 {:.3} {:.3} {:.3} | 첫 1초 {} | 1~10초 {} | 10초 뒤 {} | 2ms {:.2}s 0.5ms {:.2}s | 서보 p95·최대 {:.3} {:.3} / {:.3} {:.3} | 다시 맞춤 {} 언더런 {}",
            all.mean_abs, all.p95, all.max, f(0), f(1), f(2), self.settle[0], self.settle[1], sa.p95, sa.max, sb.p95, sb.max, self.resyncs, self.underruns,
        );
    }
}

/// 표의 조건: (이름, 기준 장치 ppm, 따르는 쪽 장치 ppm, 따르는 쪽 시계 ppm). 장치 ppm은 자기 벽시계 대비.
const DRIFTS: [(&str, f64, f64, f64); 4] = [("±100", 100.0, -100.0, 200.0), ("∓100", -100.0, 100.0, -200.0), ("±500", 500.0, -500.0, 200.0), ("∓500", -500.0, 500.0, -200.0)];
const DEVICES: [(u32, usize, u32, usize); 2] = [(48_000, 128, 44_100, 441), (48_000, 128, 48_000, 128)];

/// 톱니 되읽기 자체의 정확도: 위치가 정확한 리샘플러 출력에서 0.02프레임 안.
#[test]
fn saw_reads_back_the_position() {
    use band_dsp::backing::varispeed::{TrackPos, Varispeed};
    let mut v = Varispeed::new(44_100).unwrap();
    const ONE: f64 = (1u64 << 32) as f64;
    v.reset(TrackPos::from_raw((700_000.25 * ONE) as i64));
    let mut out = vec![0f32; 2 * 256];
    let mut hits = 0;
    for _ in 0..200 {
        let (x, from, need) = (v.position().raw() as f64 / ONE, v.next_input_frame(), v.input_needed(256));
        let inp: Vec<f32> = (from..from + need as i64).flat_map(saw).collect();
        assert_eq!(v.push(&inp), need);
        assert_eq!(v.render(&mut out), 256);
        if let Some(p) = read_pos([out[0], out[1]], [out[2], out[3]], 48_000.0 / 44_100.0) {
            let d = p - x.rem_euclid(COARSE as f64);
            assert!(d.abs() < 0.05, "x {x}: {d}");
            hits += 1;
        }
    }
    assert!(hits > 150, "{hits}");
}

fn env(name: &str, default: f64) -> f64 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

/// 시작 방법·회선 조건.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Case {
    /// 둘 다 켜자마자(1초) 재생 — 시간축이 기울기를 얻기 전에 시작한다.
    Start,
    /// 재생 중 `at`(µs)에 켠 따르는 쪽의 합류.
    Join { at: f64 },
    /// `who`(0 = 기준, 1 = 따르는 쪽)의 장치가 `at`에 `ms`만큼 멈췄다 이어진다.
    Gap { who: usize, at: f64, ms: f64 },
    /// 편도 지연이 20~35초에 15 ms 늘었다 돌아온다(대칭).
    RttStep,
    /// 큐잉 평균(방향마다)과 콜백 지터가 다른 회선.
    Line { queue_ms: f64, jitter_ms: f64 },
}

/// 나쁜 회선: 큐잉 평균 4 ms, 콜백 지터 1 ms.
const ROUGH: Case = Case::Line { queue_ms: 4.0, jitter_ms: 1.0 };

type Device = (u32, usize, u32, usize);
type Drift = (&'static str, f64, f64, f64);

/// 조합마다 다른 회선·지터 난수(같은 `seed`라도 장치·드리프트·조건이 다르면 독립이다 — #301 리뷰 M1).
fn mix_seed(dev: &Device, drift: &Drift, case: &Case, seed: u64) -> u64 {
    let kind = match case {
        Case::Start => 1.0,
        Case::Join { at } => 2.0 + at,
        Case::Gap { who, ms, .. } => 3.0 + *who as f64 * 100.0 + ms * 1000.0,
        Case::RttStep => 4.0,
        Case::Line { queue_ms, jitter_ms } => 5.0 + (queue_ms - 4.0) + (jitter_ms - 1.0) * 100.0,
    };
    mix(dev, drift, kind, seed)
}

fn mix(dev: &Device, drift: &Drift, kind: f64, seed: u64) -> u64 {
    [dev.2 as u64, dev.3 as u64, drift.1.to_bits(), kind.to_bits()].iter().fold(seed, |h, v| {
        let z = (h ^ v).wrapping_mul(0xBF58_476D_1CE4_E5B9).wrapping_add(0x9E37_79B9_7F4A_7C15);
        z ^ (z >> 29)
    })
}

/// 시나리오 하나. 돌려주는 시각 = 판정을 시작할 참 시각(다시 맞춘 공백은 소리가 돌아온 때).
fn case_run(dev: Device, drift: Drift, case: Case, secs: f64, seed: u64) -> (Outcome, f64) {
    let ((ra, ba, rb, bb), (_, da, db, clk)) = (dev, drift);
    let mut sc = scenario(peer(ra, ba, 0.0, da), peer(rb, bb, clk, db), secs);
    sc.seed = mix_seed(&dev, &drift, &case, seed);
    sc.events = vec![Event::Play { at: 1e6, pos: 0 }];
    match case {
        Case::Start => {}
        Case::Join { at } => sc.follower.start_us = at,
        Case::Gap { who, at, ms } => sc.events.push(Event::Gap { who, at, len_us: ms * 1000.0 }),
        Case::RttStep => sc.one_way = rtt_step,
        Case::Line { queue_ms, jitter_ms } => {
            sc.queue_us = queue_ms * 1e3;
            sc.reference.jitter_us = jitter_ms * 1e3;
            sc.follower.jitter_us = jitter_ms * 1e3;
        }
    }
    let o = run(&sc);
    let from = match case {
        Case::Gap { who, at, .. } if o.stats[who].resyncs > 0 => resumed_after(&o, at),
        Case::Gap { at, .. } => at,
        _ => 0.0,
    };
    (o, from)
}

/// 일감을 코어 수만큼 나눠 돌린다(가상 시간이라 결과는 같다). 순서는 지킨다.
fn par_map<J: Sync, R: Send>(jobs: &[J], f: impl Fn(&J) -> R + Sync) -> Vec<R> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let n = std::thread::available_parallelism().map_or(4, |n| n.get()).min(12);
    let mut all: Vec<(usize, R)> = std::thread::scope(|s| {
        let work = || {
            let mut mine = Vec::new();
            loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some(j) = jobs.get(i) else { break mine };
                mine.push((i, f(j)));
            }
        };
        let hs: Vec<_> = (0..n).map(|_| s.spawn(work)).collect();
        hs.into_iter().flat_map(|h| h.join().unwrap()).collect()
    });
    all.sort_by_key(|x| x.0);
    all.into_iter().map(|x| x.1).collect()
}

/// 켜자마자 재생·±500ppm 반대 부호·다른 레이트: 첫 소리부터 끝까지 2 ms 안이고, 다시 맞춤·언더런이 없다.
#[test]
fn opposite_500ppm_devices_stay_within_two_ms_from_the_first_sound() {
    for (dev, drift) in DEVICES.into_iter().zip([DRIFTS[2], DRIFTS[3]]) {
        let (o, _) = case_run(dev, drift, Case::Start, 14.0, 1);
        let mut t = Tally::default();
        t.add(&o, 0.0, f64::INFINITY);
        t.print("시작");
        let all = summarize(o.errs.iter().map(|e| e.1));
        assert!(o.errs.len() > 1000 && all.max <= ALIGN_MS, "{dev:?}: {all:?}");
        assert_eq!((t.resyncs, t.underruns), (0, 0), "{dev:?}");
    }
}

/// 재생 중 합류: 첫 소리부터 2 ms 안이고, 기준 시계 표본 4개를 기다린 만큼만 늦다 — 켠 뒤 1초 안(연결 0.3초 + 약 125 ms 간격 Ping
/// 4개 + 앞서 채우기. Ping이 500 ms 간격이던 때는 1.94초, P2-38-CS). 씨앗 62는 표본 하나로 합류하던 때 첫 소리가 3.1 ms 어긋났던
/// 회선이다(#301 리뷰 M1).
#[test]
fn join_waits_for_the_clock_and_lands_within_two_ms() {
    for seed in [2, 62] {
        let at = 5e6;
        let (o, _) = case_run(DEVICES[0], DRIFTS[1], Case::Join { at }, 14.0, seed);
        let wait = (o.first_sound(0.0) - at) / 1e6;
        assert!((0.6..1.0).contains(&wait), "첫 소리까지 {wait:.2}초");
        let all = summarize(o.errs.iter().map(|e| e.1));
        assert!(o.errs.len() > 500 && all.max <= ALIGN_MS, "씨앗 {seed}: {all:?}");
        assert_eq!(o.stats[1].resyncs, 0);
    }
}

/// P2-38-CS: 회선 지연이 줄어드는 순간(35초, 편도 23 → 8 ms) 날아가던 Ping의 표본은 왕복이 짧은데 오프셋이 7.5 ms 틀린다. 넣으면
/// 다음 표본이 올 때까지 사상이 그만큼 끌려가 따르는 쪽 서보 오차가 5.2~6.0 ms까지 튀었다(Ping이 자주 갈수록 그런 표본이 자주
/// 생긴다). `ClockSync`가 추정과 어긋난 표본을 거른다.
#[test]
fn a_ping_in_flight_across_a_route_change_does_not_yank_the_map() {
    let (o, _) = case_run(DEVICES[0], DRIFTS[0], Case::RttStep, 40.0, 1);
    let servo = summarize(o.servo[1].iter().filter(|e| e.0 > 12e6).map(|e| e.1));
    let all = summarize(o.errs.iter().map(|e| e.1));
    assert!(servo.max < 2.0 && all.max <= ALIGN_MS, "서보 {servo:?}, 정렬 {all:?}");
    assert_eq!(o.stats[1].resyncs, 0);
}

/// 장치 공백: 1.5 ms를 넘으면 다시 맞춰 0.6초 안에, 그 아래는 속도로 2 ms 안에 머문다(#301 리뷰 M2). 다시 맞춤은 크기와
/// 상관없이 이어 붙이기라 무음이 없다(설계 2.5절 (10) · (11) — 넘어가는 자리가 재생 위치 30 ms 앞이라 옛 자리의 소리가 0.1초
/// 나가지 않는다. 전에는 30 ms를 넘으면 채운 것을 버리고 다시 놓아 약 97 ms 조용했다). 다시 맞춤이 늘 무음이던 때는 문턱이
/// 4 ms였고 3 ms 공백은 2초 안에 돌아왔다.
#[test]
fn device_gaps_recover_quickly() {
    for (ms, limit_s, resync) in [(1.2, 0.6, false), (3.0, 0.6, true), (6.0, 0.6, true), (20.0, 0.6, true), (50.0, 0.6, true), (300.0, 0.6, true)] {
        let at = 8e6;
        let (o, _) = case_run(DEVICES[0], DRIFTS[3], Case::Gap { who: 1, at, ms }, 14.0, 2);
        let back = back_within(&o, at);
        assert!(back <= limit_s, "{ms} ms 공백: {back:.2}초");
        let silent: f64 = o.silent[1].iter().map(|e| e.1).sum();
        assert_eq!((o.stats[1].resyncs, o.stats[0].resyncs), (resync as u64, 0), "{ms} ms");
        assert_eq!(silent, 0.0, "{ms} ms 공백: 무음 {silent:.0} ms");
    }
}

/// 따르는 쪽 하나를 참 시각 없이 돌린다: 내 시계로 `secs`초, 표본은 500 ms마다 `samples`개까지(그쪽 시계 = 내 시계 + 7초).
struct Solo {
    probe: BackingSyncProbe,
    out: OutputRt,
    now: f64,
    pings: u32,
}

impl Solo {
    const OFFSET: f64 = 7e6;

    fn new(track_frames: u64) -> Self {
        let mut probe = BackingSyncProbe::new(&["ref"], 48_000, 480, track_frames, saw).unwrap();
        let (mut out, _feed) = output_path(probe.counters(), Arc::new(MixControls::default()));
        out.attach_backing(probe.take_rt().unwrap());
        Self { probe, out, now: 100e6, pings: 0 }
    }

    fn run(&mut self, secs: f64, samples: u32) {
        let mut buf = vec![0.0; 960];
        for k in 0..(secs * 100.0) as u32 {
            self.out.process(&mut buf, 2);
            self.now += 10_000.0;
            if k % 50 == 10 && self.pings < samples {
                self.pings += 1;
                assert!(self.probe.clock_sample("ref", self.now - 4_000.0, self.now, self.now - 2_000.0 + Self::OFFSET));
            }
            self.probe.worker(self.now, 0.0);
            self.probe.feed();
        }
    }

    /// 콜백만 돌고 `band-backing` 스레드는 멈춰 있다.
    fn stall(&mut self, secs: f64) {
        let mut buf = vec![0.0; 960];
        for _ in 0..(secs * 100.0) as u32 {
            self.out.process(&mut buf, 2);
            self.now += 10_000.0;
            self.probe.worker(self.now, 0.0);
        }
    }

    fn follow(&self, pos: u64, started_ago_s: f64) {
        let t = BackingTransport { playing: true, pos_frames: pos, start_us: Some(self.now + Self::OFFSET - started_ago_s * 1e6), ref_peer_id: Some("ref".into()) };
        self.probe.backing().set_transport("sim", &t, self.now).unwrap();
    }

    fn plan(&self, action: BackingAction) -> Result<BackingControl, String> {
        self.probe.backing().plan_transport("sim", action, None, self.now)
    }
}

/// #301 리뷰 H1: 아직 소리를 못 낸 사람이 일시정지·재생을 눌러도 방이 계획의 시작 위치로 되감기지 않는다. 기준 시계를 모르면
/// 거부하고, 표본이 하나라도 있으면(소리는 아직) 방이 지금 듣는 위치를 낸다.
#[test]
fn controls_from_a_waiting_peer_use_the_shared_position() {
    let mut p = Solo::new(TRACK_FRAMES);
    p.run(1.0, 0);
    p.follow(48_000, 60.0);
    p.run(0.3, 0);
    for a in [BackingAction::Pause, BackingAction::Play] {
        assert!(p.plan(a).unwrap_err().starts_with("backing-unsynced"), "{a:?}");
    }
    // 위치를 준 조작은 된다
    let c = p.probe.backing().plan_transport("sim", BackingAction::Seek, Some(96_000), p.now).unwrap();
    assert_eq!((c.playing, c.pos_frames), (true, 96_000));

    // 표본 하나: 아직 무음(`synced` 거짓)이지만 위치는 안다 — 1초 + 60.3초 + 이번에 돈 0.3초
    p.run(0.3, 1);
    let st = p.probe.backing().stats().unwrap();
    assert!(!st.synced && st.sync_error_ms.is_none(), "{st:?}");
    let near = |got: u64, secs: f64| assert!((got as f64 - secs * 48_000.0).abs() < 0.05 * 48_000.0, "{got} ↔ {secs}초");
    let c = p.plan(BackingAction::Pause).unwrap();
    assert!(!c.playing && c.start_us.is_none());
    near(c.pos_frames, 61.6);
    near(p.plan(BackingAction::Play).unwrap().pos_frames, 61.6);

    // 합류한 뒤에는 들리는 위치
    p.run(3.0, 4);
    let st = p.probe.backing().stats().unwrap();
    assert!(st.synced && st.sync_error_ms.is_some(), "{st:?}");
    near(p.plan(BackingAction::Pause).unwrap().pos_frames, 64.6);
}

/// #301 재리뷰 L7: 기준 시계가 오래(20초) 끊긴 뒤의 합류도 새 표본 4개를 기다린다.
#[test]
fn join_after_a_long_clock_outage_waits_for_fresh_samples() {
    let mut p = Solo::new(TRACK_FRAMES);
    p.run(2.5, 4);
    p.run(20.0, 4);
    p.follow(0, 1.0);
    p.run(0.5, 5);
    let st = p.probe.backing().stats().unwrap();
    assert!(!st.synced && st.sync_error_ms.is_none(), "새 표본 하나로 합류했다: {st:?}");
    p.run(2.0, 8);
    let st = p.probe.backing().stats().unwrap();
    assert!(st.synced && st.sync_error_ms.is_some(), "{st:?}");
}

/// 내 시계가 기준이면 시작을 기다리는 동안에도 거부하지 않는다: 시작 전에는 계획 위치다.
#[test]
fn own_clock_controls_never_need_sync() {
    let p = Solo::new(TRACK_FRAMES);
    let t = BackingTransport { playing: true, pos_frames: 9_600, start_us: None, ref_peer_id: None };
    p.probe.backing().set_transport("sim", &t, p.now).unwrap();
    assert_eq!(p.plan(BackingAction::Pause).unwrap().pos_frames, 9_600);
}

/// #301 리뷰 L5: 곡 끝 직전(앞서 채우는 100 ms 안)에 동기되면 소리는 못 내지만, 남들이 듣는 동안에는 `ended`가 아니다.
#[test]
fn joining_just_before_the_end_does_not_end_early() {
    let mut p = Solo::new(480_000);
    p.run(2.5, 4);
    // 곡은 10초. 지금 9.93초째(콜백 2개 = 20 ms 뒤에 귀에 닿는다)
    p.follow(0, 9.93);
    p.run(0.03, 4);
    let st = p.probe.backing().stats().unwrap();
    assert_eq!(st.state, BackingState::Playing, "{st:?}");
    p.run(0.1, 4);
    assert_eq!(p.probe.backing().stats().unwrap().state, BackingState::Ended);
}

#[test]
#[ignore = "측정: 합류만 많이 — 2 ms를 넘은 회와 첫 소리까지의 시간 (BAND_SYNC_SEED0·BAND_SYNC_SEEDS)"]
fn join_scan() {
    let (s0, n) = (env("BAND_SYNC_SEED0", 1.0) as u64, env("BAND_SYNC_SEEDS", 32.0) as u64);
    let mut jobs = Vec::new();
    for dev in DEVICES {
        for d in DRIFTS {
            jobs.extend((s0..s0 + n).map(|s| (dev, d, s)));
        }
    }
    let r = par_map(&jobs, |&(dev, d, s)| {
        let (o, _) = case_run(dev, d, Case::Join { at: 5e6 }, env("BAND_SYNC_SECS", 25.0), s);
        let t0 = o.first_sound(0.0);
        let first = o.errs.iter().find(|e| e.0 >= t0).unwrap().1;
        (summarize(o.errs.iter().map(|e| e.1)), first, (t0 - 5e6) / 1e6, o.settle_s(0.0, f64::INFINITY, ALIGN_MS))
    });
    let over = r.iter().filter(|x| x.0.max > ALIGN_MS).count();
    let w = r.iter().zip(&jobs).max_by(|a, b| a.0 .0.max.total_cmp(&b.0 .0.max)).unwrap();
    let wait = summarize(r.iter().map(|x| x.2));
    let maxes = summarize(r.iter().map(|x| x.0.max));
    let first = summarize(r.iter().map(|x| x.1));
    println!("합류 {}회 | 2ms 넘음 {over} | 회별 최대의 p95 {:.3} 최대 {:.3} | 첫 소리 p95 {:.3} 최대 {:.3} | 머물기까지 {:.2}s | 첫 소리까지 평균 {:.2} 최대 {:.2}s | 최악 {:?}", r.len(), maxes.p95, maxes.max, first.p95, first.max, r.iter().map(|x| x.3).fold(0.0, f64::max), wait.mean, wait.max, w.1);
    for (x, j) in r.iter().zip(&jobs).filter(|x| x.0 .0.max > ALIGN_MS).take(12) {
        println!("   넘음 {j:?}: 첫 {:+.2} 최대 {:.2} 머물기까지 {:.2}s", x.1, x.0.max, x.3);
    }
}

#[test]
#[ignore = "측정: 장치 공백에서 돌아오는 시간"]
fn gap_scan() {
    let n = env("BAND_SYNC_SEEDS", 4.0) as u64;
    for who in [1usize, 0] {
        for ms in [2.0, 3.0, 5.0, 8.0, 10.0, 15.0, 19.0, 25.0, 50.0, 300.0] {
            let mut jobs = Vec::new();
            for dev in DEVICES {
                for d in DRIFTS {
                    jobs.extend((1..=n).map(|s| (dev, d, s)));
                }
            }
            let at = 20e6;
            let r = par_map(&jobs, |&(dev, d, s)| {
                let (o, _) = case_run(dev, d, Case::Gap { who, at, ms }, 90.0, s);
                let back = back_within(&o, at);
                let silent: f64 = o.silent[who].iter().filter(|e| e.0 >= at).map(|e| e.1).sum();
                (back, silent, o.stats[who].resyncs, o.stats[who].underrun_frames)
            });
            let b = summarize(r.iter().map(|x| x.0));
            let s = summarize(r.iter().map(|x| x.1));
            println!("공백 who {who} {ms} ms | 2ms 안까지 평균 {:.2} 최대 {:.2}s | 무음 평균 {:.0} 최대 {:.0} ms | 다시 맞춤 {}/{} 회 (최대 {})", b.mean, b.max, s.mean, s.max, r.iter().filter(|x| x.2 > 0).count(), r.len(), r.iter().map(|x| x.2).max().unwrap());
        }
    }
}

#[test]
#[ignore = "측정: 장치 공백이 없는데 다시 맞춘 횟수(콜백 지터·큐잉별, 60초)"]
fn false_resync_scan() {
    let (s0, n) = (env("BAND_SYNC_SEED0", 2000.0) as u64, env("BAND_SYNC_SEEDS", 32.0) as u64);
    for (jitter_ms, queue_ms) in [(1.0, 4.0), (0.3, 8.0), (1.0, 8.0), (1.0, 15.0)] {
        let mut jobs = Vec::new();
        for dev in DEVICES {
            for d in DRIFTS {
                jobs.extend((s0..s0 + n).map(|s| (dev, d, s)));
            }
        }
        let r = par_map(&jobs, |&(dev, d, s)| {
            let (o, _) = case_run(dev, d, Case::Line { queue_ms, jitter_ms }, 60.0, s);
            (o.stats[0].resyncs + o.stats[1].resyncs, summarize(o.errs.iter().map(|e| e.1)))
        });
        println!(
            "공백 없음 지터 {jitter_ms} / 큐잉 {queue_ms} ms | 다시 맞춤 {}회 ({}/{} 회) | p95 평균 {:.3} 최대 {:.3}",
            r.iter().map(|x| x.0).sum::<u64>(),
            r.iter().filter(|x| x.0 > 0).count(),
            r.len(),
            r.iter().map(|x| x.1.p95).sum::<f64>() / r.len() as f64,
            r.iter().map(|x| x.1.max).fold(0.0, f64::max)
        );
    }
}

/// 조건 × 시작 방법마다 시드를 바꿔 돌린 정렬 오차(설계 2.5절 (6)·PR 수치). 나쁜 회선 줄은 "전부"에 넣지 않는다.
#[test]
#[ignore = "측정: cargo test --release -p band-engine --test backing_sync -- --ignored --nocapture (BAND_SYNC_SECS·BAND_SYNC_SEED0·BAND_SYNC_SEEDS)"]
fn alignment_table() {
    let (secs, s0, seeds) = (env("BAND_SYNC_SECS", 60.0), env("BAND_SYNC_SEED0", 1.0) as u64, env("BAND_SYNC_SEEDS", 8.0) as u64);
    println!("칸 = 평균 평균|e| p95 최대(ms), 전체 = 평균|e| p95 최대. 서보 = 기준 / 따르는 쪽(10초 뒤). 넘음 = 2 ms를 넘은 회");
    let (mut total, mut total_over, mut total_n) = (Tally::default(), 0, 0);
    let cases = [("시작", Case::Start), ("합류", Case::Join { at: 25e6 }), ("다시 맞춤", Case::Gap { who: 1, at: 30e6, ms: 50.0 }), ("RTT 계단", Case::RttStep), ("나쁜 회선", ROUGH)];
    for dev in DEVICES {
        for drift in DRIFTS {
            for (what, case) in cases {
                let jobs: Vec<u64> = (s0..s0 + seeds).collect();
                let mut t = Tally::default();
                let mut over = 0;
                for (o, from) in par_map(&jobs, |&seed| case_run(dev, drift, case, secs, seed)) {
                    t.add(&o, from, f64::INFINITY);
                    over += o.errs.iter().any(|e| e.0 >= from && e.1.abs() > ALIGN_MS) as usize;
                    if case != ROUGH {
                        total.add(&o, from, f64::INFINITY);
                    }
                }
                if case != ROUGH {
                    (total_over, total_n) = (total_over + over, total_n + jobs.len());
                }
                t.print(&format!("{}/{}↔{}/{} {} {what} 넘음 {over}/{seeds}", dev.0, dev.1, dev.2, dev.3, drift.0));
            }
        }
    }
    total.print(&format!("전부(나쁜 회선 제외) 넘음 {total_over}/{total_n}"));
    assert_eq!(total_over, 0, "2 ms를 넘은 회");
}

#[test]
#[ignore = "측정: 켠 직후 장치가 2.8 ms 뛸 때(기울기를 배우는 중)"]
fn early_jump_scan() {
    for who in [0usize, 1] {
        for at in [0.7, 0.95, 1.2, 1.5, 2.0, 2.5, 3.0, 3.5] {
            let mut jobs = Vec::new();
            for dev in DEVICES {
                for d in DRIFTS {
                    jobs.extend((1..=env("BAND_SYNC_SEEDS", 4.0) as u64).map(|s| (dev, d, s)));
                }
            }
            let r = par_map(&jobs, |&(dev, d, s)| {
                let (o, _) = case_run(dev, d, Case::Gap { who, at: at * 1e6, ms: 2.8 }, 40.0, s);
                let m = o.errs.iter().map(|e| e.1.abs()).fold(0.0, f64::max);
                let half = o.errs.iter().filter(|e| e.0 >= at * 1e6 && e.1.abs() > 1.0).map(|e| e.0 / 1e6 - at).fold(0.0, f64::max);
                (back_within(&o, at * 1e6), half, m)
            });
            let f = |g: fn(&(f64, f64, f64)) -> f64| summarize(r.iter().map(g));
            let (b, h, m) = (f(|x| x.0), f(|x| x.1), f(|x| x.2));
            println!("뜀 who {who} @{at} | 2ms 안까지 평균 {:.2} 최대 {:.2} | 1ms 안까지 평균 {:.2} 최대 {:.2} | 오차 최대 {:.2}", b.mean, b.max, h.mean, h.max, m.max);
        }
    }
}

/// 진단 zip(형식 4) → 결과표(`band-diag-report`): 앱의 1초 기록기(`Diagnostics::record`)와 실제 내보내기(`diag::export::build`)로 만든
/// zip을 결과표 도구에 넣으면, 음원 칸의 숫자가 이 시뮬레이션이 엔진에서 직접 읽은 값과 같다 — 다시 맞춤·언더런은 `BackingStats`,
/// 서보 오차 분포는 엔진의 누적 히스토그램(`Backing::diag`), 뜀 규칙은 기준 시계 추정의 누적. 서보 오차는 음원 스레드가 깰 때마다 읽은
/// 마지막 블록 값(`sync_error_ms`)과도 맞는다(그 값들은 히스토그램의 일부다). HUMAN-CHECKS C가 "zip만 보내면 된다"고 말하는 근거.
/// 따르는 쪽 장치가 40초에 `BAND_DIAG_GAP_MS`(기본 10, 0 = 없음) 멈춰 한 번 다시 맞춘다 — 서보가 옮기기 전 오차를 세므로 결과표 최대가
/// 실제 정렬 오차 최대와 맞고 판정은 미달이다. 길이는 `BAND_DIAG_SECS`(기본 75초 — 10분 판정은 `--release`로 660, 공백 0이면 따르는 쪽 충족).
/// 기준 쪽 zip(내 시계가 기준)은 언제나 판정 불가다(기기 사이 정렬은 따르는 쪽 zip으로 가른다).
#[test]
fn diag_zip_reports_what_the_simulation_measured() {
    let secs = env("BAND_DIAG_SECS", 75.0);
    let gap_ms = env("BAND_DIAG_GAP_MS", 10.0);
    let mut sc = scenario(peer(48_000, 128, 0.0, 100.0), peer(44_100, 441, 200.0, -100.0), secs);
    sc.seed = 7;
    if gap_ms > 0.0 {
        sc.events.push(Event::Gap { who: 1, at: 40e6, len_us: gap_ms * 1e3 });
    }
    let o = run(&sc);
    let dir = std::env::temp_dir().join(format!("band-backing-diag-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let app = || band_engine::testing::diag::export::AppInfo { name: "Band".into(), version: "sim".into() };
    let paths: Vec<String> = o
        .diag
        .iter()
        .zip(["ref", "follower"])
        .map(|((d, _), name)| {
            let zip = band_engine::testing::diag::export::build(None, Ok(Vec::new()), d, app(), None, DIAG_T0 + (secs * 1e3) as u64 + 1_000).unwrap();
            let p = dir.join(format!("{name}.zip"));
            std::fs::write(&p, zip).unwrap();
            p.to_string_lossy().into_owned()
        })
        .collect();
    let json: serde_json::Value = serde_json::from_str(&band_diag_report::run(&paths, true).unwrap()).unwrap();
    println!("{}", band_diag_report::run(&paths, false).unwrap());
    let all = summarize(o.errs.iter().map(|e| e.1));
    println!("시뮬레이션이 잰 실제 정렬 오차(따르는 쪽 − 기준, 귀 도착): |평균| {:.3} p95 {:.3} 최대 {:.3} ms", all.mean_abs, all.p95, all.max);
    // 칸의 위 끝(결과표와 같은 식)
    let edge = |i: usize| (i + 1).min(400) as f64 * 5.0 / 100.0;
    for who in 0..2 {
        let f = &json["files"][who];
        assert_eq!(f["format"], 4);
        let sessions = f["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 1, "다시 들어오지 않았다");
        let b = &sessions[0]["backing"];
        let st = &o.stats[who];
        let (_, diag) = &o.diag[who];
        let hist = &diag.as_ref().unwrap().err_hist;
        // 누적 카운터: 엔진 통계 그대로(마지막 기록 뒤로는 1초 안이라 다시 맞춤·언더런이 없다 — 40초 공백 하나뿐)
        assert_eq!(b["resyncs"].as_u64(), Some(st.resyncs), "{who}: {b}");
        assert_eq!((b["underrunFrames"].as_u64(), b["lateFrames"].as_u64()), (Some(st.underrun_frames), Some(st.late_frames)), "{who}");
        assert_eq!(b["speedLimited"].as_u64(), Some(st.speed_limited), "{who}");
        // 서보 오차: 줄마다의 구간 히스토그램을 더한 것 = 엔진 누적
        let blocks: u64 = hist.iter().map(|&n| n as u64).sum();
        assert!(blocks > (secs as u64 - 5) * 150, "{who}: 블록 {blocks}");
        assert_eq!(b["blocks"].as_u64(), Some(blocks), "{who}");
        let q = |p: f64| {
            let want = (blocks as f64 * p).ceil() as u64;
            let mut acc = 0;
            edge(hist.iter().position(|&n| {
                acc += n as u64;
                acc >= want
            }).unwrap())
        };
        let max = edge(hist.iter().rposition(|&n| n > 0).unwrap());
        assert_eq!((b["errP50Ms"].as_f64(), b["errP95Ms"].as_f64(), b["errMaxMs"].as_f64()), (Some(q(0.5)), Some(q(0.95)), Some(max)), "{who}");
        // 스레드가 읽은 마지막 블록 값들(히스토그램의 부분집합)과도 맞는다
        let sampled = summarize(o.servo[who].iter().map(|e| e.1));
        assert!(max + 1e-9 >= sampled.max && (q(0.95) - sampled.p95).abs() <= 0.1, "{who}: 결과표 p95 {} 최대 {max} / 읽은 값 p95 {:.3} 최대 {:.3}", q(0.95), sampled.p95, sampled.max);
        let over2 = hist.iter().skip(40).map(|&n| n as u64).sum::<u64>();
        assert_eq!(b["over2Blocks"].as_u64(), Some(over2), "{who}");
        // 기준: 기준 쪽은 내 시계, 따르는 쪽은 "ref"의 가명. 뜀 규칙은 따르는 쪽에만 있고 기준 시계 추정의 누적과 같다
        let refs = b["refs"].as_array().unwrap();
        assert_eq!(refs.len(), 1, "{who}: {refs:?}");
        let clock = diag.as_ref().unwrap().clock;
        if who == 0 {
            assert_eq!(refs[0][0], "나");
            assert!(b["clock"].is_null() && clock.is_none());
        } else {
            assert!(refs[0][0].as_str().unwrap().starts_with("id-"), "{refs:?}");
            let k = clock.unwrap();
            let r = k.rules;
            let c = &b["clock"];
            let got = ["early", "clean", "backoff", "rough", "restarts"].map(|n| c[n].as_u64().unwrap());
            assert_eq!(got, [r.early, r.clean, r.backoff, r.rough, k.restarts].map(u64::from), "{c}");
            assert!((c["jumpMs"].as_f64().unwrap() - k.jump_abs_us / 1e3).abs() < 0.01, "{c} / {k:?}");
            // 큐잉 평균 1 ms 회선은 거의 고른 회선이다(지수 꼬리로 거칠기가 문턱을 잠깐 넘는 때가 있다 — 660초에 0.7%)
            assert!(r.clean > r.early && r.clean > 20 * r.rough, "{r:?}");
        }
        let gapped = who == 1 && gap_ms > 0.0;
        assert_eq!(st.resyncs, gapped as u64, "{who}: 40초 공백으로만 다시 맞춘다");
        // 서보가 부른 다시 맞춤이라 옮기기 전 오차를 쟀다 — 결과표 최대 = 시뮬레이션이 소리에서 잰 실제 최대(칸 0.05 ms 안)
        assert_eq!(b["sizedResyncs"].as_u64(), Some(st.resyncs), "{who}: {b}");
        if gapped {
            let true_max = o.errs.iter().map(|e| e.1.abs()).fold(0.0, f64::max);
            let got = b["errMaxMs"].as_f64().unwrap();
            assert!(got >= true_max - 0.1 && got <= true_max + 0.1, "결과표 최대 {got} / 실제 {true_max:.3}");
        }
        // 서보가 돌지 않은 재생은 시작할 때 몇 초뿐(판정 여유 5초 + 1% 안)
        assert!(b["unservedS"].as_f64().unwrap() <= 5.0, "{who}: {b}");
        // 판정: 2 ms 이상 블록이 있으면 미달. 기준 쪽(내 시계)은 기기 사이 정렬을 잰 것이 아니라 판정 불가. 따르는 쪽은 10분이면 충족
        let row = sessions[0]["goal"].as_array().unwrap().iter().find(|r| r["id"] == "음원").expect("음원 판정 줄").clone();
        let want = if over2 > 0 { "notMet" } else if who == 0 || secs < 600.0 { "unknown" } else { "met" };
        assert_eq!(row["verdict"], want, "{who}: {row}");
        assert_eq!(over2 > 0, gapped && gap_ms > 2.5, "{who}: 공백만큼 어긋났다");
    }
    // 두 zip을 함께(`diag_report --pair`): 따르는 쪽의 기준 피어가 기준 zip의 selfPeer로 짝지어지고, 따른 초마다 기준 쪽이 같은 곡을
    // 자기 시계로 틀고 있었다. 합친 판정 = 따르는 쪽 미달(공백)이면 미달, 10분 미만이면 판정 불가, 그 밖은 충족(기준 쪽 단독은 늘 판정 불가였다)
    println!("{}", band_diag_report::run_paired(&paths, false).unwrap());
    let pj: serde_json::Value = serde_json::from_str(&band_diag_report::run_paired(&paths, true).unwrap()).unwrap();
    let rows = pj["paired"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1, "{rows:?}");
    let x = &rows[0];
    assert_eq!((x["follower"].as_str(), x["reference"].as_str(), x["refSeesFollower"].as_bool()), (Some("follower.zip"), Some("ref.zip"), Some(true)), "{x}");
    let follow = x["followS"].as_f64().unwrap();
    let single_follow = json["files"][1]["sessions"][0]["backing"]["followS"].as_f64();
    assert!(Some(follow) == single_follow && x["checkedS"].as_f64() == Some(follow), "따른 초(zip 단독 표와 같다) 모두 기준 쪽이 같은 곡을 자기 시계로: {x}");
    assert_eq!((x["refOver2Blocks"].as_u64(), x["refUnsizedResyncs"].as_u64(), x["refUnderrunFrames"].as_u64()), (Some(0), Some(0), Some(0)), "{x}");
    assert!(x["boundMaxMs"].as_f64().unwrap() < 2.0 || gap_ms > 2.5, "{x}");
    let follower_verdict = json["files"][1]["sessions"][0]["goal"].as_array().unwrap().iter().find(|r| r["id"] == "음원").unwrap()["verdict"].clone();
    assert_eq!(x["single"], follower_verdict);
    let want = if gap_ms > 2.5 { "notMet" } else if secs < 600.0 { "unknown" } else { "met" };
    assert_eq!((x["goal"]["verdict"].as_str(), pj["paired"]["overall"]["verdict"].as_str()), (Some(want), Some(want)), "{x}");
    if gap_ms > 0.0 {
        assert_eq!(x["resyncs"].as_array().unwrap().len(), 1, "{x}");
    }
    for p in &paths {
        std::fs::remove_file(p).unwrap();
    }
    let _ = std::fs::remove_dir(&dir);
}
