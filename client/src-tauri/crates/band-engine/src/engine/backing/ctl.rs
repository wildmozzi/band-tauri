//! 제어 평면 ↔ `band-backing` 스레드 공유 상태(설계 2.3절·2.7절). 엔진 재시작 간에 남는다(`Backing`이 든다).
//!
//! - 곡·계획(`Cmd`)은 락 뒤에 있고 `gen`이 바뀔 때만 스레드가 복사해 간다(비RT 스레드라 짧은 락은 괜찮다).
//! - 트랙 켜기/끄기·트랙별 음량은 원자값이라 스레드가 섞을 때마다 읽는다.
//! - 스레드가 적는 진행 상태(적용한 계획 번호·위치·끝남)는 원자값이다.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;

use band_dsp::backing::plan::Transport;
use band_dsp::stats::AtomicF32;

use super::rt::BackingRtShared;
use super::stall::FeederTiming;
use super::store::BackingTrack;
use super::sync::{MapCell, MapReport, RefPlan};
use super::types::{servo_err_bin, STEM_SLOTS, SERVO_ERR_BINS};

/// 곡과 계획(설계 2.4절). 재생이면 "기준 시계 `start_us`에 트랙 프레임 `pos`가 귀에 닿는다", 정지면 멈춘 위치 `pos`.
/// 계획은 받은 그대로 둔다(곡 끝에 닿아도 바꾸지 않는다 — 끝났는지는 `Ctl::ended_seq`).
#[derive(Clone, Default)]
pub(crate) struct Cmd {
    pub(crate) track: Option<Arc<BackingTrack>>,
    pub(crate) playing: bool,
    pub(crate) pos: u64,
    /// 재생 계획이면 늘 있다(비워 보낸 요청은 엔진이 지금 + 1초로 채운다 — `auto_start`).
    pub(crate) start_us: Option<f64>,
    /// 기준 피어(None = 내 시계).
    pub(crate) ref_peer_id: Option<String>,
    /// `start_us`를 엔진이 정했다. 같은 요청(`startUs` 없음)을 다시 받았는지 가리는 데 쓴다.
    pub(crate) auto_start: bool,
    /// 이 계획의 기준 번호(`RefPlan::set`). 워커가 이 번호로 낸 사상만 쓴다.
    pub(crate) ref_tag: u64,
    /// 계획 번호. 계획(또는 곡)이 바뀔 때마다 오른다 — 스레드는 번호가 바뀌면 새 epoch로 다시 시작한다.
    pub(crate) seq: u64,
    /// 이 곡에 조작(`set_transport`)이 한 번이라도 있었다(없으면 상태 `ready`).
    pub(crate) touched: bool,
}

impl Cmd {
    /// 멈춘 계획으로 바꾼다(위치 `pos`).
    pub(crate) fn pause_at(&mut self, pos: u64, refs: &RefPlan) {
        self.playing = false;
        self.pos = pos;
        self.start_us = None;
        self.ref_peer_id = None;
        self.auto_start = false;
        self.ref_tag = refs.set(None);
    }
}

