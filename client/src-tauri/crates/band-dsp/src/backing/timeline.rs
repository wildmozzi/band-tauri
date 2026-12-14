//! 기울기를 보정한 장치 시간축(P2-38 E1b, 설계 2.5절 (2)): 재생 프레임 카운터 → 그 프레임을 끝으로 한 콜백의 벽시계 시각.
//!
//! 워커의 `DeviceClock`은 명목 레이트로 계산한 `벽시계 − 재생/레이트`의 최근 2초 최솟값을 쓴다. 장치가 벽시계와 d ppm
//! 어긋나면 그 최솟값이 드리프트 부호에 따라 최대 `2초 × d` 뒤처지고 0.5초마다 계단으로 움직인다 — 박마다 자리를 다시 잡는
//! 메트로놈에는 괜찮지만 연속 재생의 기준으로는 맞지 않는다. 이 추정기는 같은 관측 `(벽시계, 재생 프레임)`으로
//! - **기울기 `s`**: 0.5초 버킷마다 최솟값 점(장치 시간, 오프셋) 하나를 두고, 닫힌 버킷 최근 40개(20초)에 직선을 맞춘다
//!   (최소제곱, ±1000ppm으로 자름). 점이 8개(4초) 모이기 전에는 `s = 0`(공백 뒤에는 직전 값 유지).
//! - **절편**: 최근 버킷 4개(2초, 열린 버킷 포함)의 점에서 `s`를 뺀 값의 최솟값.
//!
//! 을 낸다. 기울기는 **장치 시간**(재생 프레임 × 명목 주기)에 대해 맞춘다 — 그래야 프레임당 시간이 정확히
//! `명목 주기 × (1 + s)`다(벽시계에 대해 맞추면 `s²`만큼 어긋난다).
//!
//! 워커 반복마다 돈다(1.5 ms 마감): 관측 하나는 O(1)(열린 버킷의 점 갱신 + 버킷 4개 읽기), 직선 맞추기는 버킷이 닫힐 때만
//! O(40). 버킷은 고정 크기 링이고 할당이 없다.
//!
//! 공백(콜백이 멈췄다 이어져 오프셋이 위로 뜀)은 `DeviceClock`과 같은 규칙으로 잡는다: 짧은 창(150 ms)의 최솟값이 긴 창보다
//! 3 ms 넘게 크면 버킷을 비우고 그 값에서 다시 시작한다. 오프셋이 3 ms 넘게 아래로 뛴 관측도 같은 식으로 다시 시작한다(옛
//! 점이 남으면 직선이 계단을 기울기로 읽는다). 두 경우 모두 `s`는 그대로 두고 세대를 올린다.

/// 버킷 길이(µs).
const BUCKET_US: f64 = 500_000.0;
/// 기울기 창: 닫힌 버킷 수(20초).
const SLOPE_BUCKETS: usize = 40;
/// 절편 창: 닫힌 버킷 수(열린 버킷과 합쳐 2초).
const INTERCEPT_CLOSED: usize = 3;
/// 기울기를 쓰기 시작하는 점 수(4초).
const SLOPE_MIN_POINTS: usize = 8;
/// 기울기 한도(ppm).
pub(crate) const MAX_SLOPE_PPM: f64 = 1000.0;
/// 공백 감지용 짧은 창(µs)과 문턱(µs) — `DeviceClock`의 `CLOCK_SHORT_US`·`CLOCK_GAP_US`와 같은 값.
const SHORT_US: f64 = 150_000.0;
const GAP_US: f64 = 3_000.0;

/// 버킷의 최솟값 점: 그 관측의 장치 시간(재생 프레임 × 명목 주기)과 오프셋(벽시계 − 장치 시간). 비었으면 `off_us` = ∞.
#[derive(Debug, Clone, Copy)]
struct Point {
    dev_us: f64,
    off_us: f64,
}

const EMPTY: Point = Point { dev_us: 0.0, off_us: f64::INFINITY };

