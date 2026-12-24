//! 피어 시계 오프셋 추정(P2-3 공유 메트로놈, 설계 2절 "Pong 평문"·1.4절).
//!
//! 각 엔진의 시계는 `NetShared::now_us()`(Net epoch부터의 µs)다. Ping의 timestamp(내 시계 하위 32비트)와
//! Pong 평문의 응답자 시계(u64)로 NTP식 표본을 만든다.
//!
//! - 표본: `t0` = Ping 송신(내 시계), `t3` = Pong 수신, `r` = 상대가 Pong을 보낸 시각(상대 시계).
//!   `offset = r − (t0 + t3)/2`(상대 − 나), `rtt = t3 − t0`. 오차 ≤ (rtt − 최소 왕복)/2 + 경로 비대칭/2.
//! - 큐잉 지연이 큰 표본을 버리려고 1초 버킷마다 RTT 최소 표본 하나만 남긴다(최근 16버킷 = 16초). 시계를 쓰는 피어에게는
//!   Ping이 약 125 ms 간격이라(P2-38-CS) 버킷마다 표본 8개 가운데 하나다 — 500 ms 간격이면 2개.
//! - 드리프트(PC 시계 차, 수십~수백 ppm)는 버킷 최소 표본들의 가중 최소제곱 직선으로 따라간다.
//!   가중치는 그 창의 최소 RTT보다 RTT가 클수록 작다(큐잉이 섞인 표본의 영향 축소).
//! - RTT가 대칭으로 바뀌면 오프셋은 그대로다. 한 방향만 바뀌는(비대칭) 변화는 원리상 관측할 수 없다.
//! - 지금 추정과 크게 어긋난 표본은 넣지 않고(`GATE_MARGIN_US`), 그런 표본이 이어지면 시계가 뛴 것으로 보고 다시 시작한다
//!   (`JUMP_SAMPLES`).

/// 버킷 길이(µs). P2-38-CS에서 2초 → 1초(창은 그대로 16초): Ping이 약 125 ms 간격이 되어 1초에도 고를 표본이 8개 있고, 점이
/// 두 배라 버킷이 바뀔 때의 계단이 작고 기울기 없이 버티는 처음 몇 초의 뒤처짐이 준다(2피어 시뮬레이션 정렬 오차 p95 0.33 → 0.23 ms).
const BUCKET_US: f64 = 1_000_000.0;
/// 유지하는 지난 버킷 수(현재 버킷 별도). 16 × 1초 = 16초 창.
const BUCKETS: usize = 16;
/// 직선 기울기를 쓰려면 버킷 최소 표본이 이만큼, 시간 폭이 `SLOPE_MIN_SPAN_US` 이상이어야 한다.
const SLOPE_MIN_POINTS: usize = 3;
const SLOPE_MIN_SPAN_US: f64 = 3_000_000.0;
/// 기울기(드리프트) 상한(ppm). PC 시계 차의 현실 범위를 넉넉히 덮는다.
const MAX_DRIFT_PPM: f64 = 1000.0;
/// 가중치 척도: 근처 최소 RTT보다 이만큼 크면 가중치 1/2.
const WEIGHT_SCALE_US: f64 = 500.0;
/// 가중치 기준(근처 최소 RTT)을 찾는 시간 폭(µs, 앞뒤).
const LOCAL_US: f64 = 4_000_000.0;
/// 표본 RTT 상한(µs). 넘으면 버린다. 경로 비대칭으로 오프셋이 끌릴 수 있는 폭(RTT/2)도 이것으로 묶인다(PR #34 L5).
const MAX_RTT_US: f64 = 500_000.0;
/// 시계 없는 Pong(옛 엔진)이 이만큼 오고 시계 표본이 하나도 없으면 상대가 시계를 싣지 않는 엔진으로 본다(PR #34 L4).
/// Ping 500ms 간격이면 약 3초, 막 연결했거나 시계를 쓰는 피어(약 125ms 간격, P2-38-CS)면 약 0.8초. 옛 엔진은 시계를 한 번도
/// 싣지 않으므로 빨리 판단해도 틀리지 않는다.
const PLAIN_PONGS_UNSUPPORTED: u64 = 6;
/// 어긋난 표본 거르기(P2-38-CS): 지금 추정과 이만큼(+ 그 표본 자신의 큐잉 몫) 넘게 다른 표본은 넣지 않는다. 회선 지연이 바뀌는
/// 순간 날아가던 Ping은 가는 길과 오는 길의 지연이 달라, 왕복은 짧은데 오프셋은 지연 차의 절반만큼 틀린 표본이 된다 — 왕복이
/// 짧아 버킷 최소로 뽑히면 다음 표본이 올 때까지 추정을 그만큼 끌고 간다. 값은 2 ms 목표의 두 배: 나쁜 회선(큐잉 평균 4 ms)의
/// 추정 오차(최대 약 2 ms)에는 걸리지 않게 둔다.
const GATE_MARGIN_US: f64 = 4_000.0;
/// 거르기는 점(버킷 최소 표본)이 이만큼 모인 뒤부터 한다(8초치) — 그 전에는 추정 자체가 표본 몇 개라 견줄 기준이 못 된다.
/// 3점부터 거르면 나쁜 회선·500 ms 간격의 처음 10초에 틀린 추정이 맞는 표본을 밀어내 최악 오차가 5.1 → 9.5 ms로 커졌다.
const GATE_MIN_POINTS: usize = 8;
/// 거르기가 추정 몫으로 봐주는 양 = 이 값 × (점들의 왕복이 근처 최소 왕복을 넘는 양의 중앙값)/2. 거친 회선에서는 버킷 최소 표본에도
/// 큐잉이 섞여 추정이 여유(4 ms)보다 크게 틀릴 수 있고, 그때 걸러지는 것은 가장 좋은 표본이다(PR #328 리뷰 M1). 고른 회선(큐잉 평균
/// 1 ms)에서는 어림으로 1 ms 안팎이라 거르기가 거의 그대로이고, 큐잉 평균 8 ms부터는 수 ms가 되어 거르기가 사실상 꺼진다. 중앙값인 까닭: 회선 지연이 한동안
/// 달라졌던 창(점 몇 개만 왕복이 길다)에서는 커지지 않아야 한다. 2이면 큐잉 30 ms · 125 ms 간격의 최악 오차가 거르기를 넣기 전의
/// 1.5배였고(16.8 / 11.3 ms, 200씨앗), 3부터 같다(11.4).
const EST_QUEUE_GAIN: f64 = 3.0;
/// 같은 쪽으로 어긋난 표본이 이만큼 이어지면 틀린 쪽은 추정이다(상대나 내 시계가 뛰었거나 한 방향 지연이 바뀌었다): 창을 비우고
/// 그 표본들 가운데 왕복이 가장 짧은 것에서 다시 시작한다. 약 125 ms 간격이면 1초, 500 ms 간격이면 4초. 그 전에는 옛 표본과 새
/// 표본에 직선을 맞추며 16초에 걸쳐 따라갔다.
const JUMP_SAMPLES: u32 = 8;

