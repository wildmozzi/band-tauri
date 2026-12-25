//! P2-38 E3: 정렬 시뮬레이션의 나머지 — 10분 드리프트, 합류(재생 중·시작 직후·다시 맞추는 중·되풀이), 장치 공백(하나·묶음), 엔진 시계
//! 뜀과 회선 계단, 기준 피어 이탈과 넘김(설계 3.3절), 음원 스레드 멈칫. 뼈대는 `../backing_sync.rs`.
//!
//! 짧은 판(판정)은 기본 시험에, 표를 내는 긴 판은 `#[ignore]`다(릴리스로 손으로 — 씨앗 수 `BAND_SYNC_SEEDS`, 첫 씨앗
//! `BAND_SYNC_SEED0`). 결과와 원인은 설계 2.5절 (7).

use super::*;

/// 2.5절 (7)의 장치 드리프트(자기 벽시계 대비): 앞 넷은 `DRIFTS`, 뒤 둘은 시간축 기울기 한도(±1000ppm)를 넘는 장치.
const WIDE: [Drift; 6] = [DRIFTS[0], DRIFTS[1], DRIFTS[2], DRIFTS[3], ("±1200", 1200.0, -1200.0, 200.0), ("∓1200", -1200.0, 1200.0, -200.0)];

/// 재생을 누르는 때(참 시각 µs). 첫 소리는 1초 뒤다.
const PLAY: f64 = 1e6;

/// 켜자마자 기준이 재생을 누른 방. `kind`는 시나리오마다 다른 회선 난수를 준다.
fn room(dev: Device, drift: Drift, kind: f64, secs: f64, seed: u64) -> Scenario {
    let ((ra, ba, rb, bb), (_, da, db, clk)) = (dev, drift);
    let mut sc = scenario(peer(ra, ba, 0.0, da), peer(rb, bb, clk, db), secs);
    sc.seed = mix(&dev, &drift, 1000.0 + kind, seed);
    sc.events = vec![Event::Play { at: PLAY, pos: 0 }];
    sc
}

type Job = (Device, Drift, u64);

/// 장치 × 드리프트 × 씨앗.
fn jobs(drifts: &[Drift], default_seeds: u64) -> Vec<Job> {
    let (s0, n) = (env("BAND_SYNC_SEED0", 1.0) as u64, env("BAND_SYNC_SEEDS", default_seeds as f64) as u64);
    let mut v = Vec::new();
    for dev in DEVICES {
        for d in drifts {
            v.extend((s0..s0 + n).map(|s| (dev, *d, s)));
        }
    }
    v
}

impl Outcome {
    /// `[from, to)`의 정렬 오차(ms).
    fn within(&self, from: f64, to: f64) -> impl Iterator<Item = f64> + '_ {
        self.errs.iter().filter(move |e| e.0 >= from && e.0 < to).map(|e| e.1)
    }

    /// 한쪽이 `[from, to)`에 낸 무음의 합(ms).
    fn silence(&self, who: usize, from: f64, to: f64) -> f64 {
        self.silent[who].iter().filter(|e| e.0 >= from && e.0 < to).map(|e| e.1).sum()
    }
}

/// 값들의 요약 한 칸: `평균 / p95 / 최대`(절댓값).
fn cell(v: impl Iterator<Item = f64>) -> String {
    let s = summarize(v);
    format!("{:.3} / {:.3} / {:.3}", s.mean_abs, s.p95, s.max)
}

fn worst(v: impl Iterator<Item = f64>) -> f64 {
    v.fold(0.0, |m, x| m.max(x.abs()))
}

// ───────────────────────── 10분 드리프트 ─────────────────────────

#[test]
#[ignore = "측정: 10분 드리프트 ±100·±500·±1200ppm"]
fn ten_minute_drift_scan() {
    let secs = env("BAND_SYNC_SECS", 602.0);
    for drift in WIDE {
        for dev in DEVICES {
            let js: Vec<Job> = jobs(&[drift], 8).into_iter().filter(|j| j.0 == dev).collect();
            let r = par_map(&js, |&(dev, d, s)| run(&room(dev, d, 0.0, secs, s)));
            let over = r.iter().filter(|o| worst(o.within(0.0, f64::INFINITY)) > ALIGN_MS).count();
            let steady = |who: usize| cell(r.iter().flat_map(|o| o.servo[who].iter().filter(|e| e.0 > 12e6).map(|e| e.1)));
            let speed = |who: usize| r.iter().fold((0.0f64, 0.0f64), |m, o| (m.0.min(o.speed[who].0), m.1.max(o.speed[who].1)));
            let limited = |who: usize| r.iter().map(|o| o.stats[who].speed_limited as f64 * 256.0 / (secs * if who == 0 { dev.0 } else { dev.2 } as f64) * 100.0).fold(0.0, f64::max);
            let (va, vb) = (speed(0), speed(1));
            println!(
                "10분 {} {}/{}↔{}/{} | 전체 {} | 첫 1분 {} | 끝 1분 {} (평균 {:+.3}) | 2ms 넘음 {over}/{} | 서보 기준 {} 따르는 {} | 속도 {:+.0}~{:+.0} / {:+.0}~{:+.0}ppm | speedLimited 최대 {:.2}% / {:.2}% | 다시 맞춤 {} 언더런 {}",
                drift.0, dev.0, dev.1, dev.2, dev.3,
                cell(r.iter().flat_map(|o| o.within(0.0, f64::INFINITY))),
                cell(r.iter().flat_map(|o| o.within(0.0, 62e6))),
                cell(r.iter().flat_map(|o| o.within((secs - 60.0) * 1e6, f64::INFINITY))),
                summarize(r.iter().flat_map(|o| o.within((secs - 60.0) * 1e6, f64::INFINITY))).mean,
                r.len(), steady(0), steady(1), va.0, va.1, vb.0, vb.1, limited(0), limited(1),
                r.iter().flat_map(|o| &o.stats).map(|s| s.resyncs).sum::<u64>(),
                r.iter().flat_map(|o| &o.stats).map(|s| s.underrun_frames).sum::<u64>(),
            );
        }
    }
}

/// 따르는 쪽 서보 오차의 최대가 어디서 오는가: 따르는 쪽 장치(레이트·콜백 크기)와 회선 큐잉을 바꿔 가며 잰다.
#[test]
#[ignore = "측정: 따르는 쪽 서보 오차 최대 — 장치·큐잉별"]
fn servo_peak_scan() {
    let secs = env("BAND_SYNC_SECS", 302.0);
    for queue_us in [1_000.0, 0.0] {
        for fol in [(48_000u32, 128usize), (44_100, 441), (48_000, 480), (44_100, 128), (48_000, 1024)] {
            let dev: Device = (48_000, 128, fol.0, fol.1);
            let js: Vec<Job> = jobs(&DRIFTS, 4).into_iter().filter(|j| j.0 == DEVICES[0]).collect();
            let r = par_map(&js, |&(_, d, s)| {
                let mut sc = room(dev, d, 0.0, secs, s);
                sc.queue_us = queue_us;
                run(&sc)
            });
            let late = |o: &Outcome, who: usize| o.servo[who].iter().filter(|e| e.0 > 12e6).map(|e| e.1).collect::<Vec<_>>();
            let per: Vec<f64> = r.iter().map(|o| worst(late(o, 1).into_iter())).collect();
            let over = r.iter().map(|o| late(o, 1).windows(2).filter(|w| w[0].abs() <= 0.3 && w[1].abs() > 0.3).count()).sum::<usize>();
            println!(
                "서보 최대 큐잉 {queue_us} 따르는 쪽 {}/{} | 따르는 쪽 {} | 회별 최대 {:.2}~{:.2} | 0.3 넘은 횟수 {over} | 기준 {} | 정렬 {}",
                fol.0, fol.1, cell(r.iter().flat_map(|o| late(o, 1))), per.iter().copied().fold(f64::INFINITY, f64::min), worst(per.iter().copied()),
                cell(r.iter().flat_map(|o| late(o, 0))), cell(r.iter().flat_map(|o| o.within(12e6, f64::INFINITY))),
            );
        }
    }
}

