//! 믹서: 피어별 gain/mute, 모니터, 마스터, soft clip (설계 문서 1절).
//! 내부 버스는 48kHz 스테레오 인터리브 f32.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

use crate::stats::AtomicF32;

/// 피어별 믹스 제어값(커맨드 스레드 → 워커).
#[derive(Debug)]
pub struct PeerMixCtl {
    pub gain: AtomicF32,
    pub muted: AtomicBool,
    /// -1(왼쪽)..1(오른쪽), 0=중앙.
    pub pan: AtomicF32,
    /// 워커가 갱신하는 피어 레벨(0..1 선형 RMS).
    pub level: AtomicF32,
    /// 관객 PA(관람 방송 전용 믹스, P2-30)에서 이 피어의 음량·음소거·좌우. 위 개인 믹서 값과 따로다 — 서로 건드리지 않는다.
    /// 기본 1·false·0(전원 0 dB·가운데).
    pub(crate) pa_gain: AtomicF32,
    pub(crate) pa_muted: AtomicBool,
    pub(crate) pa_pan: AtomicF32,
}

impl Default for PeerMixCtl {
    fn default() -> Self {
        Self {
            gain: AtomicF32::new(1.0),
            muted: AtomicBool::new(false),
            pan: AtomicF32::new(0.0),
            level: AtomicF32::new(0.0),
            pa_gain: AtomicF32::new(1.0),
            pa_muted: AtomicBool::new(false),
            pa_pan: AtomicF32::new(0.0),
        }
    }
}

/// 관객 PA의 gain·mute·pan → (L, R) 게인. 팬 법칙은 개인 믹서와 같다(`pan_gains`). 가운데(0)는 정확히 (g, g)다:
/// `pan_gains(0)`은 f32에서 1에서 1ulp쯤 벗어나는데, 기본값(전원 0 dB·가운데)의 방송 믹스가 소스를 그대로 더한 값이 되게 한다
/// (내 입력의 탭 게인은 PA 전에도 정확히 1이었다).
fn lr_from(gain: f32, muted: bool, pan: f32) -> (f32, f32) {
    let g = if muted { 0.0 } else { gain };
    if pan == 0.0 {
        return (g, g);
    }
    let (l, r) = pan_gains(pan);
    (g * l, g * r)
}

impl PeerMixCtl {
    pub(crate) fn effective_gain(&self) -> f32 {
        if self.muted.load(Ordering::Relaxed) {
            0.0
        } else {
            self.gain.load()
        }
    }

    /// gain·mute·pan을 반영한 (L, R) 게인.
    pub fn lr_gains(&self) -> (f32, f32) {
        let g = self.effective_gain();
        let (l, r) = pan_gains(self.pan.load());
        (g * l, g * r)
    }

    /// 관객 PA의 gain·mute·pan을 반영한 (L, R) 게인(P2-30).
    pub fn pa_lr_gains(&self) -> (f32, f32) {
        lr_from(self.pa_gain.load(), self.pa_muted.load(Ordering::Relaxed), self.pa_pan.load())
    }

    /// 관객 PA 값을 쓴다(범위는 개인 믹서와 같다: gain 0..4, pan -1..1).
    pub fn set_pa(&self, gain: f32, muted: bool, pan: f32) {
        self.pa_gain.store(clamp_gain(gain));
        self.pa_muted.store(muted, Ordering::Relaxed);
        self.pa_pan.store(clamp_pan(pan));
    }
}

