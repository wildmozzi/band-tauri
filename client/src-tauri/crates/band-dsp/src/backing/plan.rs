//! 음원 계획 계산(P2-38 E1b, 설계 2.4절): 귀 시각 사상과 "기준 시계 `startUs`에 트랙 프레임 `posFrames`가 귀에 닿는다"에서
//! 장치 프레임의 트랙 위치·첫 블록 자리·피드포워드 비율을 구한다. 순수 계산이다(상태·시계 읽기 없음).
//!
//! 사상 `earRefUs(F) = A + (F − F0)·B`: 장치 프레임 F(`out_played_frames` 기준)가 **기준 시계로** 귀에 닿는 시각. 워커가
//! `DeviceTimeline`(장치 프레임 → 콜백 시각)에 콜백 2개·숨은 출력 지연 h·기준 피어 시계(offset·기울기)를 얹어 만든다 —
//! 메트로놈 `OutClock::ear_time_us`와 같은 식이고 장치 프레임 ↔ 벽시계 부분만 기울기 보정 추정기로 바뀐다.

use super::timeline::DeviceMap;
use super::varispeed::TrackPos;
use super::TRACK_RATE;

/// 재생·위치 이동의 시작 여유(µs): 조작한 엔진이 `startUs`를 비우면 지금 + 1초(메트로놈 `DEFAULT_START_LEAD_US`와 같은 값).
pub const START_LEAD_US: f64 = 1_000_000.0;

/// 기준 피어 시계 추정(`ClockSync::estimate`의 결과 가운데 쓰는 것).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RefClock {
    /// `at_us`에서 (기준 시계 − 내 시계), µs.
    pub offset_us: f64,
    /// 기준 시계가 내 시계보다 빠른 비율(ppm).
    pub drift_ppm: f64,
    /// 추정을 요청한 내 시계 시각(µs).
    pub at_us: f64,
    /// 추정이 뜀으로 다시 시작한 횟수와, 그때마다 추정이 움직인 양의 누적 합(µs — 다시 시작 직전 추정을 그 시각까지 이은 값과의 차).
    /// 워커가 센다(`BackingStage`). 사상의 `generation`·`jump_us`에 장치 시간축의 것과 더해 실린다.
    pub restarts: u32,
    pub jump_us: f64,
}

impl RefClock {
    /// 내가 기준이다(계획에 `refPeerId` 없음): offset 0, 기울기 0.
    pub const OWN: RefClock = RefClock { offset_us: 0.0, drift_ppm: 0.0, at_us: 0.0, restarts: 0, jump_us: 0.0 };
}

/// 장치 프레임 → 기준 시계 귀 시각 사상. 워커가 `SeqCell`로 발행하고 `band-backing` 스레드가 읽는다.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EarMap {
    /// 프레임 `f0`이 귀에 닿는 기준 시계 시각(µs).
    pub a_us: f64,
    /// 장치 프레임 하나의 길이(기준 시계 µs) = 명목 주기 × (1 + 장치 기울기) × (1 + 기준 시계 기울기).
    pub b_us: f64,
    pub f0: u64,
    /// 기준 피어 시계 표본이 있다. false면 내지 않는다.
    pub synced: bool,
    /// 사상이 이어지지 않게 움직인 횟수: 장치 시간축의 다시 시작(`DeviceMap::generation`) + 기준 시계 추정의 다시 시작
    /// (`RefClock::restarts`).
    pub generation: u32,
    /// 그때마다 사상이 움직인 양의 누적 합(µs, `DeviceMap::jump_us` + `RefClock::jump_us`). 서보가 앞뒤의 차로 크기를 안다.
    pub jump_us: f64,
}

impl EarMap {
    /// `dev` = 장치 시간축 추정, `burst_frames` = 출력 콜백 크기, `hidden_us` = 숨은 출력 지연 h, `reference` = 기준 피어 시계
    /// (없으면 `synced = false` — 내 시계 그대로 채워 두지만 쓰면 안 된다).
    ///
    /// 콜백이 프레임 `[b, b+n)`을 쓰는 시각이 `dev.wall_at(b+n)`이고 그 버퍼는 장치 출력 버퍼 1개(n)와 h 뒤에 울리므로
    /// 내 시계 귀 시각 = `dev.wall_at(F + 2n) + h`. 기준 시계로는 `+ offset + 기울기 × (그 시각 − 추정 시각)`.
    pub fn compose(dev: &DeviceMap, burst_frames: u32, hidden_us: f64, reference: Option<RefClock>) -> Self {
        let r = reference.unwrap_or(RefClock::OWN);
        let drift = r.drift_ppm * 1e-6;
        let ear_local = dev.wall_us + 2.0 * burst_frames as f64 * dev.frame_us + hidden_us;
        Self {
            a_us: ear_local + r.offset_us + drift * (ear_local - r.at_us),
            b_us: dev.frame_us * (1.0 + drift),
            f0: dev.f0,
            synced: reference.is_some(),
            generation: dev.generation.wrapping_add(r.restarts),
            jump_us: dev.jump_us + r.jump_us,
        }
    }

