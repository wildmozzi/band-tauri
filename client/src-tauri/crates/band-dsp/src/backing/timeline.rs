//! 기울기를 보정한 장치 시간축(P2-38 E1b, 설계 2.5절 (2)): 재생 프레임 카운터 → 그 프레임을 끝으로 한 콜백의 벽시계 시각.
//!
//! 워커의 `DeviceClock`은 명목 레이트로 계산한 `벽시계 − 재생/레이트`의 최근 2초 최솟값을 쓴다. 장치가 벽시계와 d ppm
//! 어긋나면 그 최솟값이 드리프트 부호에 따라 최대 `2초 × d` 뒤처지고 0.5초마다 계단으로 움직인다 — 박마다 자리를 다시 잡는
//! 메트로놈에는 괜찮지만 연속 재생의 기준으로는 맞지 않는다. 이 추정기는 같은 관측 `(벽시계, 재생 프레임)`으로
//! - **기울기 `s`**: 0.5초 버킷마다 최솟값 점(장치 시간, 오프셋) 하나를 두고, 닫힌 버킷 최근 40개(20초)에 직선을 맞춘다
//!   (최소제곱). 다시 시작(아래)으로 나뉜 **구간마다 절편을 따로 둔 공통 기울기**라, 뜀이 있어도 옛 점을 버리지 않고 뜀의
//!   크기를 알 필요도 없다. 점이 3개(1.5초) 모이기 전에는 `s = 0`, 8개(4초)부터 믿는 값이다(뜀 문턱을 낮춘다). 발행하는 값은 ±1000ppm으로 자르고(`slope_limited`),
//!   안에서 기울기를 빼는 데는 자르지 않은 값을 쓴다.
//! - **절편**: 최근 버킷 4개(2초, 열린 버킷 포함) 가운데 마지막 다시 시작 뒤의 점에서 `s`를 뺀 값의 최솟값.
//!
//! 을 낸다. 기울기는 **장치 시간**(재생 프레임 × 명목 주기)에 대해 맞춘다 — 그래야 프레임당 시간이 정확히
//! `명목 주기 × (1 + s)`다(벽시계에 대해 맞추면 `s²`만큼 어긋난다).
//!
//! 워커 반복마다 돈다(1.5 ms 마감): 관측 하나는 O(1)(열린 버킷의 점 갱신 + 버킷 4개 읽기), 직선 맞추기는 버킷이 닫힐 때만
//! O(40). 버킷은 고정 크기 링이고 할당이 없다.
//!
//! **다시 시작**(세대 +1, 새 구간 — 절편은 그 점부터, 기울기는 그대로 이어서 맞춘다)하는 경우:
//! - 짧은 창(150 ms, 75 ms 엇갈린 둘)이 닫힐 때 그 최솟값이 같은 창의 바로 앞 차례 최솟값과 문턱 넘게 다르다. 위로면
//!   공백(콜백이 멈췄다 이어짐), 아래로면 아래쪽 뜀이다. 2초 창이 아니라 150 ms 앞과 견주므로 기울기를 모르는 동안에도
//!   드리프트를 뜀으로 읽지 않는다(PR #297 M3).
//! - 관측이 절편보다 문턱 넘게 아래로 **이어서 두 번** 왔다(큰 아래쪽 뜀을 바로 잡는다). 한 번뿐이면 이른 관측으로 보고
//!   버린다(PR #297 M1 — `observe`의 읽는 순서 계약).
//! - 절편 창(2초)에 관측이 하나도 없던 뒤(긴 침묵).
//!
//! 문턱은 믿는 기울기(8점)를 얻기 전 3 ms(`DeviceClock`과 같은 값), 얻은 뒤 0.4 ms다(기울기를 뺀 잔차가 수십 µs라서, PR #297 M4).

/// 버킷 길이(µs).
const BUCKET_US: f64 = 500_000.0;
/// 기울기 창: 닫힌 버킷 수(20초).
const SLOPE_BUCKETS: usize = 40;
/// 절편 창: 닫힌 버킷 수(열린 버킷과 합쳐 2초).
const INTERCEPT_CLOSED: usize = 3;
/// 기울기를 쓰기 시작하는 점 수(1.5초)와 지렛대(구간별 `Σ(x − x̄)²`의 합, µs². 이어진 점 3개의 값). 2피어 시뮬레이션으로 정했다
/// (설계 2.5절 (6)): 8점이면 켜자마자 튼 ±500ppm 장치가 첫 4초에 2 ms를 넘는다. 점 3개의 기울기 오차는 수십 ppm이라 0으로 두는
/// 것보다 낫다.
const SLOPE_MIN_POINTS: usize = 3;
const SLOPE_MIN_LEVERAGE: f64 = 2.0 * BUCKET_US * BUCKET_US;
/// 기울기를 믿는 점 수(4초)와 지렛대(이어진 점 5개의 값): 여기부터 뜀 문턱을 낮춘다. 한 번 믿은 뒤에는 이만큼 있을 때만 다시 맞춘다 —
/// 다시 시작이 잦아 구간이 한두 점으로 쪼개지면 점 수만으로는 "받침 없는 맞춤"을 못 거른다.
const SLOPE_SOLID_POINTS: usize = 8;
const SLOPE_SOLID_LEVERAGE: f64 = 10.0 * BUCKET_US * BUCKET_US;
/// 발행하는 기울기의 한도(ppm). 안에서 기울기를 빼는 데 쓰는 값은 자르지 않는다.
pub const MAX_SLOPE_PPM: f64 = 1000.0;
/// 공백 감지용 짧은 창(µs) — `DeviceClock`의 `CLOCK_SHORT_US`와 같은 값.
const SHORT_US: f64 = 150_000.0;
/// 뜀 문턱(µs), 기울기를 얻기 전 — `DeviceClock`의 `CLOCK_GAP_US`와 같은 값(드리프트를 모르는 동안의 여유).
const GAP_US: f64 = 3_000.0;
/// 뜀 문턱(µs), 기울기를 얻은 뒤. 기울기를 뺀 잔차는 수십 µs라 한쪽 지터의 창 최솟값이 이만큼 벗어나지 않는다.
const GAP_FIT_US: f64 = 400.0;
/// 짧은 창의 최솟값이 앞 차례보다 **위로** 떴을 때(문턱 ~ `GAP_US`) 그것을 공백으로 믿는 데 필요한 관측 수. 창의 최솟값은 관측 수가
/// 적으면 그만큼 흔들린다: 콜백이 10 ms인 장치(441·480프레임)는 150 ms에 관측이 15개, 21 ms(1024프레임)는 7개뿐이고, 관측이 늦는 양이
/// 콜백 지터 + 워커 폴링 간격(합이 삼각 분포라 0 근처가 드물다)이면 그것들이 모두 0.5 ms 넘게 늦는 일이 441프레임은 몇 분에 한 번,
/// 1024프레임은 10여 초에 한 번 생긴다 — 그때마다 헛 다시 시작으로 절편이 그만큼 떴다 내려오고 서보 오차가 0.5~0.7 ms 튄다(2피어
/// 시뮬레이션, 설계 2.5절 (9)). 그런 창은 닫지 않고 더 모으며, 그동안은 창이 열릴 때의 절편(2초 최솟값 — 앞 차례 창보다 덜 흔들린다)과
/// 견준다: 낮은 관측이 오면 뜀이 아닌 것이고, 이만큼 모여도 떠 있으면 공백이다. `GAP_US`(3 ms)를 넘는 뜀은 지터로 생기지 않으므로
/// 기다리지 않는다. 콜백 3.7 ms(48k 180프레임) 아래 장치는 150 ms에 이미 이만큼 있어 달라지지 않는다.
const UP_CONFIRM: u16 = 40;
/// 더 모으는 시간의 한도(µs). 콜백이 아주 긴 장치(44.1k/2048 = 46 ms)는 40개를 모으는 데 절편 창(2초)만큼 걸려, 그 사이 절편이 스스로
/// 새 수준으로 넘어가면 다시 시작이 "움직인 양 0"으로 보고된다(#345 리뷰 L3).
const HOLD_MAX_US: f64 = 1_000_000.0;
/// 더 모으는 중에 그 창의 최솟값보다 `GAP_US` 넘게 뜬 관측이 이만큼 이어지면 큰 공백이다 — 더 모으기를 끝내고 창을 새로 열어, 다음 창이
/// 평소처럼 잡게 한다(#345 리뷰 M1). 더 모으는 창은 최솟값(큰 공백 **전**의 관측)만 봐서, 작은 공백 직후의 큰 공백을 40개가 찰 때까지 못 봤다
/// (441프레임 0.44초, 1024프레임 0.90초 — 그동안 소리가 공백만큼 어긋난 채 나간다). 늦은 관측 하나와 가르려고 이어진 수를 본다.
const HIGH_CONFIRM: u8 = 2;
/// 아래로 뛴 것으로 보려면 이어서 봐야 하는 관측 수. 하나뿐이면 이른 관측(읽는 순서 사이의 선점)으로 보고 버린다.
const LOW_CONFIRM: u8 = 2;