#[derive(Debug, Clone, Copy, PartialEq)]
struct Sample {
    /// (t0 + t3)/2 — 내 시계(µs).
    mid_us: f64,
    /// 상대 − 나(µs).
    offset_us: f64,
    rtt_us: f64,
}

/// 오프셋 추정 결과.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ClockEstimate {
    /// 요청 시각에서 (상대 시계 − 내 시계), µs.
    pub offset_us: f64,
    /// 창 안 최소 RTT(µs).
    pub rtt_us: f64,
    /// 추정 드리프트(상대 시계가 내 시계보다 빠른 비율, ppm). 기울기를 쓰지 못하면 0.
    pub drift_ppm: f64,
    /// 직선 무게중심(가중 평균 표본 시각)에서 요청 시각까지의 외삽 거리(µs, PR #34 L6).
    /// 기울기 오차 × 이 거리만큼 오프셋이 어긋난다(예: 50ppm × 5초 = 0.25ms).
    pub extrapolation_us: f64,
    /// 지금까지 받은 표본 수(창이 다 빌 만큼 오래 끊겼으면 — 약 17초 — 끊긴 동안 0이고 새 표본부터 다시 센다). 몇 개 안 되면 큐잉이 적은 표본을 고를 여지가 없어 오프셋이 표본 하나의 왕복 비대칭만큼 틀릴 수 있다.
    pub samples: u64,
    /// 시계가 뛴 것으로 보고 다시 시작한 횟수(`JUMP_SAMPLES`). 오르면 이 추정은 바로 앞 추정과 이어지지 않는다 — 음원 서보가 그 차를
    /// 잡음이 아니라 진짜 움직임으로 보고 빨리 따라간다(P2-38-CS 서보 후속, 설계 2.5절 (9)). 오래 끊긴 뒤의 새 시작은 세지 않는다.
    pub restarts: u32,
}