    /// 장치 프레임 `frame`이 귀에 닿는 기준 시계 시각(µs).
    pub(crate) fn ear_ref_us(&self, frame: f64) -> f64 {
        self.a_us + (frame - self.f0 as f64) * self.b_us
    }

    /// 기준 시계 `ref_us`에 귀에 닿는 장치 프레임(소수).
    pub(crate) fn frame_at(&self, ref_us: f64) -> f64 {
        self.f0 as f64 + (ref_us - self.a_us) / self.b_us
    }

    /// 피드포워드 비율 `R0 = dp*/dF`(장치 프레임당 트랙 프레임) = `B × 48000 / 1e6`. 명목 비율·장치 기울기·기준 시계 기울기가
    /// 모두 들어 있다.
    pub(crate) fn feedforward_ratio(&self) -> f64 {
        self.b_us * TRACK_RATE / 1e6
    }
}

/// 계획의 수치 부분(`refPeerId`는 엔진이 갖는다). 재생 중이면 "기준 시계 `start_us`에 `pos_frames`가 귀에 닿는다",
/// 정지면 `pos_frames`가 멈춘 위치다.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transport {
    pub playing: bool,
    pub pos_frames: u64,
    pub start_us: f64,
}

/// 첫 블록을 어디에 놓을지.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Placement {
    /// 재생 중이 아니다.
    Stopped,
    /// 기준 피어 시계 표본이 없다 — 내지 않는다.
    Unsynced,
    /// 놓을 자리의 위치가 이미 곡 끝을 넘었다.
    Ended,
    /// 장치 프레임 `frame`부터 낸다. 리샘플러는 `x`(= `p*(frame)`, 소수)에서 시작한다.
    Start {
        frame: u64,
        x: TrackPos,
        /// `start_us`가 이미 지나 지금 위치에 합류한다(늦은 입장·늦은 준비·시그널링 지연).
        joined: bool,
    },
}

impl Transport {
    /// 재생·위치 이동 계획: `now_ref_us`(조작한 엔진의 시계) + 1초에 `pos_frames`부터.
    #[cfg(test)]
    pub(crate) fn play_from(pos_frames: u64, now_ref_us: f64) -> Self {
        Self { playing: true, pos_frames, start_us: now_ref_us + START_LEAD_US }
    }

    #[cfg(test)]
    pub(crate) fn paused_at(pos_frames: u64) -> Self {
        Self { playing: false, pos_frames, start_us: 0.0 }
    }

    /// 장치 프레임 `frame`에 낼 트랙 위치 `p*(F) = posFrames + (earRefUs(F) − startUs) × 48000 / 1e6`(소수, 범위로 자르지 않음).
    pub fn track_pos(&self, map: &EarMap, frame: f64) -> f64 {
        self.pos_frames as f64 + (map.ear_ref_us(frame) - self.start_us) * TRACK_RATE / 1e6
    }

