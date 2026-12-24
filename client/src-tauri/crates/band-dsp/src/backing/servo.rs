//! 음원 속도 서보(P2-38 E2b, 설계 2.5절 (3)): 피드포워드 + 남은 오차에만 PI.
//!
//! 블록마다 `e = p*(F) − x`(트랙 프레임)를 잰다. `F` = 그 블록의 첫 장치 프레임, `p*(F)` = 귀 시각 사상(`EarMap`)과 계획
//! (`Transport`)이 말하는 위치, `x` = 리샘플러가 센 그 블록 첫 출력 샘플의 위치. 비율은 `R0 × (1 + c)`다:
//! - `R0` = 사상의 기울기(명목 비율 × 장치 기울기 × 기준 시계 기울기). 드리프트의 대부분은 여기서 없어진다.
//! - `c` = `clamp(KP·e' + KI·∫e', ±CORR_MAX)`, `e'` = 불감대를 뺀 오차.
//!
//! 루프에 지연이 없다: `x`는 정확한 값이고 `e`는 지금 만드는 블록 자신의 오차다(앞서 채우는 양은 사상을 앞으로 잇는 거리일 뿐).
//! 남는 것은 사상의 잡음·계단이고, 이득은 그것을 얼마나 천천히 따를지를 정한다. 값은 2피어 시뮬레이션
//! (`band-engine/tests/backing_sync.rs`)으로 확인했다 — 비례 0.5~4배, 적분 0.5~2배에서 정렬 오차가 거의 같다(설계 2.5절 (6)).
//!
//! 오차가 생기는 까닭은 둘이고 다르게 다룬다(#301 리뷰 M2, 설계 2.5절 (6)·(9)):
//! - **사상이 이어지지 않게 움직인 때** — 장치 공백(내 시간축이 직접 잡아 다시 시작한다)과 기준 시계 추정의 다시 시작(`ClockSync`가 뜀으로
//!   보고 창을 비웠다, P2-38-CS 서보 후속): 세대가 오르고 움직인 양(`EarMap::jump_us`)이 실려 온다. 진짜로 밀린 것이므로
//!   빨리 돌아온다 — 움직인 양이 1.5 ms를 넘으면 바로 다시 맞추고, 1~1.5 ms면 돌아올 때까지 보정 한도를 ±1000ppm(약 1.7센트)으로
//!   올린다. 다시 맞추기는 이제 무음이 아니라 한 블록에 걸친 이어 붙이기라(`feeder::splice`, 서보 후속 2 — 설계 2.5절 (10))
//!   문턱을 4 → 1.5 ms로 내렸다: 2~4 ms를 ±1000ppm으로 따라가면 2~4초가 걸린다. 보는 것은 **움직인 양**이지 전체 오차가
//!   아니다: 콜백 지터로 세대만 오른 순간에 기준 시계 추정이 마침 그만큼 틀려 있으면 공백이 없는데도 자리를 옮긴다(#301 재리뷰 M3).
//!   작은 공백이 이어지면 앞 공백에서 다 돌아오기 전의 것은 더해서 본다(E3 — 따로 보면 작은 공백 여럿이 쌓인 것을 평소 한도로
//!   수십 초 동안 따라간다).
//! - **기준 시계 추정의 평소 움직임**(새 표본을 고르며 생기는 계단): 움직인 양에 들지 않는다. 잡음일 때가 많아 ±300ppm으로 천천히 따르고
//!   20 ms를 넘을 때만 다시 맞춘다. 여기에 위 값을 쓰면 나쁜 회선에서 무음만 되풀이되고 정렬은 나아지지 않는다. 추정이 **다시 시작한**
//!   때만 위의 길로 간다 — 서로 맞는 어긋난 표본 8개가 이어져야 하므로 고르게 거친 회선에서는 생기지 않는다(`clock.rs`). 전에는 그
//!   움직임(±10 ms 시계 뜀)을 ±300ppm으로 27~32초 동안 따라갔다.
//!
//! 세대가 오른 것만으로는 아무것도 하지 않는다.

use super::plan::{EarMap, Transport};
use super::varispeed::TrackPos;
use super::TRACK_RATE;

