//! 여러 채널 → 스테레오 다운믹스(설계 1.5절 C1b). 채널 위치마다 왼쪽·오른쪽 계수 하나씩(ITU-R BS.775 방식):
//!
//! | 위치 | L | R |
//! |---|---|---|
//! | 앞 왼쪽·오른쪽(FL·FR) | 1 / 0 | 0 / 1 |
//! | 가운데(FC) | 0.7071 | 0.7071 |
//! | 뒤·옆 왼쪽(BL·SL), 앞 가운데 왼쪽(FLC) | 0.7071 | 0 |
//! | 뒤·옆 오른쪽(BR·SR), 앞 가운데 오른쪽(FRC) | 0 | 0.7071 |
//! | 뒤 가운데(BC) | 0.5 | 0.5 |
//! | LFE | 버림 | 버림 |
//! | 그 밖(위쪽 등) | 0.5 | 0.5 |
//!
//! 모노(채널 하나)는 양쪽에 1. 5.1은 L = FL + 0.7071·(FC + SL), R = FR + 0.7071·(FC + SR)로 웹뷰 변환(C1, Web Audio 규칙)과
//! 같다. 쿼드(FL FR BL BR)는 Web Audio의 0.5·(L + BL)과 달리 L + 0.7071·BL이다(위 표 하나로 모든 배치를 다룬다). 합이 ±1을
//! 넘는 샘플은 인코더에 넣기 전에 ±1로 자른다(드묾 — 정규화하면 흔한 5.1이 3 dB 넘게 작아진다).
//! 순수 계산이다(스레드·I/O 없음).

use crate::error::Code;

/// 채널 위치(해독기의 위치를 이 표로 옮긴다).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Speaker {
    FrontLeft,
    FrontRight,
    FrontCenter,
    Lfe,
    BackLeft,
    BackRight,
    FrontLeftCenter,
    FrontRightCenter,
    BackCenter,
    SideLeft,
    SideRight,
    Other,
}

/// 받는 채널 수 상한(7.1 = 8). 넘으면 `backing-unsupported-format`.
pub(crate) const MAX_CHANNELS: usize = 8;

const HALF_POWER: f32 = std::f32::consts::FRAC_1_SQRT_2;

fn gains(s: Speaker) -> (f32, f32) {
    use Speaker::*;
    match s {
        FrontLeft => (1.0, 0.0),
        FrontRight => (0.0, 1.0),
        FrontCenter => (HALF_POWER, HALF_POWER),
        BackLeft | SideLeft | FrontLeftCenter => (HALF_POWER, 0.0),
        BackRight | SideRight | FrontRightCenter => (0.0, HALF_POWER),
        BackCenter | Other => (0.5, 0.5),
        Lfe => (0.0, 0.0),
    }
}

/// 배치 하나의 계수표.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Downmix {
    /// 채널마다 (L, R).
    gains: Vec<(f32, f32)>,
    /// 1·2채널은 섞지 않는다(복사만).
    passthrough: bool,
}

impl Downmix {
    /// 배치에서 계수표를 만든다. 채널이 없거나 `MAX_CHANNELS`를 넘으면 에러.
    pub(crate) fn new(layout: &[Speaker]) -> Result<Self, String> {
        match layout.len() {
            0 => Err(Code::BackingUnsupportedFormat.err("채널이 없습니다").into()),
            n if n > MAX_CHANNELS => Err(Code::BackingUnsupportedFormat.err(format!("채널 {n}개({MAX_CHANNELS}채널까지)")).into()),
            1 => Ok(Self { gains: vec![(1.0, 1.0)], passthrough: true }),
            2 => Ok(Self { gains: vec![(1.0, 0.0), (0.0, 1.0)], passthrough: true }),
            _ => Ok(Self { gains: layout.iter().map(|s| gains(*s)).collect(), passthrough: false }),
        }
    }

    pub(crate) fn channels(&self) -> usize {
        self.gains.len()
    }