/// 추정 결과: 장치 프레임 F를 끝으로 한 콜백의 벽시계 시각 = `wall_us + (F − f0) × frame_us`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct DeviceMap {
    /// 프레임 `f0`의 시각(µs).
    pub(crate) wall_us: f64,
    /// 장치 프레임 하나의 길이(µs) = 명목 주기 × (1 + s).
    pub(crate) frame_us: f64,
    /// 기준 프레임(마지막 관측의 누적 재생 프레임).
    pub(crate) f0: u64,
    /// 장치–벽시계 기울기 추정(ppm, 양수 = 장치가 느리다).
    pub(crate) slope_ppm: f64,
    /// 기울기가 한도(±1000ppm)에 닿았다(`speedLimited` 집계용).
    pub(crate) slope_limited: bool,
    /// 공백·뜀으로 다시 시작할 때마다 오른다.
    pub(crate) generation: u32,
}

impl DeviceMap {
    pub(crate) fn wall_at(&self, frame: f64) -> f64 {
        self.wall_us + (frame - self.f0 as f64) * self.frame_us
    }
}

pub(crate) struct DeviceTimeline {
    /// 명목 프레임 주기(µs).
    nominal_frame_us: f64,
    /// 닫힌 버킷 링. `head` = 다음에 쓸 칸(가장 오래된 칸).
    ring: [Point; SLOPE_BUCKETS],
    head: usize,
    /// 열린 버킷의 점.
    cur: Point,
    bucket_start_us: f64,
    started: bool,
    /// 기울기를 뺄 때의 기준 장치 시간(첫 관측). 값의 크기를 작게 유지할 뿐 결과에는 영향이 없다.
    origin_dev_us: f64,
    /// 기울기(비율).
    slope: f64,
    slope_limited: bool,
    /// 공백 감지용 짧은 창 둘(150 ms, 서로 75 ms 엇갈림)의 시작 시각과 최솟값 점. 엇갈려 두면 공백 뒤 관측만으로 찬 창이
    /// 225 ms + 콜백 하나 안에 닫힌다(창 하나면 300 ms를 조금 넘을 수 있다).
    short_start_us: [f64; 2],
    short: [Point; 2],
    generation: u32,
    last_played: u64,
}

impl DeviceTimeline {
    pub(crate) fn new(device_rate: u32) -> Self {
        Self {
            nominal_frame_us: 1e6 / device_rate.max(1) as f64,
            ring: [EMPTY; SLOPE_BUCKETS],
            head: 0,
            cur: EMPTY,
            bucket_start_us: 0.0,
            started: false,
            origin_dev_us: 0.0,
            slope: 0.0,
            slope_limited: false,
            short_start_us: [0.0; 2],
            short: [EMPTY; 2],
            generation: 0,
            last_played: 0,
        }
    }

    /// 기울기를 뺀 오프셋.
    fn detrended(&self, p: Point) -> f64 {
        p.off_us - self.slope * (p.dev_us - self.origin_dev_us)
    }

    /// 절편: 열린 버킷과 최근 닫힌 버킷 3개의 점에서 기울기를 뺀 값의 최솟값(없으면 ∞).
    fn intercept(&self) -> f64 {
        let mut m = self.detrended(self.cur);
        for k in 1..=INTERCEPT_CLOSED {
            m = m.min(self.detrended(self.ring[(self.head + SLOPE_BUCKETS - k) % SLOPE_BUCKETS]));
        }
        m
    }

    /// 닫힌 버킷 점들에 직선을 맞춘다(버킷이 닫힐 때만). 점이 모자라면 기울기를 그대로 둔다.
    fn refit(&mut self) {
        let (mut n, mut sx, mut sy) = (0.0, 0.0, 0.0);
        for p in self.ring.iter().filter(|p| p.off_us.is_finite()) {
            n += 1.0;
            sx += p.dev_us - self.origin_dev_us;
            sy += p.off_us;
        }
        if n < SLOPE_MIN_POINTS as f64 {
            return;
        }
        let (mx, my) = (sx / n, sy / n);
        let (mut num, mut den) = (0.0, 0.0);
        for p in self.ring.iter().filter(|p| p.off_us.is_finite()) {
            let dx = p.dev_us - self.origin_dev_us - mx;
            num += dx * (p.off_us - my);
            den += dx * dx;
        }
        if den <= 0.0 {
            return;
        }
        let (raw, max) = (num / den, MAX_SLOPE_PPM * 1e-6);
        self.slope_limited = raw.abs() > max;
        self.slope = raw.clamp(-max, max);
    }

    /// 버킷을 비우고 `p`에서 다시 시작한다(기울기는 그대로, 세대 +1).
    fn restart(&mut self, wall_us: f64, p: Point) {
        self.ring = [EMPTY; SLOPE_BUCKETS];
        self.cur = p;
        self.bucket_start_us = wall_us;
        self.restart_short(wall_us);
        self.generation = self.generation.wrapping_add(1);
    }

