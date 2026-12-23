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

/// 기준 피어 시계의 표본이 이만큼 모여야 소리를 시작한다(기준 피어·막 연결한 피어에게는 Ping이 약 125 ms 간격이라 연결 뒤 약
/// 0.4초 — 500 ms 간격이던 때는 약 1.8초, P2-38-CS). 표본 하나의 오프셋 오차는 왕복 두
/// 방향의 큐잉 차의 절반이라(평균 1 ms 큐잉에서 1.8%가 2 ms를 넘는다) 첫 표본으로 합류하면 첫 소리부터 어긋난다. 넷이면 그 가운데
/// 왕복이 가장 짧은 것을 고를 수 있다(#301 리뷰 M1, 설계 2.5절 (6)).
const MIN_REF_SAMPLES: u64 = 4;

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
        let (mut ref_unsupported, mut settled) = (false, true);
        let reference = match ref_peer {
            None => Some(RefClock::OWN),
            Some(id) => {
                let peer = peers.and_then(|c| c.peers().iter().find(|p| p.id() == id));
                let at = wall_us.max(0.0);
                // 곡 끝까지 나간 계획이면 추정만 읽는다: 빠른 Ping을 붙들지 않는다
                let est = peer.and_then(|p| p.clock_estimate(at as u64, !self.rt.ended(), lock_wait, site));
                ref_unsupported = est.is_none() && peer.is_some_and(|p| p.clock_unsupported(lock_wait, site));
                settled = est.is_some_and(|e| e.samples >= MIN_REF_SAMPLES);
                est.map(|e| RefClock { offset_us: e.offset_us, drift_ppm: e.drift_ppm, at_us: at.floor() })
            }
        };
        // 기준 시계 추정도 ±1000ppm에서 잘린다(`clock.rs`의 `MAX_DRIFT_PPM`)
        let limited = dev.slope_limited || reference.is_some_and(|r| r.drift_ppm.abs() >= MAX_SLOPE_PPM);
        let map = EarMap::compose(&dev, t.out_burst as u32, hidden_us, reference);
        self.rt.publish(&MapReport { tag, map, limited, ref_unsupported, settled });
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

    /// 피어가 나갔다. 워커는 다음 반복부터 그 시계를 모른다.
    pub fn remove_peer(&mut self, peer: &str) {
        self.net.remove_peer(peer);
        self.net.shared().refresh_copy(&mut self.copy);
    }

    /// 피어가 새 엔진으로 다시 들어왔다: 시계 추정기가 빈 새 피어로 바꾼다.
    pub fn reset_peer(&mut self, peer: &str) {
        self.remove_peer(peer);
        self.net.add_stopped_peer(peer, 0).expect("시험 피어");
        self.net.shared().refresh_copy(&mut self.copy);
    }

    /// 제어 스레드가 피어 `peer`에게 Ping을 보낼 간격(µs) — 실제 규칙(`ping_interval`)과 워커가 남긴 실제 표시
    /// (`Peer::clock_wanted`)로 구한다. `now_us` = 내 시계, `connected_for_us` = 연결된 뒤 지난 시간. 피어가 없으면 None.
    pub fn ping_interval_us(&self, peer: &str, now_us: f64, connected_for_us: f64) -> Option<f64> {
        let p = self.copy.peers().iter().find(|p| p.id() == peer)?;
        let connected_for = std::time::Duration::from_micros(connected_for_us.max(0.0) as u64);
        Some(crate::net::peer::ping_interval(p.clock_wanted(now_us.max(0.0) as u64), Some(connected_for)).as_micros() as f64)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::backing::sync::RefPlan;

    /// 읽는 순서: 벽시계는 카운터를 **읽은 뒤** 읽는다(#301 리뷰 L3). 벽시계를 읽는 사이 콜백이 하나 더 끝나도 관측은 그 전에 읽은
    /// 재생 프레임의 것이다 — 순서를 뒤집으면 새 프레임 수에 이른 시각이 붙어 사상의 기준 프레임이 달라진다.
    #[test]
    fn wall_clock_is_read_after_the_counters() {
        let (rt, cell) = BackingSyncRt::new(std::sync::Arc::new(RefPlan::default()));
        let mut stage = BackingStage::new(rt, 48_000);
        let c = AudioCounters::default();
        let callback = || {
            c.out_cb_begin.fetch_add(1, Ordering::SeqCst);
            c.out_played_frames.fetch_add(128, Ordering::SeqCst);
            c.out_cb_end.fetch_add(1, Ordering::SeqCst);
        };
        let t = FeedTiming { out_burst: 128, ..Default::default() };
        callback();
        stage.service(&c, &WorkerStats::default(), &t, 0.0, None, &mut LockWait::default(), || {
            callback();
            10_000.0
        });
        let r = MapReport::read(&cell, 1).expect("발행");
        assert_eq!(r.map.f0, 128, "벽시계를 읽은 뒤의 콜백이 섞였다");
        // 콜백 도중(begin ≠ end)이면 관측하지 않는다 — 벽시계도 읽지 않는다
        c.out_cb_begin.fetch_add(1, Ordering::SeqCst);
        stage.service(&c, &WorkerStats::default(), &t, 0.0, None, &mut LockWait::default(), || panic!("콜백 도중에 관측했다"));
    }
}