// ───────────────────────── 합류 ─────────────────────────

/// 합류 하나의 결과.
#[derive(Clone, Copy)]
struct Joined {
    /// 켠 때(늦은 준비면 계획을 받은 때)부터 첫 소리까지(초).
    wait_s: f64,
    /// 첫 소리의 정렬 오차(ms)와 그 뒤의 최대.
    first: f64,
    max: f64,
    /// 첫 소리 뒤 2 ms 안에 머물기까지(초).
    settle_s: f64,
}

/// `[from, to)`에서 소리를 시작한 합류를 잰다.
fn joined(o: &Outcome, from: f64, to: f64) -> Joined {
    let t0 = o.first_sound(from);
    assert!(t0 < to, "{from}~{to}에 소리가 없다");
    let first = o.within(t0, to).next().unwrap();
    Joined { wait_s: (t0 - from) / 1e6, first, max: worst(o.within(t0, to)), settle_s: o.settle_s(from, to, ALIGN_MS) }
}

/// 나갔다 들어오기를 되풀이한다: `(나간 때, 다시 켠 때)`.
fn visits(n: usize, every_s: f64, off_s: f64) -> Vec<(f64, f64)> {
    (1..=n).map(|k| k as f64 * every_s * 1e6).map(|t| (t + 1e6, t + (1.0 + off_s) * 1e6)).collect()
}

fn revisit(sc: &mut Scenario, v: &[(f64, f64)]) {
    sc.events.extend(v.iter().map(|&(at, back)| Event::Leave { who: 1, at, back: Some(back) }));
}

#[test]
#[ignore = "측정: 합류 시각·다시 맞추는 중의 합류·되풀이 합류"]
fn late_join_scan() {
    // (이름, 길이 초, 시나리오를 고치는 법 → 잴 구간들)
    type Setup = fn(&mut Scenario) -> Vec<(f64, f64)>;
    let cases: [(&str, f64, Setup); 11] = [
        ("재생 누르기 0.5초 전에 켬", 20.0, |sc| { sc.follower.start_us = PLAY - 0.5e6; vec![(PLAY - 0.5e6, f64::INFINITY)] }),
        ("재생 누른 0.3초 뒤(첫 소리 전)", 20.0, |sc| { sc.follower.start_us = PLAY + 0.3e6; vec![(PLAY + 0.3e6, f64::INFINITY)] }),
        ("첫 소리 0.1초 뒤", 20.0, |sc| { sc.follower.start_us = PLAY + 1.1e6; vec![(PLAY + 1.1e6, f64::INFINITY)] }),
        ("재생 30초 뒤", 50.0, |sc| { sc.follower.start_us = 32e6; vec![(32e6, f64::INFINITY)] }),
        ("재생 5분 뒤", 322.0, |sc| { sc.follower.start_us = 302e6; vec![(302e6, f64::INFINITY)] }),
        ("늦은 준비(연결돼 있었음) 30초", 50.0, |sc| { sc.signal_us = 31e6; vec![(PLAY + 31e6, f64::INFINITY)] }),
        ("기준이 다시 맞추는 중(50 ms 공백)", 30.0, |sc| {
            sc.follower.start_us = 10e6;
            sc.events.push(Event::Gap { who: 0, at: 11.85e6, len_us: 50_000.0 });
            vec![(10e6, f64::INFINITY)]
        }),
        ("합류 직전 내 장치 50 ms 공백", 30.0, |sc| {
            sc.follower.start_us = 10e6;
            sc.events.push(Event::Gap { who: 1, at: 11.85e6, len_us: 50_000.0 });
            vec![(10e6, f64::INFINITY)]
        }),
        ("합류 직후 내 장치 50 ms 공백", 30.0, |sc| {
            sc.follower.start_us = 10e6;
            sc.events.push(Event::Gap { who: 1, at: 12.3e6, len_us: 50_000.0 });
            vec![(10e6, f64::INFINITY)]
        }),
        ("되풀이 10회(8초마다, 1초 뒤 복귀)", 92.0, |sc| {
            let v = visits(10, 8.0, 1.0);
            revisit(sc, &v);
            v.iter().map(|x| (x.1, x.1 + 7e6)).collect()
        }),
        ("되풀이 20회(4초마다, 0.2초 뒤 복귀)", 88.0, |sc| {
            let v = visits(20, 4.0, 0.2);
            revisit(sc, &v);
            v.iter().map(|x| (x.1, x.1 + 3.8e6)).collect()
        }),
    ];
    for (k, (name, secs, setup)) in cases.into_iter().enumerate() {
        let js = jobs(&DRIFTS, 32);
        let r = par_map(&js, |&(dev, d, s)| {
            let mut sc = room(dev, d, 10.0 + k as f64, secs, s);
            let spans = setup(&mut sc);
            let o = run(&sc);
            let gap = sc.events.iter().find(|e| matches!(e, Event::Gap { .. })).map(|g| back_within(&o, g.at()));
            (spans.iter().map(|&(a, b)| joined(&o, a, b)).collect::<Vec<_>>(), gap, o.stats.iter().map(|s| s.resyncs).sum::<u64>(), o.stats.iter().map(|s| s.underrun_frames).sum::<u64>())
        });
        let all: Vec<Joined> = r.iter().flat_map(|x| x.0.iter().copied()).collect();
        let wait = summarize(all.iter().map(|j| j.wait_s));
        println!(
            "합류 {name} | {}회 | 첫 소리까지 평균 {:.2} 최대 {:.2}s | 첫 소리 오차 {} | 합류별 최대 {} | 2ms 넘음 {} | 2ms 안에 머물기까지 최대 {:.2}s | {}다시 맞춤 {} 언더런 {}",
            all.len(), wait.mean, wait.max, cell(all.iter().map(|j| j.first)), cell(all.iter().map(|j| j.max)),
            all.iter().filter(|j| j.max > ALIGN_MS).count(), worst(all.iter().map(|j| j.settle_s)),
            r.iter().filter_map(|x| x.1).reduce(f64::max).map_or(String::new(), |g| format!("공백부터 2ms 안까지 최대 {g:.2}s | ")),
            r.iter().map(|x| x.2).sum::<u64>(), r.iter().map(|x| x.3).sum::<u64>(),
        );
    }
}

// ───────────────────────── 장치 공백 ─────────────────────────

/// 공백 묶음: `n`번, `every_ms`마다 `ms`씩.
fn burst(who: usize, at: f64, n: usize, every_ms: f64, ms: f64) -> impl Iterator<Item = Event> {
    (0..n).map(move |k| Event::Gap { who, at: at + k as f64 * every_ms * 1e3, len_us: ms * 1e3 })
}