pub fn clamp_pan(p: f32) -> f32 {
    if p.is_finite() {
        p.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

/// Equal-power 팬. L² + R² = 2로 일정하며 중앙(0)에서 (1, 1)이 되도록 √2로 정규화했다
/// (팬을 쓰지 않는 기본 상태의 음량이 바뀌지 않게). 끝(±1)에서는 한쪽 √2, 반대쪽 0.
pub(crate) fn pan_gains(pan: f32) -> (f32, f32) {
    let theta = (clamp_pan(pan) + 1.0) * std::f32::consts::FRAC_PI_4;
    (theta.cos() * std::f32::consts::SQRT_2, theta.sin() * std::f32::consts::SQRT_2)
}

/// 스테레오 버스에 스테레오 소스를 L/R 게인으로 더한다.
#[cfg(test)]
pub(crate) fn add_stereo_lr(bus: &mut [f32], src: &[f32], gl: f32, gr: f32) {
    if gl == 0.0 && gr == 0.0 {
        return;
    }
    for (b, s) in bus.as_chunks_mut::<2>().0.iter_mut().zip(src.as_chunks::<2>().0) {
        b[0] += s[0] * gl;
        b[1] += s[1] * gr;
    }
}

/// 클릭 볼륨 기본값(메트로놈 클릭 게인 `MixControls::click_gain`의 처음 값).
pub(crate) const DEFAULT_CLICK_GAIN: f32 = 0.8;

/// 엔진 전역 믹스 제어값. 엔진 재시작 간에도 유지된다.
#[derive(Debug)]
pub struct MixControls {
    /// 내 입력 뮤트: 송신/모니터/믹스 구독에서 무음(레벨 미터는 계속).
    pub input_muted: AtomicBool,
    pub monitor_enabled: AtomicBool,
    pub monitor_gain: AtomicF32,
    pub master_gain: AtomicF32,
    /// 메트로놈 클릭 볼륨·뮤트(P2-3, 로컬 전용).
    pub click_gain: AtomicF32,
    pub click_muted: AtomicBool,
    /// 클릭 소리 번호(P2-31 ②, 로컬 전용). 엔진 `ClickSound::ALL`의 위치. 0 = 기본 소리.
    pub click_sound: AtomicU8,
    /// 마디 첫 박(과 /8 묶음 첫 박) 강조(P2-31 ①, 로컬 전용). 끄면 모든 박을 같은 세기로 울린다.
    pub click_accent: AtomicBool,
    /// 음원 함께 재생(P2-38)의 전체 음량·뮤트(로컬 전용 — 내 장치 출력에만). 출력 콜백이 읽는다.
    pub backing_gain: AtomicF32,
    pub backing_muted: AtomicBool,
    /// 관객 PA(P2-30)에서 내 입력의 음량·음소거·좌우. 워커가 로컬 소스 슬롯의 PA 게인으로 옮긴다. 기본 1·false·0.
    pub(crate) pa_local_gain: AtomicF32,
    pub(crate) pa_local_muted: AtomicBool,
    pub(crate) pa_local_pan: AtomicF32,
    /// 관객 PA 전체 음량(0..4, 기본 1). 출력 콜백이 PA 버스에 곱한다(soft clip 앞).
    pub pa_master: AtomicF32,
    /// "관객 소리 듣기": 켜면 장치 출력이 개인 믹스·클릭·음원 대신 PA 버스다. 출력 콜백이 읽는다.
    pub pa_monitor: AtomicBool,
}

impl Default for MixControls {
    fn default() -> Self {
        Self {
            input_muted: AtomicBool::new(false),
            monitor_enabled: AtomicBool::new(false),
            monitor_gain: AtomicF32::new(1.0),
            master_gain: AtomicF32::new(1.0),
            click_gain: AtomicF32::new(DEFAULT_CLICK_GAIN),
            click_muted: AtomicBool::new(false),
            click_sound: AtomicU8::new(0),
            click_accent: AtomicBool::new(true),
            backing_gain: AtomicF32::new(1.0),
            backing_muted: AtomicBool::new(false),
            pa_local_gain: AtomicF32::new(1.0),
            pa_local_muted: AtomicBool::new(false),
            pa_local_pan: AtomicF32::new(0.0),
            pa_master: AtomicF32::new(1.0),
            pa_monitor: AtomicBool::new(false),
        }
    }
}

impl MixControls {
    /// 관객 PA에서 내 입력의 (L, R) 게인(P2-30).
    pub fn pa_local_lr_gains(&self) -> (f32, f32) {
        lr_from(self.pa_local_gain.load(), self.pa_local_muted.load(Ordering::Relaxed), self.pa_local_pan.load())
    }

    /// 관객 PA에서 내 입력 값을 쓴다(gain 0..4, pan -1..1).
    pub fn set_pa_local(&self, gain: f32, muted: bool, pan: f32) {
        self.pa_local_gain.store(clamp_gain(gain));
        self.pa_local_muted.store(muted, Ordering::Relaxed);
        self.pa_local_pan.store(clamp_pan(pan));
    }

    /// 관객 PA의 엔진 전역 값(내 입력·전체 음량·듣는 중)을 기본값으로 되돌린다. 피어별 값은 `PeerMixCtl::set_pa`.
    pub fn reset_pa(&self) {
        self.set_pa_local(1.0, false, 0.0);
        self.pa_master.store(1.0);
        self.pa_monitor.store(false, Ordering::Relaxed);
    }
}

pub fn clamp_gain(g: f32) -> f32 {
    if g.is_finite() {
        g.clamp(0.0, 4.0)
    } else {
        0.0
    }
}

/// 스테레오 버스에 스테레오 소스를 gain으로 더한다.
#[cfg(test)]
pub(crate) fn add_stereo(bus: &mut [f32], src: &[f32], gain: f32) {
    if gain == 0.0 {
        return;
    }
    for (b, s) in bus.iter_mut().zip(src) {
        *b += s * gain;
    }
}

/// 내부 채널 수(1/2) 소스를 스테레오 버스에 더한다.
#[cfg(test)]
pub(crate) fn add_internal(bus: &mut [f32], src: &[f32], src_channels: usize, gain: f32) {
    if gain == 0.0 {
        return;
    }
    if src_channels == 2 {
        add_stereo(bus, src, gain);
    } else {
        for (b, s) in bus.as_chunks_mut::<2>().0.iter_mut().zip(src) {
            b[0] += s * gain;
            b[1] += s * gain;
        }
    }
}

const CLIP_KNEE: f32 = 0.8;

/// 부드러운 클리핑: |x| ≤ 0.8은 그대로, 그 위는 tanh로 1.0에 점근.
#[inline]
/// 소스 하나의 **관객 PA 뒤 레벨**(P2-32): 게인 전 스테레오 RMS × PA 게인(좌우 제곱평균) × PA 전체 음량, 0..1로 자른다.
/// 좌우가 같은 소스에는 정확한 식이다(`√((pa_l² + pa_r²) / 2)`). 버스 전체의 soft clip은 반영하지 않는다. 수가 아니면 0.
pub fn post_pa_level(rms: f32, pa_l: f32, pa_r: f32, pa_master: f32) -> f32 {
    let v = rms * ((pa_l * pa_l + pa_r * pa_r) * 0.5).sqrt() * pa_master;
    if v.is_finite() {
        v.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

pub fn soft_clip(x: f32) -> f32 {
    let a = x.abs();
    if a <= CLIP_KNEE {
        x
    } else {
        let room = 1.0 - CLIP_KNEE;
        let y = CLIP_KNEE + room * ((a - CLIP_KNEE) / room).tanh();
        y.copysign(x)
    }
}

/// 0..1 선형 RMS.
#[cfg(test)]
pub(crate) fn rms(buf: &[f32]) -> f32 {
    if buf.is_empty() {
        return 0.0;
    }
    (buf.iter().map(|x| x * x).sum::<f32>() / buf.len() as f32).sqrt().min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn post_pa_level_follows_pa_gain_master_and_pan() {
        let near = |a: f32, b: f32| (a - b).abs() < 1e-6;
        assert!(near(post_pa_level(0.5, 1.0, 1.0, 1.0), 0.5), "기본값이면 게인 전 레벨 그대로");
        assert!(near(post_pa_level(0.5, 0.5, 0.5, 1.0), 0.25), "PA 게인 0.5");
        assert!(near(post_pa_level(0.5, 0.5, 0.5, 0.5), 0.125), "PA 전체 음량");
        assert_eq!(post_pa_level(0.5, 0.0, 0.0, 1.0), 0.0, "PA 음소거");
        assert_eq!(post_pa_level(0.5, 1.0, 1.0, 0.0), 0.0);
        // 좌우 치우침: 등전력 팬은 어느 자리에서나 같은 레벨(좌우 제곱평균)
        for pan in [-1.0, -0.4, 0.3, 1.0] {
            let (l, r) = lr_from(0.5, false, pan);
            assert!((post_pa_level(0.5, l, r, 1.0) - 0.25).abs() < 1e-4, "pan {pan}: {l} {r}");
        }
        assert_eq!(post_pa_level(0.9, 4.0, 4.0, 4.0), 1.0, "0..1로 자른다");
        assert_eq!(post_pa_level(f32::NAN, 1.0, 1.0, 1.0), 0.0);
        assert_eq!(post_pa_level(0.5, f32::INFINITY, 1.0, 1.0), 0.0);
    }

    #[test]
    fn soft_clip_properties() {
        assert_eq!(soft_clip(0.5), 0.5);
        assert_eq!(soft_clip(-0.8), -0.8);
        for i in 0..1000 {
            let x = i as f32 * 0.01;
            let y = soft_clip(x);
            assert!((0.0..=1.0).contains(&y));
            assert_eq!(soft_clip(-x), -y);
            // 단조 증가
            assert!(soft_clip(x + 0.001) >= y);
        }
        // knee에서 연속
        assert!((soft_clip(0.8001) - 0.8001).abs() < 1e-3);
        assert!(soft_clip(100.0) <= 1.0);
    }

    #[test]
    fn mixing_with_gain_and_mute() {
        let ctl = PeerMixCtl::default();
        let mut bus = vec![0.0f32; 8];
        let a = vec![0.5f32; 8];
        add_stereo(&mut bus, &a, ctl.effective_gain());
        assert!(bus.iter().all(|&x| (x - 0.5).abs() < 1e-6));
        ctl.gain.store(0.5);
        add_stereo(&mut bus, &a, ctl.effective_gain());
        assert!(bus.iter().all(|&x| (x - 0.75).abs() < 1e-6));
        ctl.muted.store(true, Ordering::Relaxed);
        add_stereo(&mut bus, &a, ctl.effective_gain());
        assert!(bus.iter().all(|&x| (x - 0.75).abs() < 1e-6));
    }

    #[test]
    fn mono_to_stereo_bus() {
        let mut bus = vec![0.0f32; 6];
        add_internal(&mut bus, &[0.1, 0.2, 0.3], 1, 2.0);
        assert_eq!(bus, vec![0.2, 0.2, 0.4, 0.4, 0.6, 0.6]);
    }

    #[test]
    fn gain_clamping() {
        assert_eq!(clamp_gain(f32::NAN), 0.0);
        assert_eq!(clamp_gain(-1.0), 0.0);
        assert_eq!(clamp_gain(10.0), 4.0);
        assert_eq!(clamp_gain(0.7), 0.7);
    }

    #[test]
    fn rms_level() {
        assert!((rms(&[0.5, -0.5, 0.5, -0.5]) - 0.5).abs() < 1e-6);
        assert_eq!(rms(&[]), 0.0);
        assert_eq!(rms(&[3.0, 3.0]), 1.0, "0..1로 제한");
    }

    #[test]
    fn equal_power_pan() {
        let (l, r) = pan_gains(0.0);
        assert!((l - 1.0).abs() < 1e-6 && (r - 1.0).abs() < 1e-6, "중앙은 단위 게인");
        let (l, r) = pan_gains(-1.0);
        assert!((l - 2f32.sqrt()).abs() < 1e-6 && r.abs() < 1e-6);
        let (l, r) = pan_gains(1.0);
        assert!(l.abs() < 1e-6 && (r - 2f32.sqrt()).abs() < 1e-6);
        for i in -10..=10 {
            let (l, r) = pan_gains(i as f32 / 10.0);
            assert!((l * l + r * r - 2.0).abs() < 1e-5, "파워 일정");
        }
        assert_eq!(pan_gains(f32::NAN), pan_gains(0.0));
        assert_eq!(pan_gains(5.0), pan_gains(1.0));

        let ctl = PeerMixCtl::default();
        ctl.pan.store(1.0);
        let mut bus = vec![0.0f32; 4];
        let (gl, gr) = ctl.lr_gains();
        add_stereo_lr(&mut bus, &[0.5, 0.5, 0.5, 0.5], gl, gr);
        assert!(bus[0].abs() < 1e-6 && (bus[1] - 0.5 * 2f32.sqrt()).abs() < 1e-6);
        ctl.muted.store(true, Ordering::Relaxed);
        assert_eq!(ctl.lr_gains(), (0.0, 0.0));
    }

    /// 관객 PA 값(P2-30)은 개인 믹서 값과 따로다: 한쪽을 바꿔도 다른 쪽 (L, R)이 그대로이고, 기본은 (1, 1)이다.
    #[test]
    fn pa_gains_are_independent_of_personal_mix() {
        let ctl = PeerMixCtl::default();
        assert_eq!(ctl.pa_lr_gains(), (1.0, 1.0));
        ctl.gain.store(0.25);
        ctl.pan.store(-1.0);
        ctl.muted.store(true, Ordering::Relaxed);
        assert_eq!(ctl.pa_lr_gains(), (1.0, 1.0), "개인 음량·팬·뮤트는 PA에 닿지 않는다");
        let personal = ctl.lr_gains();
        ctl.set_pa(0.5, false, 1.0);
        let (l, r) = ctl.pa_lr_gains();
        assert!(l.abs() < 1e-6 && (r - 0.5 * 2f32.sqrt()).abs() < 1e-6, "{l} {r}");
        assert_eq!(ctl.lr_gains(), personal, "PA 값은 개인 믹스에 닿지 않는다");
        ctl.set_pa(9.0, true, f32::NAN);
        assert_eq!((ctl.pa_gain.load(), ctl.pa_pan.load()), (4.0, 0.0), "범위로 자른다");
        assert_eq!(ctl.pa_lr_gains(), (0.0, 0.0), "PA 음소거");

        let c = MixControls::default();
        assert_eq!(c.pa_local_lr_gains(), (1.0, 1.0));
        assert_eq!(c.pa_master.load(), 1.0);
        assert!(!c.pa_monitor.load(Ordering::Relaxed));
        c.set_pa_local(2.0, false, -1.0);
        c.pa_master.store(0.5);
        c.pa_monitor.store(true, Ordering::Relaxed);
        let (l, r) = c.pa_local_lr_gains();
        assert!((l - 2.0 * 2f32.sqrt()).abs() < 1e-5 && r.abs() < 1e-5, "{l} {r}");
        c.reset_pa();
        assert_eq!((c.pa_local_lr_gains(), c.pa_master.load(), c.pa_monitor.load(Ordering::Relaxed)), ((1.0, 1.0), 1.0, false));
        // 개인 쪽 설정은 reset_pa가 건드리지 않는다
        assert_eq!(c.master_gain.load(), 1.0);
    }
}
