//! 음원 전용 가변 비율 리샘플러(P2-38 E1b, 설계 2.5절 (1)).
//!
//! 창 씌운 sinc 다상 보간기다. `StreamResampler`(rubato)와 달리
//! - **입력 위치 `x`(트랙 프레임, Q32.32 고정소수)를 직접 센다.** 출력 샘플마다 `x += 비율`이고, 그 샘플의 값은 `x`를 중심으로 한
//!   필터 합이다. 그래서 "출력 샘플의 트랙 위치 = `x`"가 정의이고 필터 지연이 위치 계산에 나타나지 않는다(지연 = 반폭만큼
//!   앞을 미리 읽는 것).
//! - 모든 장치 레이트에서 늘 돈다(48 kHz도 통과 경로가 없다).
//! - 비율(출력 프레임당 입력 프레임)을 명목값의 ±2300ppm 안에서 바꿀 수 있고, 바꿔도 위상이 이어지고 할당이 없다.
//!
//! 커널: `h(t) = c · sinc(c·t) · kaiser(t / W)`, `t` = 입력 프레임, `c` = min(1, 장치 레이트/48000)(차단 = 낮은 쪽 레이트의
//! 나이퀴스트), `W` = 32 / `c`(반폭). 48 kHz 이상 장치는 64탭(반폭 32), 44.1 kHz는 70탭(반폭 35)이다. 512 위상 표 + 위상
//! 사이 선형 보간. 위상마다 DC 이득을 1로 맞춘다.
//!
//! 쓰는 법(`band-backing` 스레드): `reset(x)` → `next_input_frame()`부터 이어지는 섞은 스테레오를 `push` → `render`.
//! 곡 첫머리 앞·끝 뒤 프레임은 부르는 쪽이 0으로 넣는다.

use super::TRACK_RATE;

/// 지원하는 장치 레이트(Hz). 밖이면 음원 재생을 켜지 않는다(`backing-unsupported-device`).
pub(crate) const MIN_DEVICE_RATE: u32 = 44_100;
pub(crate) const MAX_DEVICE_RATE: u32 = 192_000;
/// 비율 한도: 명목 비율(48000/장치 레이트) 대비 ±ppm. 입력 한도의 합(장치 기울기 1000 + 기준 시계 1000 + PI 300)이다.
pub(crate) const MAX_SPEED_PPM: f64 = 2300.0;
/// 비율을 바꾸는 단위(출력 프레임). 블록 경계에서만 `set_ratio`를 부른다.
pub const BLOCK_FRAMES: usize = 256;

/// 차단이 입력 나이퀴스트일 때의 커널 반폭(입력 프레임) — 64탭.
const BASE_HALF_WIDTH: f64 = 32.0;
const PHASES: usize = 512;
const PHASE_BITS: u32 = 9;
/// Kaiser 창 β. 9.0 ≈ 저지대역 −90 dB, 전이 폭 ≈ ±2.2 kHz(48k, 64탭) — 통과 20 kHz·저지 28 kHz(48 − 20) 사이에 들어간다.
const KAISER_BETA: f64 = 9.0;
const CH: usize = 2;
/// 이력 버퍼가 커널 창(탭 수) 말고 더 담는 입력 프레임. 한 블록(256 출력 프레임)이 쓰는 입력은 최대 약 280프레임이다.
const BUFFER_EXTRA_FRAMES: usize = 2048;

const FRAC_BITS: u32 = 32;
const FRAC_ONE: i64 = 1 << FRAC_BITS;

/// 트랙 위치(48 kHz 프레임), Q32.32 고정소수. 더하기가 정확해서 "위치 = 시작 + 비율의 합"이 오차 없이 성립한다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct TrackPos(i64);

impl TrackPos {
    pub fn from_frames(frames: i64) -> Self {
        Self(frames << FRAC_BITS)
    }

    pub(crate) fn from_f64(frames: f64) -> Self {
        Self((frames * FRAC_ONE as f64).round() as i64)
    }

    pub fn from_raw(raw: i64) -> Self {
        Self(raw)
    }

    /// 2^-32 프레임 단위 값.
    pub fn raw(self) -> i64 {
        self.0
    }

    /// 이 위치가 든 프레임 번호(내림).
    pub fn floor(self) -> i64 {
        self.0 >> FRAC_BITS
    }