/// (공백이 시작된 때부터 2 ms 안에 머물기까지 초, 소리가 돌아온 뒤 그때까지 초, 무음 ms, 다시 맞춤 수)
fn gap_result(o: &Outcome, who: usize, at: f64, last: f64) -> (f64, f64, f64, u64) {
    let back = back_within(o, last);
    let resumed = if o.stats[who].resyncs > 0 { resumed_after(o, last) } else { last };
    (back, (back - (resumed - last) / 1e6).max(0.0), o.silence(who, at, f64::INFINITY), o.stats[who].resyncs)
}

#[test]
#[ignore = "측정: 장치 공백 5·50·300 ms와 묶음"]
fn gap_burst_scan() {
    let at = 20e6;
    // (이름, 횟수, 간격 ms, 길이 ms)
    for (name, n, every, ms) in [
        ("5 ms 하나", 1, 0.0, 5.0),
        ("50 ms 하나", 1, 0.0, 50.0),
        ("300 ms 하나", 1, 0.0, 300.0),
        ("5 ms × 10 (0.1초마다)", 10, 100.0, 5.0),
        ("5 ms × 10 (0.5초마다)", 10, 500.0, 5.0),
        ("2 ms × 10 (0.5초마다)", 10, 500.0, 2.0),
        ("1.5 ms × 20 (0.5초마다)", 20, 500.0, 1.5),
        ("0.8 ms × 20 (0.5초마다)", 20, 500.0, 0.8),
        ("50 ms × 5 (0.4초마다)", 5, 400.0, 50.0),
        ("300 ms × 3 (1초마다)", 3, 1000.0, 300.0),
        ("5 ms × 60 (1초마다)", 60, 1000.0, 5.0),
    ] {
        for who in [0, 1] {
            let last = at + (n - 1) as f64 * every * 1e3;
            let js = jobs(&DRIFTS, 8);
            let r = par_map(&js, |&(dev, d, s)| {
                let mut sc = room(dev, d, 30.0 + ms + every + n as f64 * 7.0 + who as f64 * 0.5, last / 1e6 + 50.0, s);
                sc.events.extend(burst(who, at, n, every, ms));
                let o = run(&sc);
                let before = o.stats[1 - who].resyncs;
                (gap_result(&o, who, at, last), before, o.stats[who].underrun_frames)
            });
            let (b, a, m) = (summarize(r.iter().map(|x| x.0 .0)), summarize(r.iter().map(|x| x.0 .1)), summarize(r.iter().map(|x| x.0 .2)));
            println!(
                "공백 {name} {} | 마지막 공백부터 2ms 안까지 평균 {:.2} 최대 {:.2}s | 소리가 돌아온 뒤 최대 {:.2}s | 무음 평균 {:.0} 최대 {:.0} ms | 다시 맞춤 {}~{}회 (상대 {}) | 언더런 최대 {}프레임",
                ["기준", "따르는 쪽"][who], b.mean, b.max, a.max, m.mean, m.max,
                r.iter().map(|x| x.0 .3).min().unwrap(), r.iter().map(|x| x.0 .3).max().unwrap(), r.iter().map(|x| x.1).sum::<u64>(), r.iter().map(|x| x.2).max().unwrap(),
            );
        }
    }
}

// ───────────────────────── 시계 뜀·회선 계단 ─────────────────────────

/// `at` 뒤의 (2 ms 안에 머물기까지 초, 0.5 ms 안에 머물기까지 초, 오차 최대, 끝 10초의 평균, 두 기기의 다시 맞춤 수, 두 기기의 무음 ms)
fn step_result(o: &Outcome, at: f64, end: f64) -> [f64; 6] {
    let stay = |limit: f64| o.errs.iter().filter(|e| e.0 >= at && e.1.abs() > limit).map(|e| (e.0 - at) / 1e6).next_back().unwrap_or(0.0);
    [
        stay(ALIGN_MS),
        stay(0.5),
        worst(o.within(at, end)),
        summarize(o.within(end - 10e6, end)).mean,
        o.stats.iter().map(|s| s.resyncs).sum::<u64>() as f64,
        o.silence(0, at, end) + o.silence(1, at, end),
    ]
}

fn print_steps(name: &str, r: &[[f64; 6]]) {
    let f = |k: usize| summarize(r.iter().map(|x| x[k]));
    let (b, h, m, end, n, sil) = (f(0), f(1), f(2), f(3), f(4), f(5));
    println!(
        "{name} | 2ms 안까지 평균 {:.1} 최대 {:.1}s | 0.5ms 안까지 평균 {:.1} 최대 {:.1}s | 오차 최대 평균 {:.2} 최대 {:.2} ms | 끝 10초 평균 {:+.2} ms | 다시 맞춤 평균 {:.1} 최대 {:.0}회 | 무음 평균 {:.0} 최대 {:.0} ms",
        b.mean, b.max, h.mean, h.max, m.mean, m.max, end.mean, n.mean, n.max, sil.mean, sil.max,
    );
}

#[test]
#[ignore = "측정: 엔진 시계 뜀 ±0.5·2·10·50 ms"]
fn clock_jump_scan() {
    let (at, secs) = (30e6, 150.0);
    for who in [1usize, 0] {
        for ms in [0.5, -0.5, 2.0, -2.0, 10.0, -10.0, 50.0, -50.0] {
            let js = jobs(&DRIFTS, 8);
            let r = par_map(&js, |&(dev, d, s)| {
                let mut sc = room(dev, d, 50.0 + ms + who as f64 * 0.25, secs, s);
                sc.events.push(Event::ClockJump { who, at, us: ms * 1e3 });
                step_result(&run(&sc), at, secs * 1e6)
            });
            print_steps(&format!("시계 뜀 {} {ms:+} ms", ["기준", "따르는 쪽"][who]), &r);
        }
    }
}

#[test]
#[ignore = "측정: 회선 지연 계단(대칭·한 방향)"]
fn route_step_scan() {
    let (at, secs) = (30e6, 90.0);
    let forever = f64::INFINITY;
    for (name, out, back, to) in [
        ("편도 양쪽 +15 ms, 15초 뒤 복귀", 15.0, 15.0, 45e6),
        ("편도 양쪽 +15 ms, 계속", 15.0, 15.0, forever),
        ("편도 양쪽 +50 ms, 계속", 50.0, 50.0, forever),
        ("한 방향 +2 ms(내 → 기준), 계속", 2.0, 0.0, forever),
        ("한 방향 +4 ms(내 → 기준), 계속", 4.0, 0.0, forever),
        ("한 방향 +4 ms(기준 → 나), 계속", 0.0, 4.0, forever),
        ("한 방향 +10 ms(내 → 기준), 15초 뒤 복귀", 10.0, 0.0, 45e6),
        ("한 방향 +50 ms(내 → 기준), 계속", 50.0, 0.0, forever),
    ] {
        let js = jobs(&DRIFTS, 8);
        let r = par_map(&js, |&(dev, d, s)| {
            let mut sc = room(dev, d, 120.0 + out * 3.0 + back + to.min(1e9) / 1e9, secs, s);
            sc.detours = vec![Detour { from: at, to, out_us: out * 1e3, back_us: back * 1e3, cut: false }];
            step_result(&run(&sc), at, secs * 1e6)
        });
        print_steps(&format!("회선 {name}"), &r);
    }
}

