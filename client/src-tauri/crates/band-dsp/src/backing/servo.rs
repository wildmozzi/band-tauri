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
//! 시간축의 세대(`EarMap::generation`)가 오른 것만으로는 아무것도 하지 않는다. 사상이 실제로 움직인 만큼만 오차로 본다.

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

/// 블록 하나의 판단.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ServoStep {
    /// 이 블록의 비율(장치 프레임당 트랙 프레임).
    pub ratio: f64,
    /// 이 블록 첫 샘플의 오차 `p* − x`(트랙 프레임, 양수 = 뒤처졌다).
    pub err_frames: f64,
    /// PI 보정이 한도에 닿았다.
    pub limited: bool,
    /// 오차가 20 ms를 넘었다: 이 블록을 만들지 말고 `p*`로 옮겨 다시 시작한다(`reset`도 부른다).
    pub resync: bool,
}

/// 서보 상태(적분 하나).
#[derive(Debug, Clone, Default)]
pub struct Servo {
    /// `∫e' dt`(트랙 프레임·초).
    integral: f64,
}

impl Servo {
    pub fn new() -> Self {
        Self::default()
    }

    /// 새 흐름(시작·이동·다시 맞추기): 적분을 버린다. 장치·기준 시계의 기울기는 사상에 있으므로 잃는 것이 없다.
    pub fn reset(&mut self) {
        self.integral = 0.0;
    }

    /// 장치 프레임 `frame`부터 `out_frames`개를 낼 블록의 비율. `x` = 리샘플러의 지금 위치. `map.synced`일 때만 부른다 —
    /// 기준을 잃은 동안에는 부르지 않고 마지막 비율로 잇는다(적분도 멈춘다).
    pub fn step(&mut self, map: &EarMap, plan: &Transport, frame: u64, x: TrackPos, out_frames: usize) -> ServoStep {
        let r0 = map.feedforward_ratio();
        let e = plan.track_pos(map, frame as f64) - x.as_f64();
        if e.abs() > RESYNC_FRAMES {
            return ServoStep { ratio: r0, err_frames: e, limited: false, resync: true };
        }
        let e1 = e - e.clamp(-DEADBAND, DEADBAND);
        let dt = out_frames as f64 * map.b_us * 1e-6;
        let next = self.integral + e1 * dt;
        let want = KP * e1 + KI * next;
        let c = want.clamp(-CORR_MAX, CORR_MAX);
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
        EarMap { a_us, b_us: 1e6 / 48_000.0 * (1.0 + slope_ppm * 1e-6), f0: 0, synced: true, generation: 0 }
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
        assert!(!s.step(&map(19_900.0, 0.0), &PLAN, 0, TrackPos::from_frames(0), BLOCK_FRAMES).resync);
        for a in [20_100.0, -20_100.0] {
            assert!(s.step(&map(a, 0.0), &PLAN, 0, TrackPos::from_frames(0), BLOCK_FRAMES).resync, "{a}");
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

    /// 입력 한도의 합(장치 1000 + 기준 1000 + PI 300ppm)에서도 리샘플러가 비율을 자르지 않는다.
    #[test]
    fn input_limits_never_saturate_the_resampler() {
        let mut v = Varispeed::new(44_100).unwrap();
        let mut s = Servo::new();
        let m = EarMap { a_us: 10_000.0, b_us: 1e6 / 44_100.0 * 1.001 * 1.001, f0: 0, synced: true, generation: 0 };
        let st = s.step(&m, &PLAN, 0, TrackPos::from_frames(0), BLOCK_FRAMES);
        assert!(st.limited);
        assert!((st.ratio / v.nominal_ratio() - 1.0) * 1e6 <= 2302.0);
        v.set_ratio(st.ratio);
        assert!((v.ratio() / st.ratio - 1.0).abs() < 3e-6, "{} {}", v.ratio(), st.ratio);
        let before = alloc_probe::count();
        for f in 0..1000 {
            s.step(&m, &PLAN, f, TrackPos::from_frames(f as i64), BLOCK_FRAMES);
        }
        assert_eq!(alloc_probe::count(), before, "서보는 할당하지 않는다");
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