/// 비례 이득(트랙 프레임당 비율): 시정수 1초(≈ 20.8ppm/프레임).
const KP: f64 = 1.0 / TRACK_RATE;
/// 적분 이득(트랙 프레임·초당 비율): 비례의 1/10초.
const KI: f64 = KP / 10.0;
/// 불감대(트랙 프레임, 약 10 µs).
const DEADBAND: f64 = 0.5;
/// PI 보정 한도(비율).
const CORR_MAX: f64 = 300e-6;
/// 이보다 큰 오차(트랙 프레임, 20 ms)는 속도로 따라잡지 않고 다시 맞춘다.
const RESYNC_FRAMES: f64 = 0.020 * TRACK_RATE;
/// 장치 공백·시계 추정의 다시 시작이 사상을 이만큼 넘게 움직였으면(µs) 다시 맞춘다. 남은 오차도 이만큼 넘을 때만이다
/// (`GAP_RESYNC_FRAMES`, 트랙 프레임). 다시 맞추기가 앞서 채운 양만큼의 무음이던 때는 4 ms였다.
const GAP_RESYNC_US: f64 = 1_500.0;
const GAP_RESYNC_FRAMES: f64 = GAP_RESYNC_US * 1e-6 * TRACK_RATE;
/// 이보다 작게 움직인 것은 공백으로 치지 않는다(µs) — 지터로 다시 시작한 때의 움직임은 대개 이 안이다.
const GAP_MIN_US: f64 = 1_000.0;
/// 뜀 하나가 세대를 두 번 올릴 수 있어(짧은 창 둘이 75 ms 엇갈림, `timeline.rs`) 이 안의 움직임은 더해서 본다(초).
const GAP_JOIN_S: f64 = 0.3;
/// 공백에서 돌아오는 동안의 PI 보정 한도(비율)와, 다 돌아온 것으로 보는 오차(트랙 프레임, 0.5 ms).
const GAP_CORR_MAX: f64 = 1000e-6;
const GAP_DONE_FRAMES: f64 = 0.0005 * TRACK_RATE;
/// 공백 회복이 이보다 오래 걸리면(트랙 초) 남은 오차는 공백 탓이 아니라고 보고 평소 한도로 돌아간다.
const GAP_MAX_S: f64 = 5.0;

/// 블록 하나의 판단.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ServoStep {
    /// 이 블록의 비율(장치 프레임당 트랙 프레임).
    pub ratio: f64,
    /// 이 블록 첫 샘플의 오차 `p* − x`(트랙 프레임, 양수 = 뒤처졌다).
    pub err_frames: f64,
    /// PI 보정이 한도에 닿았다.
    pub limited: bool,
    /// 오차가 20 ms(장치 공백·시계 추정의 다시 시작이 사상을 1.5 ms 넘게 움직인 직후면 1.5 ms — 앞 공백에서 돌아오는 중이면 그때부터 움직인 합으로 본다)를 넘었다: 이 블록부터 `p*`로 옮긴다(`reset`도 부른다).
    pub resync: bool,
}

/// 서보 상태.
#[derive(Debug, Clone, Default)]
pub struct Servo {
    /// `∫e' dt`(트랙 프레임·초).
    integral: f64,
    /// 마지막 블록의 사상 세대(장치 시간축 + 기준 시계 추정의 다시 시작)와 `jump_us`(흐름의 첫 블록 전에는 None).
    seen: Option<(u32, f64)>,
    /// 이어진 다시 시작들이 사상을 움직인 양(µs)과 마지막 것에서 지난 시간(초).
    moved_us: f64,
    moved_ago_s: f64,
    /// 공백 회복을 시작한 뒤 사상이 움직인 양의 합(µs). 다 돌아오면 다음 공백부터 새로 센다.
    owed_us: f64,
    /// 공백에서 돌아오는 중이면 남은 시간(초). 0이면 평소.
    recover_s: f64,
}

impl Servo {
    pub fn new() -> Self {
        Self::default()
    }