pub(crate) struct Ctl {
    cmd: Mutex<Cmd>,
    gen: AtomicU64,
    /// 트랙 켜기/끄기(방 공통 값)와 트랙별 음량(각자, 엔진 재시작·곡 교체 간 유지). 칸 = `types::STEM_NAMES` 순서.
    pub(crate) stem_on: [AtomicBool; STEM_SLOTS],
    pub(crate) stem_gain: [AtomicF32; STEM_SLOTS],
    /// 스레드가 마지막으로 적용한 계획 번호.
    pub(crate) applied_seq: AtomicU64,
    /// 곡 끝까지 낸 계획 번호(0 = 없음).
    pub(crate) ended_seq: AtomicU64,
    /// 지금 귀에 닿는 트랙 프레임(스레드가 깰 때마다 갱신). `applied_seq`가 지금 계획일 때만 뜻이 있다.
    pub(crate) pos_frames: AtomicU64,
    /// 지금 소리를 내는 계획 번호(0 = 안 내는 중 — 시작·동기를 기다리거나 멈춤). `pos_frames`가 들리는 위치인지 가린다.
    pub(crate) live_seq: AtomicU64,
    /// 다시 맞춘 횟수(곡을 적재한 뒤 누적).
    pub(crate) resyncs: AtomicU64,
    /// 다시 맞춤 가운데 옮기기 전 오차를 `err_hist`에 센 것(`BackingDiag::sized_resyncs`).
    pub(crate) sized_resyncs: AtomicU64,
    /// 서보 상태(통계): 마지막 블록의 오차(트랙 프레임)와 명목 대비 속도(ppm). 재생 중이 아니면 NaN.
    pub(crate) err_frames: AtomicF32,
    pub(crate) speed_ppm: AtomicF32,
    /// 속도 한도에 닿은 블록 수(곡을 적재한 뒤 누적).
    pub(crate) speed_limited: AtomicU64,
    /// 서보 |오차| 히스토그램(블록마다 하나, 곡을 적재한 뒤 누적 — 진단 `Backing::diag`). 음원 스레드만 더한다(원자값, 락·할당 없음).
    err_hist: [AtomicU32; SERVO_ERR_BINS],
    /// 음원 스레드 밀림 계측(곡을 적재한 뒤 누적 — 진단 `Backing::diag`). 음원 스레드만 적는다.
    pub(crate) timing: FeederTiming,
    /// 기준 피어 선택(워커가 읽는다).
    pub(crate) refs: Arc<RefPlan>,
    /// 지금 엔진의 워커가 내는 귀 시각 사상. 엔진이 없으면 None.
    map: Mutex<Option<Arc<MapCell>>>,
    /// 언더런·늦음 수의 기준: 통계 = `carry` + (지금 엔진의 콜백 누적 − `base`). 곡을 적재할 때 0부터 다시 세고,
    /// 엔진을 다시 시작하면(콜백 누적이 0부터) 그때까지의 값을 `carry`로 옮긴다.
    counts_base: Mutex<[u64; 4]>,
    /// 지금 앞서 채우는 목표(ms). 진단용.
    pub(crate) lead_ms: AtomicU32,
    /// 스레드가 붙어 있다(엔진 실행 중이고 장치 레이트가 지원 범위).
    pub(crate) attached: AtomicBool,
    /// 엔진은 도는데 장치 레이트가 지원 범위(44.1~192 kHz) 밖이라 재생할 수 없다.
    pub(crate) unsupported: AtomicBool,
    /// 지금(또는 마지막) 엔진의 콜백 공유 칸(언더런·늦음 수). 엔진을 다시 시작하면 새 칸으로 바뀐다.
    rt: Mutex<Option<Arc<BackingRtShared>>>,
    /// 스레드를 깨우는 손잡이(붙어 있을 때).
    waker: Mutex<Option<std::thread::Thread>>,
}

impl Default for Ctl {
    fn default() -> Self {
        Self {
            cmd: Mutex::new(Cmd::default()),
            gen: AtomicU64::new(0),
            stem_on: std::array::from_fn(|_| AtomicBool::new(true)),
            stem_gain: std::array::from_fn(|_| AtomicF32::new(1.0)),
            applied_seq: AtomicU64::new(0),
            ended_seq: AtomicU64::new(0),
            pos_frames: AtomicU64::new(0),
            live_seq: AtomicU64::new(0),
            resyncs: AtomicU64::new(0),
            sized_resyncs: AtomicU64::new(0),
            err_frames: AtomicF32::new(f32::NAN),
            speed_ppm: AtomicF32::new(f32::NAN),
            speed_limited: AtomicU64::new(0),
            err_hist: std::array::from_fn(|_| AtomicU32::new(0)),
            timing: FeederTiming::default(),
            refs: Arc::default(),
            map: Mutex::new(None),
            counts_base: Mutex::new([0; 4]),
            lead_ms: AtomicU32::new(0),
            attached: AtomicBool::new(false),
            unsupported: AtomicBool::new(false),
            rt: Mutex::new(None),
            waker: Mutex::new(None),
        }
    }
}

impl Ctl {
    pub(crate) fn generation(&self) -> u64 {
        self.gen.load(Ordering::Acquire)
    }

    pub(crate) fn cmd(&self) -> Cmd {
        self.cmd.lock().clone()
    }

    /// 곡·계획을 고친다. `f`가 true를 돌려주면 바뀐 것이다 — 계획 번호를 올리고 스레드를 깨운다.
    pub(crate) fn update<T>(&self, f: impl FnOnce(&mut Cmd) -> (bool, T)) -> T {
        let mut c = self.cmd.lock();
        let (changed, out) = f(&mut c);
        if changed {
            c.seq += 1;
            self.gen.fetch_add(1, Ordering::AcqRel);
        }
        drop(c);
        if changed {
            self.wake();
        }
        out
    }

    pub(crate) fn wake(&self) {
        if let Some(t) = self.waker.lock().as_ref() {
            t.unpark();
        }
    }

    /// 스레드가 붙는다(엔진 시작).
    pub(crate) fn attach(&self, rt: Arc<BackingRtShared>, map: Arc<MapCell>, thread: Option<std::thread::Thread>) {
        // 새 엔진의 콜백 누적은 0부터다: 지금까지의 값을 carry로 옮긴다
        let (u, l) = self.rt_counts();
        *self.counts_base.lock() = [u, l, 0, 0];
        *self.rt.lock() = Some(rt);
        *self.map.lock() = Some(map);
        *self.waker.lock() = thread;
        self.attached.store(true, Ordering::Release);
    }

