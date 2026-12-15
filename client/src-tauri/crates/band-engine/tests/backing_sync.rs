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
//! E3가 이어 쓸 자리: 시나리오는 `Scenario`(피어 사양·회선·사건 목록), 판정 값은 `Outcome`이다. 10분 드리프트·늦은 입장·공백·
//! 시계 뜀 사례는 `Scenario`를 더 만들면 된다.
//!
//! 표(PR·설계 문서 수치): `cargo test --release -p band-engine --test backing_sync -- --ignored --nocapture`.

use std::collections::VecDeque;
use std::sync::Arc;

use band_dsp::mixer::MixControls;
use band_engine::testing::engine::backing::types::{BackingAction, BackingStats, BackingTransport};
use band_engine::testing::engine::rt::{output_path, OutputRt};
use band_engine::testing::engine::worker::BackingSyncProbe;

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
    /// 따르는 쪽 장치가 이만큼 멈춘다(원점이 밀린다).
    FollowerGap { at: f64, len_us: f64 },
}

struct Scenario {
    reference: PeerSpec,
    follower: PeerSpec,
    /// 참 시각 τ에서의 기본 편도 지연(µs)과 큐잉 평균(방향별 지수 분포).
    one_way: fn(f64) -> f64,
    queue_us: f64,
    signal_us: f64,
    events: Vec<Event>,
    secs: f64,
    seed: u64,
}

struct SimPeer {
    spec: PeerSpec,
    probe: BackingSyncProbe,
    out: OutputRt,
    buf: Vec<f32>,
    rng: Rng,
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
    /// (참 시각, 서보 오차 ms).
    servo: Vec<(f64, f64)>,
}

impl SimPeer {
    fn new(spec: PeerSpec, peers: &[&str], seed: u64) -> Self {
        let mut probe = BackingSyncProbe::new(peers, spec.rate, spec.buffer, TRACK_FRAMES, saw).unwrap();
        let (mut out, _feed) = output_path(probe.counters(), Arc::new(MixControls::default()));
        out.attach_backing(probe.take_rt().unwrap());
        Self {
            spec,
            probe,
            out,
            buf: vec![0.0; spec.buffer * 2],
            rng: Rng(seed | 1),
            origin_us: spec.start_us,
            frames: 0,
            next_cb: spec.start_us,
            next_poll: spec.start_us,
            next_feed: spec.start_us,
            gap: None,
            loud: 0,
            heard: Vec::new(),
            servo: Vec::new(),
        }
    }

    /// 내 엔진 시계(µs).
    fn clock(&self, tau: f64) -> f64 {
        tau * (1.0 + self.spec.sys_ppm * 1e-6) + self.spec.sys_offset_us
    }

    fn next(&self) -> f64 {
        self.next_cb.min(self.next_poll).min(self.next_feed)
    }

    fn stats(&self) -> BackingStats {
        self.probe.backing().stats().unwrap()
    }