/// 버킷의 최솟값 점: 그 관측의 장치 시간(재생 프레임 × 명목 주기)과 오프셋(벽시계 − 장치 시간). 비었으면 `off_us` = ∞.
#[derive(Debug, Clone, Copy)]
struct Point {
    dev_us: f64,
    off_us: f64,
}

const EMPTY: Point = Point { dev_us: 0.0, off_us: f64::INFINITY };

/// 추정 결과: 장치 프레임 F를 끝으로 한 콜백의 벽시계 시각 = `wall_us + (F − f0) × frame_us`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DeviceMap {
    /// 프레임 `f0`의 시각(µs).
    pub wall_us: f64,
    /// 장치 프레임 하나의 길이(µs) = 명목 주기 × (1 + s).
    pub(crate) frame_us: f64,
    /// 기준 프레임(마지막 관측의 누적 재생 프레임).
    pub f0: u64,
    /// 장치–벽시계 기울기 추정(ppm, 양수 = 장치가 느리다). ±1000에서 자른 값.
    pub(crate) slope_ppm: f64,
    /// 맞춘 기울기가 한도(±1000ppm)를 넘어 잘렸다(`speedLimited` 집계용).
    pub slope_limited: bool,
    /// 공백·뜀으로 다시 시작할 때마다 오른다. 오르는 것만으로 다시 맞출 이유는 아니다 — `wall_us`가 실제로 얼마나
    /// 움직였는지는 쓰는 쪽(서보)이 오차로 본다.
    pub generation: u32,
    /// 다시 시작할 때마다 추정이 움직인 양의 누적 합(µs, 부호 있음). 세대가 오른 앞뒤의 차가 그 공백·뜀의 크기다 — 지터로 세대만
    /// 오르면 거의 그대로다. 아래로 뛴 것은 절편이 먼저 따라간 만큼(문턱 + 지터 폭까지) 작게 나온다.
    pub(crate) jump_us: f64,
}

impl DeviceMap {
    pub(crate) fn wall_at(&self, frame: f64) -> f64 {
        self.wall_us + (frame - self.f0 as f64) * self.frame_us
    }
}

pub struct DeviceTimeline {
    /// 명목 프레임 주기(µs).
    nominal_frame_us: f64,
    /// 닫힌 버킷 링과 각 점의 구간(그 버킷이 닫힐 때의 세대). `head` = 다음에 쓸 칸(가장 오래된 칸).
    ring: [Point; SLOPE_BUCKETS],
    ring_gen: [u32; SLOPE_BUCKETS],
    head: usize,
    /// 열린 버킷의 점.
    cur: Point,
    bucket_start_us: f64,
    /// 마지막 다시 시작 뒤에 닫힌 버킷 수(절편 창 크기까지만 센다). 절편은 이 구간의 점만 본다.
    fresh: usize,
    started: bool,
    /// 기울기를 뺄 때의 기준 장치 시간(첫 관측). 값의 크기를 작게 유지할 뿐 결과에는 영향이 없다.
    origin_dev_us: f64,
    /// 맞춘 기울기(비율, 자르지 않은 값). 절편·뜀 감지는 이 값으로 기울기를 뺀다 — 한도를 넘는 장치에서도 잔차가 평평하다.
    slope: f64,
    /// 믿는 기울기를 얻었다(뜀 문턱을 낮춘다).
    fitted: bool,
    /// 공백 감지용 짧은 창 둘(150 ms, 서로 75 ms 엇갈림)의 시작 시각과 최솟값 점. 엇갈려 두면 공백 뒤 관측만으로 찬 창이
    /// 225 ms + 콜백 하나 안에 닫힌다(창 하나면 300 ms를 조금 넘을 수 있다).
    short_start_us: [f64; 2],
    short: [Point; 2],
    /// 각 짧은 창에 든 관측 수(`UP_CONFIRM`)와, 그 창이 열릴 때 절편을 정하던 점(2초 최솟값 — 앞 차례 창의 최솟값보다 덜 흔들리는
    /// "뜀 전 수준"). 점으로 둔다: 기울기를 다시 맞추면 뺀 값이 모두 움직인다.
    short_n: [u16; 2],
    short_base: [Point; 2],
    /// 각 짧은 창이 조금 떠 보여 더 모으는 중이다(`UP_CONFIRM`).
    short_held: [bool; 2],
    /// 각 짧은 창의 바로 앞 차례(150 ms 앞, 겹치지 않음. 비었으면 그 전)의 최솟값 점 — 창이 닫힐 때 견주는 기준.
    short_prev: [Point; 2],
    /// 절편보다 문턱 넘게 아래인 관측이 이어지는 동안의 최솟값 점과 그 수.
    low: Point,
    low_n: u8,
    /// 더 모으는 중에 그 창의 최솟값보다 `GAP_US` 넘게 뜬 관측이 이어진 수(`HIGH_CONFIRM`).
    high_n: u8,
    generation: u32,
    jump_us: f64,
    last_played: u64,
}