    /// 스레드가 떨어졌다(엔진 정지). 다른 피어의 시계를 따르던 재생 계획은 그대로 둔다 — 엔진을 다시 시작하면 그 시계에 맞춰지는
    /// 대로 지금 위치에 합류한다. **내 시계가 기준이던 계획은 그 위치에서 일시정지로 바꾼다**: 서버가 기준 엔진이 다시 시작하면(새 ssrc)
    /// 방을 일시정지로 바꾸므로(설계 3.3절) 방과 맞춘다. 앱 안의 재시작이면 엔진 시계는 이어지지만(P2-29 후속 — `EngineManager`의 시계
    /// 기준 시각) 따르는 쪽은 새 ssrc의 시계 표본을 다시 모아야 하고, 방의 상태도 이미 일시정지다.
    pub(crate) fn detach(&self) {
        self.attached.store(false, Ordering::Release);
        self.unsupported.store(false, Ordering::Release);
        *self.waker.lock() = None;
        *self.map.lock() = None;
        self.clear_servo();
        let pos = self.live_pos();
        let ended = &self.ended_seq;
        self.update(|c| {
            // 곡 끝까지 낸 계획은 그대로 둔다(`ended`로 남는다)
            if !c.playing || c.ref_peer_id.is_some() || ended.load(Ordering::Acquire) == c.seq {
                return (false, ());
            }
            c.pause_at(pos.unwrap_or(c.pos), &self.refs);
            (true, ())
        });
    }

    /// 지금 계획의 기준으로 낸 사상(없으면 None — 엔진이 꺼졌거나 워커가 아직 새 기준으로 내지 않았다).
    pub(crate) fn map(&self, c: &Cmd) -> Option<MapReport> {
        let cell = self.map.lock().clone()?;
        MapReport::read(&cell, c.ref_tag)
    }

    /// 서보가 블록 하나의 오차(트랙 프레임)를 냈다: 진단 히스토그램에 센다.
    pub(crate) fn note_err(&self, err_frames: f64) {
        self.err_hist[servo_err_bin(err_frames)].fetch_add(1, Ordering::Relaxed);
    }

    /// 진단 히스토그램(누적) 복사.
    pub(crate) fn err_hist(&self) -> Vec<u32> {
        self.err_hist.iter().map(|a| a.load(Ordering::Relaxed)).collect()
    }

    /// 서보 값을 비운다(재생 중이 아니다).
    pub(crate) fn clear_servo(&self) {
        self.err_frames.store(f32::NAN);
        self.speed_ppm.store(f32::NAN);
    }

    /// 스레드가 지금 계획을 적용했으면 그 위치(끝났으면 곡 길이).
    fn live_pos(&self) -> Option<u64> {
        let c = self.cmd.lock();
        let dur = c.track.as_ref().map(|t| t.frames)?;
        if self.ended_seq.load(Ordering::Acquire) == c.seq {
            return Some(dur);
        }
        (self.applied_seq.load(Ordering::Acquire) == c.seq).then(|| self.pos_frames.load(Ordering::Relaxed).min(dur))
    }

    /// 지금 계획이 곡 끝까지 나갔는가.
    pub(crate) fn ended(&self, c: &Cmd) -> bool {
        c.playing && self.ended_seq.load(Ordering::Acquire) == c.seq
    }

    /// (계획, 끝났는가, 지금 들리는 위치). 곡이 없으면 None.
    pub(crate) fn progress(&self) -> Option<(Cmd, bool, u64)> {
        let c = self.cmd();
        c.track.as_ref()?;
        let ended = self.ended(&c);
        let pos = if c.playing { self.live_pos().unwrap_or(c.pos) } else { c.pos };
        Some((c, ended, pos))
    }

    /// 방이 지금 듣는 트랙 위치(조작 값 계산용). 내가 소리를 내고 있으면 그 위치, 시작·합류를 기다리는 중이면 기준 시계로
    /// 계산한 위치다. 기준 시계를 모르면 None — 계획의 시작 위치를 대신 주면 방 전체가 되감긴다(#301 리뷰 H1).
    /// `now_us` = 이 엔진의 시계.
    pub(crate) fn shared_pos(&self, c: &Cmd, now_us: f64) -> Option<u64> {
        let dur = c.track.as_ref()?.frames;
        let Some(start_us) = c.start_us.filter(|_| c.playing) else { return Some(c.pos) };
        if self.ended(c) {
            return Some(dur);
        }
        if self.live_seq.load(Ordering::Acquire) == c.seq {
            return Some(self.pos_frames.load(Ordering::Relaxed).min(dur));
        }
        let plan = Transport { playing: true, pos_frames: c.pos, start_us };
        let at = match self.map(c).filter(|m| m.map.synced) {
            // 사상의 기준 프레임은 워커가 낼 때의 재생 프레임이다(5 ms 안쪽)
            Some(m) => plan.track_pos(&m.map, m.map.f0 as f64),
            None if c.ref_peer_id.is_none() => c.pos as f64 + (now_us - start_us) * 0.048,
            None => return None,
        };
        Some((at.max(c.pos as f64) as u64).min(dur))
    }