    fn callback(&mut self, tau: f64) {
        let n = self.spec.buffer;
        let rate = self.spec.rate as f64 * (1.0 + self.spec.dev_ppm * 1e-6);
        self.out.process(&mut self.buf, 2);
        let step = 48_000.0 / self.spec.rate as f64;
        let ramp = (self.spec.rate / 250) as u64;
        let mut seen = false;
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
            if let Some(e) = self.stats().sync_error_ms {
                self.servo.push((tau, e as f64));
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

/// 참 시각 `at` 뒤 가장 긴 무음이 끝난 시각(다시 맞춤의 소리 재개).
fn resumed_after(o: &Outcome, at: f64) -> f64 {
    let v: Vec<f64> = o.errs.iter().map(|e| e.0).filter(|t| *t >= at).collect();
    v.windows(2).max_by(|a, b| (a[1] - a[0]).total_cmp(&(b[1] - b[0]))).expect("소리가 없다")[1]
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

fn run(sc: &Scenario) -> Outcome {
    let mut net = Rng(sc.seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut a = SimPeer::new(sc.reference, &[], sc.seed.wrapping_mul(0xD1B5_4A32_D192_ED03));
    let mut b = SimPeer::new(sc.follower, &["ref"], sc.seed.wrapping_mul(0x94D0_49BB_1331_11EB));
    let mut pongs: VecDeque<(f64, f64, f64)> = VecDeque::new();
    // 피어 연결 0.3초 뒤부터 500 ms마다 Ping
    let mut next_ping = a.spec.start_us.max(b.spec.start_us) + 300_000.0;
    let mut events: VecDeque<Event> = sc.events.iter().copied().collect();
    // 따르는 쪽에 닿을 계획: (참 시각, 계획)
    let mut pending: Option<(f64, BackingTransport)> = None;
    let end = sc.secs * 1e6;
    loop {
        let ev = events.front().map_or(f64::INFINITY, |e| match e {
            Event::Play { at, .. } | Event::FollowerGap { at, .. } => *at,
        });
        let pong = pongs.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
        let plan = pending.as_ref().map_or(f64::INFINITY, |p| p.0);
        let tau = a.next().min(b.next()).min(next_ping).min(pong).min(ev).min(plan);
        if tau > end {
            break;
        }
        if tau == ev {
            match events.pop_front().unwrap() {
                Event::Play { pos, .. } => {
                    let now = a.clock(tau);
                    let back = a.probe.backing();
                    let c = back.plan_transport("sim", BackingAction::Play, Some(pos), now).unwrap();
                    let t = BackingTransport { playing: c.playing, pos_frames: c.pos_frames, start_us: c.start_us, ref_peer_id: None };
                    back.set_transport("sim", &t, now).unwrap();
                    // 따르는 쪽 엔진이 아직 안 켜졌으면 켜진 뒤(입장)
                    let at = (tau + sc.signal_us).max(b.spec.start_us + sc.signal_us);
                    pending = Some((at, BackingTransport { ref_peer_id: Some("ref".into()), ..t }));
                }
                Event::FollowerGap { len_us, .. } => b.gap = Some((tau, len_us)),
            }
        } else if tau == plan {
            let (_, t) = pending.take().unwrap();
            let now = b.clock(tau);
            b.probe.backing().set_transport("sim", &t, now).unwrap();
        } else if tau == next_ping {
            let d1 = (sc.one_way)(tau) + net.exp(sc.queue_us);
            let remote = a.clock(tau + d1);
            let d2 = (sc.one_way)(tau + d1) + net.exp(sc.queue_us);
            pongs.push_back((tau + d1 + d2, b.clock(tau), remote));
            next_ping = tau + 500_000.0;
        } else if tau == pong {
            let i = pongs.iter().position(|p| p.0 == pong).unwrap();
            let (arr, t0, remote) = pongs.remove(i).unwrap();
            assert!(b.probe.clock_sample("ref", t0, b.clock(arr), remote));
        } else if tau == a.next() {
            a.step(tau);
        } else {
            b.step(tau);
        }
    }
    Outcome { errs: align(&a.heard, &b.heard), stats: [a.stats(), b.stats()], servo: [a.servo, b.servo] }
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
    Scenario { reference, follower, one_way: lan, queue_us: 1_000.0, signal_us: 150_000.0, events: vec![Event::Play { at: 2e6, pos: 0 }], secs, seed: 1 }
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
#[derive(Clone, Copy, PartialEq)]
enum Case {
    /// 둘 다 켜자마자(1초) 재생 — 시간축이 기울기를 얻기 전에 시작한다.
    Start,
    /// 재생 중에 켠 따르는 쪽의 합류.
    Join,
    /// 따르는 쪽 장치가 50 ms 멈췄다 이어진다(다시 맞춤).
    Resync,
    /// 편도 지연이 20~35초에 15 ms 늘었다 돌아온다(대칭).
    RttStep,
    /// 큐잉 평균 4 ms(방향마다), 콜백 지터 1 ms — 나쁜 회선.
    Rough,
}

fn case_run(dev: (u32, usize, u32, usize), drift: (f64, f64, f64), case: Case, at_us: f64, secs: f64, seed: u64) -> (Outcome, f64) {
    let ((ra, ba, rb, bb), (da, db, clk)) = (dev, drift);
    let mut sc = scenario(peer(ra, ba, 0.0, da), peer(rb, bb, clk, db), secs);
    sc.seed = seed;
    sc.events = vec![Event::Play { at: 1e6, pos: 0 }];
    match case {
        Case::Start => {}
        Case::Join => sc.follower.start_us = at_us,
        Case::Resync => sc.events.push(Event::FollowerGap { at: at_us, len_us: 50_000.0 }),
        Case::RttStep => sc.one_way = rtt_step,
        Case::Rough => {
            sc.queue_us = 4_000.0;
            sc.reference.jitter_us = 1_000.0;
            sc.follower.jitter_us = 1_000.0;
        }
    }
    let o = run(&sc);
    let from = if case == Case::Resync { resumed_after(&o, at_us) } else { 0.0 };
    (o, from)
}

/// 켜자마자 재생·±500ppm 반대 부호·다른 레이트: 첫 소리부터 끝까지 2 ms 안이고, 다시 맞춤·언더런이 없다.
#[test]
fn opposite_500ppm_devices_stay_within_two_ms_from_the_first_sound() {
    for (dev, (_, da, db, clk)) in DEVICES.into_iter().zip([DRIFTS[2], DRIFTS[3]]) {
        let (o, _) = case_run(dev, (da, db, clk), Case::Start, 0.0, 14.0, 1);
        let mut t = Tally::default();
        t.add(&o, 0.0, f64::INFINITY);
        t.print("시작");
        let all = summarize(o.errs.iter().map(|e| e.1));
        assert!(o.errs.len() > 1000 && all.max <= ALIGN_MS, "{dev:?}: {all:?}");
        assert_eq!((t.resyncs, t.underruns), (0, 0), "{dev:?}");
    }
}

/// 재생 중 합류와 장치 공백 뒤 다시 맞춤: 소리가 난 순간부터 2 ms 안이다(설계 5절: 합류 1초, 다시 맞춤 0.6초 안).
#[test]
fn join_and_resync_land_within_two_ms() {
    for (case, at, settle) in [(Case::Join, 5e6, 1.0), (Case::Resync, 8e6, 0.6)] {
        let (_, da, db, clk) = DRIFTS[3];
        let (o, from) = case_run(DEVICES[0], (da, db, clk), case, at, 14.0, 2);
        assert!(o.errs.iter().any(|e| e.0 > at + 5e6), "소리가 이어지지 않는다");
        let s = o.settle_s(from, f64::INFINITY, ALIGN_MS);
        assert!(s <= settle, "2 ms 안에 머물기까지 {s:.2}초");
        // 다시 맞춤은 공백 한 번에 한두 번이다(뜀 감지가 두 창에 걸치면 사상이 두 번 움직인다). 합류에는 없다
        let n = o.stats[1].resyncs;
        assert!(if case == Case::Resync { (1..=2).contains(&n) } else { n == 0 }, "다시 맞춤 {n}");
    }
}

/// 조건 × 시작 방법마다 시드를 바꿔 돌린 정렬 오차(설계 2.5절 (6)·PR 수치). 나쁜 회선 줄은 "전부"에 넣지 않는다.
#[test]
#[ignore = "측정: cargo test --release -p band-engine --test backing_sync -- --ignored --nocapture (BAND_SYNC_SECS·BAND_SYNC_SEEDS)"]
fn alignment_table() {
    let (secs, seeds) = (env("BAND_SYNC_SECS", 60.0), env("BAND_SYNC_SEEDS", 8.0) as u64);
    println!("칸 = 평균 평균|e| p95 최대(ms), 전체 = 평균|e| p95 최대. 서보 = 기준 / 따르는 쪽(10초 뒤)");
    let mut total = Tally::default();
    for dev in DEVICES {
        for (name, da, db, clk) in DRIFTS {
            for (what, case, at) in
                [("시작", Case::Start, 0.0), ("합류", Case::Join, 25e6), ("다시 맞춤", Case::Resync, 30e6), ("RTT 계단", Case::RttStep, 0.0), ("나쁜 회선", Case::Rough, 0.0)]
            {
                let mut t = Tally::default();
                for seed in 1..=seeds {
                    let (o, from) = case_run(dev, (da, db, clk), case, at, secs, seed);
                    t.add(&o, from, f64::INFINITY);
                    if case != Case::Rough {
                        total.add(&o, from, f64::INFINITY);
                    }
                }
                t.print(&format!("{}/{}↔{}/{} {name} {what}", dev.0, dev.1, dev.2, dev.3));
            }
        }
    }
    total.print("전부(나쁜 회선 제외)");
    let all = summarize(total.phases.iter().flatten().copied());
    assert!(all.max <= ALIGN_MS, "정렬 최대 {:.3} ms", all.max);
}
