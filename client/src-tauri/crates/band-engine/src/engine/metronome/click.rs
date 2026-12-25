//! 출력 콜백(RT) 쪽 클릭: 미리 계산한 48kHz 파형(`ClickRt`)과 워커가 올리는 원자값(`ClickShared`).
//! 할당·락·시스템콜·로그 없음(이동만, 엔진 ⑥-3).
//!
//! 클릭 소리(P2-31): 소리 3가지(`ClickSound`) × 세기 3단(`LEVEL_*`)의 파형을 `ClickRt::new`에서 모두 합성해 둔다(샘플 파일 없음).
//! 어느 소리로·첫 박 강조를 할지는 로컬 설정(`MixControls::click_sound`·`click_accent`, 원자값)이라 콜백이 클릭을 시작할 때 읽는다.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use band_dsp::config::INTERNAL_RATE;
use band_dsp::stats::AtomicF32;

use super::plan::{CLICK_SOUNDS, LEVEL_NORMAL};
#[cfg(test)]
use super::plan::{LEVEL_DOWNBEAT, LEVEL_GROUP};

/// 다음 클릭 없음.
pub(crate) const NO_CLICK: u64 = u64::MAX;
/// 클릭 파형 길이(48kHz 샘플) = 30ms.
pub(crate) const CLICK_LEN: usize = 1440;

/// 클릭 세기 단 수(`plan::LEVEL_*`).
const LEVELS: usize = 3;

/// 다음 클릭 원자값: `frame << 2 | level`.
pub(super) fn encode(frame: u64, level: u8) -> u64 {
    (frame << 2) | (level as u64 & 3)
}

pub(super) fn decode(v: u64) -> (u64, u8) {
    (v >> 2, (v & 3) as u8)
}

/// 사인 버스트(48kHz): 1ms 상승 + 6ms 지수 감쇠. 첫 샘플부터 0이 아니다(시작 위치 판정용). 전부터 쓰던 "삐" 소리.
pub(crate) fn click_wave(freq_hz: f32, amp: f32) -> Box<[f32]> {
    let r = INTERNAL_RATE as f32;
    (0..CLICK_LEN)
        .map(|n| {
            let t = (n + 1) as f32 / r;
            let attack = ((n + 1) as f32 / (0.001 * r)).min(1.0);
            let decay = (-(n as f32) / (0.006 * r)).exp();
            amp * attack * decay * (std::f32::consts::TAU * freq_hz * t).sin()
        })
        .collect()
}

/// 우드블록: 감쇠가 빠른 공명 두 개(기본음 + 2.76배 부분음, 나무 막대의 비조화 배음)와 아주 짧은 상승. 첫 샘플부터 0이 아니다.
fn wood_wave(freq_hz: f32, amp: f32) -> Box<[f32]> {
    let r = INTERNAL_RATE as f32;
    (0..CLICK_LEN)
        .map(|n| {
            let t = (n + 1) as f32 / r;
            let attack = ((n + 1) as f32 / (0.0003 * r)).min(1.0);
            let body = (-(n as f32) / (0.012 * r)).exp() * (std::f32::consts::TAU * freq_hz * t).sin();
            let over = 0.35 * (-(n as f32) / (0.004 * r)).exp() * (std::f32::consts::TAU * freq_hz * 2.76 * t).sin();
            amp * attack * (body + over)
        })
        .collect()
}

/// 림(스틱으로 테 치기): 짧은 잡음 터짐(결정적 LCG) + 고음 공명. 잡음은 1차 고역 통과로 날카롭게 한다. 첫 샘플부터 0이 아니다.
fn rim_wave(freq_hz: f32, amp: f32) -> Box<[f32]> {
    let r = INTERNAL_RATE as f32;
    let mut seed: u32 = 0x9E37_79B9;
    let mut prev = 0.0f32;
    (0..CLICK_LEN)
        .map(|n| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let white = (seed >> 8) as f32 / (1u32 << 23) as f32 - 1.0;
            let hp = white - prev;
            prev = white;
            let t = (n + 1) as f32 / r;
            let noise = 0.5 * hp * (-(n as f32) / (0.0015 * r)).exp();
            let ring = (-(n as f32) / (0.005 * r)).exp() * (std::f32::consts::TAU * freq_hz * t).sin();
            let attack = ((n + 1) as f32 / (0.0002 * r)).min(1.0);
            amp * attack * (noise + ring)
        })
        .collect()
}