    /// 새 흐름(시작·이동·다시 맞추기): 적분을 버린다. 장치·기준 시계의 기울기는 사상에 있으므로 잃는 것이 없다.
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// 장치 프레임 `frame`부터 `out_frames`개를 낼 블록의 비율. `x` = 리샘플러의 지금 위치. `map.synced`일 때만 부른다 —
    /// 기준을 잃은 동안에는 부르지 않고 마지막 비율로 잇는다(적분도 멈춘다).
    pub fn step(&mut self, map: &EarMap, plan: &Transport, frame: u64, x: TrackPos, out_frames: usize) -> ServoStep {
        let r0 = map.feedforward_ratio();
        let e = plan.track_pos(map, frame as f64) - x.as_f64();
        let dt = out_frames as f64 * map.b_us * 1e-6;
        self.moved_ago_s += dt;
        let mut gap = false;
        if let Some((_, jump_us)) = self.seen.replace((map.generation, map.jump_us)).filter(|s| s.0 != map.generation) {
            if self.moved_ago_s > GAP_JOIN_S {
                self.moved_us = 0.0;
            }
            let moved = map.jump_us - jump_us;
            self.moved_us += moved;
            self.moved_ago_s = 0.0;
            self.owed_us = if self.recover_s > 0.0 { self.owed_us + moved } else { self.moved_us };
            // 앞 공백과의 합은 이번 것도 공백일 때만 본다: 돌아오는 중에 지터로 세대만 오른 것(움직임 1 ms 이하)에 끊지 않는다(PR #303 리뷰 M1).
            gap = self.moved_us.abs() > GAP_RESYNC_US || (self.moved_us.abs() > GAP_MIN_US && self.owed_us.abs() > GAP_RESYNC_US);
            if self.moved_us.abs() > GAP_MIN_US {
                self.recover_s = GAP_MAX_S;
            }
        }
        if e.abs() > if gap { GAP_RESYNC_FRAMES } else { RESYNC_FRAMES } {
            return ServoStep { ratio: r0, err_frames: e, limited: false, resync: true };
        }
        let e1 = e - e.clamp(-DEADBAND, DEADBAND);
        let next = self.integral + e1 * dt;
        let want = KP * e1 + KI * next;
        self.recover_s = if e.abs() < GAP_DONE_FRAMES { 0.0 } else { (self.recover_s - dt).max(0.0) };
        let max = if self.recover_s > 0.0 { GAP_CORR_MAX } else { CORR_MAX };
        let c = want.clamp(-max, max);
        // 한도에 닿은 동안에는 적분을 멈춘다(와인드업 방지). 한도에서 멀어지는 쪽은 받는다.
        if want == c || e1 * want < 0.0 {
            self.integral = next;
        }
        ServoStep { ratio: r0 * (1.0 + c), err_frames: e, limited: want != c, resync: false }
    }
}

#[cfg(test)]
mod tests {
    use super::super::alloc_probe;
    use super::super::varispeed::{Varispeed, BLOCK_FRAMES};
    use super::*;

    fn map(a_us: f64, slope_ppm: f64) -> EarMap {
        EarMap { a_us, b_us: 1e6 / 48_000.0 * (1.0 + slope_ppm * 1e-6), f0: 0, synced: true, generation: 0, jump_us: 0.0 }
    }

    const PLAN: Transport = Transport { playing: true, pos_frames: 0, start_us: 0.0 };

    /// 사상 `at(F)`를 따라 `secs`초 돌린 뒤 블록마다의 (오차, 보정 ppm, 한도).
    fn run(secs: f64, at: impl Fn(u64) -> EarMap) -> Vec<(f64, f64, bool)> {
        let mut s = Servo::new();
        let mut x = PLAN.track_pos(&at(0), 0.0);
        let mut out = Vec::new();
        let mut f = 0u64;
        while (f as f64) < secs * 48_000.0 {
            let m = at(f);
            let st = s.step(&m, &PLAN, f, TrackPos::from_f64(x), BLOCK_FRAMES);
            assert!(!st.resync, "프레임 {f}: 오차 {}", st.err_frames);
            out.push((st.err_frames, (st.ratio / m.feedforward_ratio() - 1.0) * 1e6, st.limited));
            x += st.ratio * BLOCK_FRAMES as f64;
            f += BLOCK_FRAMES as u64;
        }
        out
    }

    /// 사상이 직선이면(드리프트 포함) 피드포워드만으로 오차 0이고 보정하지 않는다.
    #[test]
    fn straight_map_needs_no_correction() {
        for ppm in [0.0, 500.0, -1500.0] {
            let r = run(60.0, |_| map(0.0, ppm));
            assert!(r.iter().all(|(e, c, l)| e.abs() < 0.01 && *c == 0.0 && !l), "{ppm}");
        }
    }