impl DeviceTimeline {
    pub fn new(device_rate: u32) -> Self {
        Self {
            nominal_frame_us: 1e6 / device_rate.max(1) as f64,
            ring: [EMPTY; SLOPE_BUCKETS],
            ring_gen: [0; SLOPE_BUCKETS],
            head: 0,
            cur: EMPTY,
            bucket_start_us: 0.0,
            fresh: 0,
            started: false,
            origin_dev_us: 0.0,
            slope: 0.0,
            fitted: false,
            short_start_us: [0.0; 2],
            short: [EMPTY; 2],
            short_n: [0; 2],
            short_base: [EMPTY; 2],
            short_held: [false; 2],
            short_prev: [EMPTY; 2],
            low: EMPTY,
            low_n: 0,
            high_n: 0,
            generation: 0,
            jump_us: 0.0,
            last_played: 0,
        }
    }

    /// 기울기를 뺀 오프셋.
    fn detrended(&self, p: Point) -> f64 {
        p.off_us - self.slope * (p.dev_us - self.origin_dev_us)
    }

    /// 절편: 열린 버킷과, 마지막 다시 시작 뒤에 닫힌 최근 버킷(3개까지)의 점에서 기울기를 뺀 값의 최솟값(없으면 ∞).
    fn intercept(&self) -> f64 {
        self.detrended(self.intercept_point())
    }

    /// 절편을 정한 점(없으면 `EMPTY`).
    fn intercept_point(&self) -> Point {
        let mut m = self.cur;
        for k in 1..=self.fresh {
            let p = self.ring[(self.head + SLOPE_BUCKETS - k) % SLOPE_BUCKETS];
            if self.detrended(p) < self.detrended(m) {
                m = p;
            }
        }
        m
    }

    fn gap_us(&self) -> f64 {
        if self.fitted {
            GAP_FIT_US
        } else {
            GAP_US
        }
    }

    /// 닫힌 버킷 점들에 직선을 맞춘다(버킷이 닫힐 때만). **구간(다시 시작 사이)마다 절편을 따로 둔 공통 기울기**다:
    /// `s = Σ_구간 Σ(x − x̄)(y − ȳ) / Σ_구간 Σ(x − x̄)²`. 뜀의 크기를 몰라도 되고, 뜀이 아닌데 다시 시작한 경우에도
    /// 기울기가 치우치지 않는다. 점이나 지렛대가 모자라면 기울기를 그대로 둔다.
    fn refit(&mut self) {
        let (mut total, mut num, mut den) = (0usize, 0.0, 0.0);
        // 지금 구간의 합: 점 수, 기준점(자릿수 보존용), Σx·Σy·Σxx·Σxy.
        let (mut n, mut base, mut seg) = (0.0, EMPTY, 0u32);
        let (mut sx, mut sy, mut sxx, mut sxy) = (0.0, 0.0, 0.0, 0.0);
        for k in 0..=SLOPE_BUCKETS {
            let i = (self.head + k) % SLOPE_BUCKETS;
            let p = if k < SLOPE_BUCKETS { self.ring[i] } else { EMPTY };
            let last = k == SLOPE_BUCKETS;
            if !last && !p.off_us.is_finite() {
                continue;
            }
            if n > 0.0 && (last || self.ring_gen[i] != seg) {
                num += sxy - sx * sy / n;
                den += sxx - sx * sx / n;
                n = 0.0;
            }
            if last {
                break;
            }
            if n == 0.0 {
                (base, seg) = (p, self.ring_gen[i]);
                (sx, sy, sxx, sxy) = (0.0, 0.0, 0.0, 0.0);
            }
            let (x, y) = (p.dev_us - base.dev_us, p.off_us - base.off_us);
            n += 1.0;
            total += 1;
            sx += x;
            sy += y;
            sxx += x * x;
            sxy += x * y;
        }
        let solid = total >= SLOPE_SOLID_POINTS && den >= SLOPE_SOLID_LEVERAGE;
        let early = !self.fitted && total >= SLOPE_MIN_POINTS && den >= SLOPE_MIN_LEVERAGE;
        let s = num / den;
        if solid {
            self.slope = s;
        } else if early {
            // 점 3~7개의 맞춤이 한도를 넘으면 드리프트가 아니라 문턱(3 ms) 아래의 뜀을 기울기로 읽은 것이다 — 쓰지 않는다(#301 리뷰 L1)
            self.slope = if s.abs() <= MAX_SLOPE_PPM * 1e-6 { s } else { 0.0 };
        }
        self.fitted |= solid;
    }

    /// `p`에서 새 구간을 시작한다(세대 +1). 닫힌 버킷의 점은 남는다 — 기울기 맞춤이 구간별로 쓰고, 절편은 새 구간만 본다.
    fn restart(&mut self, p: Point) {
        self.cur = p;
        self.fresh = 0;
        self.short_prev = [p; 2];
        self.short_base = [p; 2];
        self.low_n = 0;
        self.high_n = 0;
        self.generation = self.generation.wrapping_add(1);
    }

    fn restart_short(&mut self, wall_us: f64) {
        self.short_start_us = [wall_us, wall_us + SHORT_US / 2.0];
        self.short = [EMPTY; 2];
        self.short_n = [0; 2];
        self.short_base = [self.intercept_point(); 2];
        self.short_held = [false; 2];
    }

    /// 관측 하나: 출력 콜백이 지금까지 장치에 내보낸 프레임 수 `played_frames`를 벽시계 `wall_us`에 봤다(새 콜백을 본
    /// 반복마다 한 번). `played_frames`가 0이면(아직 콜백 없음) 무시한다.
    ///
    /// **계약: `wall_us`는 `played_frames`를 읽은 뒤에 읽은 시각이어야 한다.** 그래야 오차가 늦는 쪽뿐이고, 추정기는
    /// 그것을 전제로 최솟값을 쓴다. 벽시계를 먼저 읽으면 두 읽기 사이에 끝난 콜백이 "이른" 관측을 만든다. 그래도 들어온
    /// 이른 관측은 문턱(기울기를 얻은 뒤 0.4 ms)보다 크면 버리고(이어서 두 번 봐야 아래로 뛴 것으로 본다), 그보다 작으면
    /// 그 크기만큼 절편 창(2초)에 남는다.
    pub fn observe(&mut self, wall_us: f64, played_frames: u64) {
        if played_frames == 0 || !wall_us.is_finite() {
            return;
        }
        let before = self.map();
        self.take(wall_us, played_frames);
        // 다시 시작했으면 같은 프레임을 앞뒤 추정이 얼마나 다르게 놓는지가 뜀의 크기다
        if let (Some(b), Some(a)) = (before, self.map()) {
            if a.generation != b.generation {
                self.jump_us += a.wall_us - b.wall_at(a.f0 as f64);
            }
        }
    }