    /// 인터리브 입력(`channels()`채널) → 인터리브 스테레오를 `out` 뒤에 붙인다.
    pub(crate) fn apply(&self, input: &[f32], out: &mut Vec<f32>) {
        let ch = self.gains.len();
        match (self.passthrough, ch) {
            (true, 1) => out.extend(input.iter().flat_map(|s| [*s, *s])),
            (true, _) => out.extend_from_slice(input),
            _ => {
                out.reserve(input.len() / ch * 2);
                for frame in input.chunks_exact(ch) {
                    let (mut l, mut r) = (0.0f32, 0.0f32);
                    for (s, (gl, gr)) in frame.iter().zip(&self.gains) {
                        l += s * gl;
                        r += s * gr;
                    }
                    out.push(l.clamp(-1.0, 1.0));
                    out.push(r.clamp(-1.0, 1.0));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Speaker::*;
    use super::*;

    const L51: [Speaker; 6] = [FrontLeft, FrontRight, FrontCenter, Lfe, SideLeft, SideRight];

    fn mix(layout: &[Speaker], frame: &[f32]) -> (f32, f32) {
        let mut out = Vec::new();
        Downmix::new(layout).unwrap().apply(frame, &mut out);
        (out[0], out[1])
    }

    #[test]
    fn mono_and_stereo_are_copied() {
        assert_eq!(mix(&[FrontCenter], &[0.3]), (0.3, 0.3));
        assert_eq!(mix(&[FrontLeft, FrontRight], &[0.1, -0.2]), (0.1, -0.2));
        // 스테레오는 자르지도 않는다(원본 그대로)
        let mut out = Vec::new();
        Downmix::new(&[FrontLeft, FrontRight]).unwrap().apply(&[0.1, 0.2, 0.3, 0.4], &mut out);
        assert_eq!(out, [0.1, 0.2, 0.3, 0.4]);
    }

    #[test]
    fn five_one_matches_itu_coefficients_and_drops_lfe() {
        let (l, r) = mix(&L51, &[0.2, 0.1, 0.3, 0.9, 0.1, 0.05]);
        assert!((l - (0.2 + HALF_POWER * (0.3 + 0.1))).abs() < 1e-6, "{l}");
        assert!((r - (0.1 + HALF_POWER * (0.3 + 0.05))).abs() < 1e-6, "{r}");
        // LFE만 있으면 무음
        assert_eq!(mix(&L51, &[0.0, 0.0, 0.0, 1.0, 0.0, 0.0]), (0.0, 0.0));
        // 가운데만: 양쪽에 −3 dB
        let (l, r) = mix(&L51, &[0.0, 0.0, 1.0, 0.0, 0.0, 0.0]);
        assert!((l - HALF_POWER).abs() < 1e-6 && (r - HALF_POWER).abs() < 1e-6);
    }

    #[test]
    fn clips_overs_to_unit_range() {
        assert_eq!(mix(&L51, &[1.0, -1.0, 1.0, 0.0, 1.0, -1.0]), (1.0, -1.0));
    }

    #[test]
    fn seven_one_and_quad_and_limits() {
        let l71 = [FrontLeft, FrontRight, FrontCenter, Lfe, BackLeft, BackRight, SideLeft, SideRight];
        let (l, r) = mix(&l71, &[0.0, 0.0, 0.0, 0.0, 0.2, 0.0, 0.0, 0.4]);
        assert!((l - 0.2 * HALF_POWER).abs() < 1e-6 && (r - 0.4 * HALF_POWER).abs() < 1e-6);
        let (l, r) = mix(&[FrontLeft, FrontRight, BackLeft, BackRight], &[0.5, 0.0, 0.0, 0.5]);
        assert!((l - 0.5).abs() < 1e-6 && (r - 0.5 * HALF_POWER).abs() < 1e-6);
        assert!(Downmix::new(&[]).is_err());
        assert!(Downmix::new(&[Other; 9]).unwrap_err().starts_with("backing-unsupported-format"));
        // 여러 프레임
        let mut out = Vec::new();
        Downmix::new(&L51).unwrap().apply(&[0.1; 12], &mut out);
        assert_eq!(out.len(), 4);
    }
}