    /// 1 ms 계단은 한도(±300ppm)로 약 3초에 따라잡고, 지나침은 작고, 다시 커지지 않는다.
    #[test]
    fn one_ms_step_is_absorbed_within_the_limit() {
        let r = run(30.0, |f| map(if f < 48_000 { 0.0 } else { 1000.0 }, 0.0));
        let at = |sec: f64| r[(sec * 48_000.0 / BLOCK_FRAMES as f64) as usize];
        assert!((at(1.1).0 - 48.0).abs() < 2.0 && at(1.1).2, "계단 직후: {:?}", at(1.1));
        assert!((at(1.1).1 - 300.0).abs() < 1e-6);
        assert!(at(5.0).0.abs() < 12.0, "4초 뒤 {:?}", at(5.0));
        let over = r.iter().map(|x| x.0).fold(0.0f64, f64::min);
        assert!(over > -8.0, "지나침 {over}프레임");
        assert!(r[r.len() / 2..].iter().all(|x| x.0.abs() < 5.0), "15초 뒤에는 0.1 ms 안");
    }

    /// 사상의 기울기가 200ppm 틀려 있으면(시간축이 기울기를 얻기 전) 적분이 메운다. 한도 안이라 포화되지 않는다.
    #[test]
    fn integral_removes_a_slope_error() {
        // 발행한 사상은 기울기 0이라고 말하지만 절편이 200ppm으로 흐른다
        let r = run(90.0, |f| EarMap { a_us: f as f64 * 1e6 / 48_000.0 * (1.0 + 200e-6), f0: f, ..map(0.0, 0.0) });
        let last = r[r.len() - 1];
        assert!(last.0.abs() < 1.0 && (last.1 - 200.0).abs() < 5.0, "{last:?}");
        assert!(r.iter().all(|x| x.0.abs() < 12.0 && !x.2), "가장 큰 오차 0.25 ms 안");
    }

    /// 20 ms를 넘으면 다시 맞추라고 하고, 세대가 오른 것만으로는 아무것도 하지 않는다.
    #[test]
    fn resync_only_on_large_error_not_on_generation() {
        let mut s = Servo::new();
        let st = s.step(&EarMap { generation: 9, ..map(0.0, 0.0) }, &PLAN, 0, TrackPos::from_frames(0), BLOCK_FRAMES);
        assert_eq!((st.resync, st.ratio), (false, 1.0));
        assert!(!s.step(&EarMap { generation: 9, ..map(19_900.0, 0.0) }, &PLAN, 0, TrackPos::from_frames(0), BLOCK_FRAMES).resync);
        for a in [20_100.0, -20_100.0] {
            assert!(s.step(&EarMap { generation: 9, ..map(a, 0.0) }, &PLAN, 0, TrackPos::from_frames(0), BLOCK_FRAMES).resync, "{a}");
        }
    }

    /// 한도에 오래 닿아 있어도 적분이 쌓이지 않는다: 오차가 없어지면 바로 놓는다.
    #[test]
    fn integral_does_not_wind_up_at_the_limit() {
        let mut s = Servo::new();
        for _ in 0..2000 {
            assert!(s.step(&map(15_000.0, 0.0), &PLAN, 0, TrackPos::from_frames(0), BLOCK_FRAMES).limited);
        }
        let st = s.step(&map(0.0, 0.0), &PLAN, 0, TrackPos::from_frames(0), BLOCK_FRAMES);
        assert!((st.ratio - 1.0).abs() < 1e-6, "{st:?}");
    }

    /// 입력 한도의 합(장치 1000 + 기준 1000 + 공백 회복 중 PI 1000ppm)에서도 리샘플러가 비율을 자르지 않는다.
    #[test]
    fn input_limits_never_saturate_the_resampler() {
        let mut v = Varispeed::new(44_100).unwrap();
        let mut s = Servo::new();
        let m = EarMap { a_us: 10_000.0, b_us: 1e6 / 44_100.0 * 1.001 * 1.001, f0: 0, synced: true, generation: 0, jump_us: 0.0 };
        // 세대가 오르고 오차가 1.5 ms 아래여야 회복 한도로 간다
        let x = TrackPos::from_f64(PLAN.track_pos(&m, 0.0) - 65.0);
        s.step(&m, &PLAN, 0, x, BLOCK_FRAMES);
        let st = s.step(&EarMap { generation: 1, jump_us: 1_400.0, ..m }, &PLAN, 0, x, BLOCK_FRAMES);
        assert!(st.limited && !st.resync);
        let ppm = (st.ratio / v.nominal_ratio() - 1.0) * 1e6;
        assert!((2990.0..=3004.0).contains(&ppm), "{ppm}");
        v.set_ratio(st.ratio);
        assert!((v.ratio() / st.ratio - 1.0).abs() < 3e-6, "{} {}", v.ratio(), st.ratio);
        let before = alloc_probe::count();
        for f in 0..1000 {
            s.step(&m, &PLAN, f, TrackPos::from_frames(f as i64), BLOCK_FRAMES);
        }
        assert_eq!(alloc_probe::count(), before, "서보는 할당하지 않는다");
    }