/// 소리 하나(`plan::ClickSound::ALL`의 위치)의 세 세기(보통, 묶음 첫 박, 마디 첫 박) 파형. 세기는 높이와 크기로 가른다.
fn sound_waves(sound: usize) -> [Box<[f32]>; LEVELS] {
    match sound {
        // 우드블록
        1 => [wood_wave(880.0, 0.5), wood_wave(1050.0, 0.58), wood_wave(1250.0, 0.66)],
        // 림
        2 => [rim_wave(1700.0, 0.4), rim_wave(1950.0, 0.47), rim_wave(2300.0, 0.55)],
        // 삐(기본) — 전과 같은 값: 강박 1760Hz·0.6, 약박 1100Hz·0.45. 묶음 첫 박은 그 사이.
        _ => [click_wave(1100.0, 0.45), click_wave(1400.0, 0.52), click_wave(1760.0, 0.6)],
    }
}

/// 워커 ↔ 출력 콜백 공유 상태. 모두 원자값.
#[derive(Debug)]
pub struct ClickShared {
    /// 다음 클릭: `frame << 1 | accent`(`out_played_frames` 기준 장치 프레임). 없으면 `NO_CLICK`.
    /// 워커가 올리고(CAS), 콜백이 시작하면서 `NO_CLICK`으로 되돌린다(CAS).
    pub next: AtomicU64,
    /// 48kHz 파형을 장치 레이트로 읽는 보폭(= 48000/장치 레이트). 엔진이 장치를 연 뒤 한 번 쓴다.
    pub step: AtomicF32,
    /// 울린 클릭 수.
    pub clicks: AtomicU64,
    /// 늦게 시작한 클릭 수(파형 중간부터 울렸거나 통째로 놓침).
    pub late: AtomicU64,
    /// 뺀 박 수: 새 자리가 20ms 넘게 지났거나(콜백 공백·시계 점프·계획 변경) 마지막 클릭과 100ms 안(이중 클릭 방지)(PR #34 M3, #176).
    pub skipped: AtomicU64,
    /// 새 자리에서 1ms 넘게 어긋나게(최대 약 20ms) 울리기로 한 클릭 수(시계 점프·계획 변경·콜백 공백, #176 리뷰 M-3).
    pub shifted: AtomicU64,
    /// 녹음 정렬(P2-29 후속, 설계 1.5절 "카운트인 정렬"): 녹음 쓰기 스레드가 기다리는 박 [`align_key`]`(걸기 번호, 계획 세대, 박 번호)`.
    /// 없으면 `NO_CLICK`. 제어 평면(`MetronomeCtl::arm_record_align`)이 쓰고 워커(`BeatScheduler`)가 읽는다. 콜백은 보지 않는다.
    pub(crate) align_want: AtomicU64,
    /// 그 박의 클릭이 시작한 장치 프레임(`out_played_frames` 기준)에 걸기 번호를 붙인 값([`align_frame_value`]). 아직이면 `NO_CLICK`.
    /// 워커가 쓰고 녹음 쓰기 스레드가 [`align_frame_of`]로 읽는다 — 걸기 번호가 다르면(옛 `want`를 읽은 워커가 늦게 쓴 값) 무시한다(#365 리뷰 L-1).
    pub(crate) align_frame: AtomicU64,
    /// 정렬을 건 횟수(걸기 번호의 출처). 제어 평면만 쓴다.
    pub(crate) align_seq: AtomicU64,
}

/// `ClickShared::align_want`의 박 번호 비트 수. 그 위 32비트가 계획 세대(아래 32비트만 — 비교도 같은 비트로), 맨 위 7비트가 걸기 번호.
pub(crate) const ALIGN_BEAT_BITS: u32 = 24;
const ALIGN_GEN_MASK: u64 = (1 << 32) - 1;
const ALIGN_SEQ_SHIFT: u32 = 56;
const ALIGN_SEQ_MASK: u64 = 0x7F; // 맨 위 비트는 늘 0 — 어떤 값도 `NO_CLICK`(u64::MAX)이 되지 않는다
const ALIGN_FRAME_MASK: u64 = (1 << ALIGN_SEQ_SHIFT) - 1;