/// 한 방향 지연이 `on`초 올랐다 내리기를 `period`초마다 되풀이한다(20초부터 끝까지).
fn waver(sc: &mut Scenario, ms: f64, on: f64, period: f64, secs: f64) {
    let mut from = 20.0;
    while from < secs {
        sc.detours.push(Detour { from: from * 1e6, to: (from + on) * 1e6, out_us: ms * 1e3, back_us: 0.0, cut: false });
        from += period;
    }
}

/// 두 방향의 지연이 **반대로** 오르내린다(경로가 통째로 바뀐다 — 20초부터 끝까지): `on`초 동안 가는 쪽이 `out` ms 길고, 나머지
/// 동안은 오는 쪽이 `back` ms 길다(가는 쪽 +out · 오는 쪽 −back과 같다). 왕복은 `out − back`만 바뀌고 오프셋 표본은
/// `(out + back) / 2` 움직여, 시계 추정이 시계 뜀과 가를 수 없다(PR #368 리뷰 M1).
fn waver_opposite(sc: &mut Scenario, out: f64, back: f64, on: f64, period: f64, secs: f64) {
    sc.detours.push(Detour { from: 0.0, to: 20e6, out_us: 0.0, back_us: back * 1e3, cut: false });
    let mut from = 20.0;
    while from < secs {
        sc.detours.push(Detour { from: from * 1e6, to: (from + on) * 1e6, out_us: out * 1e3, back_us: 0.0, cut: false });
        sc.detours.push(Detour { from: (from + on) * 1e6, to: (from + period) * 1e6, out_us: 0.0, back_us: back * 1e3, cut: false });
        from += period;
    }
}

/// PR #359 리뷰 M1: 한 방향 지연이 오르내리는 회선(다른 트래픽이 한쪽 큐를 채웠다 비운다). 지연이 줄 때마다 시계 추정이 다시
/// 시작하면 그때마다 음원을 다시 맞추는데 정렬은 나아지지 않는다(한 방향 변화는 원리상 볼 수 없다).
#[test]
#[ignore = "측정: 한 방향 지연이 오르내리는 회선"]
fn wavering_delay_scan() {
    let secs = 130.0;
    for (ms, on, period) in [(2.0, 20.0, 40.0), (3.0, 20.0, 40.0), (5.0, 20.0, 40.0), (5.0, 10.0, 20.0), (5.0, 6.0, 30.0), (10.0, 10.0, 20.0), (10.0, 20.0, 40.0)] {
        let js = jobs(&DRIFTS, 4);
        let r = par_map(&js, |&(dev, d, s)| {
            let mut sc = room(dev, d, 400.0 + ms * 3.0 + on + period / 100.0, secs, s);
            waver(&mut sc, ms, on, period, secs);
            step_result(&run(&sc), 20e6, secs * 1e6)
        });
        print_steps(&format!("한 방향 +{ms} ms, {on}초 올랐다 내림({period}초 주기)"), &r);
    }
    // PR #368 리뷰 M1: 두 방향이 반대로 바뀐다 — 시계 뜀으로 읽혀 바뀔 때마다 다시 맞추지 않는지
    for (out, back, on, period) in [(3.0, 3.0, 10.0, 20.0), (3.0, 3.0, 20.0, 40.0), (2.0, 1.0, 10.0, 20.0), (5.0, 1.0, 20.0, 40.0), (1.0, 1.0, 10.0, 20.0)] {
        let js = jobs(&DRIFTS, 4);
        let r = par_map(&js, |&(dev, d, s)| {
            let mut sc = room(dev, d, 450.0 + out * 3.0 + back + on + period / 100.0, secs, s);
            waver_opposite(&mut sc, out, back, on, period, secs);
            step_result(&run(&sc), 20e6, secs * 1e6)
        });
        print_steps(&format!("가는 쪽 +{out} · 오는 쪽 −{back} ms, {on}초마다 바뀜({period}초 주기)"), &r);
    }
}

/// P2-38-CS 서보 후속 2의 세 경우(설계 2.5절 (10)): 연결 직후(시계 추정이 점 8개를 모으기 전)의 시계 뜀, 작은 뜀(±1~3 ms), 한 방향
/// 지연이 줄어든 때. 잰 구간은 사건부터 끝까지다.
#[test]
#[ignore = "측정: 연결 직후의 시계 뜀 · 작은 시계 뜀 · 한 방향 지연 감소"]
fn jump_followup_scan() {
    let secs = 70.0;
    let scan = |name: String, kind: f64, at: f64, setup: &(dyn Fn(&mut Scenario) + Sync)| {
        let js = jobs(&DRIFTS, 8);
        let r = par_map(&js, |&(dev, d, s)| {
            let mut sc = room(dev, d, kind, secs, s);
            setup(&mut sc);
            step_result(&run(&sc), at, secs * 1e6)
        });
        print_steps(&name, &r);
    };
    // 연결은 0.3초, 첫 소리는 2초
    for at in [2.5e6, 4.5e6, 6.5e6] {
        for who in [1usize, 0] {
            for ms in [10.0, -10.0] {
                let name = format!("연결 직후 시계 뜀 {:.1}초 {} {ms:+} ms", at / 1e6, ["기준", "따르는 쪽"][who]);
                scan(name, 300.0 + at / 1e6 + ms + who as f64 * 0.25, at, &|sc| sc.events.push(Event::ClockJump { who, at, us: ms * 1e3 }));
            }
        }
    }
    let at = 30e6;
    for who in [1usize, 0] {
        for ms in [1.0, -1.0, 2.0, -2.0, 3.0, -3.0, 10.0, -10.0] {
            let name = format!("작은 시계 뜀 {} {ms:+} ms", ["기준", "따르는 쪽"][who]);
            scan(name, 350.0 + ms + who as f64 * 0.25, at, &|sc| sc.events.push(Event::ClockJump { who, at, us: ms * 1e3 }));
        }
    }
    for (name, out, back) in [("내 → 기준 −10 ms", 10.0, 0.0), ("기준 → 나 −10 ms", 0.0, 10.0), ("내 → 기준 −20 ms", 20.0, 0.0), ("내 → 기준 −5 ms", 5.0, 0.0)] {
        // 처음부터 한 방향이 길었다가 `at`에 줄어든다
        scan(format!("한 방향 지연 감소 {name}"), 400.0 + out * 3.0 + back, at, &|sc| {
            sc.detours = vec![Detour { from: 0.0, to: at, out_us: out * 1e3, back_us: back * 1e3, cut: false }]
        });
    }
}