    /// 장치 공백(세대 +1): 1.5 ms 아래면 ±1000ppm으로 1초 남짓에 0.5 ms 안으로 돌아오고, 넘으면 다시 맞춘다. 세대가 그대로인 같은 크기의
    /// 계단(기준 시계 추정)은 ±300ppm으로만 따른다. 세대만 오르고 사상이 그대로면 아무 일도 없다.
    #[test]
    fn detected_gap_recovers_fast_but_clock_steps_do_not() {
        let gap = |ms: f64, g: u32| move |f: u64| EarMap { generation: if f < 48_000 { 0 } else { g }, jump_us: if f < 48_000 || g == 0 { 0.0 } else { ms * 1e3 }, ..map(if f < 48_000 { 0.0 } else { ms * 1e3 }, 0.0) };
        // 오차가 0.5 ms를 넘은 시간(초)
        let outside = |r: &[(f64, f64, bool)]| r.iter().filter(|x| x.0.abs() > 24.0).count() as f64 * BLOCK_FRAMES as f64 / 48_000.0;
        let peak = |r: &[(f64, f64, bool)]| r.iter().map(|x| x.1.abs()).fold(0.0, f64::max);
        let (fast, slow) = (run(20.0, gap(1.4, 1)), run(20.0, gap(1.4, 0)));
        assert!(outside(&fast) < 1.3 && (peak(&fast) - 1000.0).abs() < 1e-6, "{} {}", outside(&fast), peak(&fast));
        assert!(outside(&slow) > 2.5 && (peak(&slow) - 300.0).abs() < 1e-6, "{} {}", outside(&slow), peak(&slow));
        assert!(fast[(10.0 * 48_000.0 / BLOCK_FRAMES as f64) as usize].0.abs() < 12.0, "지나침");
        assert!(run(5.0, gap(0.0, 7)).iter().all(|x| x.1 == 0.0));

        for (ms, gens, resync) in [(1.4, 1, false), (1.6, 1, true), (4.1, 1, true), (4.1, 0, false), (19.0, 0, false), (20.1, 0, true)] {
            let mut s = Servo::new();
            let x = TrackPos::from_f64(PLAN.track_pos(&map(0.0, 0.0), 0.0));
            assert!(!s.step(&map(0.0, 0.0), &PLAN, 0, x, BLOCK_FRAMES).resync);
            let m = EarMap { generation: gens, jump_us: gens as f64 * ms * 1e3, ..map(ms * 1e3, 0.0) };
            assert_eq!(s.step(&m, &PLAN, 0, x, BLOCK_FRAMES).resync, resync, "{ms} ms 세대 +{gens}");
        }
    }