    // 시험과 E2b(계획·서보)가 쓴다 — 엔진(E2a)은 아직 부르지 않는다.
    #[allow(dead_code)]
    pub(crate) fn as_f64(self) -> f64 {
        self.floor() as f64 + (self.0 & (FRAC_ONE - 1)) as f64 / FRAC_ONE as f64
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VarispeedError {
    /// 장치 레이트가 44.1~192 kHz 밖이다.
    UnsupportedDeviceRate(u32),
}

/// 스테레오(인터리브) 가변 비율 리샘플러. 생성 때만 할당한다.
pub struct Varispeed {
    /// 명목 비율(출력 프레임당 입력 프레임) = 48000 / 장치 레이트.
    nominal: f64,
    /// 커널 반폭 H(입력 프레임). 탭 수 = 2H, 출력 하나가 읽는 입력은 `[floor(x) − H + 1, floor(x) + H]`.
    half: usize,
    /// 위상 p(0..512)의 탭 `h(k − p/512)`, k = −H+1..=H. 행 길이 2H.
    taps: Box<[f32]>,
    /// 다음 위상과의 차(`taps[p + 1] − taps[p]`) — 위상 사이 선형 보간용.
    delta: Box<[f32]>,
    /// 입력 이력(인터리브). `buf[0]`의 트랙 프레임 번호가 `base`.
    buf: Box<[f32]>,
    /// `buf`에 든 프레임 수.
    len: usize,
    base: i64,
    /// 다음 출력 샘플의 트랙 위치.
    x: TrackPos,
    /// 출력 샘플당 `x` 증가량(Q32.32).
    step: i64,
}

fn bessel_i0(x: f64) -> f64 {
    let q = x * x / 4.0;
    let (mut sum, mut term) = (1.0, 1.0);
    for k in 1..64 {
        term *= q / (k as f64 * k as f64);
        sum += term;
        if term < sum * 1e-17 {
            break;
        }
    }
    sum
}

/// 커널 값. `t` = 중심에서의 거리(입력 프레임), `c` = 차단(입력 나이퀴스트 대비), `w` = 반폭.
fn kernel(t: f64, c: f64, w: f64) -> f64 {
    let u = t / w;
    if u.abs() >= 1.0 {
        return 0.0;
    }
    let a = std::f64::consts::PI * c * t;
    let sinc = if a.abs() < 1e-9 { 1.0 } else { a.sin() / a };
    c * sinc * bessel_i0(KAISER_BETA * (1.0 - u * u).sqrt()) / bessel_i0(KAISER_BETA)
}

impl Varispeed {
    pub fn new(device_rate: u32) -> Result<Self, VarispeedError> {
        if !(MIN_DEVICE_RATE..=MAX_DEVICE_RATE).contains(&device_rate) {
            return Err(VarispeedError::UnsupportedDeviceRate(device_rate));
        }
        let c = (device_rate as f64 / TRACK_RATE).min(1.0);
        let w = BASE_HALF_WIDTH / c;
        let half = w.ceil() as usize;
        let n = 2 * half;
        let row = |p: usize| -> Vec<f64> {
            let frac = p as f64 / PHASES as f64;
            let mut r: Vec<f64> = (0..n).map(|j| kernel(j as f64 - (half as f64 - 1.0) - frac, c, w)).collect();
            let sum: f64 = r.iter().sum();
            r.iter_mut().for_each(|v| *v /= sum);
            r
        };
        let mut taps = Vec::with_capacity(PHASES * n);
        let mut delta = Vec::with_capacity(PHASES * n);
        let mut cur = row(0);
        for p in 0..PHASES {
            let next = row(p + 1);
            taps.extend(cur.iter().map(|&v| v as f32));
            delta.extend(cur.iter().zip(&next).map(|(&a, &b)| (b - a) as f32));
            cur = next;
        }
        let nominal = TRACK_RATE / device_rate as f64;
        let mut s = Self {
            nominal,
            half,
            taps: taps.into_boxed_slice(),
            delta: delta.into_boxed_slice(),
            buf: vec![0.0; (n + BUFFER_EXTRA_FRAMES) * CH].into_boxed_slice(),
            len: 0,
            base: 0,
            x: TrackPos::from_frames(0),
            step: 0,
        };
        s.set_ratio(nominal);
        s.reset(TrackPos::from_frames(0));
        Ok(s)
    }

    /// 커널 반폭(입력 프레임): 출력 하나가 `floor(x)` 뒤로 이만큼, 앞으로 이만큼 − 1을 읽는다.
    // 시험과 E2b(계획·서보)가 쓴다 — 엔진(E2a)은 아직 부르지 않는다.
    #[allow(dead_code)]
    pub(crate) fn half_width(&self) -> usize {
        self.half
    }

    /// 명목 비율(48000 / 장치 레이트).
    // 시험과 E2b(계획·서보)가 쓴다 — 엔진(E2a)은 아직 부르지 않는다.
    #[allow(dead_code)]
    pub(crate) fn nominal_ratio(&self) -> f64 {
        self.nominal
    }

    /// 지금 비율(출력 프레임당 입력 프레임). 고정소수로 반올림한 값이다.
    // 시험과 E2b(계획·서보)가 쓴다 — 엔진(E2a)은 아직 부르지 않는다.
    #[allow(dead_code)]
    pub(crate) fn ratio(&self) -> f64 {
        self.step as f64 / FRAC_ONE as f64
    }

    /// 출력 샘플당 `x` 증가량(Q32.32) — `position()`이 정확히 이만큼씩 나아간다.
    pub fn step_raw(&self) -> i64 {
        self.step
    }

    /// 비율을 정한다(블록 경계에서만 부른다). 명목 대비 ±`MAX_SPEED_PPM`으로 자르고, 잘랐으면 true.
    pub(crate) fn set_ratio(&mut self, ratio: f64) -> bool {
        let (lo, hi) = (self.nominal * (1.0 - MAX_SPEED_PPM * 1e-6), self.nominal * (1.0 + MAX_SPEED_PPM * 1e-6));
        let limited = !(lo..=hi).contains(&ratio);
        let r = if ratio.is_nan() { self.nominal } else { ratio.clamp(lo, hi) };
        self.step = (r * FRAC_ONE as f64).round() as i64;
        limited
    }

    /// 다음 출력 샘플의 트랙 위치.
    pub fn position(&self) -> TrackPos {
        self.x
    }

    /// 위치를 `x`로 옮기고 이력을 비운다(시작·seek·다시 맞추기). 다음에 넣을 입력은 `next_input_frame()`부터다.
    pub fn reset(&mut self, x: TrackPos) {
        self.x = x;
        self.len = 0;
        self.base = x.floor() - self.half as i64 + 1;
    }

    /// 다음 `push`의 첫 프레임이어야 하는 트랙 프레임 번호(음수·곡 끝 뒤는 부르는 쪽이 0으로 채운다).
    pub fn next_input_frame(&self) -> i64 {
        self.base + self.len as i64
    }

    /// 출력 `out_frames`개를 지금 비율로 내려면 더 넣어야 하는 입력 프레임 수.
    pub fn input_needed(&self, out_frames: usize) -> usize {
        if out_frames == 0 {
            return 0;
        }
        let last = TrackPos(self.x.0 + self.step * (out_frames as i64 - 1));
        (last.floor() + self.half as i64 + 1 - self.next_input_frame()).max(0) as usize
    }

    /// 한 번에 넣을 수 있는 입력 프레임 수(이미 지나간 이력을 버린 뒤).
    pub fn input_space(&self) -> usize {
        self.buf.len() / CH - (self.len - self.stale())
    }

    /// 더는 읽지 않는 앞쪽 프레임 수.
    fn stale(&self) -> usize {
        ((self.x.floor() - self.half as i64 + 1 - self.base).max(0) as usize).min(self.len)
    }

    /// 섞은 스테레오(인터리브)를 `next_input_frame()`부터 이어 넣는다. 반환: 받은 프레임 수(자리가 모자라면 앞부분만).
    pub fn push(&mut self, interleaved: &[f32]) -> usize {
        let cap = self.buf.len() / CH;
        let want = interleaved.len() / CH;
        if self.len + want > cap {
            let drop = self.stale();
            if drop > 0 {
                self.buf.copy_within(drop * CH..self.len * CH, 0);
                self.len -= drop;
                self.base += drop as i64;
            }
        }
        let n = want.min(cap - self.len);
        self.buf[self.len * CH..(self.len + n) * CH].copy_from_slice(&interleaved[..n * CH]);
        self.len += n;
        n
    }

    /// 출력(장치 레이트, 인터리브 스테레오)을 만든다. 반환: 만든 프레임 수 — 입력이 모자라면 `out`보다 적다.
    pub fn render(&mut self, out: &mut [f32]) -> usize {
        let n = 2 * self.half;
        let mut made = 0;
        for o in out.as_chunks_mut::<CH>().0 {
            let start = self.x.floor() - self.half as i64 + 1 - self.base;
            if start < 0 || start as usize + n > self.len {
                break;
            }
            let start = start as usize;
            let frac = (self.x.0 & (FRAC_ONE - 1)) as u32;
            let p = (frac >> (FRAC_BITS - PHASE_BITS)) as usize;
            let mu = (frac & ((1 << (FRAC_BITS - PHASE_BITS)) - 1)) as f32 / (1u32 << (FRAC_BITS - PHASE_BITS)) as f32;
            let (l, r) = dot(&self.taps[p * n..(p + 1) * n], &self.delta[p * n..(p + 1) * n], mu, &self.buf[start * CH..(start + n) * CH]);
            o[0] = l;
            o[1] = r;
            self.x.0 += self.step;
            made += 1;
        }
        made
    }
}

/// `Σ (taps[j] + mu·delta[j]) · 입력[j]`를 좌·우로. 4갈래 누산기로 나눠 컴파일러가 벡터화하게 한다.
#[inline]
fn dot(taps: &[f32], delta: &[f32], mu: f32, inp: &[f32]) -> (f32, f32) {
    let (mut l, mut r) = ([0f32; 4], [0f32; 4]);
    let ((t4, t_rest), (d4, d_rest), (x8, x_rest)) = (taps.as_chunks::<4>(), delta.as_chunks::<4>(), inp.as_chunks::<8>());
    for ((t, d), x) in t4.iter().zip(d4).zip(x8) {
        for i in 0..4 {
            let c = t[i] + mu * d[i];
            l[i] += c * x[2 * i];
            r[i] += c * x[2 * i + 1];
        }
    }
    let (mut ls, mut rs) = ((l[0] + l[1]) + (l[2] + l[3]), (r[0] + r[1]) + (r[2] + r[3]));
    for ((&t, &d), x) in t_rest.iter().zip(d_rest).zip(x_rest.as_chunks::<2>().0) {
        let c = t + mu * d;
        ls += c * x[0];
        rs += c * x[1];
    }
    (ls, rs)
}

#[cfg(test)]
mod tests {
    use super::super::alloc_probe;
    use super::*;
    use std::f64::consts::PI;

    const AMP: f64 = 0.5;

    /// 입력 프레임 `i`의 시험 신호(왼쪽 = 사인, 오른쪽 = 같은 사인의 −1배). 곡 첫머리 앞(i < 0)은 0.
    fn tone_frame(hz: f64, i: i64) -> [f32; 2] {
        if i < 0 {
            return [0.0, 0.0];
        }
        let v = (AMP * (2.0 * PI * hz * i as f64 / TRACK_RATE).sin()) as f32;
        [v, -v]
    }

    /// `x0`에서 시작해 `frames`개를 `ppm`만큼 빠르게/느리게 돌린 출력(왼쪽, 오른쪽)과 각 출력 샘플의 위치.
    fn run_tone(rate: u32, ppm: f64, hz: f64, x0: f64, frames: usize) -> (Vec<f32>, Vec<f64>) {
        let mut v = Varispeed::new(rate).unwrap();
        v.reset(TrackPos::from_f64(x0));
        assert!(!v.set_ratio(v.nominal_ratio() * (1.0 + ppm * 1e-6)));
        let mut out = vec![0f32; frames * 2];
        let mut pos = Vec::with_capacity(frames);
        let mut made = 0;
        let mut chunk = Vec::new();
        while made < frames {
            let n = (frames - made).min(BLOCK_FRAMES);
            let need = v.input_needed(n);
            chunk.clear();
            for k in 0..need {
                chunk.extend(tone_frame(hz, v.next_input_frame() + k as i64));
            }
            assert_eq!(v.push(&chunk), need);
            for k in 0..n {
                pos.push(TrackPos::from_raw(v.position().raw() + v.step_raw() * k as i64).as_f64());
            }
            assert_eq!(v.render(&mut out[made * 2..(made + n) * 2]), n);
            made += n;
        }
        (out, pos)
    }

    /// 한 조건의 측정값: 통과 이득(dB), 위치 오차(트랙 프레임), 잔차(이미지·에일리어싱·보간 오차 전부, 입력 대비 dB).
    struct Meas {
        gain_db: f64,
        pos_err_frames: f64,
        residual_db: f64,
    }

    /// 출력 왼쪽 채널에 "위치 `x`에서의 입력 사인"을 최소제곱으로 맞춘다. 위치는 리샘플러가 센 값 그대로라 맞춘 위상이 곧
    /// 위치 오차이고(필터 지연이 있으면 여기에 나타난다), 맞춘 뒤 남는 것이 왜곡 전부다.
    fn measure(rate: u32, ppm: f64, hz: f64) -> Meas {
        let frames = rate as usize / 2;
        let (out, pos) = run_tone(rate, ppm, hz, 1000.37, frames);
        let w = 2.0 * PI * hz / TRACK_RATE;
        let (mut ss, mut sc, mut cc, mut ys, mut yc) = (0.0, 0.0, 0.0, 0.0, 0.0);
        for (i, &x) in pos.iter().enumerate() {
            let (s, c) = (w * x).sin_cos();
            let y = out[2 * i] as f64;
            assert_eq!(out[2 * i + 1], -out[2 * i], "채널은 같은 계수를 쓴다");
            ss += s * s;
            sc += s * c;
            cc += c * c;
            ys += y * s;
            yc += y * c;
        }
        let det = ss * cc - sc * sc;
        let a = (ys * cc - yc * sc) / det;
        let b = (yc * ss - ys * sc) / det;
        let mut res = 0.0;
        for (i, &x) in pos.iter().enumerate() {
            let (s, c) = (w * x).sin_cos();
            let e = out[2 * i] as f64 - (a * s + b * c);
            res += e * e;
        }
        let amp = (a * a + b * b).sqrt();
        Meas {
            gain_db: 20.0 * (amp / AMP).log10(),
            pos_err_frames: b.atan2(a) / w,
            residual_db: 10.0 * (res / frames as f64 / (AMP * AMP / 2.0)).max(1e-30).log10(),
        }
    }

    const CASES: [(u32, f64); 7] =
        [(48_000, 0.0), (48_000, 2300.0), (48_000, -2300.0), (44_100, 0.0), (44_100, 2300.0), (44_100, -2300.0), (96_000, 0.0)];
    const TONES: [f64; 7] = [100.0, 1_000.0, 5_000.0, 10_000.0, 16_000.0, 19_000.0, 20_000.0];

    /// 주파수 응답 표(설계 2.5절 (1)의 품질 판정): 16 kHz까지 ±0.1 dB, 19 kHz에서 −1 dB 이내, 20 kHz 이하 입력의 이미지·
    /// 에일리어싱(여기서는 맞춘 사인을 뺀 잔차 전체) −80 dB 이하. 표 출력: `-- --nocapture`.
    #[test]
    fn frequency_response_table() {
        for (rate, ppm) in CASES {
            let mut line = format!("48k→{rate} {ppm:+.0}ppm:");
            for hz in TONES {
                let m = measure(rate, ppm, hz);
                line += &format!(" | {:.0}k {:+.3}dB 잔차 {:.1}dB", hz / 1000.0, m.gain_db, m.residual_db);
                if hz <= 16_000.0 {
                    assert!(m.gain_db.abs() <= 0.1, "{rate} {ppm} {hz}Hz 이득 {:.3}dB", m.gain_db);
                }
                if hz <= 19_000.0 {
                    assert!(m.gain_db >= -1.0, "{rate} {ppm} {hz}Hz 이득 {:.3}dB", m.gain_db);
                }
                assert!(m.residual_db <= -80.0, "{rate} {ppm} {hz}Hz 잔차 {:.1}dB", m.residual_db);
                // 위치 = 정의: 맞춘 위상이 0이다(1/1000 프레임 = 0.02 µs 안).
                assert!(m.pos_err_frames.abs() < 1e-3, "{rate} {ppm} {hz}Hz 위치 오차 {:.6}프레임", m.pos_err_frames);
            }
            println!("{line}");
        }
    }

    /// 20 kHz 위 입력(Opus 풀밴드에는 없다)이 44.1 kHz 장치에서 얼마나 접히는지 — 판정 없음, 기록용.
    #[test]
    fn out_of_band_input_at_44k1_is_reported() {
        for hz in [21_000.0, 22_000.0, 23_000.0, 23_900.0] {
            let (out, _) = run_tone(44_100, 0.0, hz, 1000.37, 22_050);
            let rms = (out.iter().step_by(2).map(|&y| y as f64 * y as f64).sum::<f64>() / 22_050.0).sqrt();
            println!("48k→44.1k 입력 {hz}Hz: 출력 전체 {:.1}dB(입력 대비)", 20.0 * (rms / (AMP / 2f64.sqrt())).max(1e-12).log10());
        }
    }

    #[test]
    fn kernel_width_follows_device_rate() {
        for (rate, half) in [(48_000u32, 32usize), (96_000, 32), (192_000, 32), (88_200, 32), (44_100, 35)] {
            let v = Varispeed::new(rate).unwrap();
            assert_eq!(v.half_width(), half, "{rate}");
            // 설계의 미리 읽기 상한: ⌈32 × max(1, 48000/레이트) × 1.0023⌉ + 1
            let bound = (32.0 * (48_000.0 / rate as f64).max(1.0) * 1.0023).ceil() as usize + 1;
            assert!(half <= bound, "{rate}: {half} > {bound}");
            assert_eq!(v.nominal_ratio(), 48_000.0 / rate as f64);
        }
        for rate in [8_000, 32_000, 44_099, 192_001, 384_000] {
            assert_eq!(Varispeed::new(rate).err(), Some(VarispeedError::UnsupportedDeviceRate(rate)));
        }
    }

    /// 48 kHz 장치·비율 1·정수 위치면 출력이 입력 그대로다(지연 0 — 위치가 정의라는 것의 가장 단순한 꼴).
    #[test]
    fn unity_ratio_at_integer_position_is_identity() {
        let mut v = Varispeed::new(48_000).unwrap();
        v.reset(TrackPos::from_frames(500));
        let need = v.input_needed(256);
        let first = v.next_input_frame();
        assert_eq!(first, 500 - 32 + 1);
        let input: Vec<f32> = (0..need as i64).flat_map(|k| tone_frame(997.0, first + k)).collect();
        assert_eq!(v.push(&input), need);
        let mut out = [0f32; 512];
        assert_eq!(v.render(&mut out), 256);
        for k in 0..256 {
            let want = tone_frame(997.0, 500 + k as i64);
            assert!((out[2 * k] - want[0]).abs() < 1e-6 && (out[2 * k + 1] - want[1]).abs() < 1e-6, "{k}: {} {}", out[2 * k], want[0]);
        }
        assert_eq!(v.position(), TrackPos::from_frames(756));
    }

    #[test]
    fn ratio_is_clamped_to_speed_limit() {
        for rate in [44_100u32, 48_000, 96_000] {
            let mut v = Varispeed::new(rate).unwrap();
            let nom = v.nominal_ratio();
            assert!(!v.set_ratio(nom * 1.0023));
            assert!(!v.set_ratio(nom * (1.0 - 0.0023)));
            assert!(v.set_ratio(nom * 1.0024));
            assert!((v.ratio() / nom - 1.0023).abs() < 1e-9);
            assert!(v.set_ratio(nom * 0.99));
            assert!((v.ratio() / nom - (1.0 - 0.0023)).abs() < 1e-9);
            assert!(v.set_ratio(f64::NAN));
            assert!((v.ratio() / nom - 1.0).abs() < 1e-9);
        }
    }

    /// 입력이 모자라면 만들 수 있는 데까지만 만들고, 이어 넣으면 끊김 없이 이어진다(위상·위치 유지).
    #[test]
    fn starved_render_resumes_without_a_seam() {
        let (whole, _) = run_tone(44_100, 1500.0, 440.0, 10.25, 2000);
        let mut v = Varispeed::new(44_100).unwrap();
        v.reset(TrackPos::from_f64(10.25));
        v.set_ratio(v.nominal_ratio() * (1.0 + 1500e-6));
        let mut out = vec![0f32; 4000];
        let mut made = 0;
        let mut starved = 0;
        while made < 2000 {
            // 한 번에 37프레임씩만 넣는다 — 렌더가 중간에 멈추는 경우를 만든다.
            let first = v.next_input_frame();
            let chunk: Vec<f32> = (0..37).flat_map(|k| tone_frame(440.0, first + k)).collect();
            assert_eq!(v.push(&chunk), 37);
            let n = v.render(&mut out[made * 2..]);
            starved += usize::from(n == 0);
            made += n;
        }
        assert!(starved > 0);
        assert_eq!(out, whole);
    }

    /// 위치 계산: 블록마다 비율을 바꿔 가며 10분(디버그 빌드는 30초 — 릴리스 `cargo test --release`가 10분을 돈다) 돌린 뒤
    /// `x` = 시작 + Σ(비율 × 프레임 수), 오차 0. 생성 뒤 할당 0(seek 포함).
    #[test]
    fn position_is_exact_sum_of_ratios_and_nothing_allocates() {
        let secs = if cfg!(debug_assertions) { 30 } else { 600 };
        for rate in [48_000u32, 44_100] {
            let mut v = Varispeed::new(rate).unwrap();
            let nom = v.nominal_ratio();
            let x0 = TrackPos::from_f64(123.456);
            let input = vec![0.25f32; 600 * 2];
            let mut out = [0f32; BLOCK_FRAMES * 2];
            let allocs = alloc_probe::count();
            v.reset(x0);
            let mut expect = x0.raw();
            let mut seed = 0x2545_F491_4F6C_DD1Du64;
            let blocks = secs * rate as usize / BLOCK_FRAMES;
            for b in 0..blocks {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                let ppm = (seed % 4601) as f64 - 2300.0;
                assert!(!v.set_ratio(nom * (1.0 + ppm * 1e-6)));
                let need = v.input_needed(BLOCK_FRAMES);
                assert!(need <= 600 && need <= v.input_space(), "블록 {b}: 입력 {need}");
                assert_eq!(v.push(&input[..need * 2]), need);
                assert_eq!(v.render(&mut out), BLOCK_FRAMES);
                expect += v.step_raw() * BLOCK_FRAMES as i64;
                assert_eq!(v.position().raw(), expect, "블록 {b}");
            }
            v.reset(TrackPos::from_frames(48_000 * 60));
            assert_eq!(alloc_probe::count(), allocs, "{rate}: 생성 뒤 할당");
            let drift = (v.position().as_f64() - 48_000.0 * 60.0).abs();
            assert_eq!(drift, 0.0);
            assert!((expect - x0.raw()) as f64 / FRAC_ONE as f64 > 0.99 * secs as f64 * 48_000.0);
        }
    }

    /// CPU(1코어, 실시간 대비): 스테레오 10초를 256프레임 블록으로. 측정용.
    #[test]
    #[ignore = "측정용: cargo test -p band-dsp --release --lib backing::varispeed::tests::cpu_bench -- --ignored --nocapture"]
    fn cpu_bench() {
        for rate in [44_100u32, 48_000, 96_000, 192_000] {
            let mut v = Varispeed::new(rate).unwrap();
            v.set_ratio(v.nominal_ratio() * 1.0003);
            let input: Vec<f32> = (0..600 * 2).map(|i| (i as f32 * 0.01).sin() * 0.5).collect();
            let mut out = [0f32; BLOCK_FRAMES * 2];
            let secs = 10usize;
            let blocks = secs * rate as usize / BLOCK_FRAMES;
            let mut worst = std::time::Duration::ZERO;
            let mut sink = 0f32;
            let t = std::time::Instant::now();
            for _ in 0..blocks {
                let t1 = std::time::Instant::now();
                let need = v.input_needed(BLOCK_FRAMES);
                v.push(&input[..need * 2]);
                v.render(&mut out);
                worst = worst.max(t1.elapsed());
                sink += out[0];
            }
            let pct = t.elapsed().as_secs_f64() / secs as f64 * 100.0;
            let period_us = BLOCK_FRAMES as f64 * 1e6 / rate as f64;
            println!(
                "48k→{rate} 스테레오 {}탭: CPU {pct:.3}% (1코어, 실시간 대비), 256프레임 블록당 평균 {:.1}µs 최악 {:.1}µs (블록 길이 {period_us:.0}µs) [{sink:.1}]",
                2 * v.half_width(),
                pct / 100.0 * period_us,
                worst.as_secs_f64() * 1e6
            );
        }
    }
}