/// 피어 하나의 시계 오프셋 추정기.
#[derive(Debug, Default, Clone)]
pub struct ClockSync {
    bucket_start_us: Option<f64>,
    cur: Option<Sample>,
    /// 지난 버킷 최소 표본(최근이 앞).
    prev: [Option<Sample>; BUCKETS],
    samples: u64,
    /// 시계가 없는 Pong(옛 엔진) 수.
    plain_pongs: u64,
    /// 추정과 같은 쪽으로 어긋나 넣지 않은 표본이 이어진 수(`GATE_MARGIN_US`), 그 쪽(추정보다 위인가), 그 가운데 왕복이 가장 짧은 것.
    rejected: u32,
    rejected_above: bool,
    rejected_best: Option<Sample>,
    /// 뜀으로 다시 시작한 횟수(`ClockEstimate::restarts`).
    restarts: u32,
}

impl ClockSync {
    pub fn new() -> Self {
        Self::default()
    }

    /// 지금까지 받은 표본 수.
    #[cfg(test)]
    pub(crate) fn samples(&self) -> u64 {
        self.samples
    }

    /// 시계를 싣지 않은 Pong(옛 엔진, 빈 평문)을 받았다.
    pub fn on_plain_pong(&mut self) {
        self.plain_pongs = self.plain_pongs.saturating_add(1);
    }

    /// 상대가 Pong에 시계를 싣지 않는 엔진(옛 버전)으로 보인다: 시계 없는 Pong이 여러 번 왔고 시계 표본은 하나도 없다.
    /// 이때 따르는 쪽 메트로놈은 영원히 `synced=false`이므로 UI가 "방장 앱이 메트로놈 동기화를 지원하지 않음"을 안내한다.
    pub fn unsupported(&self) -> bool {
        self.samples == 0 && self.plain_pongs >= PLAIN_PONGS_UNSUPPORTED
    }

    /// Ping/Pong 표본 하나. `t0_us`/`t3_us` = 내 시계의 Ping 송신·Pong 수신, `remote_us` = 상대 시계.
    ///
    /// 비용: 거르기가 표본마다 직선을 한 번 맞춘다(점 17개, 가중치 17 × 17). 릴리스 측정으로 표본 하나 0.6 µs(거르기 전 0.01 µs),
    /// `estimate` 0.46 µs(전 0.23 µs — 점이 두 배). 엔진은 이 둘을 `Peer.clock` 락 안에서 부른다: 수신 스레드가 초당 최대 8번
    /// 0.6 µs씩 쥐고, 워커가 기다릴 수 있는 가장 긴 시간이 그 0.6 µs다(PR #328 리뷰 L3). 할당은 없다.
    pub fn on_sample(&mut self, t0_us: f64, t3_us: f64, remote_us: f64) {
        let rtt = t3_us - t0_us;
        if !(0.0..MAX_RTT_US).contains(&rtt) || !remote_us.is_finite() {
            return;
        }
        let mid = (t0_us + t3_us) * 0.5;
        let s = Sample { mid_us: mid, offset_us: remote_us - mid, rtt_us: rtt };
        let start = *self.bucket_start_us.get_or_insert(mid);
        if mid - start >= BUCKET_US {
            let steps = (((mid - start) / BUCKET_US) as usize).min(BUCKETS + 1);
            for _ in 0..steps {
                self.prev.rotate_right(1);
                self.prev[0] = self.cur.take();
            }
            self.bucket_start_us = Some(start + steps as f64 * BUCKET_US);
            if steps > BUCKETS {
                // 오래 표본이 없었다: 새 기준에서 다시 시작
                self.bucket_start_us = Some(mid);
                self.samples = 0;
            }
        }
        if let Some(above) = self.inconsistent(&s) {
            // 뛴 것이면 어긋난 표본들이 **서로** 맞는다(새 오프셋 하나를 가리킨다). 어긋난 쪽이 바뀌거나 앞의 가장 좋은 표본과 맞지
            // 않으면 흩어진 것이다: 처음부터 다시 센다. 서로 맞는지는 거르기와 같은 잣대(여유 + 왕복 차의 절반)로 본다.
            let agrees = |b: &Sample| (s.offset_us - b.offset_us).abs() <= GATE_MARGIN_US + (s.rtt_us - b.rtt_us).abs() * 0.5;
            let run = self.rejected_best.filter(|b| self.rejected_above == above && agrees(b));
            self.rejected = if run.is_some() { self.rejected + 1 } else { 1 };
            let best = run.filter(|b| b.rtt_us < s.rtt_us).unwrap_or(s);
            (self.rejected_above, self.rejected_best) = (above, Some(best));
            if self.rejected >= JUMP_SAMPLES {
                // 시계가 뛰었다: 옛 표본을 버리고 어긋난 표본들 가운데 가장 좋은 것에서 다시 시작한다
                self.prev = [None; BUCKETS];
                self.cur = Some(best);
                self.bucket_start_us = Some(best.mid_us);
                self.samples = JUMP_SAMPLES as u64;
                self.restarts = self.restarts.wrapping_add(1);
                (self.rejected, self.rejected_best) = (0, None);
            }
            return;
        }
        (self.rejected, self.rejected_best) = (0, None);
        if self.cur.is_none_or(|c| s.rtt_us <= c.rtt_us) {
            self.cur = Some(s);
        }
        self.samples += 1;
    }