/// 녹음 정렬 키: 걸기 번호(7비트), 계획 세대(아래 32비트), 박 번호(< 2^24).
pub(crate) fn align_key(seq: u64, gen: u64, beat: u64) -> u64 {
    ((seq & ALIGN_SEQ_MASK) << ALIGN_SEQ_SHIFT) | ((gen & ALIGN_GEN_MASK) << ALIGN_BEAT_BITS) | (beat & ((1 << ALIGN_BEAT_BITS) - 1))
}

/// 키의 계획 세대가 이 세대(아래 32비트)인가.
pub(crate) fn align_key_gen_is(key: u64, gen: u64) -> bool {
    (key >> ALIGN_BEAT_BITS) & ALIGN_GEN_MASK == gen & ALIGN_GEN_MASK
}

/// 키의 박 번호.
pub(crate) fn align_key_beat(key: u64) -> u64 {
    key & ((1 << ALIGN_BEAT_BITS) - 1)
}

/// `align_frame`에 쓰는 값: 키의 걸기 번호 + 프레임(< 2^56 — 48 kHz에서 4만 년).
pub(crate) fn align_frame_value(key: u64, frame: u64) -> u64 {
    (key & (ALIGN_SEQ_MASK << ALIGN_SEQ_SHIFT)) | (frame & ALIGN_FRAME_MASK)
}

/// `align_frame` 값이 이 키(걸기 번호)의 것이면 그 프레임.
pub(crate) fn align_frame_of(key: u64, raw: u64) -> Option<u64> {
    (raw != NO_CLICK && raw >> ALIGN_SEQ_SHIFT == (key >> ALIGN_SEQ_SHIFT) & ALIGN_SEQ_MASK).then_some(raw & ALIGN_FRAME_MASK)
}

impl Default for ClickShared {
    fn default() -> Self {
        Self {
            next: AtomicU64::new(NO_CLICK),
            step: AtomicF32::new(1.0),
            clicks: AtomicU64::new(0),
            late: AtomicU64::new(0),
            skipped: AtomicU64::new(0),
            shifted: AtomicU64::new(0),
            align_want: AtomicU64::new(NO_CLICK),
            align_frame: AtomicU64::new(NO_CLICK),
            align_seq: AtomicU64::new(0),
        }
    }
}

/// 출력 콜백 쪽 클릭 생성기(RT). 파형은 생성 시 모두 미리 할당한다(소리 3 × 세기 3, 약 52KB).
pub struct ClickRt {
    sh: Arc<ClickShared>,
    /// `waves[소리][세기]`.
    waves: [[Box<[f32]>; LEVELS]; CLICK_SOUNDS],
    /// 이번 콜백에서 시작할 클릭: (콜백 안 프레임, 파형 칸, 파형 시작 위치).
    start: Option<(usize, Wave, f32)>,
    /// 울리는 중인 클릭: (파형 칸, 파형 위치).
    playing: Option<(Wave, f32)>,
    step: f32,
}

/// 파형 칸: (소리 번호, 세기).
type Wave = (usize, usize);

impl ClickRt {
    pub fn new(sh: Arc<ClickShared>) -> Self {
        Self { sh, waves: std::array::from_fn(sound_waves), start: None, playing: None, step: 1.0 }
    }

    /// 클릭 하나에 쓸 파형 칸. 첫 박 강조를 끄면(`accent = false`) 모든 박이 보통 세기다. 범위 밖 번호는 기본 소리.
    fn pick_wave(sound: u8, accent: bool, level: u8) -> Wave {
        let s = if (sound as usize) < CLICK_SOUNDS { sound as usize } else { 0 };
        let l = if accent { (level as usize).min(LEVELS - 1) } else { LEVEL_NORMAL as usize };
        (s, l)
    }