/// P2-38 서보 후속 3: 시계 추정이 다시 시작한 뒤 고른 회선의 규칙을 쉬는 동안(60초)의 두 번째 사건. 30초째 따르는 쪽 시계가
/// +2 ms 뛰고(다시 시작 한 번), 그 `gap`초 뒤에 또 뛰거나 연결 때부터 올라 있던 한 방향 지연이 준다. 마지막 둘은 쉼이 그대로
/// 걸려야 하는 경우다 — 30초째 오른 한 방향 지연이 15초 뒤 내린다. 잰 구간은 두 번째 사건부터 끝까지다.
#[test]
#[ignore = "측정: 다시 시작한 뒤 쉬는 동안의 두 번째 시계 뜀 · 한 방향 지연 감소"]
fn rest_scan() {
    let (first, secs) = (30e6, 80.0);
    let scan = |name: String, kind: f64, at: f64, setup: &(dyn Fn(&mut Scenario) + Sync)| {
        let js = jobs(&DRIFTS, 8);
        let r = par_map(&js, |&(dev, d, s)| {
            let mut sc = room(dev, d, kind, secs, s);
            setup(&mut sc);
            step_result(&run(&sc), at, secs * 1e6)
        });
        print_steps(&name, &r);
    };
    for gap in [15.0, 4.0] {
        let at = first + gap * 1e6;
        for who in [1usize, 0] {
            for ms in [2.0, -2.0, 3.0, -3.0, 5.0] {
                let name = format!("+2 ms 뜀 {gap}초 뒤 시계 뜀 {} {ms:+} ms", ["기준", "따르는 쪽"][who]);
                scan(name, 500.0 + gap + ms + who as f64 * 0.25, at, &|sc| {
                    sc.events.push(Event::ClockJump { who: 1, at: first, us: 2_000.0 });
                    sc.events.push(Event::ClockJump { who, at, us: ms * 1e3 });
                });
            }
        }
        for out in [5.0, 10.0] {
            scan(format!("+2 ms 뜀 {gap}초 뒤 한 방향 지연 감소 −{out} ms"), 520.0 + gap + out, at, &|sc| {
                sc.events.push(Event::ClockJump { who: 1, at: first, us: 2_000.0 });
                sc.detours = vec![Detour { from: 0.0, to: at, out_us: out * 1e3, back_us: 0.0, cut: false }];
            });
        }
    }
    for out in [5.0, 10.0] {
        let at = first + 15e6;
        scan(format!("30초째 오른 한 방향 +{out} ms가 15초 뒤 내림"), 540.0 + out, at, &|sc| {
            sc.detours = vec![Detour { from: first, to: at, out_us: out * 1e3, back_us: 0.0, cut: false }];
        });
    }
}

/// P2-38 서보 후속 3: ±1 · ±1.5 ms 시계 뜀(30초째)을 회선의 큐잉 평균별로. 다른 훑기의 회선은 큐잉 평균 1 ms라 1 ms 뜀이
/// 표본의 흩어짐에 묻힌다 — 고른 회선(0.3 ms)에서 얼마나 빨리 따라가는지는 여기서 본다.
#[test]
#[ignore = "측정: ±1 · ±1.5 ms 시계 뜀, 큐잉 평균 0.3 · 1 ms"]
fn small_jump_scan() {
    let (at, secs) = (30e6, 70.0);
    for queue_us in [300.0, 1_000.0] {
        for who in [1usize, 0] {
            for ms in [1.0, -1.0, 1.5, -1.5] {
                let js = jobs(&DRIFTS, 8);
                let r = par_map(&js, |&(dev, d, s)| {
                    let mut sc = room(dev, d, 560.0 + ms + who as f64 * 0.25 + queue_us / 1e3, secs, s);
                    sc.queue_us = queue_us;
                    sc.events.push(Event::ClockJump { who, at, us: ms * 1e3 });
                    step_result(&run(&sc), at, secs * 1e6)
                });
                print_steps(&format!("큐잉 {} ms 시계 뜀 {} {ms:+} ms", queue_us / 1e3, ["기준", "따르는 쪽"][who]), &r);
            }
        }
    }
}

// ───────────────────────── 기준 이탈·넘김 ─────────────────────────

/// 서버의 어림(설계 3.3절): 반영한 때부터 지난 시간에서 시작 여유 1초를 뺀 위치(트랙 프레임). 조작·이탈 모두 `signal_us / 2` 뒤에 서버에 닿는다.
fn server_pos(pos: u64, play_at: f64, left_at: f64) -> u64 {
    pos + (((left_at - play_at) / 1e3 - 1000.0).max(0.0) * 48.0) as u64
}

/// 기준이 나가 서버가 멈추고, 남은 사람이 다시 누르고, 옛 기준이 새 엔진으로 돌아와 따르는 쪽이 된다.
fn handoff(dev: Device, drift: Drift, left: f64, press: f64, back: f64, secs: f64, seed: u64) -> Scenario {
    let mut sc = room(dev, drift, 200.0 + back / 1e6, secs, seed);
    sc.both_ways = true;
    sc.events.push(Event::Leave { who: 0, at: left, back: Some(back) });
    sc.events.push(Event::ServerPause { at: left + sc.signal_us / 2.0, pos: server_pos(0, PLAY, left) });
    sc.events.push(Event::PlayBy { who: 1, at: press, pos: None });
    sc
}

#[test]
#[ignore = "측정: 기준 이탈 뒤 속도 유지, 회선 끊김, 기준 넘김"]
fn reference_loss_scan() {
    let at = 30e6;
    // 피어를 잃은 뒤 하던 속도로 잇는 동안(서버의 일시정지가 올 때까지) 벌어지는 양
    let js = jobs(&DRIFTS, 32);
    let r = par_map(&js, |&(dev, d, s)| {
        let mut sc = room(dev, d, 210.0, 62.0, s);
        sc.events.push(Event::LoseRef { at });
        let o = run(&sc);
        let e0 = summarize(o.within(at - 0.2e6, at)).mean;
        ([0.5, 1.0, 3.0, 10.0, 30.0].map(|t| summarize(o.within(at + t * 1e6 - 0.1e6, at + t * 1e6 + 0.1e6)).mean - e0), o.silence(1, at, f64::INFINITY), o.stats[1].resyncs)
    });
    for (k, t) in [0.5, 1.0, 3.0, 10.0, 30.0].into_iter().enumerate() {
        println!("기준 잃고 {t}초 | 벌어진 양 {} ms", cell(r.iter().map(|x| x.0[k])));
    }
    println!("기준 잃음 무음 최대 {:.0} ms, 다시 맞춤 {}", worst(r.iter().map(|x| x.1)), r.iter().map(|x| x.2).sum::<u64>());

    // 회선만 끊김(피어는 남는다): 추정을 앞으로 이어 쓰다가 돌아온다
    for cut_s in [2.0, 5.0, 15.0, 30.0] {
        let end = at + cut_s * 1e6;
        let r = par_map(&js, |&(dev, d, s)| {
            let mut sc = room(dev, d, 220.0 + cut_s, 60.0 + cut_s, s);
            sc.detours = vec![Detour { from: at, to: end, out_us: 0.0, back_us: 0.0, cut: true }];
            let o = run(&sc);
            (worst(o.within(at, end)), worst(o.within(end, f64::INFINITY)), back_within(&o, end), o.silence(1, at, f64::INFINITY), o.stats[1].resyncs)
        });
        println!(
            "회선 끊김 {cut_s}초 | 끊긴 동안 회별 최대 {} | 돌아온 뒤 {} | 2ms 안까지 최대 {:.1}s | 무음 최대 {:.0} ms | 다시 맞춤 {}",
            cell(r.iter().map(|x| x.0)), cell(r.iter().map(|x| x.1)), worst(r.iter().map(|x| x.2)), worst(r.iter().map(|x| x.3)), r.iter().map(|x| x.4).sum::<u64>()
        );
    }

    // 기준이 나감 → 서버가 일시정지 → 남은 사람이 재생 → 옛 기준이 새 엔진으로 합류
    for (name, press, back) in [("돌아온 뒤 누름", 38e6, 33e6), ("누른 뒤 돌아옴", 33e6, 38e6), ("엔진만 다시 시작(1초), 1.5초 뒤 누름", 32.5e6, 31e6)] {
        let r = par_map(&js, |&(dev, d, s)| {
            let sc = handoff(dev, d, at, press, back, 70.0, s);
            let o = run(&sc);
            // 남은 사람이 멈추기 직전에 듣던 위치와 서버 어림의 차(ms, + = 앞으로 건너뜀)
            let heard = o.heard[1].iter().rfind(|h| h.0 < press).unwrap();
            let Some(Event::ServerPause { pos, .. }) = sc.events.iter().copied().find(|e| matches!(e, Event::ServerPause { .. })) else { unreachable!() };
            let skip = ((pos as f64 - heard.1 + COARSE as f64 / 2.0).rem_euclid(COARSE as f64) - COARSE as f64 / 2.0) / 48.0;
            // 나간 때부터 남은 사람이 멈추기까지
            let stop = (heard.0 - at) / 1e3;
            (joined(&o, press.max(back), f64::INFINITY), skip, stop, o.stats.iter().map(|s| s.resyncs).sum::<u64>())
        });
        println!(
            "기준 넘김 {name} | {}회 | 첫 소리까지 최대 {:.2}s | 첫 소리 오차 {} | 회별 최대 {} | 2ms 넘음 {} | 이탈 → 멈춤 최대 {:.0} ms | 서버 어림 − 들은 위치 평균 {:+.0} 최대 {:.0} ms | 다시 맞춤 {}",
            r.len(), worst(r.iter().map(|x| x.0.wait_s)), cell(r.iter().map(|x| x.0.first)), cell(r.iter().map(|x| x.0.max)),
            r.iter().filter(|x| x.0.max > ALIGN_MS).count(), worst(r.iter().map(|x| x.2)), r.iter().map(|x| x.1).sum::<f64>() / r.len() as f64, worst(r.iter().map(|x| x.1)), r.iter().map(|x| x.3).sum::<u64>()
        );
    }

    // 재생 중 따르던 사람이 이동을 눌러 기준이 바뀐다(둘 다 방에 있다)
    let r = par_map(&js, |&(dev, d, s)| {
        let mut sc = room(dev, d, 240.0, 60.0, s);
        sc.both_ways = true;
        sc.events.push(Event::PlayBy { who: 1, at, pos: Some(48_000 * 100) });
        joined(&run(&sc), at + 0.5e6, f64::INFINITY)
    });
    println!("재생 중 다른 사람이 이동 | 누른 뒤 첫 소리 최대 {:.2}s | 첫 소리 오차 {} | 회별 최대 {}", 0.5 + worst(r.iter().map(|x| x.wait_s)), cell(r.iter().map(|x| x.first)), cell(r.iter().map(|x| x.max)));
}