    /// 새 표본이 지금 추정과 맞지 않는가(맞지 않으면 `Some(추정보다 위인가)`): 오프셋 차가 큐잉으로 설명되는 양 + `GATE_MARGIN_US`를
    /// 넘는다. 큐잉으로 설명되는 양은 둘이다.
    /// - 표본 자신: 오프셋 오차는 (그 왕복 − 최소 왕복)/2 안이므로 근처(앞 `LOCAL_US`) 점들의 최소 왕복보다 긴 만큼의 절반.
    ///   왕복이 근처 최소보다 **짧은데** 오프셋이 다르면 이 몫은 없다.
    /// - 추정: 직선을 맞춘 점(버킷 최소 표본)들에도 큐잉이 섞여 있다(`EST_QUEUE_GAIN`, `fit`의 둘째 값). 고른 회선에서는 0에
    ///   가깝고 거친 회선에서는 수 ms라, 추정이 틀린 만큼을 표본 탓으로 돌리지 않는다.
    fn inconsistent(&self, s: &Sample) -> Option<bool> {
        let pts = || self.cur.iter().chain(self.prev.iter().flatten());
        if pts().count() < GATE_MIN_POINTS {
            return None;
        }
        let (est, est_queue) = self.fit(s.mid_us)?;
        // 근처에 점이 없으면(어긋난 표본만 4초 넘게 이어졌다) 창 전체의 최소 왕복과 견준다
        let local = pts().filter(|o| s.mid_us - o.mid_us <= LOCAL_US).map(|o| o.rtt_us).fold(f64::INFINITY, f64::min);
        let local = if local.is_finite() { local } else { est.rtt_us };
        let off = s.offset_us - est.offset_us;
        (off.abs() > ((s.rtt_us - local) * 0.5).max(0.0) + est_queue + GATE_MARGIN_US).then_some(off > 0.0)
    }

    /// `at_us`(내 시계)에서의 오프셋 추정. 표본이 없으면 None.
    pub fn estimate(&self, at_us: f64) -> Option<ClockEstimate> {
        self.fit(at_us).map(|f| f.0)
    }