    /// #301 재리뷰 M3: 보는 것은 전체 오차가 아니라 공백이 사상을 움직인 양이다. 기준 시계 추정이 4.5 ms 틀린 채 지터로 세대만 오르면
    /// (움직임 0 또는 0.5 ms) 다시 맞추지도, 빨리 따라가지도 않는다. 뜀 하나가 둘로 나뉘어 오면 더해서 보고, 멀리 떨어진 것은 더하지 않는다.
    #[test]
    fn fast_resync_needs_a_real_jump_not_just_a_large_error() {
        let x = TrackPos::from_f64(PLAN.track_pos(&map(0.0, 0.0), 0.0));
        let step = |s: &mut Servo, err_us: f64, generation: u32, jump_us: f64| s.step(&EarMap { generation, jump_us, ..map(err_us, 0.0) }, &PLAN, 0, x, BLOCK_FRAMES);
        for noise_us in [0.0, 500.0, -500.0] {
            let mut s = Servo::new();
            step(&mut s, 4_500.0, 0, 100.0);
            let st = step(&mut s, 4_500.0, 1, 100.0 + noise_us);
            assert!(!st.resync && (st.ratio - 1.0).abs() <= CORR_MAX + 1e-12, "{noise_us}: {st:?}");
        }
        // 2.4 ms 공백이 1.2 + 1.2 ms로 나뉘어 75 ms 사이로 온다
        let mut s = Servo::new();
        step(&mut s, 0.0, 0, 0.0);
        assert!(!step(&mut s, 1_200.0, 1, 1_200.0).resync);
        for _ in 0..14 {
            assert!(!step(&mut s, 1_200.0, 1, 1_200.0).resync);
        }
        assert!(step(&mut s, 2_400.0, 2, 2_400.0).resync);
        // 1초 떨어진 1.2 ms 둘: 첫째에서 다 돌아왔으면 다른 일이고, 돌아오는 중이면 더해서 본다(E3)
        for (between_us, resync) in [(0.0, false), (800.0, true)] {
            let mut s = Servo::new();
            step(&mut s, 0.0, 0, 0.0);
            step(&mut s, 1_200.0, 1, 1_200.0);
            for _ in 0..190 {
                assert!(!step(&mut s, between_us, 1, 1_200.0).resync);
            }
            assert_eq!(step(&mut s, 2_000.0, 2, 2_400.0).resync, resync, "{between_us}");
        }
        // 회복하는 중이라도 지터로 세대만 오르면(움직임이 작다) 큰 오차에 끊지 않는다
        let mut s = Servo::new();
        step(&mut s, 0.0, 0, 0.0);
        step(&mut s, 1_200.0, 1, 1_200.0);
        for g in 2..12 {
            assert!(!step(&mut s, 6_000.0, g, 1_200.0 + (g % 2) as f64 * 200.0).resync, "{g}");
        }
    }

    /// PR #303 리뷰 M1: 작은 공백 뒤 돌아오는 중이라 합(`owed`)이 문턱(1.5 ms)을 넘어 있어도, 기준 시계 추정이 계단으로 움직여 오차가
    /// 문턱을 넘은 때 지터로 세대만 오르면(움직임 0) 다시 맞추지 않는다. 합은 이번 것도 공백일 때만 본다.
    #[test]
    fn a_generation_bump_while_recovering_from_a_burst_does_not_resync() {
        let x = TrackPos::from_f64(PLAN.track_pos(&map(0.0, 0.0), 0.0));
        let step = |s: &mut Servo, err_us: f64, generation: u32, jump_us: f64| s.step(&EarMap { generation, jump_us, ..map(err_us, 0.0) }, &PLAN, 0, x, BLOCK_FRAMES);
        let mut s = Servo::new();
        step(&mut s, 0.0, 0, 0.0);
        // 1.4 ms 공백(회복 시작), 0.4초 뒤 0.9 ms 더(1 ms 아래라 공백으로 치지 않지만 합에는 든다): 합 2.3 ms
        assert!(!step(&mut s, 1_400.0, 1, 1_400.0).resync);
        for _ in 0..75 {
            assert!(!step(&mut s, 1_000.0, 1, 1_400.0).resync);
        }
        assert!(!step(&mut s, 1_000.0, 2, 2_300.0).resync);
        for _ in 0..75 {
            assert!(!step(&mut s, 1_000.0, 2, 2_300.0).resync);
        }
        assert!(s.recover_s > 0.0 && s.owed_us > GAP_RESYNC_US, "돌아오는 중이고 합이 문턱을 넘어야 리뷰의 경우다: {s:?}");
        // 추정이 계단으로 움직여 오차 2.6 ms, 그때 지터로 세대만 오른다
        assert!(!step(&mut s, 2_600.0, 2, 2_300.0).resync);
        assert!(!step(&mut s, 2_600.0, 3, 2_300.0).resync);
    }

    /// 서보 한 걸음의 비용(블록마다 한 번).
    #[test]
    #[ignore = "측정용: cargo test -p band-dsp --release --lib backing::servo::tests::cpu_bench -- --ignored --nocapture"]
    fn cpu_bench() {
        const N: u64 = 2_000_000;
        let mut s = Servo::new();
        let m = map(0.0, 137.0);
        let t0 = std::time::Instant::now();
        let mut acc = 0.0;
        for k in 0..N {
            let f = k % 4096 * BLOCK_FRAMES as u64;
            let x = PLAN.track_pos(&m, f as f64) + (k % 7) as f64;
            acc += std::hint::black_box(s.step(&m, &PLAN, f, TrackPos::from_f64(x), BLOCK_FRAMES)).ratio;
        }
        println!("서보 한 걸음 {:.0} ns [{acc:.1}]", t0.elapsed().as_secs_f64() * 1e9 / N as f64);
    }
}
