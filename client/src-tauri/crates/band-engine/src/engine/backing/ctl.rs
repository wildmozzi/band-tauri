//! 제어 평면 ↔ `band-backing` 스레드 공유 상태(설계 2.3절·2.7절). 엔진 재시작 간에 남는다(`Backing`이 든다).
//!
//! - 곡·계획(`Cmd`)은 락 뒤에 있고 `gen`이 바뀔 때만 스레드가 복사해 간다(비RT 스레드라 짧은 락은 괜찮다).
//! - 트랙 켜기/끄기·트랙별 음량은 원자값이라 스레드가 섞을 때마다 읽는다.
//! - 스레드가 적는 진행 상태(적용한 계획 번호·위치·끝남)는 원자값이다.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;

use band_dsp::stats::AtomicF32;

use super::rt::BackingRtShared;
use super::store::BackingTrack;
use super::types::STEM_SLOTS;

/// 곡과 계획. E2a의 계획은 고정 위치다: 재생이면 "지금부터 `pos`에서", 정지면 멈춘 위치 `pos`.
/// 계획은 받은 그대로 둔다(곡 끝에 닿아도 바꾸지 않는다 — 끝났는지는 `Ctl::ended_seq`).
#[derive(Clone, Default)]
pub(crate) struct Cmd {
    pub(crate) track: Option<Arc<BackingTrack>>,
    pub(crate) playing: bool,
    pub(crate) pos: u64,
    /// 계획의 신원(E2a는 타이밍에 쓰지 않는다 — 같은 계획인지 비교하고 그대로 돌려준다).
    pub(crate) start_us: Option<f64>,
    pub(crate) ref_peer_id: Option<String>,
    /// 계획 번호. 계획(또는 곡)이 바뀔 때마다 오른다 — 스레드는 번호가 바뀌면 새 epoch로 다시 시작한다.
    pub(crate) seq: u64,
    /// 이 곡에 조작(`set_transport`)이 한 번이라도 있었다(없으면 상태 `ready`).
    pub(crate) touched: bool,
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
    /// 다시 맞춘 횟수(곡을 적재한 뒤 누적).
    pub(crate) resyncs: AtomicU64,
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
            resyncs: AtomicU64::new(0),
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
    pub(crate) fn attach(&self, rt: Arc<BackingRtShared>, thread: std::thread::Thread) {
        // 새 엔진의 콜백 누적은 0부터다: 지금까지의 값을 carry로 옮긴다
        let (u, l) = self.rt_counts();
        *self.counts_base.lock() = [u, l, 0, 0];
        *self.rt.lock() = Some(rt);
        *self.waker.lock() = Some(thread);
        self.attached.store(true, Ordering::Release);
    }

    /// 스레드가 떨어졌다(엔진 정지). 재생 중이었으면 지금 위치에서 일시정지로 남긴다 — E2a의 계획은 고정 위치라 엔진이
    /// 다시 시작해도 저절로 이어 재생하지 않는다(공통 시간축으로 합류하는 것은 E2b).
    pub(crate) fn detach(&self) {
        self.attached.store(false, Ordering::Release);
        self.unsupported.store(false, Ordering::Release);
        *self.waker.lock() = None;
        let pos = self.live_pos();
        let ended = &self.ended_seq;
        self.update(|c| {
            // 곡 끝까지 낸 계획은 그대로 둔다(`ended`로 남는다)
            if !c.playing || ended.load(Ordering::Acquire) == c.seq {
                return (false, ());
            }
            c.playing = false;
            c.pos = pos.unwrap_or(c.pos);
            c.start_us = None;
            c.ref_peer_id = None;
            (true, ())
        });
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

    fn rt_raw(&self) -> (u64, u64) {
        self.rt.lock().as_ref().map_or((0, 0), |r| (r.underrun_frames.load(Ordering::Relaxed), r.late_frames.load(Ordering::Relaxed)))
    }

    /// (언더런 프레임, 늦은 프레임) — 이 곡을 적재한 뒤 누적(엔진을 다시 시작해도 이어 센다).
    pub(crate) fn rt_counts(&self) -> (u64, u64) {
        let (u, l) = self.rt_raw();
        let [cu, cl, bu, bl] = *self.counts_base.lock();
        (cu + u.saturating_sub(bu), cl + l.saturating_sub(bl))
    }

    /// 곡을 적재했다: 언더런·늦음·다시 맞춤을 0부터 다시 센다.
    pub(crate) fn reset_counts(&self) {
        let (u, l) = self.rt_raw();
        *self.counts_base.lock() = [0, 0, u, l];
        self.resyncs.store(0, Ordering::Relaxed);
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
        ctl.attach(a.clone(), std::thread::current());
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
        ctl.attach(b.clone(), std::thread::current());
        assert_eq!(ctl.rt_counts(), (30, 1));
        b.underrun_frames.store(5, Ordering::Relaxed);
        assert_eq!(ctl.rt_counts(), (35, 1));
        ctl.reset_counts();
        b.late_frames.store(2, Ordering::Relaxed);
        assert_eq!(ctl.rt_counts(), (0, 2));
    }
}