    /// 직선 맞춤: 추정과, 맞춘 점들에 섞인 큐잉으로 추정이 틀릴 수 있는 양(µs, `EST_QUEUE_GAIN` — `inconsistent`가 쓴다).
    fn fit(&self, at_us: f64) -> Option<(ClockEstimate, f64)> {
        let pts = || self.cur.iter().chain(self.prev.iter().flatten());
        // 다음 표본이 오면 창을 비울 만큼 끊겨 있다(`on_sample`의 `steps > BUCKETS`와 같은 때): 남은 것은 옛 표본뿐이다
        let stale = self.bucket_start_us.is_some_and(|b| at_us - b >= (BUCKETS + 1) as f64 * BUCKET_US);
        let rtt_min = pts().map(|s| s.rtt_us).fold(f64::INFINITY, f64::min);
        if !rtt_min.is_finite() {
            return None;
        }
        // 가중치 기준은 그 표본 근처(±LOCAL_US)의 최소 RTT다. 경로가 바뀌어 RTT 수준이 달라져도
        // 새 구간 표본이 옛 최소값에 눌려 무시되지 않는다(대칭 변화는 오프셋을 바꾸지 않으므로).
        // 점마다 한 번만 구해 둔다(점 17개 — 워커가 반복마다 부른다).
        let mut weights = [0.0; BUCKETS + 1];
        let mut excess = [0.0; BUCKETS + 1];
        for ((w, e), s) in weights.iter_mut().zip(&mut excess).zip(pts()) {
            let local = pts()
                .filter(|o| (o.mid_us - s.mid_us).abs() <= LOCAL_US)
                .map(|o| o.rtt_us)
                .fold(f64::INFINITY, f64::min);
            let x = (s.rtt_us - local) / WEIGHT_SCALE_US;
            *w = 1.0 / (1.0 + x * x);
            *e = s.rtt_us - local;
        }
        let (mut sw, mut st, mut so) = (0.0, 0.0, 0.0);
        let mut n = 0usize;
        let (mut tmin, mut tmax) = (f64::INFINITY, f64::NEG_INFINITY);
        for (s, &w) in pts().zip(&weights) {
            sw += w;
            st += w * s.mid_us;
            so += w * s.offset_us;
            tmin = tmin.min(s.mid_us);
            tmax = tmax.max(s.mid_us);
            n += 1;
        }
        let t_mean = st / sw;
        let o_mean = so / sw;
        let mut slope = 0.0;
        if n >= SLOPE_MIN_POINTS && tmax - tmin >= SLOPE_MIN_SPAN_US {
            let (mut num, mut den) = (0.0, 0.0);
            for (s, &w) in pts().zip(&weights) {
                let dt = s.mid_us - t_mean;
                num += w * dt * (s.offset_us - o_mean);
                den += w * dt * dt;
            }
            if den > 0.0 {
                slope = (num / den).clamp(-MAX_DRIFT_PPM * 1e-6, MAX_DRIFT_PPM * 1e-6);
            }
        }
        let est = ClockEstimate {
            offset_us: o_mean + slope * (at_us - t_mean),
            rtt_us: rtt_min,
            drift_ppm: slope * 1e6,
            extrapolation_us: at_us - t_mean,
            samples: if stale { 0 } else { self.samples },
            restarts: self.restarts,
        };
        excess[..n].sort_unstable_by(f64::total_cmp);
        Some((est, EST_QUEUE_GAIN * excess[n / 2] * 0.5))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 결정적 의사 난수(xorshift).
    struct Rng(u64);
    impl Rng {
        fn next_f64(&mut self) -> f64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
        /// 평균 `mean`의 지수 분포(큐잉 지연).
        fn exp(&mut self, mean: f64) -> f64 {
            -mean * (1.0 - self.next_f64()).max(1e-12).ln()
        }
    }

    /// 상대 시계 = 내 시계 × (1 + ppm) + offset. 편도 = base + 지수 큐잉. Ping은 500 ms마다.
    fn run(ppm: f64, offset: f64, base_one_way: impl Fn(f64) -> f64, queue_mean: f64, secs: f64) -> (ClockSync, f64) {
        run_every(500_000.0, ppm, offset, base_one_way, queue_mean, secs)
    }

    fn run_every(every_us: f64, ppm: f64, offset: f64, base_one_way: impl Fn(f64) -> f64, queue_mean: f64, secs: f64) -> (ClockSync, f64) {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        let mut c = ClockSync::new();
        let remote = |t: f64| t * (1.0 + ppm * 1e-6) + offset;
        let mut t = 1_000_000.0;
        let mut worst: f64 = 0.0;
        while t < secs * 1e6 {
            let d1 = base_one_way(t) + rng.exp(queue_mean);
            let r = remote(t + d1);
            let d2 = base_one_way(t) + rng.exp(queue_mean);
            c.on_sample(t, t + d1 + d2, r);
            t += every_us;
            if t > 8e6 {
                let e = c.estimate(t).unwrap();
                worst = worst.max((e.offset_us - (remote(t) - t)).abs());
            }
        }
        (c, worst)
    }

    #[test]
    fn no_samples_none() {
        assert!(ClockSync::new().estimate(0.0).is_none());
    }

    #[test]
    fn exact_offset_without_jitter() {
        let (c, worst) = run(0.0, 123_456.0, |_| 5000.0, 0.0, 20.0);
        let e = c.estimate(20e6).unwrap();
        assert!((e.offset_us - 123_456.0).abs() < 1.0, "{e:?}");
        assert!(worst < 1.0);
        assert!((e.rtt_us - 10_000.0).abs() < 1.0);
    }

    #[test]
    fn tracks_drift_and_jitter_within_1ms() {
        for ppm in [-200.0, 0.0, 200.0] {
            let (c, worst) = run(ppm, -5e9, |_| 6000.0, 1500.0, 120.0);
            // 편도 큐잉 평균 1.5ms(p95 ≈ 4.5ms)의 거친 회선: 표본 오차 = (q1 − q2)/2
            assert!(worst < 1000.0, "ppm {ppm}: 최악 오차 {worst}µs");
            let e = c.estimate(120e6).unwrap();
            assert!((e.drift_ppm - ppm).abs() < 30.0, "ppm {ppm}: 추정 {}", e.drift_ppm);
        }
    }

    /// P2-38-CS: Ping이 125 ms 간격이면 버킷마다 고를 표본이 4배라 나쁜 회선(편도 큐잉 평균 4 ms)의 최악 오차가 크게 준다.
    #[test]
    fn faster_pings_shrink_the_error_on_a_rough_line() {
        for ppm in [-200.0, 200.0] {
            let (_, slow) = run_every(500_000.0, ppm, 1e9, |_| 8000.0, 4000.0, 300.0);
            let (_, fast) = run_every(125_000.0, ppm, 1e9, |_| 8000.0, 4000.0, 300.0);
            assert!(fast < 2000.0 && fast < 0.6 * slow, "ppm {ppm}: 500 ms {slow:.0}µs → 125 ms {fast:.0}µs");
        }
    }

    /// P2-38-CS: 회선 지연이 바뀌는 순간 날아가던 Ping(가는 길 23 ms, 오는 길 8 ms)은 왕복이 근처 표본보다 짧은데 오프셋은
    /// 지연 차의 절반(7.5 ms) 틀린다. 넣으면 다음 표본이 올 때까지 추정을 끌고 갔다(시뮬레이션: 따르는 쪽 서보 오차 5.9 ms).
    #[test]
    fn a_sample_straddling_a_route_change_is_ignored() {
        let mut c = ClockSync::new();
        let mut t = 1e6;
        while t < 20e6 {
            c.on_sample(t, t + 46_000.0, t + 23_000.0 + 5e6);
            t += 125_000.0;
        }
        let n = c.samples();
        c.on_sample(t, t + 31_000.0, t + 23_000.0 + 5e6);
        assert_eq!(c.samples(), n, "어긋난 표본은 세지 않는다");
        assert!((c.estimate(t + 31_000.0).unwrap().offset_us - 5e6).abs() < 1.0);
        // 새 회선(편도 8 ms)의 표본은 추정과 맞으므로 받는다
        t += 125_000.0;
        c.on_sample(t, t + 16_000.0, t + 8_000.0 + 5e6);
        let e = c.estimate(t + 16_000.0).unwrap();
        assert_eq!(c.samples(), n + 1);
        assert!((e.offset_us - 5e6).abs() < 1.0 && (e.rtt_us - 16_000.0).abs() < 1.0, "{e:?}");
        // 큐잉으로 늦은 표본(오는 길만 +20 ms → 오프셋 10 ms 어긋남)은 왕복이 그만큼 길어 걸러지지 않는다 — 가중치가 줄인다
        t += 125_000.0;
        c.on_sample(t, t + 36_000.0, t + 8_000.0 + 5e6);
        assert_eq!(c.samples(), n + 2);
        assert!((c.estimate(t + 36_000.0).unwrap().offset_us - 5e6).abs() < 50.0);
    }

    /// P2-38-CS: 시계가 10 ms 뛰면 어긋난 표본 `JUMP_SAMPLES`개(약 125 ms 간격이면 1초) 뒤 새 값으로 다시 시작한다. 전에는 16초 창의
    /// 옛 표본과 새 표본에 직선을 맞추며 창이 빌 때까지 따라갔다.
    #[test]
    fn a_clock_jump_restarts_after_a_run_of_inconsistent_samples() {
        for jump in [10_000.0, -10_000.0] {
            let mut c = ClockSync::new();
            let mut t = 1e6;
            while t < 20e6 {
                c.on_sample(t, t + 16_000.0, t + 8_000.0 + 5e6);
                t += 125_000.0;
            }
            // 어긋난 표본이 이어지다 맞는 표본이 하나 끼면 처음부터 다시 센다
            let mut feed = |c: &mut ClockSync, off: f64| {
                c.on_sample(t, t + 16_000.0, t + 8_000.0 + 5e6 + off);
                t += 125_000.0;
                c.estimate(t).unwrap()
            };
            // 위아래로 번갈아 어긋나면(뛴 것이 아니다) 몇 개가 이어져도 다시 시작하지 않는다
            for k in 0..3 * JUMP_SAMPLES {
                let e = feed(&mut c, if k % 2 == 0 { 9_000.0 } else { -9_000.0 });
                assert!((e.offset_us - 5e6).abs() < 1.0 && e.samples > 100, "{k}: {e:?}");
            }
            feed(&mut c, 0.0);
            let before = c.samples();
            for round in 0..2 {
                for k in 1..JUMP_SAMPLES {
                    let e = feed(&mut c, jump);
                    assert!((e.offset_us - 5e6).abs() < 1.0 && e.samples > 100 && e.restarts == 0, "{round}·{k}번째: 아직 옛 추정 {e:?}");
                }
                if round == 0 {
                    feed(&mut c, 0.0);
                }
            }
            assert_eq!(c.samples(), before + 1, "어긋난 표본은 세지 않는다");
            // 다시 시작: 어긋난 표본 8개 가운데 가장 좋은 것이 새 추정이고, 그 8개를 받은 것으로 센다(소리가 끊기지 않는다)
            let e = feed(&mut c, jump);
            assert!((e.offset_us - 5e6 - jump).abs() < 1.0 && e.samples == JUMP_SAMPLES as u64, "{e:?}");
            // 다시 시작한 횟수를 알린다(음원 서보가 이 움직임을 빨리 따라간다) — 그 뒤의 표본에는 오르지 않는다
            assert_eq!(e.restarts, 1);
            let e = feed(&mut c, jump);
            assert!((e.offset_us - 5e6 - jump).abs() < 1.0 && e.samples == JUMP_SAMPLES as u64 + 1 && e.restarts == 1, "{e:?}");
        }
    }

    /// 도착 순서대로 넣는 표본열(왕복이 Ping 간격보다 길면 뒤바뀐다). 편도 8 ms + 지수 큐잉, 시계 ±200ppm, Ping 간격에 0~20 ms
    /// 흔들림(제어 스레드 주기), `jump` = (시각 µs, 상대 시계가 뛴 양 µs). 돌려주는 것: (t0, t3, 상대 시계) 목록과 참값 함수.
    fn arrivals(seed: u64, queue_mean: f64, every_us: f64, loss: f64, jump: Option<(f64, f64)>, secs: f64) -> (Vec<(f64, f64, f64)>, impl Fn(f64) -> f64) {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15 ^ seed.wrapping_mul(0x2545_F491_4F6C_DD1D));
        let ppm = if seed.is_multiple_of(2) { 200.0 } else { -200.0 };
        let truth = move |t: f64| t * ppm * 1e-6 + 5e6 + jump.map_or(0.0, |(at, j)| if t >= at { j } else { 0.0 });
        let mut v = Vec::new();
        let mut t = 1e6;
        while t < secs * 1e6 {
            let d1 = 8000.0 + rng.exp(queue_mean);
            let d2 = 8000.0 + rng.exp(queue_mean);
            if rng.next_f64() >= loss {
                v.push((t, t + d1 + d2, t + d1 + truth(t + d1)));
            }
            t += every_us + rng.next_f64() * 20_000.0;
        }
        v.sort_by(|a, b| a.1.total_cmp(&b.1));
        (v, truth)
    }