    /// 첫 블록의 자리. `earliest_frame` = 지금 채울 수 있는 가장 이른 장치 프레임(이미 채운 곳·앞서 채우는 여유 뒤).
    ///
    /// `p*(F) = posFrames`가 되는 F를 올림한 프레임에서 시작하고(샘플 정확도), 그 프레임이 이미 지났으면 `earliest_frame`에서
    /// `p*(earliest_frame)` 위치로 합류한다. 두 경우 모두 리샘플러 시작 위치는 `p*(frame)`(소수)이라 1프레임 안쪽의 상수
    /// 오차가 없다.
    pub fn place(&self, map: &EarMap, earliest_frame: u64, duration_frames: u64) -> Placement {
        if !self.playing {
            return Placement::Stopped;
        }
        if !map.synced {
            return Placement::Unsynced;
        }
        let on_time = map.frame_at(self.start_us).ceil();
        let joined = on_time < earliest_frame as f64;
        let frame = if joined { earliest_frame } else { on_time as u64 };
        // 올림한 프레임이라 수학적으로 p* ≥ posFrames다. 부동소수 반올림으로 그보다 살짝 작게 나오는 것만 막는다.
        let x = self.track_pos(map, frame as f64).max(self.pos_frames as f64);
        if x >= duration_frames as f64 {
            return Placement::Ended;
        }
        Placement::Start { frame, x: TrackPos::from_f64(x), joined }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(rate: f64, wall_us: f64, f0: u64, slope_ppm: f64) -> DeviceMap {
        DeviceMap { wall_us, frame_us: 1e6 / rate * (1.0 + slope_ppm * 1e-6), f0, slope_ppm, slope_limited: false, generation: 3, jump_us: 0.0 }
    }

    /// 기울기 0·내 시계면 메트로놈 `OutClock::ear_time_us`와 같은 식이다: `dev_now + (J + 2n − played)/rate + extra`.
    #[test]
    fn compose_matches_metronome_ear_time() {
        let d = dev(48_000.0, 5_000_000.0, 96_000, 0.0);
        let m = EarMap::compose(&d, 128, 1_500.0, Some(RefClock::OWN));
        let j = 100_000.0;
        let want = 5_000_000.0 + (j + 2.0 * 128.0 - 96_000.0) * 1e6 / 48_000.0 + 1_500.0;
        assert!((m.ear_ref_us(j) - want).abs() < 1e-6);
        assert!((m.frame_at(want) - j).abs() < 1e-6);
        assert!(m.synced);
        assert_eq!(m.generation, 3);
        assert!((m.feedforward_ratio() - 1.0).abs() < 1e-12);
    }

    /// 기준 시계 offset·기울기와 장치 기울기가 `B`에 곱으로 들어간다. 기준이 없으면 `synced = false`.
    #[test]
    fn compose_applies_reference_clock_and_slopes() {
        let d = dev(44_100.0, 9_000_000.0, 441_000, 400.0);
        let r = RefClock { offset_us: 123_456.0, drift_ppm: -150.0, at_us: 9_010_000.0, restarts: 2, jump_us: -6_000.0 };
        let m = EarMap::compose(&d, 441, 0.0, Some(r));
        let b = 1e6 / 44_100.0 * (1.0 + 400e-6) * (1.0 - 150e-6);
        assert!((m.b_us / b - 1.0).abs() < 1e-15);
        assert!((m.feedforward_ratio() - 48_000.0 / 44_100.0 * (1.0 + 400e-6) * (1.0 - 150e-6)).abs() < 1e-12);
        // 프레임 F의 내 시계 귀 시각 t → 기준 시계 t + offset + 기울기 × (t − at)
        for f in [441_000.0, 500_000.0, 44_100.0 * 600.0] {
            let local = d.wall_at(f + 882.0);
            let want = local + 123_456.0 - 150e-6 * (local - 9_010_000.0);
            assert!((m.ear_ref_us(f) - want).abs() < 1e-3, "{f}: {} {want}", m.ear_ref_us(f));
        }
        // 기준 시계 추정의 다시 시작은 장치 시간축의 것(세대 3, 움직임 0)에 더해진다
        assert_eq!((m.generation, m.jump_us), (5, -6_000.0));
        assert!(!EarMap::compose(&d, 441, 0.0, None).synced);
    }

    /// 제때 받은 계획: `p* = posFrames`가 되는 프레임을 올림한 자리에서 시작하고, 시작 위치는 그 프레임의 `p*`(소수)다.
    #[test]
    fn on_time_start_is_sample_accurate() {
        for (rate, burst) in [(48_000.0, 128u32), (44_100.0, 441), (96_000.0, 256)] {
            let m = EarMap::compose(&dev(rate, 2_000_000.0, 48_000, 0.0), burst, 700.0, Some(RefClock::OWN));
            let t = Transport::play_from(480_000, 2_000_123.4);
            assert_eq!(t.start_us, 3_000_123.4);
            let Placement::Start { frame, x, joined } = t.place(&m, 50_000, 28_800_000) else { panic!("시작해야 한다") };
            assert!(!joined);
            let r0 = m.feedforward_ratio();
            // 그 프레임의 귀 시각은 startUs 이후 1프레임 안쪽이고, 위치는 그만큼(소수) 나아가 있다
            let late_us = m.ear_ref_us(frame as f64) - t.start_us;
            assert!((0.0..m.b_us).contains(&late_us), "{rate}: {late_us}");
            assert!((x.as_f64() - (480_000.0 + late_us * 0.048)).abs() < 1e-6);
            assert!(x.as_f64() >= 480_000.0 && x.as_f64() < 480_000.0 + r0);
            assert!((t.track_pos(&m, frame as f64) - x.as_f64()).abs() < 1e-6);
        }
    }

    /// 늦게 받은 계획(늦은 입장·준비·시그널링 지연): 지금 채울 프레임의 `p*`로 합류한다.
    #[test]
    fn late_plan_joins_at_current_position() {
        let m = EarMap::compose(&dev(48_000.0, 60_000_000.0, 2_880_000, 0.0), 128, 0.0, Some(RefClock::OWN));
        let t = Transport { playing: true, pos_frames: 1_000, start_us: 30_000_000.0 };
        let earliest = 2_880_000 + 4_800;
        let Placement::Start { frame, x, joined } = t.place(&m, earliest, 28_800_000) else { panic!("합류해야 한다") };
        assert!(joined);
        assert_eq!(frame, earliest);
        let want = 1_000.0 + (m.ear_ref_us(earliest as f64) - 30_000_000.0) * 0.048;
        assert!((x.as_f64() - want).abs() < 1e-6);
        assert!(want > 1_440_000.0, "30초 넘게 지난 위치");
        // 곡이 그 전에 끝났으면 합류하지 않는다
        assert_eq!(t.place(&m, earliest, 1_440_000), Placement::Ended);
    }

    #[test]
    fn stopped_and_unsynced_do_not_start() {
        let d = dev(48_000.0, 1_000_000.0, 48_000, 0.0);
        let synced = EarMap::compose(&d, 128, 0.0, Some(RefClock::OWN));
        let unsynced = EarMap::compose(&d, 128, 0.0, None);
        assert_eq!(Transport::paused_at(500).place(&synced, 48_000, 10_000), Placement::Stopped);
        assert_eq!(Transport::play_from(500, 1_000_000.0).place(&unsynced, 48_000, 10_000), Placement::Unsynced);
    }

    /// 두 기기(48k/128 ↔ 44.1k/441, 서로 다른 시계·기울기)가 같은 계획을 받으면 같은 트랙 프레임이 같은 기준 시각에 귀에 닿는다.
    /// 여기서는 사상이 참값일 때의 계산만 본다(추정 오차는 시간축·시뮬레이션 시험의 몫).
    #[test]
    fn two_devices_place_the_same_track_frame_at_the_same_reference_time() {
        // 기준(A): 자기 시계. 따르는 쪽(B): 시계가 A보다 2.5초 느리고 80ppm 빠르게 간다, 장치는 300ppm 느리다.
        let a = EarMap::compose(&dev(48_000.0, 10_000_000.0, 480_000, -200.0), 128, 900.0, Some(RefClock::OWN));
        let rb = RefClock { offset_us: 2_500_000.0, drift_ppm: -80.0, at_us: 7_500_000.0, ..RefClock::OWN };
        let b = EarMap::compose(&dev(44_100.0, 7_500_000.0, 441_000, 300.0), 441, 4_000.0, Some(rb));
        let t = Transport::play_from(240_000, 10_000_000.0);
        let dur = 28_800_000;
        let (Placement::Start { frame: fa, x: xa, .. }, Placement::Start { frame: fb, x: xb, .. }) = (t.place(&a, 480_000, dur), t.place(&b, 441_000, dur)) else {
            panic!("둘 다 시작해야 한다")
        };
        // 각자 리샘플러가 x에서 시작해 프레임마다 R0씩 나아가면, 트랙 프레임 q가 귀에 닿는 기준 시각은
        // earRef(frame + (q − x)/R0)다. 두 기기에서 같아야 한다.
        for q in [240_010.0, 300_000.0, 2_000_000.0, 28_000_000.0] {
            let ta = a.ear_ref_us(fa as f64 + (q - xa.as_f64()) / a.feedforward_ratio());
            let tb = b.ear_ref_us(fb as f64 + (q - xb.as_f64()) / b.feedforward_ratio());
            let want = t.start_us + (q - 240_000.0) / 0.048;
            assert!((ta - want).abs() < 1e-2 && (tb - want).abs() < 1e-2, "q={q}: A {:.4} B {:.4}", ta - want, tb - want);
        }
    }
}