    fn restart_short(&mut self, wall_us: f64) {
        self.short_start_us = [wall_us, wall_us + SHORT_US / 2.0];
        self.short = [EMPTY; 2];
    }

    /// 관측 하나: 출력 콜백이 지금까지 장치에 내보낸 프레임 수 `played_frames`를 벽시계 `wall_us`에 봤다(새 콜백을 본
    /// 반복마다 한 번). `played_frames`가 0이면(아직 콜백 없음) 무시한다.
    pub(crate) fn observe(&mut self, wall_us: f64, played_frames: u64) {
        if played_frames == 0 {
            return;
        }
        let dev_us = played_frames as f64 * self.nominal_frame_us;
        let p = Point { dev_us, off_us: wall_us - dev_us };
        self.last_played = played_frames;
        let first = !self.started;
        if first {
            self.started = true;
            self.bucket_start_us = wall_us;
            self.restart_short(wall_us);
            self.origin_dev_us = dev_us;
        }
        if wall_us - self.bucket_start_us >= BUCKET_US {
            let steps = ((wall_us - self.bucket_start_us) / BUCKET_US) as usize;
            for _ in 0..steps.min(SLOPE_BUCKETS) {
                self.ring[self.head] = self.cur;
                self.head = (self.head + 1) % SLOPE_BUCKETS;
                self.cur = EMPTY;
            }
            self.bucket_start_us += steps as f64 * BUCKET_US;
            self.refit();
        }
        let d = self.detrended(p);
        let long = self.intercept();
        if !long.is_finite() {
            // 절편 창(2초)에 관측이 없다: 첫 관측이거나 긴 침묵 뒤(그때는 새로 시작한 것으로 알린다).
            if !first {
                self.restart(wall_us, p);
            }
        } else if long - d > GAP_US {
            // 아래로 뜀: 한쪽(늦는 쪽) 지터로는 생기지 않는다.
            self.restart(wall_us, p);
        } else {
            for i in 0..2 {
                let age = wall_us - self.short_start_us[i];
                if age < SHORT_US {
                    continue;
                }
                // 짧은 창 마감: 그 창의 관측이 모두 긴 창보다 크게 떠 있으면 공백 뒤다.
                let s = self.short[i];
                self.short_start_us[i] += (age / SHORT_US).floor() * SHORT_US;
                self.short[i] = EMPTY;
                if s.off_us.is_finite() && self.detrended(s) - long > GAP_US {
                    self.restart(wall_us, s);
                    break;
                }
            }
        }
        for i in 0..2 {
            if d < self.detrended(self.short[i]) {
                self.short[i] = p;
            }
        }
        if d < self.detrended(self.cur) {
            self.cur = p;
        }
    }