    /// PR #328 리뷰 M1: 매우 거친 회선(큐잉 평균 15·30 ms)이 고르게 이어질 때 — 시계도 경로도 그대로다 — 다시 시작하지 않고,
    /// 최악 오차가 거르기·뜀 감지를 넣기 전(develop 18aed454의 `ClockSync`, 같은 표본열 40씨앗 × 120초)보다 나쁘지 않다.
    /// 고치기 전에는 큐잉 30 ms · 125 ms 간격에서 200씨앗 가운데 101씨앗이 다시 시작했고 최악 오차가 11.3 → 29.9 ms였다.
    #[test]
    fn a_rough_steady_line_never_restarts_and_is_no_worse_than_before() {
        // (큐잉 평균 µs, Ping 간격 µs, 손실, develop의 최악 오차 µs)
        let cases = [
            (15_000.0, 125_000.0, 0.0, 5_686.0),
            (30_000.0, 125_000.0, 0.0, 11_321.0),
            (15_000.0, 125_000.0, 0.3, 6_630.0),
            (8_000.0, 500_000.0, 0.0, 6_063.0),
            (15_000.0, 500_000.0, 0.0, 11_343.0),
            (30_000.0, 500_000.0, 0.0, 19_312.0),
        ];
        for (queue, every, loss, before) in cases {
            let (mut worst, mut restarts): (f64, u32) = (0.0, 0);
            for seed in 1..=40 {
                let (v, truth) = arrivals(seed, queue, every, loss, None, 120.0);
                let mut c = ClockSync::new();
                let mut n = 0;
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                    restarts += (c.samples() < n) as u32;
                    n = c.samples();
                    if t3 >= 10e6 {
                        worst = worst.max((c.estimate(t3).unwrap().offset_us - truth(t3)).abs());
                    }
                }
            }
            assert_eq!(restarts, 0, "큐잉 {queue} 간격 {every} 손실 {loss}: 뛰지 않았는데 다시 시작");
            assert!(worst <= before, "큐잉 {queue} 간격 {every} 손실 {loss}: 최악 {worst:.0}µs > 전 {before:.0}µs");
        }
    }

    /// 거친 회선 위에서도 진짜 뜀(+50 ms)은 잡는다: 큐잉 평균 4 ms면 125 ms 간격에서 3초, 500 ms 간격에서 8초 안에 한 번 다시
    /// 시작하고 그때 추정이 새 값의 5 ms 안이다(전에는 16초 창이 빌 때까지 옛 값과 새 값 사이였다).
    #[test]
    fn a_real_jump_is_still_caught_on_a_rough_line() {
        for (every, within) in [(125_000.0, 3e6), (500_000.0, 8e6)] {
            for seed in 1..=40 {
                let (v, truth) = arrivals(seed, 4_000.0, every, 0.0, Some((60e6, 50_000.0)), 90.0);
                let mut c = ClockSync::new();
                let (mut n, mut restarts, mut at) = (0, 0, 0.0);
                for (t0, t3, r) in v {
                    c.on_sample(t0, t3, r);
                    if c.samples() < n {
                        restarts += 1;
                        at = t3;
                        let err = (c.estimate(t3).unwrap().offset_us - truth(t3)).abs();
                        assert!(err < 5_000.0, "간격 {every} 씨앗 {seed}: 다시 시작한 때 오차 {err:.0}µs");
                    }
                    n = c.samples();
                }
                assert!(restarts == 1 && (60e6..60e6 + within).contains(&at), "간격 {every} 씨앗 {seed}: 다시 시작 {restarts}회, {:.1}초", at / 1e6);
            }
        }
    }

    #[test]
    fn symmetric_rtt_change_keeps_offset() {
        // 20초에 편도 5ms → 20ms(대칭), 60초에 다시 3ms
        let one_way = |t: f64| if t < 20e6 { 5000.0 } else if t < 60e6 { 20_000.0 } else { 3000.0 };
        let (_, worst) = run(150.0, 777.0, one_way, 1000.0, 100.0);
        assert!(worst < 500.0, "최악 오차 {worst}µs");
    }

    #[test]
    fn old_engine_pongs_mark_unsupported() {
        // PR #34 L4: 시계 없는 Pong만 오면 몇 초 뒤 "지원 안 함", 시계 표본이 하나라도 있으면 아님
        let mut c = ClockSync::new();
        for _ in 0..PLAIN_PONGS_UNSUPPORTED - 1 {
            c.on_plain_pong();
        }
        assert!(!c.unsupported(), "너무 이르게 판단하지 않는다");
        c.on_plain_pong();
        assert!(c.unsupported());
        c.on_sample(0.0, 2000.0, 5000.0);
        assert!(!c.unsupported(), "시계 표본이 오면 지원");
        // 아무 Pong도 없으면(연결 전) 지원 안 함으로 보지 않는다
        assert!(!ClockSync::new().unsupported());
    }

    #[test]
    fn reports_extrapolation_distance() {
        // PR #34 L6: 직선 무게중심(16초 창, 가중 균등이면 약 8초 전)에서 요청 시각까지의 거리를 알린다.
        // (최근 가중을 키우는 안은 시뮬레이션에서 최악 오차만 늘고 평균 치우침은 그대로라 택하지 않음, 설계 1.4절)
        let (c, _) = run(0.0, 0.0, |_| 5000.0, 0.0, 60.0);
        let e = c.estimate(60e6).unwrap();
        assert!(e.extrapolation_us > 6e6 && e.extrapolation_us < 10e6, "외삽 거리 {}µs", e.extrapolation_us);
        // 요청 시각이 미래로 갈수록 그만큼 늘어난다
        let later = c.estimate(61e6).unwrap();
        assert!((later.extrapolation_us - e.extrapolation_us - 1e6).abs() < 1.0);
    }

    /// 창이 다 빌 만큼 끊긴 뒤에는 표본 수도 0부터다(#301 재리뷰 L7): 남은 것은 새 표본 하나뿐이라 그 큐잉만큼 틀릴 수 있다.
    /// 짧은 끊김은 옛 표본이 창에 남으므로 이어 센다.
    #[test]
    fn sample_count_restarts_after_a_long_outage() {
        for (outage_s, want) in [(10.0, 5), (20.0, 1)] {
            let mut c = ClockSync::new();
            for k in 0..4 {
                let t = 1e6 + k as f64 * 500e3;
                c.on_sample(t, t + 10e3, t + 5e3);
            }
            let t = 2.5e6 + outage_s * 1e6;
            assert_eq!(c.estimate(t).unwrap().samples, want - 1, "{outage_s}초: 새 표본이 오기 전");
            c.on_sample(t, t + 10e3, t + 5e3);
            assert_eq!(c.estimate(t + 10e3).unwrap().samples, want, "{outage_s}초");
            assert!(!c.unsupported());
        }
    }

    #[test]
    fn rejects_bad_samples() {
        let mut c = ClockSync::new();
        c.on_sample(10.0, 5.0, 0.0);
        c.on_sample(0.0, 3e6, 0.0);
        c.on_sample(0.0, 10.0, f64::NAN);
        assert_eq!(c.samples(), 0);
    }
}