// ───────────────────────── 이동·곡 끝·스레드 멈칫 ─────────────────────────

#[test]
#[ignore = "측정: 시그널링 지연별 이동, 곡 끝, 음원 스레드 멈칫"]
fn seek_end_and_stall_scan() {
    for ms in [150.0, 500.0, 900.0, 1500.0] {
        let at = 20e6;
        let r = par_map(&jobs(&DRIFTS, 16), |&(dev, d, s)| {
            let mut sc = room(dev, d, 300.0 + ms, 40.0, s);
            sc.signal_us = ms * 1e3;
            sc.events.push(Event::Play { at, pos: 48_000 * 200 });
            joined(&run(&sc), at + ms * 1e3 + 0.2e6, f64::INFINITY)
        });
        println!("이동 시그널링 {ms} ms | 누른 뒤 첫 소리 최대 {:.2}s | 첫 소리 오차 {} | 회별 최대 {}", worst(r.iter().map(|x| x.wait_s)) + ms / 1e3 + 0.2, cell(r.iter().map(|x| x.first)), cell(r.iter().map(|x| x.max)));
    }
    let r = par_map(&jobs(&DRIFTS, 16), |&(dev, d, s)| {
        let mut sc = room(dev, d, 310.0, 25.0, s);
        sc.track_frames = 20 * 48_000;
        let o = run(&sc);
        assert!(o.stats.iter().all(|s| s.state == BackingState::Ended), "{:?}", o.stats);
        let end = |who: usize| o.heard[who].last().unwrap().0;
        ((end(1) - end(0)) / 1e3, worst(o.within(0.0, f64::INFINITY)))
    });
    println!("곡 끝 | 두 기기가 끝난 때의 차 {} ms(관측 간격 = 콜백 하나) | 정렬 회별 최대 {}", cell(r.iter().map(|x| x.0)), cell(r.iter().map(|x| x.1)));

    // 음원 스레드가 10초 동안 1초마다 멈춘다(웹뷰·GPU 경합 흉내)
    for ms in [50.0, 120.0, 200.0, 400.0] {
        let r = par_map(&jobs(&DRIFTS, 4), |&(dev, d, s)| {
            let mut sc = room(dev, d, 320.0 + ms, 130.0, s);
            sc.events.extend((0..10).map(|k| Event::Stall { who: 1, at: 20e6 + k as f64 * 1e6, len_us: ms * 1e3 }));
            let o = run(&sc);
            let half = [(0.0, 25e6), (25e6, 31e6), (31e6, f64::INFINITY)].map(|(a, b)| o.silence(1, a, b));
            let lead = &o.lead[1];
            let relaxed = lead.last().unwrap();
            (half, lead.iter().map(|l| l.1).max().unwrap(), *relaxed, worst(o.within(0.0, f64::INFINITY)), o.stats[1].resyncs)
        });
        println!(
            "스레드 멈칫 {ms} ms × 10 | 무음 앞 5번 최대 {:.0} ms, 뒤 5번 최대 {:.0} ms, 그 뒤 {:.0} ms | 앞서 채우기 최대 {} ms → 끝 {} ms({:.0}초째) | 정렬 회별 최대 {} | 다시 맞춤 {}",
            worst(r.iter().map(|x| x.0[0])), worst(r.iter().map(|x| x.0[1])), worst(r.iter().map(|x| x.0[2])),
            r.iter().map(|x| x.1).max().unwrap(), r.iter().map(|x| x.2 .1).max().unwrap(), worst(r.iter().map(|x| x.2 .0 / 1e6)),
            cell(r.iter().map(|x| x.3)), r.iter().map(|x| x.4).sum::<u64>()
        );
    }
}

// ───────────────────────── 짧은 판(기본 시험) ─────────────────────────

fn all_within(o: &Outcome, from: f64, to: f64, what: &str) {
    let s = summarize(o.within(from, to));
    assert!(s.max > 0.0 && s.max <= ALIGN_MS, "{what}: {s:?}");
}

/// 드리프트가 쌓이지 않는다(10분 판의 짧은 짝): ±500ppm 40초에 다시 맞춤·언더런이 없고, 기준 쪽은 서보 오차 0.3 ms 안이며 속도 한도에
/// 닿지 않는다. 끝 10초의 평균이 0 근처다.
#[test]
fn drift_does_not_accumulate() {
    let o = run(&room(DEVICES[0], DRIFTS[3], 0.0, 40.0, 3));
    all_within(&o, 0.0, f64::INFINITY, "±500ppm 40초");
    assert!(o.stats.iter().all(|s| s.resyncs == 0 && s.underrun_frames == 0), "{:?}", o.stats);
    assert!(worst(o.servo[0].iter().filter(|e| e.0 > 12e6).map(|e| e.1)) <= 0.3 && o.stats[0].speed_limited == 0, "{:?}", o.stats[0]);
    assert!(summarize(o.within(30e6, f64::INFINITY)).mean.abs() < 0.5);
}

