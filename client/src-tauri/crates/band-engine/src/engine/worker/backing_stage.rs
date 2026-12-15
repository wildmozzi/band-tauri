//! 음원 시간축 단계(P2-38 E2b, 설계 2.3절·2.5절 (2)): 장치 프레임 F가 **기준 시계로** 귀에 닿는 시각의 사상을 낸다.
//!
//! 새 출력 콜백을 본 반복마다 기울기 보정 시간축(`DeviceTimeline`)에 관측 하나를 넣고, `PUBLISH_US`마다(기준이 바뀌면 바로)
//! 기준 피어 시계·콜백 2개·숨은 출력 지연을 얹어 발행한다. 곡이 없어도 돈다 — 재생을 누를 때 기울기를 이미 알고 있게.
//!
//! **읽는 순서가 계약이다**(`DeviceTimeline::observe`): 재생 프레임 카운터를 먼저, 벽시계를 나중에. 조정자의
//! `CallbackTracker::observe`는 벽시계를 먼저 읽으므로 그 값을 쓰지 않고 여기서 따로 읽는다.
//! 바뀌는 이유: 사상의 입력·발행 주기. 모르는 것: 계획의 위치·서보·링.

use std::sync::atomic::Ordering;

use super::{FeedTiming, WorkerStats};
use crate::engine::backing::sync::{BackingSyncRt, MapReport};
use crate::net::txlat::LockWait;
use crate::net::PeerTableCopy;
use band_dsp::backing::plan::{EarMap, RefClock};
use band_dsp::backing::timeline::{DeviceTimeline, MAX_SLOPE_PPM};
use band_dsp::stats::AudioCounters;

/// 발행 간격(µs). 읽는 쪽(`band-backing`)은 10 ms마다 깬다. 사상은 직선이라 조금 오래돼도 값이 틀리지 않는다.
const PUBLISH_US: f64 = 5_000.0;

pub(super) struct BackingStage {
    rt: BackingSyncRt,
    timeline: DeviceTimeline,
    /// 마지막으로 관측한 콜백 번호.
    seen_cb: u64,
    published_us: f64,
    /// 기준이 바뀌었는데 아직 새 기준으로 내지 못했다.
    pending: bool,
}

impl BackingStage {
    pub(super) fn new(rt: BackingSyncRt, out_rate: u32) -> Self {
        Self { rt, timeline: DeviceTimeline::new(out_rate), seen_cb: 0, published_us: f64::NEG_INFINITY, pending: false }
    }

    /// 반복마다, 메트로놈 단계 뒤. `now_us` = 벽시계(엔진 epoch µs) 읽기 — 카운터를 읽은 **뒤에** 부른다.
    /// `hidden_us` = 숨은 출력 지연(메트로놈 클릭과 같은 값), `peers` = 피어 표 복사본(네트워크가 없으면 None).
    /// 할당·기다리는 락 없음(`Peer.clock`은 메트로놈과 같이 `band-net-recv`하고만 나눈다).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn service(
        &mut self,
        counters: &AudioCounters,
        stats: &WorkerStats,
        t: &FeedTiming,
        hidden_us: f64,
        peers: Option<&PeerTableCopy>,
        lock_wait: &mut LockWait,
        now_us: impl FnOnce() -> f64,
    ) {
        self.pending |= self.rt.refresh();
        let begin = counters.out_cb_begin.load(Ordering::SeqCst);
        let played = counters.out_played_frames.load(Ordering::SeqCst);
        // 콜백 도중이면 카운터가 어느 콜백의 것인지 모른다 — 다음 반복에 본다
        if counters.out_cb_end.load(Ordering::SeqCst) != begin {
            return;
        }
        let fresh = begin != self.seen_cb;
        if !fresh && !self.pending {
            return;
        }
        let wall_us = now_us();
        if fresh {
            self.seen_cb = begin;
            self.timeline.observe(wall_us, played);
        }
        if !self.pending && wall_us - self.published_us < PUBLISH_US {
            return;
        }
        let Some(dev) = self.timeline.map() else { return };
        let (tag, ref_peer) = self.rt.reference();
        let site = &stats.lock_sites.peer_clock;
        let mut ref_unsupported = false;
        let reference = match ref_peer {
            None => Some(RefClock::OWN),
            Some(id) => {
                let peer = peers.and_then(|c| c.peers().iter().find(|p| p.id() == id));
                let at = wall_us.max(0.0);
                let est = peer.and_then(|p| p.clock_estimate(at as u64, lock_wait, site));
                ref_unsupported = est.is_none() && peer.is_some_and(|p| p.clock_unsupported(lock_wait, site));
                est.map(|e| RefClock { offset_us: e.offset_us, drift_ppm: e.drift_ppm, at_us: at.floor() })
            }
        };
        // 기준 시계 추정도 ±1000ppm에서 잘린다(`clock.rs`의 `MAX_DRIFT_PPM`)
        let limited = dev.slope_limited || reference.is_some_and(|r| r.drift_ppm.abs() >= MAX_SLOPE_PPM);
        let map = EarMap::compose(&dev, t.out_burst as u32, hidden_us, reference);
        self.rt.publish(&MapReport { tag, map, limited, ref_unsupported });
        self.published_us = wall_us;
        self.pending = false;
    }
}