    fn rt_raw(&self) -> (u64, u64) {
        self.rt.lock().as_ref().map_or((0, 0), |r| (r.underrun_frames.load(Ordering::Relaxed), r.late_frames.load(Ordering::Relaxed)))
    }

    /// (언더런 프레임, 늦은 프레임) — 이 곡을 적재한 뒤 누적(엔진을 다시 시작해도 이어 센다).
    pub(crate) fn rt_counts(&self) -> (u64, u64) {
        let (u, l) = self.rt_raw();
        let [cu, cl, bu, bl] = *self.counts_base.lock();
        (cu + u.saturating_sub(bu), cl + l.saturating_sub(bl))
    }

    /// 곡을 적재했다: 언더런·늦음·다시 맞춤·속도 한도를 0부터 다시 센다.
    pub(crate) fn reset_counts(&self) {
        let (u, l) = self.rt_raw();
        *self.counts_base.lock() = [0, 0, u, l];
        self.resyncs.store(0, Ordering::Relaxed);
        self.sized_resyncs.store(0, Ordering::Relaxed);
        self.speed_limited.store(0, Ordering::Relaxed);
        for b in &self.err_hist {
            b.store(0, Ordering::Relaxed);
        }
        self.timing.reset();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #300 리뷰 L4: 언더런·늦음·다시 맞춤은 곡을 적재한 뒤 누적이다 — 적재 때 0부터, 엔진을 다시 시작해도(콜백 누적이 0부터)
    /// 이어 센다.
    #[test]
    fn counts_restart_at_commit_and_carry_across_engine_restarts() {
        let ctl = Ctl::default();
        assert_eq!(ctl.rt_counts(), (0, 0), "엔진 없음");
        let a = Arc::new(BackingRtShared::default());
        ctl.attach(a.clone(), Arc::default(), None);
        a.underrun_frames.store(100, Ordering::Relaxed);
        a.late_frames.store(7, Ordering::Relaxed);
        ctl.resyncs.store(3, Ordering::Relaxed);
        assert_eq!(ctl.rt_counts(), (100, 7));
        // 새 곡: 0부터
        ctl.reset_counts();
        assert_eq!((ctl.rt_counts(), ctl.resyncs.load(Ordering::Relaxed)), ((0, 0), 0));
        a.underrun_frames.store(130, Ordering::Relaxed);
        a.late_frames.store(8, Ordering::Relaxed);
        assert_eq!(ctl.rt_counts(), (30, 1));
        // 엔진 다시 시작: 새 콜백 칸은 0부터지만 이 곡의 값은 이어진다
        ctl.detach();
        assert_eq!(ctl.rt_counts(), (30, 1), "엔진이 꺼져 있어도 남는다");
        let b = Arc::new(BackingRtShared::default());
        ctl.attach(b.clone(), Arc::default(), None);
        assert_eq!(ctl.rt_counts(), (30, 1));
        b.underrun_frames.store(5, Ordering::Relaxed);
        assert_eq!(ctl.rt_counts(), (35, 1));
        ctl.reset_counts();
        b.late_frames.store(2, Ordering::Relaxed);
        assert_eq!(ctl.rt_counts(), (0, 2));
    }

    /// 엔진 정지: 다른 피어의 시계를 따르던 재생은 남고(다시 켜면 그 시계로 합류), 내 시계가 기준이던 재생은 그 위치에서
    /// 일시정지가 된다.
    #[test]
    fn detach_keeps_plans_that_follow_a_peer() {
        for (peer, plays) in [(Some("alice"), true), (None, false)] {
            let ctl = Ctl::default();
            ctl.attach(Arc::new(BackingRtShared::default()), Arc::default(), None);
            ctl.update(|c| {
                (c.playing, c.pos, c.start_us) = (true, 480, Some(1e6));
                c.ref_peer_id = peer.map(str::to_owned);
                c.ref_tag = ctl.refs.set(peer);
                (true, ())
            });
            ctl.detach();
            let c = ctl.update(|c| (false, c.clone()));
            assert_eq!((c.playing, c.pos, c.start_us, c.ref_peer_id.as_deref()), (plays, 480, plays.then_some(1e6), peer));
        }
    }
}