/// 콜백이 긴 따르는 쪽(48k/1024 = 21 ms)도 서보 오차가 0.3 ms 안이다(P2-38-CS 서보 후속, 설계 2.5절 (9)). 전에는 시간축이 150 ms 창의
/// 관측 7개가 모두 늦은 때마다(10여 초에 한 번) 공백으로 읽어 다시 시작했고, 그때마다 사상이 0.4~0.7 ms 떴다 내려왔다 — 이 회에서 최대 0.6 ms대.
#[test]
fn long_callbacks_do_not_shake_the_follower() {
    let o = run(&room((48_000, 128, 48_000, 1024), DRIFTS[0], 0.0, 40.0, 2));
    all_within(&o, 0.0, f64::INFINITY, "48k/1024 40초");
    let peak = worst(o.servo[1].iter().filter(|e| e.0 > 12e6).map(|e| e.1));
    assert!(peak <= 0.3 && o.stats.iter().all(|s| s.resyncs == 0), "따르는 쪽 서보 오차 최대 {peak:.3} ms, {:?}", o.stats);
}

/// 한도 밖 장치(±1200ppm): `speedLimited`로 드러나고, 다시 맞추기를 되풀이하지 않으며, 벌어진 것이 다시 준다(10분 판에서는 1분쯤 뒤
/// 2 ms 안 — 설계 2.5절 (7)).
#[test]
fn devices_beyond_the_limit_are_reported_and_do_not_loop() {
    let o = run(&room(DEVICES[0], WIDE[4], 0.0, 30.0, 1));
    assert!(o.stats.iter().all(|s| s.resyncs == 0 && s.speed_limited > 1000), "{:?}", o.stats);
    let (peak, end) = (worst(o.within(0.0, f64::INFINITY)), worst(o.within(28e6, f64::INFINITY)));
    assert!(peak < 10.0 && end < 0.7 * peak, "최대 {peak:.2} ms, 28초 뒤 {end:.2} ms");
}

/// 나갔다 들어오기를 되풀이해도(새 엔진·새 시계 추정) 매번 2 ms 안에서 시작한다.
#[test]
fn repeated_joins_land_within_two_ms_every_time() {
    let mut sc = room(DEVICES[0], DRIFTS[0], 18.0, 15.0, 1);
    let v = visits(3, 3.5, 0.2);
    revisit(&mut sc, &v);
    let o = run(&sc);
    for (_, back) in v {
        let j = joined(&o, back, back + 3.3e6);
        assert!((0.6..1.0).contains(&j.wait_s) && j.max <= ALIGN_MS, "{back}: {:.2}초, 최대 {:.2} ms", j.wait_s, j.max);
    }
}

/// 작은 공백이 이어져도 쌓이지 않는다: 2 ms 공백 8번(0.5초마다) 뒤 2초 안에 2 ms 안. 따로 보던 때는 10번 뒤 약 34초가 걸렸다(`gap_burst_scan`).
/// 따르는 쪽과 기준 쪽(`who` 0) 둘 다 본다. 다시 맞춤(이어 붙이기, 무음 없음)은 공백마다 한 번까지다 — 문턱이 4 ms이던 때는 합이 넘을
/// 때만이라 1~4회였다.
#[test]
fn a_burst_of_small_gaps_does_not_pile_up() {
    let (at, n) = (6e6, 8);
    let last = at + (n - 1) as f64 * 0.5e6;
    for who in [1, 0] {
        let mut sc = room(DEVICES[0], DRIFTS[2], 31.0, 14.0, 1);
        sc.events.extend(burst(who, at, n, 500.0, 2.0));
        let o = run(&sc);
        let back = back_within(&o, last);
        assert!(back <= 2.0, "{who}: 마지막 공백 뒤 {back:.2}초");
        let peak = worst(o.within(at, f64::INFINITY));
        let (other, hit) = (&o.stats[1 - who], &o.stats[who]);
        assert!(peak < 8.0 && other.resyncs == 0 && (1..=n as u64).contains(&hit.resyncs), "{who}: 최대 {peak:.2} ms, {hit:?}");
        assert_eq!(o.silence(who, at, f64::INFINITY), 0.0, "{who}: 무음");
    }
}

/// PR #359 리뷰 M1: 한 방향 지연이 오르내리는 회선에서 지연이 줄 때마다 다시 맞추지 않는다. 거르기 문턱(4 ms) 아래의 오르내림은
/// 다시 맞춤 0회이고 최대 오차는 그 절반 남짓(원리상 볼 수 없는 몫)이다 — e049f92c는 +5 ms 20초/40초 주기에서 130초에 3회씩 다시
/// 맞췄다. 긴 판은 `wavering_delay_scan`(develop과 같다: 다시 맞춤 0회, 최대 2.32·3.23·3.78 ms).
#[test]
fn a_wavering_one_way_delay_does_not_cause_resyncs() {
    // (ms, 올라 있는 초, 주기 초, 최대 오차 한도 ms — 잰 값 +0.3)
    for (ms, on, period, limit) in [(3.0, 10.0, 20.0, 2.6), (5.0, 10.0, 20.0, 3.6)] {
        let secs = 75.0;
        let mut sc = room(DEVICES[0], DRIFTS[1], 400.0 + ms, secs, 1);
        waver(&mut sc, ms, on, period, secs);
        let o = run(&sc);
        let r = step_result(&o, 20e6, secs * 1e6);
        assert!(r[4] == 0.0 && r[5] == 0.0, "+{ms} ms: 다시 맞춤 {}회, 무음 {} ms, {:?}", r[4], r[5], o.stats);
        assert!(r[2] <= limit, "+{ms} ms: 최대 오차 {:.2} ms", r[2]);
    }
}

/// PR #368 리뷰 M1: 두 방향의 지연이 반대로 오르내리는 회선(가는 쪽 +3 · 오는 쪽 −3 ms가 10초마다)은 시계 뜀과 가를 수 없지만,
/// 바뀔 때마다 다시 맞추지는 않는다 — 시계 뜀으로 본 다시 시작은 처음 두 번까지다(`JUMP_LIMIT_US`). 고치기 전에는 130초에
/// 시계 추정이 12회 다시 시작했다. 긴 판은 `wavering_delay_scan`.
#[test]
fn a_line_whose_directions_change_oppositely_does_not_keep_resyncing() {
    let secs = 130.0;
    let mut sc = room(DEVICES[0], DRIFTS[1], 450.0, secs, 1);
    waver_opposite(&mut sc, 3.0, 3.0, 10.0, 20.0, secs);
    let o = run(&sc);
    let r = step_result(&o, 20e6, secs * 1e6);
    assert!(r[4] <= 4.0 && r[5] == 0.0, "다시 맞춤 {}회, 무음 {} ms, {:?}", r[4], r[5], o.stats);
}