    fn take(&mut self, wall_us: f64, played_frames: u64) {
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
                self.ring_gen[self.head] = self.generation;
                self.head = (self.head + 1) % SLOPE_BUCKETS;
                self.cur = EMPTY;
            }
            self.fresh = self.fresh.saturating_add(steps).min(INTERCEPT_CLOSED);
            self.bucket_start_us += steps as f64 * BUCKET_US;
            self.refit();
        }
        let gap = self.gap_us();
        let d = self.detrended(p);
        let long = self.intercept();
        if !long.is_finite() {
            // 절편 창(2초)에 관측이 없다: 첫 관측이거나 긴 침묵 뒤(그때는 새로 시작한 것으로 알린다).
            if !first {
                self.restart(p);
                self.restart_short(wall_us);
            }
        } else if long - d > gap {
            // 절편보다 문턱 넘게 아래: 한쪽(늦는 쪽) 지터로는 생기지 않는다. 하나뿐이면 이른 관측이라 어디에도 넣지 않고,
            // 이어서 또 보면 아래로 뛴 것이다 — 그동안의 최솟값에서 다시 시작한다.
            if self.low_n == 0 || d < self.detrended(self.low) {
                self.low = p;
            }
            self.low_n += 1;
            if self.low_n < LOW_CONFIRM {
                return;
            }
            // 짧은 창에는 옛 수준의 관측만 들어 있다 — 그대로 두면 닫힐 때 위로 뛴 것으로 읽는다.
            self.restart(self.low);
            self.restart_short(wall_us);
        } else {
            self.low_n = 0;
            // 더 모으는 창의 최솟값(큰 공백 전의 수준)보다 `GAP_US` 넘게 떴는가. 절편과 견주면 안 된다: 3 ms 언저리의 공백 하나가 "작은 뜀 +
            // 지터"로 여기 걸려 창을 거듭 새로 열고, 40개가 차지 않아 몇 초를 못 잡는다(2피어 시뮬레이션: 3 ms 공백 1.56 → 4.67초).
            let high = (0..2).any(|i| self.short_held[i] && d - self.detrended(self.short[i]) > GAP_US);
            if high {
                self.high_n += 1;
                if self.high_n >= HIGH_CONFIRM {
                    // 더 모으기를 끝내고 두 창을 지금 새로 연다. 앞 차례(`short_prev`)는 옛 수준 그대로라, 큰 공백 뒤의 관측만 든 다음
                    // 창이 닫히며 평소 길로 한 번에 다시 시작한다. 여기서 바로 다시 시작하지 않는 까닭: 관측 두 개의 최솟값은
                    // 0.3~0.5 ms 떠 있고, 서보가 그 자리로 다시 맞춘 뒤 ±300ppm으로 1초 동안 되돌린다(2피어 시뮬레이션에서 봤다).
                    self.restart_short(wall_us);
                    // 첫 창은 75 ms 뒤에 닫는다 — 평소에도 공백 뒤 75 ms치 관측이면 닫는다(창 둘이 엇갈린 까닭).
                    self.short_start_us = [wall_us - SHORT_US / 2.0, wall_us];
                    self.high_n = 0;
                }
            } else {
                self.high_n = 0;
            }
            for i in 0..2 {
                let age = wall_us - self.short_start_us[i];
                if age < SHORT_US {
                    continue;
                }
                // 짧은 창 마감: 그 창의 최솟값을 같은 창의 바로 앞 차례(150 ms 앞, 겹치지 않음)의 최솟값과 견준다. 문턱 넘게
                // 떠 있으면 공백 뒤다(그 창의 관측이 모두 떠 있다). 문턱 넘게 낮으면 아래로 뛴 것이다 — 뜀이 문턱 + 지터
                // 폭보다 작으면 관측이 이어서 둘 다 절편에서 문턱 넘게 떨어지지 않아 위의 규칙에 안 걸리고 여기서 걸린다.
                // 창 둘이 75 ms 엇갈려 있어 뜀이 어디서 나든 한쪽은 "앞 차례는 뜀 전뿐, 이번은 뜀 뒤 75 ms 이상"이다.
                // 2초 창이 아니라 바로 앞 차례와 견주므로 기울기를 모르거나 틀려도 드리프트를 뜀으로 읽지 않는다(두 점
                // 사이가 300 ms 안: 문턱 3 ms에는 1% 넘는, 0.4 ms에는 1333ppm 넘는 **잔차**가 있어야 한다).
                let s = self.short[i];
                let prev = self.short_prev[i];
                let mut jump = self.detrended(s) - self.detrended(prev);
                let more = self.short_n[i] < UP_CONFIRM && age < HOLD_MAX_US;
                // 관측 몇 개만으로 조금 떠 보이는 창은 닫지 않고 더 모은다(`UP_CONFIRM`): 다음 관측에서 다시 본다.
                self.short_held[i] |= jump.is_finite() && jump > gap && jump <= GAP_US && more;
                if self.short_held[i] && jump <= GAP_US {
                    jump = self.detrended(s) - self.detrended(prev).min(self.detrended(self.short_base[i]));
                    if jump > gap && more {
                        continue;
                    }
                }
                // 아래로 뛴 것이면 이 창의 최솟값이 창이 열릴 때의 절편(2초 최솟값)보다도 낮다. 앞 차례 창의 관측 몇 개가 모두 늦어 그 창의
                // 최솟값만 떠 있던 것이면 절편과는 같은 높이다 — 뜀이 아니다(콜백 21 ms인 장치에서 20초에 한 번 생겼다).
                let fell = self.detrended(s) < self.detrended(self.short_base[i]) - gap / 2.0;
                self.short_start_us[i] += (age / SHORT_US).floor() * SHORT_US;
                self.short[i] = EMPTY;
                self.short_n[i] = 0;
                self.short_base[i] = self.intercept_point();
                let held = std::mem::take(&mut self.short_held[i]);
                if !s.off_us.is_finite() {
                    continue;
                }
                let jump = if jump < 0.0 && !fell { 0.0 } else { jump };
                if jump.is_finite() && jump.abs() > gap {
                    // 뜀 뒤 관측이 든 채 닫힌 버킷이 있으면(뜀이 버킷 경계 가까이) 옛 구간에 새 수준의 점이 든 것이다.
                    // 기준점보다 뒤의 점은 어느 쪽인지 가릴 수 없으니 버린다(많아야 한두 개).
                    for q in self.ring.iter_mut() {
                        if q.off_us.is_finite() && q.dev_us > prev.dev_us {
                            *q = EMPTY;
                        }
                    }
                    // 다른 창은 그대로 돈다: 그 창의 관측은 이 창과 같은 시간대의 뒤쪽 절반이라 새 수준이다. 이 창의
                    // 최솟값이 뜀 전 관측 하나(늦게 본 것)였다면 `s`는 아직 옛 수준이고, 다른 창이 75 ms 뒤에 닫히며 한 번
                    // 더 다시 시작한다(세대가 뜀 하나에 2 오를 수 있다).
                    self.restart(s);
                    // 더 모으던 창이 있으면(`UP_CONFIRM`) 두 창을 여기서 다시 연다: 이 창은 150 ms 격자에서 벗어나 있고(그대로 두면 다음
                    // 차례가 관측 몇 개로 닫힌다), 다른 창이 모으던 것에는 옛 수준의 관측이 들어 있다(닫힐 때 아래로 뛴 것으로 읽는다).
                    if held || wall_us - self.short_start_us[1 - i] >= SHORT_US {
                        self.restart_short(wall_us);
                    }
                    break;
                }
                self.short_prev[i] = s;
                if held {
                    // 뜀이 아니었다(낮은 관측이 왔다). 격자에서 벗어난 창을 다시 맞춘다
                    self.restart_short(wall_us);
                }
            }
        }
        for i in 0..2 {
            self.short_n[i] = self.short_n[i].saturating_add(1);
            if d < self.detrended(self.short[i]) {
                self.short[i] = p;
            }
        }
        if d < self.detrended(self.cur) {
            self.cur = p;
        }
    }

    /// 지금 추정. 관측이 하나도 없으면 `None`.
    pub fn map(&self) -> Option<DeviceMap> {
        let m = self.intercept();
        if !m.is_finite() {
            return None;
        }
        let dev0 = self.last_played as f64 * self.nominal_frame_us;
        let max = MAX_SLOPE_PPM * 1e-6;
        let slope = self.slope.clamp(-max, max);
        Some(DeviceMap {
            wall_us: m + self.slope * (dev0 - self.origin_dev_us) + dev0,
            frame_us: self.nominal_frame_us * (1.0 + slope),
            f0: self.last_played,
            slope_ppm: slope * 1e6,
            slope_limited: self.slope.abs() > max,
            generation: self.generation,
            jump_us: self.jump_us,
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

    /// 처음 1.5초(점 3개 전)는 `DeviceClock`과 같은 성질이다: 기울기 0, 편향 ≤ 지난 시간 × 드리프트. 그 뒤로는 점 3개의 기울기만으로도
    /// 편향이 0.2 ms 안이고, 기울기가 들어오는 순간의 계단은 그때까지의 편향만큼이다(한 번).
    #[test]
    fn slope_arrives_within_two_seconds_and_removes_the_bias() {
        for (rate, burst) in DEVICES {
            for ppm in [500.0, -500.0] {
                let mut sim = Sim::new(rate, burst, ppm, 11);
                for (t, m) in sim.run(1.4) {
                    assert_eq!(m.slope_ppm, 0.0);
                    assert!((m.wall_us - t).abs() <= 1.5 * 500.0 + 50.0, "{rate} {ppm}");
                }
                sim.run(0.8);
                let worst = sim.run(1.7).iter().map(|(t, m)| (m.wall_us - t).abs()).fold(0.0, f64::max);
                println!("{rate}/{burst} {ppm:+}ppm 2.2~3.9초 편향 최대 {worst:.1}µs, 기울기 {:.0}ppm", sim.tl.map().unwrap().slope_ppm);
                assert!(worst <= 200.0, "{rate} {ppm}: {worst}");
            }
        }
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
                    // 움직인 양 = 공백의 크기(서보가 4 ms와 견주는 값)
                    let jump = sim.tl.map().unwrap().jump_us - before.jump_us;
                    assert!((jump - gap_ms * 1e3).abs() <= 300.0, "{rate} {gap_ms}ms {ppm}: 움직인 양 {jump:.0}µs");
                }
            }
        }
    }

    /// 콜백이 긴 장치(10~21 ms)에서 관측이 늦는 양이 콜백 지터 + 워커 폴링 간격의 합일 때(2피어 시뮬레이션의 모형: 0~0.3 ms + 0~0.5~1.2 ms —
    /// 삼각 분포라 0 근처가 드물다) 뜀이 없으면 다시 시작하지 않는다. 고치기 전에는 150 ms 창의 관측 7~15개가 모두 늦은 때마다 뜀으로
    /// 읽었다: 이 창이 그러면 위로(`UP_CONFIRM`), 앞 차례 창이 그러면 아래로(`short_base`). 이 조건에서 441·480프레임은 30분에 6회,
    /// 1024프레임은 수백 회 다시 시작했고, 위로 읽은 때마다 절편이 0.4~0.7 ms 떴다 내려왔다. 진짜 뜀은 여전히 잡는다
    /// (`small_jump_restarts_once_and_keeps_slope`, 공백 시험들).
    #[test]
    fn sparse_observations_do_not_restart_without_a_jump() {
        for (rate, burst) in [(44_100u32, 441u64), (48_000, 480), (48_000, 1024)] {
            let (mut restarts, mut moved, mut worst) = (0u32, 0f64, 0f64);
            for seed in 1..=6u64 {
                let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
                let mut tl = DeviceTimeline::new(rate);
                let frame_us = 1e6 / rate as f64 * (1.0 + 100e-6);
                let (mut played, mut jump_us) = (0u64, 0.0);
                while (played as f64) * frame_us < 300e6 {
                    played += burst;
                    let t = 7e6 + played as f64 * frame_us;
                    let late = rng.next() * 300.0 + rng.next() * (500.0 + rng.next() * 700.0);
                    tl.observe(t + late, played);
                    let m = tl.map().unwrap();
                    if t > 37e6 {
                        worst = worst.max((m.wall_us - t).abs());
                        moved = moved.max((m.jump_us - jump_us).abs());
                    }
                    jump_us = m.jump_us;
                }
                restarts += tl.map().unwrap().generation;
            }
            println!("{rate}/{burst}: 30분에 다시 시작 {restarts}회(가장 크게 움직인 것 {moved:.0}µs), 30초 뒤 편향 최대 {worst:.0}µs");
            // 편향은 창(2초)의 최솟값이 0에서 떨어진 만큼이다 — 관측이 적을수록 크다(콜백 21 ms면 2초에 94개)
            // 콜백 21 ms(창에 관측 7개, 절편 창에 94개)는 드물게 남는다: 30분에 1회, 움직임 0.16 ms(고치기 전 수백 회·0.7 ms)
            assert!(restarts <= if burst > 500 { 2 } else { 0 } && moved < 250.0 && worst < 350.0, "{rate}/{burst}: 다시 시작 {restarts}회, 움직임 {moved}, 편향 {worst}");
        }
    }

    /// 작은 공백(1.5 ms) 바로 뒤의 큰 공백(5·50 ms): 콜백이 긴 장치는 작은 공백을 더 모으는 중이다(`UP_CONFIRM`) — 그래도 큰 공백은
    /// 관측 `HIGH_CONFIRM`개 + 75 ms 만에 잡는다 — develop(0.14~0.21초)과 같다(#345 리뷰 M1). 고치기 전에는 40개가 찰 때까지 최솟값(큰 공백 전의 관측)만 봐서 441프레임은
    /// 0.44~0.48초, 1024프레임은 0.90~0.94초 동안 큰 공백만큼 어긋나 있었다(develop은 0.14~0.21초).
    #[test]
    fn a_big_gap_while_collecting_more_is_caught_at_once() {
        for (rate, burst) in [(44_100u32, 441u64), (48_000, 480), (48_000, 1024), (48_000, 128)] {
            for after_ms in [80.0, 160.0, 300.0] {
                for big_ms in [5.0, 50.0] {
                    let (mut worst, mut sum) = (0f64, 0.0);
                    for seed in 1..=24u64 {
                        let mut sim = Sim::new(rate, burst, 150.0, seed * 7919);
                        sim.run(30.0);
                        let before = sim.tl.map().unwrap();
                        sim.base_us += 1_500.0;
                        sim.run(after_ms / 1000.0);
                        sim.base_us += big_ms * 1000.0;
                        let t_gap = sim.truth(sim.played as f64);
                        let out = sim.run(6.0);
                        // 편향이 0.35 ms 안에 들어 그 뒤로 머무는 때
                        let settled = out.iter().rev().take_while(|(t, m)| (m.wall_us - t).abs() <= 350.0).last().map_or(f64::INFINITY, |(t, _)| t - t_gap);
                        worst = worst.max(settled);
                        sum += settled;
                        let m = sim.tl.map().unwrap();
                        let jump = m.jump_us - before.jump_us;
                        assert!((jump - 1_500.0 - big_ms * 1e3).abs() <= 400.0, "{rate}/{burst} {after_ms}+{big_ms}: 움직인 양 {jump:.0}µs");
                        assert!((1..=3).contains(&(m.generation - before.generation)), "{rate}/{burst} {after_ms}+{big_ms}: 세대 {}", m.generation);
                    }
                    println!("{rate}/{burst} 1.5 ms 뒤 {after_ms} ms에 {big_ms} ms: 0.35 ms 안까지 평균 {:.0} 최대 {:.0} ms", sum / 24.0 / 1e3, worst / 1e3);
                    assert!(worst <= 250_000.0, "{rate}/{burst} {after_ms}+{big_ms}: {worst:.0}µs");
                }
            }
        }
    }

    /// 뜀 뒤 구간의 최악값: (기울기 오차 ppm, 편향 µs). `from_us` ≤ 뜀 뒤 경과 < `to_us`.
    fn worst_between(out: &[(f64, DeviceMap)], t0: f64, from_us: f64, to_us: f64, ppm: f64) -> (f64, f64) {
        let (mut slope, mut bias) = (0f64, 0f64);
        for (t, m) in out.iter().filter(|(t, _)| (from_us..to_us).contains(&(t - t0))) {
            slope = slope.max((m.slope_ppm - ppm).abs());
            bias = bias.max((m.wall_us - t).abs());
        }
        (slope, bias)
    }

    /// PR #297 M4: 기울기를 얻은 뒤에는 문턱이 0.4 ms라 ±0.75·1·2 ms 뜀도 다시 시작한다(세대 +1). 옛 점은 구간별 맞춤에
    /// 남아 기울기가 흔들리지 않는다(이전: ±2 ms 뜀에 리셋 없이 기울기 오차 150ppm, 편향 286 µs가 20초).
    #[test]
    fn small_jump_restarts_once_and_keeps_slope() {
        for (rate, burst) in DEVICES {
            for jump_us in [750.0, -750.0, 1_000.0, -1_000.0, 2_000.0, -2_000.0] {
                let mut sim = Sim::new(rate, burst, 100.0, 5);
                sim.run(30.0);
                sim.base_us += jump_us;
                let t_jump = sim.truth(sim.played as f64);
                let out = sim.run(25.0);
                // 콜백이 10 ms인 장치는 3 ms 아래의 위쪽 뜀을 관측 40개(0.4초)가 모인 뒤에 믿는다(`UP_CONFIRM`): 창이 75 ms 엇갈려 있어 0.49초 안
                let from = if burst > 180 && jump_us > 0.0 { 500_000.0 } else { 300_000.0 };
                let (slope, bias) = worst_between(&out, t_jump, from, f64::MAX, 100.0);
                let gen = out[out.len() - 1].1.generation;
                println!("{rate}/{burst} {jump_us:+.0}µs 뜀: 세대 {gen}, {:.2}초 뒤부터 기울기 오차 최대 {slope:.1}ppm, 편향 최대 {bias:.1}µs", from / 1e6);
                assert_eq!(gen, 1, "{rate} {jump_us}");
                assert!(slope <= 20.0 && bias <= 100.0, "{rate} {jump_us}: {slope} {bias}");
                // 위로 뛰면 그 크기 그대로다. 아래로 뛰면 최솟값인 절편이 다시 시작 전에 먼저 따라가 문턱 + 지터 폭(0.9 ms)까지 작게 나온다
                let short = (jump_us - out[out.len() - 1].1.jump_us) * jump_us.signum();
                assert!((-200.0..=if jump_us > 0.0 { 200.0 } else { 900.0 }).contains(&short), "{rate} {jump_us}: 모자란 양 {short:.0}µs");
            }
        }
    }

    /// 문턱(0.4 ms)보다 작은 뜀(±0.35 ms)은 다시 시작하지 않는다 — 남은 한계의 크기를 고정해 둔다. 위로 뛰면 절편 창(2초)에
    /// 옛 점이 남는 동안 편향이 뜀 크기만큼이고, 그 뒤 20초는 직선이 계단을 기울기로 읽는다(≈ 1.5 × 계단 / 20초 = 26ppm,
    /// 편향 2초 × 그 오차). 이전에는 문턱이 3 ms라 같은 일이 2.9 ms 뜀까지 일어났다. 문턱 바로 위(0.4~0.55 ms쯤)는 짧은 창
    /// 최솟값의 지터(콜백 10 ms면 창에 15개뿐)만큼 흐려서 잡힐 때도 안 잡힐 때도 있다 — 안 잡히면 이 시험과 같은 크기다.
    #[test]
    fn sub_threshold_jump_stays_within_its_own_size() {
        for (rate, burst) in DEVICES {
            for jump_us in [350.0, -350.0] {
                let mut sim = Sim::new(rate, burst, 100.0, 5);
                sim.run(30.0);
                sim.base_us += jump_us;
                let t_jump = sim.truth(sim.played as f64);
                let out = sim.run(21.0);
                let (_, bias_early) = worst_between(&out, t_jump, 0.0, 2_500_000.0, 100.0);
                let (slope, bias_late) = worst_between(&out, t_jump, 2_500_000.0, f64::MAX, 100.0);
                println!("{rate}/{burst} {jump_us:+.0}µs 뜀(리셋 없음): 처음 2.5초 편향 최대 {bias_early:.1}µs, 그 뒤 기울기 오차 최대 {slope:.1}ppm, 편향 최대 {bias_late:.1}µs");
                assert_eq!(out[out.len() - 1].1.generation, 0, "{rate} {jump_us}");
                assert!(bias_early <= 400.0 && slope <= 35.0 && bias_late <= 80.0, "{rate} {jump_us}: {bias_early} {slope} {bias_late}");
                let out = sim.run(4.0);
                let (t, m) = out[out.len() - 1];
                assert!((m.wall_us - t).abs() <= 50.0 && (m.slope_ppm - 100.0).abs() <= 20.0, "{jump_us}: {} {}", m.wall_us - t, m.slope_ppm);
            }
        }
    }

    /// 켠 직후(0.7~1.2초)의 문턱(3 ms) 아래 뜀: 점 3개로 맞춘 기울기가 뜀을 드리프트로 읽지 않는다(#301 리뷰 L1). 편향이 0.5 ms
    /// 안으로 돌아와 머물 때까지의 시간을 본다.
    #[test]
    fn early_jump_is_not_read_as_drift() {
        let mut worst = 0f64;
        for (rate, burst) in DEVICES {
            for jump_us in [2_800.0, -2_800.0] {
                for at in [0.7, 0.95, 1.2] {
                    let mut sim = Sim::new(rate, burst, 100.0, 5);
                    sim.run(at);
                    sim.base_us += jump_us;
                    let t_jump = sim.truth(sim.played as f64);
                    let out = sim.run(30.0);
                    // 점 3~7개로 맞추는 동안(뜀 뒤 2.5초)에는 한도를 넘는 기울기를 쓰지 않는다
                    assert!(out.iter().filter(|(t, _)| *t < t_jump + 2.5e6).all(|(_, m)| !m.slope_limited), "{rate} {jump_us} {at}");
                    let back = out.iter().filter(|(t, m)| (m.wall_us - t).abs() > 500.0).map(|(t, _)| (t - t_jump) / 1e6).fold(0.0, f64::max);
                    println!("{rate}/{burst} {jump_us:+.0}µs 뜀 @{at}s: 0.5 ms 안까지 {back:.2}s");
                    worst = worst.max(back);
                }
            }
        }
        assert!(worst <= 7.5, "{worst:.2}s");
    }

    /// 아래로 뛴 관측은 이어서 두 번 보면 다시 시작한다(세대 +1, 기울기 유지). 첫 관측은 이른 관측일 수 있어 넣지 않는다.
    #[test]
    fn downward_jump_restarts_on_second_observation() {
        let mut sim = Sim::new(48_000, 128, 100.0, 6);
        sim.run(30.0);
        sim.base_us -= 10_000.0;
        let (_, m) = sim.step();
        assert_eq!(m.generation, 0);
        let (t, m) = sim.step();
        assert_eq!(m.generation, 1);
        assert!((m.wall_us - t).abs() <= 600.0, "아래로 뛴 둘째 관측부터 새 수준: {}", m.wall_us - t);
        let out = sim.run(3.0);
        let (t, m) = out[out.len() - 1];
        assert_eq!(m.generation, 1);
        assert!((m.wall_us - t).abs() <= 50.0);
        assert!((m.slope_ppm - 100.0).abs() <= 20.0);
    }

    /// PR #297 M1: 이른 관측 하나(벽시계를 먼저 읽고 그 사이 콜백이 끝남). 문턱(0.4 ms)보다 크면 버린다 — 세대도 편향도
    /// 그대로다(이전: 0.5·1·2·2.9 ms 이른 관측에 편향 0.35·0.85·1.86·2.77 ms가 1.5초, 5 ms면 세대 +2에 편향 4.8 ms).
    /// 문턱보다 작으면(0.3 ms) 그 크기 안에서 절편 창(2초)에 남는다.
    #[test]
    fn single_early_observation_is_rejected() {
        for (rate, burst) in DEVICES {
            for early_us in [300.0, 500.0, 1_000.0, 2_000.0, 2_900.0, 5_000.0] {
                let mut sim = Sim::new(rate, burst, 100.0, 21);
                sim.run(30.0);
                sim.played += sim.burst;
                let t0 = sim.truth(sim.played as f64);
                sim.tl.observe(t0 - early_us, sim.played);
                let at_once = (sim.tl.map().unwrap().wall_us - t0).abs();
                let out = sim.run(5.0);
                let (slope, bias) = worst_between(&out, t0, 0.0, 2_500_000.0, 100.0);
                let (_, bias_late) = worst_between(&out, t0, 2_500_000.0, f64::MAX, 100.0);
                let gen = out[out.len() - 1].1.generation;
                println!("{rate}/{burst} {early_us:.0}µs 이른 관측 1개: 세대 {gen}, 그 관측에서 편향 {at_once:.1}µs, 2.5초 동안 편향 최대 {bias:.1}µs·기울기 오차 최대 {slope:.1}ppm, 그 뒤 {bias_late:.1}µs");
                if early_us > GAP_FIT_US {
                    assert_eq!(gen, 0, "{rate} {early_us}");
                    assert!(at_once <= 50.0 && bias <= 50.0, "{rate} {early_us}: {at_once} {bias}");
                } else {
                    assert!(bias <= early_us + 50.0, "{rate} {early_us}: {bias}");
                }
                assert!(slope <= 20.0 && bias_late <= 50.0, "{rate} {early_us}: {slope} {bias_late}");
            }
        }
    }

    /// PR #297 M2: 5 ms 공백이 3초마다(다시 시작이 4.5초보다 잦다) 나도 기울기가 맞는다 — 구간별 맞춤이라 옛 점을 버리지
    /// 않는다(이전: 60초 뒤에도 기울기 0, 공백 0.35초 뒤 편향 +500ppm 1.07 ms·+100ppm 0.21 ms). 1.5초마다도 본다.
    #[test]
    fn frequent_gaps_still_learn_the_slope() {
        for (rate, burst) in DEVICES {
            for (every_s, ppm) in [(3.0, 500.0), (3.0, 100.0), (3.0, -500.0), (1.5, 500.0)] {
                let mut sim = Sim::new(rate, burst, ppm, 31);
                let (mut worst_bias, mut worst_slope, mut first_fit_s) = (0f64, 0f64, None);
                let mut gaps = 0u32;
                let rounds = (60.0 / every_s) as usize;
                for round in 0..rounds {
                    let t_gap = sim.truth(sim.played as f64);
                    for (t, m) in sim.run(every_s) {
                        if first_fit_s.is_none() && m.slope_ppm != 0.0 {
                            first_fit_s = Some(round as f64 * every_s + (t - t_gap) / 1e6);
                        }
                        // 처음 15초는 수렴 구간. 그 뒤로는 공백 0.35초 뒤부터 다음 공백까지를 본다.
                        if round as f64 * every_s >= 15.0 && t - t_gap >= 350_000.0 {
                            worst_bias = worst_bias.max((m.wall_us - t).abs());
                            worst_slope = worst_slope.max((m.slope_ppm - ppm).abs());
                        }
                    }
                    sim.base_us += 5_000.0;
                    gaps += 1;
                }
                let m = sim.tl.map().unwrap();
                println!(
                    "{rate}/{burst} 5ms 공백 {every_s}초마다 {ppm:+.0}ppm: 첫 기울기 {:.1}초, 15초 뒤 기울기 오차 최대 {worst_slope:.1}ppm, 공백 0.35초 뒤 편향 최대 {worst_bias:.1}µs, 세대 {}",
                    first_fit_s.unwrap_or(f64::NAN),
                    m.generation
                );
                // 3초마다면 첫 구간의 점만으로 지렛대가 찬다. 1.5초마다면 구간이 세 점씩이라 여러 구간이 모여야 한다.
                assert!(first_fit_s.is_some_and(|s| s <= if every_s >= 3.0 { 5.0 } else { 12.0 }), "{rate} {every_s} {ppm}: 기울기를 못 얻음");
                // 공백 하나에 다시 시작 하나. 짧은 창의 최솟값이 공백 직전의 늦은 관측 하나였던 경우만 둘이다(드물다).
                assert!((gaps - 1..=gaps + 1).contains(&m.generation), "{rate} {every_s} {ppm}: 세대 {} / 공백 {}", m.generation, gaps - 1);
                assert!(worst_slope <= 30.0 && worst_bias <= 100.0, "{rate} {every_s} {ppm}: {worst_slope} {worst_bias}");
            }
        }
    }

    /// PR #297 M3: 한도를 크게 넘는 드리프트도 다시 시작을 되풀이하지 않고(세대 0) 한도에서 잘려 `slope_limited`로
    /// 드러난다(이전: +1700ppm 60초에 세대 33·기울기 0·limited false·편향 3.4 ms, +3000ppm 세대 57). 절편은 자르지 않은
    /// 기울기로 구하므로 지금 프레임의 시각은 맞고, 앞 프레임으로 갈수록 (드리프트 − 한도)만큼 어긋난다.
    #[test]
    fn drift_beyond_limit_is_clamped_without_restarting() {
        for (rate, burst) in DEVICES {
            for ppm in [1_700.0, 3_000.0, 8_000.0, -2_000.0, -8_000.0] {
                let mut sim = Sim::new(rate, burst, ppm, 41);
                sim.run(10.0);
                let mut worst_bias = 0f64;
                for (t, m) in sim.run(50.0) {
                    assert_eq!(m.generation, 0, "{rate} {ppm}");
                    assert_eq!(m.slope_ppm, MAX_SLOPE_PPM.copysign(ppm), "{rate} {ppm}");
                    assert!(m.slope_limited, "{rate} {ppm}");
                    worst_bias = worst_bias.max((m.wall_us - t).abs());
                }
                println!("{rate}/{burst} {ppm:+.0}ppm: 세대 0, 기울기 한도·limited, 10초 뒤 편향 최대 {worst_bias:.1}µs");
                assert!(worst_bias <= 50.0, "{rate} {ppm}: {worst_bias}");
            }
        }
    }

    /// 유한하지 않은 벽시계 값은 무시한다(PR #297 L3 — 짧은 창 시작 시각이 NaN이 되면 이후 관측마다 창이 닫힌다).
    #[test]
    fn non_finite_wall_time_is_ignored() {
        let mut sim = Sim::new(48_000, 128, 100.0, 8);
        sim.run(30.0);
        let before = sim.tl.map().unwrap();
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            sim.tl.observe(bad, sim.played + 128);
        }
        assert_eq!(sim.tl.map().unwrap(), before);
        let out = sim.run(5.0);
        let (t, m) = out[out.len() - 1];
        assert_eq!(m.generation, 0);
        assert!((m.wall_us - t).abs() <= 50.0);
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

    /// 문턱(0.4 ms)의 헛 감지와 문턱 근처 뜀을 여러 장치 구성·씨앗으로 훑는다(900회, 디버그 빌드 약 10초). 측정용.
    #[test]
    #[ignore = "측정용: cargo test -p band-dsp --lib backing::timeline::tests::seed_sweep -- --ignored --nocapture"]
    fn seed_sweep() {
        /// 뜀 하나 뒤 22초: (세대 증가, 0.3초 뒤부터의 기울기 오차 최대, 편향 최대).
        fn jump(sim: &mut Sim, by_us: f64, ppm: f64) -> (u32, f64, f64) {
            let g0 = sim.tl.map().unwrap().generation;
            sim.base_us += by_us;
            let t0 = sim.truth(sim.played as f64);
            let out = sim.run(22.0);
            let (slope, bias) = worst_between(&out, t0, 300_000.0, f64::MAX, ppm);
            (out[out.len() - 1].1.generation - g0, slope, bias)
        }
        let mut runs = 0u32;
        let (mut false_restarts, mut steady_bias) = (0u32, 0f64);
        // [5 ms 공백, ±1 ms 뜀, ±0.5 ms 뜀] × (세대 0, 세대 1, 세대 2 이상, 기울기 오차 최대, 편향 최대)
        let mut tally = [(0u32, 0u32, 0u32, 0f64, 0f64); 3];
        for (rate, burst) in [(48_000u32, 128u64), (44_100, 441), (48_000, 480), (96_000, 64), (48_000, 1024)] {
            for seed in 1..=60u64 {
                for ppm in [0.0, 300.0, -300.0] {
                    runs += 1;
                    let mut sim = Sim::new(rate, burst, ppm, seed * 7919 + rate as u64);
                    sim.run(25.0);
                    for (t, m) in sim.run(60.0) {
                        steady_bias = steady_bias.max((m.wall_us - t).abs());
                    }
                    false_restarts += sim.tl.map().unwrap().generation;
                    let sign = if seed % 2 == 0 { 1.0 } else { -1.0 };
                    for (k, by_us) in [5_000.0, sign * 1_000.0, sign * 500.0].into_iter().enumerate() {
                        let (gen, slope, bias) = jump(&mut sim, by_us, ppm);
                        let t = &mut tally[k];
                        match gen {
                            0 => t.0 += 1,
                            1 => t.1 += 1,
                            _ => t.2 += 1,
                        }
                        (t.3, t.4) = (t.3.max(slope), t.4.max(bias));
                    }
                }
            }
        }
        println!("{runs}회 × 85초: 헛 다시 시작 {false_restarts}, 정상 상태 편향 최대 {steady_bias:.1}µs");
        for (name, t) in ["5 ms 공백", "±1 ms 뜀", "±0.5 ms 뜀"].into_iter().zip(tally) {
            println!("{name}: 못 잡음 {}, 세대 +1 {}, +2 이상 {}, 0.3초 뒤부터 기울기 오차 최대 {:.1}ppm·편향 최대 {:.1}µs", t.0, t.1, t.2, t.3, t.4);
        }
        assert_eq!(false_restarts, 0);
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