    /// 지금 추정. 관측이 하나도 없으면 `None`.
    pub(crate) fn map(&self) -> Option<DeviceMap> {
        let m = self.intercept();
        if !m.is_finite() {
            return None;
        }
        let dev0 = self.last_played as f64 * self.nominal_frame_us;
        Some(DeviceMap {
            wall_us: m + self.slope * (dev0 - self.origin_dev_us) + dev0,
            frame_us: self.nominal_frame_us * (1.0 + self.slope),
            f0: self.last_played,
            slope_ppm: self.slope * 1e6,
            slope_limited: self.slope_limited,
            generation: self.generation,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::alloc_probe;
    use super::*;

    /// 결정적 난수(xorshift64*) — [0, 1).
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> f64 {
            self.0 ^= self.0 >> 12;
            self.0 ^= self.0 << 25;
            self.0 ^= self.0 >> 27;
            (self.0.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    /// 합성 장치: 콜백(`burst` 프레임)이 실제 레이트 `rate × (1 − ppm·1e-6)`…로 돌고(양수 ppm = 장치가 느리다 = 프레임이
    /// 길다), 워커는 콜백 끝을 한쪽 지터(폴링 0~500 µs 균등 + 1%는 0.5~3 ms 더 늦음)만큼 늦게 본다.
    struct Sim {
        tl: DeviceTimeline,
        rng: Rng,
        burst: u64,
        /// 실제 프레임 길이(µs).
        frame_us: f64,
        /// 콜백 끝의 참 시각 = `base_us + played × frame_us`.
        base_us: f64,
        played: u64,
    }

    impl Sim {
        fn new(rate: u32, burst: u64, ppm: f64, seed: u64) -> Self {
            Self { tl: DeviceTimeline::new(rate), rng: Rng(seed), burst, frame_us: 1e6 / rate as f64 * (1.0 + ppm * 1e-6), base_us: 7_000_000.0, played: 0 }
        }

        fn truth(&self, frame: f64) -> f64 {
            self.base_us + frame * self.frame_us
        }

        /// 콜백 하나. 반환: (참 시각, 추정).
        fn step(&mut self) -> (f64, DeviceMap) {
            self.played += self.burst;
            let t = self.truth(self.played as f64);
            let mut late = self.rng.next() * 500.0;
            if self.rng.next() < 0.01 {
                late += 500.0 + self.rng.next() * 2500.0;
            }
            self.tl.observe(t + late, self.played);
            (t, self.tl.map().unwrap())
        }

        fn run(&mut self, secs: f64) -> Vec<(f64, DeviceMap)> {
            let n = (secs * 1e6 / (self.burst as f64 * self.frame_us)) as usize;
            (0..n).map(|_| self.step()).collect()
        }
    }

    const DEVICES: [(u32, u64); 2] = [(48_000, 128), (44_100, 441)];

    /// 수렴(25초) 뒤 60초: 편향 ≤ 0.05 ms, 발행 값의 계단 ≤ 0.05 ms, 기울기 오차 ≤ 20ppm. 드리프트 0·±50·±200·±500ppm.
    #[test]
    fn bias_and_steps_stay_within_50us_under_drift() {
        for (rate, burst) in DEVICES {
            for ppm in [0.0, 50.0, -50.0, 200.0, -200.0, 500.0, -500.0] {
                let mut sim = Sim::new(rate, burst, ppm, 0x9E37_79B9_7F4A_7C15 ^ (rate as u64) ^ (ppm as i64 as u64));
                sim.run(25.0);
                let (mut worst_bias, mut worst_step, mut worst_slope) = (0f64, 0f64, 0f64);
                let mut prev: Option<DeviceMap> = None;
                for (t, m) in sim.run(60.0) {
                    let f = m.f0 as f64;
                    worst_bias = worst_bias.max((m.wall_us - t).abs());
                    if let Some(p) = prev {
                        // 같은 프레임(약 100 ms 앞 — 앞서 채우는 블록의 자리)을 앞뒤 추정이 얼마나 다르게 놓는가
                        let ahead = f + rate as f64 * 0.1;
                        worst_step = worst_step.max((m.wall_at(ahead) - p.wall_at(ahead)).abs());
                    }
                    worst_slope = worst_slope.max((m.slope_ppm - ppm).abs());
                    assert_eq!(m.generation, 0);
                    assert!(!m.slope_limited);
                    prev = Some(m);
                }
                println!("{rate}/{burst} {ppm:+.0}ppm: 편향 최대 {worst_bias:.1}µs, 계단 최대 {worst_step:.1}µs, 기울기 오차 최대 {worst_slope:.2}ppm");
                assert!(worst_bias <= 50.0, "{rate} {ppm}: 편향 {worst_bias:.1}µs");
                assert!(worst_step <= 50.0, "{rate} {ppm}: 계단 {worst_step:.1}µs");
                assert!(worst_slope <= 20.0, "{rate} {ppm}: 기울기 오차 {worst_slope:.2}ppm");
            }
        }
    }

    /// 기울기를 쓰기 전(처음 4초)에는 `DeviceClock`과 같은 성질이다: 편향 ≤ 2초 × 드리프트. 4초 뒤 기울기가 들어오는 순간의
    /// 계단이 그 편향만큼이다(한 번) — 기록해 둔다.
    #[test]
    fn first_seconds_behave_like_device_clock() {
        let mut sim = Sim::new(48_000, 128, 500.0, 11);
        let mut worst = 0f64;
        for (t, m) in sim.run(3.9) {
            assert_eq!(m.slope_ppm, 0.0);
            worst = worst.max((m.wall_us - t).abs());
        }
        assert!(worst <= 2.0 * 500.0 + 50.0, "{worst}");
        let mut prev = sim.tl.map().unwrap();
        let mut step = 0f64;
        for (_, m) in sim.run(1.0) {
            step = step.max((m.wall_at(m.f0 as f64) - prev.wall_at(m.f0 as f64)).abs());
            prev = m;
        }
        println!("+500ppm 4초째 기울기 적용 계단 {step:.1}µs, 그 전 편향 최대 {worst:.1}µs");
        assert!(step <= 2.0 * 500.0 + 50.0, "{step}");
    }

    /// 콜백 공백(5·50·300 ms): 0.3초 안에 다시 맞는다(세대 +1, 기울기 유지). 그 뒤에도 편향이 한도 안이다.
    #[test]
    fn gap_reconverges_within_300ms_and_keeps_slope() {
        for (rate, burst) in DEVICES {
            for gap_ms in [5.0, 50.0, 300.0] {
                for ppm in [200.0, -500.0] {
                    let mut sim = Sim::new(rate, burst, ppm, 77 + gap_ms as u64);
                    sim.run(30.0);
                    let before = sim.tl.map().unwrap();
                    sim.base_us += gap_ms * 1000.0;
                    let t_gap = sim.truth(sim.played as f64);
                    let mut settled_at = None;
                    let mut worst_after = 0f64;
                    for (t, m) in sim.run(10.0) {
                        let err = (m.wall_us - t).abs();
                        if t - t_gap <= 300_000.0 {
                            if settled_at.is_none() && m.generation == 1 {
                                settled_at = Some(t - t_gap);
                            }
                            continue;
                        }
                        worst_after = worst_after.max(err);
                        assert_eq!(m.generation, 1, "{rate} {gap_ms}ms {ppm}: 공백 한 번에 리셋 한 번");
                        assert!((m.slope_ppm - ppm).abs() <= 20.0, "{rate} {gap_ms}ms {ppm}: 기울기 {:.1}", m.slope_ppm);
                    }
                    let settled = settled_at.unwrap_or_else(|| panic!("{rate} {gap_ms}ms {ppm}: 0.3초 안에 리셋 없음"));
                    println!("{rate}/{burst} 공백 {gap_ms}ms {ppm:+.0}ppm: {:.0}ms 뒤 리셋, 0.3초 뒤 편향 최대 {worst_after:.1}µs", settled / 1000.0);
                    assert!(worst_after <= 100.0, "{rate} {gap_ms}ms {ppm}: 공백 뒤 편향 {worst_after:.1}µs");
                    assert_eq!(before.generation, 0);
                }
            }
        }
    }

    /// 문턱(3 ms)보다 작은 뜀(±2 ms)은 리셋 없이 지나간다. 절편은 2초 창이 지나며 따라가지만, 20초 기울기 창에 계단이 남아
    /// 있는 동안 직선이 그것을 기울기로 읽는다(최대 ≈ 1.5 × 계단 / 20초 = 150ppm). 위로 뛰면 절편 창의 최솟값이 가장 새
    /// 관측이라 편향은 작고, 아래로 뛰면 가장 오래된 관측이라 편향이 2초 × 기울기 오차(≈ 0.3 ms)까지 간다.
    /// 지금 성질을 고정해 둔다 — 계단이 창을 벗어나면(20초) 원래대로 돌아온다. 문턱을 낮출지는 E2b·E3 시뮬레이션에서 정한다.
    #[test]
    fn sub_threshold_jump_disturbs_slope_until_it_leaves_the_window() {
        for jump_us in [2_000.0, -2_000.0] {
            let mut sim = Sim::new(48_000, 128, 100.0, 5);
            sim.run(30.0);
            sim.base_us += jump_us;
            let t_jump = sim.truth(sim.played as f64);
            let (mut worst_slope, mut worst_bias) = (0f64, 0f64);
            for (t, m) in sim.run(21.0) {
                assert_eq!(m.generation, 0);
                if t - t_jump >= 2_500_000.0 {
                    worst_slope = worst_slope.max((m.slope_ppm - 100.0).abs());
                    worst_bias = worst_bias.max((m.wall_us - t).abs());
                }
            }
            println!("{jump_us:+.0}µs 뜀(리셋 없음): 2.5초 뒤부터 기울기 오차 최대 {worst_slope:.1}ppm, 편향 최대 {worst_bias:.1}µs");
            assert!(worst_slope <= 180.0 && worst_bias <= 400.0, "{jump_us}: {worst_slope} {worst_bias}");
            let out = sim.run(4.0);
            let (t, m) = out[out.len() - 1];
            assert!((m.wall_us - t).abs() <= 50.0 && (m.slope_ppm - 100.0).abs() <= 20.0, "{jump_us}: {} {}", m.wall_us - t, m.slope_ppm);
        }
    }

    /// 아래로 뛴 관측(3 ms 초과)은 바로 다시 시작한다(세대 +1, 기울기 유지).
    #[test]
    fn downward_jump_restarts_immediately() {
        let mut sim = Sim::new(48_000, 128, 100.0, 6);
        sim.run(30.0);
        sim.base_us -= 10_000.0;
        let (t, m) = sim.step();
        assert_eq!(m.generation, 1);
        assert!((m.wall_us - t).abs() <= 600.0, "아래로 뛴 첫 관측부터 새 수준: {}", m.wall_us - t);
        let out = sim.run(3.0);
        let (t, m) = out[out.len() - 1];
        assert_eq!(m.generation, 1);
        assert!((m.wall_us - t).abs() <= 50.0);
        assert!((m.slope_ppm - 100.0).abs() <= 20.0);
    }

    /// 한도를 넘는 드리프트(1500ppm)는 ±1000ppm에서 잘리고 `slope_limited`로 드러난다.
    #[test]
    fn slope_is_clamped_and_flagged() {
        let mut sim = Sim::new(48_000, 128, 1500.0, 3);
        let out = sim.run(30.0);
        let m = out[out.len() - 1].1;
        assert_eq!(m.slope_ppm, MAX_SLOPE_PPM);
        assert!(m.slope_limited);
        assert!((m.frame_us / (1e6 / 48_000.0) - 1.001).abs() < 1e-12);
    }

    #[test]
    fn no_observation_no_map_and_zero_frames_ignored() {
        let mut tl = DeviceTimeline::new(48_000);
        assert!(tl.map().is_none());
        tl.observe(1_000.0, 0);
        assert!(tl.map().is_none());
        tl.observe(5_000.0, 128);
        let m = tl.map().unwrap();
        assert_eq!((m.f0, m.wall_us, m.slope_ppm, m.generation), (128, 5_000.0, 0.0, 0));
        assert_eq!(m.wall_at(128.0 + 48.0), 6_000.0);
    }

    /// 오래 관측이 끊겼다 이어져도(엔진 일시 정지 등) 버킷 회전은 링 크기로 묶인다. 관측·조회는 할당하지 않는다.
    #[test]
    fn observe_is_allocation_free_and_bounded_after_long_silence() {
        let mut sim = Sim::new(48_000, 128, 200.0, 9);
        sim.run(10.0);
        let allocs = alloc_probe::count();
        for _ in 0..20_000 {
            sim.step();
        }
        sim.base_us += 3_600e6;
        let (t, m) = sim.step();
        for _ in 0..2_000 {
            sim.step();
        }
        assert_eq!(alloc_probe::count(), allocs);
        assert_eq!(m.generation, 1, "긴 침묵 뒤에는 새로 시작한 것으로 알린다");
        assert!((m.wall_us - t).abs() <= 600.0);
    }

    /// 관측 하나의 비용(워커 마감 1.5 ms 대비). 측정용.
    #[test]
    #[ignore = "측정용: cargo test -p band-dsp --release --lib backing::timeline::tests::cpu_bench -- --ignored --nocapture"]
    fn cpu_bench() {
        let mut sim = Sim::new(48_000, 128, 200.0, 1);
        sim.run(30.0);
        let obs: Vec<(f64, u64)> = (0..1_000_000u64).map(|i| (sim.truth((sim.played + i * 128) as f64) + (i % 7) as f64 * 50.0, sim.played + i * 128)).collect();
        let mut worst = std::time::Duration::ZERO;
        let mut sink = 0.0;
        let t = std::time::Instant::now();
        for &(w, p) in &obs {
            let t1 = std::time::Instant::now();
            sim.tl.observe(w, p);
            sink += sim.tl.map().unwrap().wall_us;
            worst = worst.max(t1.elapsed());
        }
        println!("관측 + 조회 평균 {:.1}ns, 최악 {:.1}µs [{sink:.0}]", t.elapsed().as_secs_f64() * 1e9 / obs.len() as f64, worst.as_secs_f64() * 1e6);
    }
}