/// 시험 입구(`test-support`): 음원 동기 경로 하나(엔진 하나 몫)를 스레드 없이 가상 시간으로 돌린다. 실제 것 — 워커 단계
/// (`BackingStage`·`CallbackTracker`), 제어(`Backing::set_transport`), 스레드 본문(`feeder::Run` — 자리 잡기·서보·리샘플러·링 채우기),
/// 기준 피어 시계(`Peer`의 `ClockSync`, 피어 표 복사본 경유). 가상인 것 — 시각(부르는 쪽이 준다)과 디코더(위치를 말하는 신호).
/// 콜백 쪽 끝(`take_rt`)은 시험이 `OutputRt`에 붙인다. `tests/backing_sync.rs`가 쓴다.
#[cfg(any(test, feature = "test-support"))]
pub struct BackingSyncProbe {
    stage: BackingStage,
    tracker: super::CallbackTracker,
    backing: crate::engine::backing::Backing,
    run: crate::engine::backing::feeder::Run,
    rt: Option<crate::engine::backing::rt::BackingRt>,
    net: crate::net::Net,
    copy: PeerTableCopy,
    counters: std::sync::Arc<AudioCounters>,
    stats: WorkerStats,
    lock_wait: LockWait,
    out_rate: u32,
    buffer: usize,
}

#[cfg(any(test, feature = "test-support"))]
impl BackingSyncProbe {
    /// `peers` = 등록할 피어 id(기준 후보). 곡 `"sim"`(길이 `frames`)이 올라간 정지 상태로 시작한다.
    pub fn new(peers: &[&str], out_rate: u32, buffer: usize, frames: u64, signal: fn(i64) -> [f32; 2]) -> Result<Self, String> {
        let net = crate::net::Net::stopped_with_peers(peers)?;
        let mut copy = PeerTableCopy::for_worker();
        net.shared().refresh_copy(&mut copy);
        let counters = std::sync::Arc::new(AudioCounters::default());
        let backing = crate::engine::backing::Backing::default();
        let (rt, prod) = crate::engine::backing::rt::backing_ring();
        let (run, sync) = backing.attach_unthreaded(prod, counters.clone(), out_rate, frames, signal)?;
        Ok(Self {
            stage: BackingStage::new(sync, out_rate),
            tracker: super::CallbackTracker::new(out_rate),
            backing,
            run,
            rt: Some(rt),
            net,
            copy,
            counters,
            stats: WorkerStats::default(),
            lock_wait: LockWait::default(),
            out_rate,
            buffer,
        })
    }

    /// 출력 콜백(`OutputRt`)이 쓸 카운터와 음원 링의 콜백 쪽 끝.
    pub fn counters(&self) -> std::sync::Arc<AudioCounters> {
        self.counters.clone()
    }

    pub fn take_rt(&mut self) -> Option<crate::engine::backing::rt::BackingRt> {
        self.rt.take()
    }

    pub fn backing(&self) -> &crate::engine::backing::Backing {
        &self.backing
    }

    /// 피어 `peer`의 시계 표본(내 시계 `t0`·`t3`, 그쪽 시계 `remote`, µs). 피어가 없으면 false.
    pub fn clock_sample(&self, peer: &str, t0_us: f64, t3_us: f64, remote_us: f64) -> bool {
        self.net.inject_clock_sample(peer, t0_us, t3_us, remote_us)
    }

    /// 워커 반복 한 번(내 시계 `now_us`). `hidden_us` = 보정할 숨은 출력 지연.
    pub fn worker(&mut self, now_us: f64, hidden_us: f64) {
        let t = self.tracker.observe(&self.counters, now_us.max(0.0) as u64, self.buffer, self.out_rate);
        self.stage.service(&self.counters, &self.stats, &t, hidden_us, Some(&self.copy), &mut self.lock_wait, || now_us);
    }

    /// `band-backing` 스레드가 한 번 깬다. 돌려주는 값 = 재생 계획이 살아 있는가.
    pub fn feed(&mut self) -> bool {
        self.run.tick()
    }
}