/// 엔진 시계가 10 ms 뛰면 시계 추정이 다시 시작하는 대로(약 1초) 다시 맞춰 2 ms 안으로 돌아온다 — 전에는 ±300ppm으로 27~32초를 따라갔다
/// (P2-38-CS 서보 후속, 설계 2.5절 (9)). 회선이 한 방향으로만 4 ms 늘어도 어긋남은 그 절반(원리상 볼 수 없다)으로 묶이고 다시 맞추지
/// 않는다. 긴 판은 `clock_jump_scan`·`route_step_scan`.
#[test]
fn clock_and_route_steps_stay_bounded() {
    // 뜀은 시계 추정이 거르기를 시작한 뒤(점 8개 = 연결 뒤 약 8초)여야 다시 시작으로 잡힌다
    let at = 12e6;
    for who in [1, 0] {
        let mut sc = room(DEVICES[0], DRIFTS[1], 51.0, 20.0, 1);
        sc.events.push(Event::ClockJump { who, at, us: 10_000.0 });
        let o = run(&sc);
        let (peak, back) = (worst(o.within(at, f64::INFINITY)), back_within(&o, at));
        // 뛴 쪽은 자기 시간축이 공백으로 읽어 한 번, 따르는 쪽은 시계 추정이 다시 시작할 때 한 번
        let n = o.stats.iter().map(|s| s.resyncs).sum::<u64>();
        assert!((5.0..11.0).contains(&peak) && back < 2.5 && (1..=2).contains(&n), "{who}: 최대 {peak:.2} ms, {back:.2}초, {:?}", o.stats);
        assert!(worst(o.within(at + 4e6, f64::INFINITY)) < 1.0, "{who}: 4초 뒤");
    }

    let at = 6e6;
    let mut sc = room(DEVICES[0], DRIFTS[1], 121.0, 20.0, 1);
    sc.detours = vec![Detour { from: at, to: f64::INFINITY, out_us: 4_000.0, back_us: 0.0, cut: false }];
    let o = run(&sc);
    let peak = worst(o.within(at, f64::INFINITY));
    assert!((1.5..4.0).contains(&peak) && o.stats[1].resyncs == 0, "최대 {peak:.2} ms, {:?}", o.stats[1]);
}

/// P2-38-CS 서보 후속 2(설계 2.5절 (10))의 세 경우가 무음 없이 2~3초 안에 돌아온다. 긴 판은 `jump_followup_scan`.
/// - 연결 직후(시계 추정이 점 8개를 모으기 전)의 10 ms 시계 뜀: 전에는 뜀으로 세지 않아 20~30초였다.
/// - ±2 ms 시계 뜀: 전에는 0.5 ms 안까지 15~17초였다.
/// - 한 방향 지연이 10 · 5 ms 줄어든 때: 전에는 4~13초이거나 무음 97 ms 한 번이었다.
#[test]
fn early_jumps_small_jumps_and_delay_drops_recover_without_silence() {
    let check = |name: &str, kind: f64, at: f64, within: [f64; 2], setup: &dyn Fn(&mut Scenario)| {
        for seed in 1..=2 {
            let mut sc = room(DEVICES[0], DRIFTS[1], kind, at / 1e6 + 12.0, seed);
            setup(&mut sc);
            let o = run(&sc);
            let r = step_result(&o, at, f64::INFINITY);
            assert!(r[0] <= within[0] && r[1] <= within[1], "{name} 씨앗 {seed}: 2 ms 안까지 {:.2}초, 0.5 ms 안까지 {:.2}초, {:?}", r[0], r[1], o.stats);
            assert!(r[5] == 0.0 && o.stats.iter().all(|s| s.underrun_frames == 0), "{name} 씨앗 {seed}: 무음 {:.0} ms, {:?}", r[5], o.stats);
        }
    };
    // 잰 값(씨앗 1·2): 2 ms 안까지 0.8~2.1초, 0.5 ms 안까지 0.8~2.1초(연결 직후 한 회만 4.6초)
    for (who, ms) in [(1, 10.0), (0, -10.0), (0, 10.0)] {
        check(&format!("연결 직후 {who} {ms:+} ms"), 301.0, 4.5e6, [2.5, 5.5], &|sc| sc.events.push(Event::ClockJump { who, at: 4.5e6, us: ms * 1e3 }));
    }
    for (who, ms) in [(0, 2.0), (1, -2.0)] {
        check(&format!("작은 뜀 {who} {ms:+} ms"), 351.0, 12e6, [2.0, 2.5], &|sc| sc.events.push(Event::ClockJump { who, at: 12e6, us: ms * 1e3 }));
    }
    for (out, back) in [(10.0, 0.0), (0.0, 10.0), (5.0, 0.0)] {
        check(&format!("한 방향 지연 감소 {out} · {back} ms"), 401.0, 12e6, [2.5, 2.5], &|sc| {
            sc.detours = vec![Detour { from: 0.0, to: 12e6, out_us: out * 1e3, back_us: back * 1e3, cut: false }]
        });
    }
}

/// 기준이 나가면(설계 3.3절) 서버의 일시정지가 올 때까지 하던 속도로 무음 없이 잇고, 남은 사람이 다시 누르면 그 사람이 기준이 되며, 새
/// 엔진으로 돌아온 옛 기준은 그 시계에 2 ms 안으로 합류한다.
#[test]
fn the_remaining_player_becomes_the_reference() {
    let (left, press, back) = (5e6, 6.5e6, 6e6);
    let o = run(&handoff(DEVICES[0], DRIFTS[2], left, press, back, 14.0, 1));
    all_within(&o, 0.0, left, "넘기기 전");
    let stopped = o.heard[1].iter().rfind(|h| h.0 < press).unwrap().0;
    assert!((left + 0.1e6..left + 0.3e6).contains(&stopped), "{stopped}");
    let j = joined(&o, press, f64::INFINITY);
    assert!(j.max <= ALIGN_MS && j.wait_s < 2.0, "{:.2}초, 최대 {:.2} ms", j.wait_s, j.max);
    // 남은 사람은 누른 지 1초 뒤에 이어 듣는다(기준을 기다리지 않는다)
    let again = o.heard[1].iter().find(|h| h.0 > press).unwrap().0;
    assert!((again - press - 1e6).abs() < 0.05e6, "{again}");

    let mut sc = room(DEVICES[0], DRIFTS[2], 211.0, 10.0, 1);
    sc.events.push(Event::LoseRef { at: left });
    let o = run(&sc);
    all_within(&o, 0.0, left + 2e6, "기준을 잃고 2초");
    assert!(!o.stats[1].synced && o.silence(1, left, f64::INFINITY) == 0.0 && o.stats[1].resyncs == 0, "{:?}", o.stats[1]);
}

/// 앞서 채우는 양: 스레드가 자꾸 멈추면 250 ms까지 올라가고, 조용해지면 기본값(100 ms)까지만 되돌린다.
#[test]
fn lead_grows_on_stalls_and_relaxes_to_the_base() {
    let mut p = Solo::new(TRACK_FRAMES);
    p.run(2.5, 4);
    p.follow(0, 1.0);
    p.run(0.5, 4);
    let lead = |p: &Solo| p.probe.backing().lead_ms();
    assert_eq!(lead(&p), 100);
    for _ in 0..9 {
        p.stall(0.4);
        p.run(0.2, 4);
    }
    assert_eq!(lead(&p), 250);
    let t = BackingTransport { playing: false, pos_frames: 0, start_us: None, ref_peer_id: None };
    p.probe.backing().set_transport("sim", &t, p.now).unwrap();
    p.run(100.0, 4);
    assert_eq!(lead(&p), 100);
}