    /// RT: 콜백 시작. `before` = 이 콜백 첫 프레임 위치, `frames` = 이 콜백 프레임 수.
    /// `audible = false`(측정 자극이 장치 출력을 대신하는 중)이면 이번 콜백에 걸린 클릭을 소비만 하고 세지 않는다(PR #34 L1).
    /// `sound`·`accent` = 로컬 클릭 설정(`MixControls`). 새로 시작하는 클릭에만 적용한다(울리는 중인 클릭은 그 파형대로 끝난다).
    pub(crate) fn begin(&mut self, before: u64, frames: usize, audible: bool, sound: u8, accent: bool) {
        self.start = None;
        self.step = self.sh.step.load();
        if self.step.is_nan() || self.step <= 0.0 {
            self.step = 1.0;
        }
        let v = self.sh.next.load(Ordering::Acquire);
        if v == NO_CLICK {
            return;
        }
        let (f, level) = decode(v);
        if f >= before + frames as u64 {
            return;
        }
        // 이번 콜백에 걸리면 가져간다. 워커가 동시에 바꿨으면(CAS 실패) 다음 콜백에서 새 값을 본다.
        if self.sh.next.compare_exchange(v, NO_CLICK, Ordering::AcqRel, Ordering::Relaxed).is_err() {
            return;
        }
        if !audible {
            self.playing = None;
            return;
        }
        let wave = Self::pick_wave(sound, accent, level);
        if f >= before {
            self.start = Some(((f - before) as usize, wave, 0.0));
            self.sh.clicks.fetch_add(1, Ordering::Relaxed);
        } else {
            // 늦음: 파형이 아직 남아 있으면 그 위치부터(남은 부분의 시각은 정확), 아니면 버린다.
            self.sh.late.fetch_add(1, Ordering::Relaxed);
            let pos = (before - f) as f32 * self.step;
            if pos < CLICK_LEN as f32 {
                self.start = Some((0, wave, pos));
                self.sh.clicks.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    /// RT: 콜백 안 `i`번째 프레임의 클릭 샘플(게인 전).
    #[inline]
    pub(crate) fn sample(&mut self, i: usize) -> f32 {
        if let Some((at, wave, pos)) = self.start {
            if at == i {
                self.playing = Some((wave, pos));
                self.start = None;
            }
        }
        let Some(((s, l), pos)) = self.playing else {
            return 0.0;
        };
        let Some(w) = self.waves.get(s).and_then(|w| w.get(l)) else {
            self.playing = None;
            return 0.0;
        };
        let idx = pos as usize;
        let frac = pos - idx as f32;
        let a = w.get(idx).copied().unwrap_or(0.0);
        let b = w.get(idx + 1).copied().unwrap_or(0.0);
        let next = pos + self.step;
        self.playing = (next < w.len() as f32).then_some(((s, l), next));
        a + (b - a) * frac
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rt_plays_click_at_exact_frame_and_late_start() {
        let sh = Arc::new(ClickShared::default());
        let mut rt = ClickRt::new(sh.clone());
        sh.next.store(encode(1000 + 37, LEVEL_DOWNBEAT), Ordering::Release);
        rt.begin(1000, 64, true, 0, true);
        let out: Vec<f32> = (0..64).map(|i| rt.sample(i)).collect();
        assert!(out[..37].iter().all(|&x| x == 0.0));
        assert!(out[37] != 0.0);
        assert_eq!(sh.next.load(Ordering::Relaxed), NO_CLICK);
        assert_eq!(sh.clicks.load(Ordering::Relaxed), 1);
        // 늦게 본 클릭: 10프레임 지난 위치부터
        let mut rt2 = ClickRt::new(sh.clone());
        sh.next.store(encode(990, LEVEL_NORMAL), Ordering::Release);
        rt2.begin(1000, 64, true, 0, true);
        let x = rt2.sample(0);
        assert!((x - click_wave(1100.0, 0.45)[10]).abs() < 1e-6);
        assert_eq!(sh.late.load(Ordering::Relaxed), 1);
        // 파형이 끝날 만큼 늦으면 버린다
        sh.next.store(encode(0, LEVEL_NORMAL), Ordering::Release);
        let mut rt3 = ClickRt::new(sh.clone());
        rt3.begin(100_000, 64, true, 0, true);
        assert!((0..64).all(|i| rt3.sample(i) == 0.0));
        assert_eq!(sh.clicks.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn rt_ignores_future_click() {
        let sh = Arc::new(ClickShared::default());
        let mut rt = ClickRt::new(sh.clone());
        sh.next.store(encode(5000, LEVEL_NORMAL), Ordering::Release);
        rt.begin(1000, 64, true, 0, true);
        assert!((0..64).all(|i| rt.sample(i) == 0.0));
        assert_ne!(sh.next.load(Ordering::Relaxed), NO_CLICK);
    }

    #[test]
    fn rt_swallows_click_during_measurement() {
        // 측정 자극이 출력을 대신하는 중에는 클릭을 소비만 하고 세지 않는다(PR #34 L1)
        let sh = Arc::new(ClickShared::default());
        let mut rt = ClickRt::new(sh.clone());
        sh.next.store(encode(1010, LEVEL_DOWNBEAT), Ordering::Release);
        rt.begin(1000, 64, false, 0, true);
        assert!((0..64).all(|i| rt.sample(i) == 0.0));
        assert_eq!(sh.next.load(Ordering::Relaxed), NO_CLICK);
        assert_eq!(sh.clicks.load(Ordering::Relaxed), 0);
        assert_eq!(sh.late.load(Ordering::Relaxed), 0);
    }

    /// 한 콜백에서 클릭 하나를 처음부터 끝까지 울려 돌려준다.
    fn play(level: u8, sound: u8, accent: bool) -> Vec<f32> {
        let sh = Arc::new(ClickShared::default());
        let mut rt = ClickRt::new(sh.clone());
        sh.next.store(encode(0, level), Ordering::Release);
        rt.begin(0, CLICK_LEN, true, sound, accent);
        (0..CLICK_LEN).map(|i| rt.sample(i)).collect()
    }

    fn peak(w: &[f32]) -> f32 {
        w.iter().fold(0.0f32, |m, &x| m.max(x.abs()))
    }

    /// P2-31: 소리마다 세기 3단이 크기 순으로 다르고, 첫 박 강조를 끄면 모든 박이 보통 세기 파형이다.
    #[test]
    fn sounds_levels_and_accent_off() {
        for (i, s) in super::super::plan::ClickSound::ALL.iter().enumerate() {
            let sound = i as u8;
            let (n, g, d) = (play(LEVEL_NORMAL, sound, true), play(LEVEL_GROUP, sound, true), play(LEVEL_DOWNBEAT, sound, true));
            assert!(n[0] != 0.0 && g[0] != 0.0 && d[0] != 0.0, "{s:?}: 첫 샘플부터 소리");
            assert!(peak(&n) < peak(&g) && peak(&g) < peak(&d), "{s:?}: 세기 순서");
            assert!(peak(&d) <= 1.0, "{s:?}: 클립 없음");
            assert_eq!(play(LEVEL_DOWNBEAT, sound, false), n, "{s:?}: 강조 끄면 보통 박");
            assert_eq!(play(LEVEL_GROUP, sound, false), n);
        }
        // 소리끼리 다르다
        assert_ne!(play(LEVEL_NORMAL, 0, true), play(LEVEL_NORMAL, 1, true));
        assert_ne!(play(LEVEL_NORMAL, 1, true), play(LEVEL_NORMAL, 2, true));
        // 기본 소리는 전과 같은 파형(삐 1100Hz/1760Hz)
        assert_eq!(play(LEVEL_NORMAL, 0, true), click_wave(1100.0, 0.45).to_vec());
        assert_eq!(play(LEVEL_DOWNBEAT, 0, true), click_wave(1760.0, 0.6).to_vec());
        // 모르는 소리 번호는 기본 소리
        assert_eq!(play(LEVEL_NORMAL, 200, true), play(LEVEL_NORMAL, 0, true));
    }

    #[test]
    fn encode_roundtrip_levels() {
        for l in [LEVEL_NORMAL, LEVEL_GROUP, LEVEL_DOWNBEAT] {
            assert_eq!(decode(encode(123_456_789, l)), (123_456_789, l));
        }
    }
}
