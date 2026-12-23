//! 메트로놈 단계(엔진 ②b, 공유 메트로놈 P2-3): 다음 클릭 프레임을 올리고(시계 추정이 바뀌면 다시 맞춤), 상태를 0.1초마다 알린다.
//!
//! 순수 스케줄러는 `metronome::BeatScheduler`다. 이 단계는 그 입력(적용한 계획, 기준 피어 시계 추정, 숨은 출력 지연)을
//! 모아 넘기고 상태를 보고한다.
//! 바뀌는 이유: 박 예약 입력(시계 추정·숨은 출력 지연), 상태 보고 필드. 모르는 것: 코덱, 소스 링, 피어 미디어.

use std::sync::atomic::Ordering;

use super::{FeedTiming, WorkerStats};
use crate::engine::device::StreamInfo;
use crate::engine::metronome::{choose_hidden_out, hidden_out_latency_us, measured_hidden_out_us, BeatScheduler, MetroReport, MetronomePlan, MetronomeRt, OutClock, OutputLatencySource};
use band_dsp::stats::AudioCounters;
use crate::net::txlat::LockWait;
use crate::net::PeerTableCopy;

/// 이 단계는 기본 우선순위 스레드와 락을 나누지 않는다(엔진 ②b-6b): 계획은 세대 + `try_lock` 복사본, 루프백 보정은 원자값,
/// 상태 보고는 seqlock 칸, 기준 피어는 조정자가 빌려 주는 피어 표 **복사본**에서 찾는다(피어 표 읽기 락 없음 — net을 모른다).
/// 남은 락은 `Peer.clock` 하나다(`band-net-recv`와만 나눈다, 둘 다 MMCSS).
pub(super) struct MetronomeStage {
    /// 계획·보정·상태 보고의 워커 쪽 끝.
    rt: MetronomeRt,
    beats: BeatScheduler,
    /// 적용한 계획 (세대, 계획).
    plan: (u64, MetronomePlan),
    stats_at: u64,
    stats_gen: u64,
    /// 마지막 보고에 실은 `finished`(바뀌면 0.1초를 기다리지 않고 바로 알린다 — 앱이 "끝남"을 늦지 않게 본다).
    stats_finished: bool,
}

impl MetronomeStage {
    pub(super) fn new(rt: MetronomeRt) -> Self {
        Self { rt, beats: BeatScheduler::new(), plan: (0, MetronomePlan::default()), stats_at: 0, stats_gen: 0, stats_finished: false }
    }

    /// 숨은 출력 지연(µs)과 그 출처. 음원 시간축 단계도 같은 값을 쓴다(클릭과 음원이 같은 귀 시각 기준 위에 있게).
    pub(super) fn hidden_out(&self, info: &StreamInfo, counters: &AudioCounters, t: &FeedTiming) -> Option<(f64, OutputLatencySource)> {
        let driver = hidden_out_latency_us(info.out_reported_latency_frames, t.out_burst as u64, t.out_rate as f64);
        // 드라이버가 출력 지연을 알려 주지 않으면 루프백 보정값으로(PR #34 M2(a)). 입력 쪽 보고가 있으면 그만큼 뺀다.
        let loopback = self.rt.loopback_offset_ms().map(|o| {
            let in_burst = match counters.in_cb_frames.load(Ordering::Relaxed) {
                0 => info.buffer_frames,
                n => n,
            };
            measured_hidden_out_us(o, hidden_out_latency_us(info.in_reported_latency_frames, in_burst as u64, info.in_rate as f64))
        });
        choose_hidden_out(driver, loopback)
    }

    /// 반복마다, `FeedTiming`을 만든 뒤·피어 공급 앞. `peers` = 피어 표 복사본(네트워크가 없으면 None).
    /// `stats`·`lock_wait`는 `Peer.clock` 대기 기록(진단)에만 쓴다.
    pub(super) fn service(
        &mut self,
        info: &StreamInfo,
        counters: &AudioCounters,
        stats: &WorkerStats,
        t: &FeedTiming,
        peers: Option<&PeerTableCopy>,
        lock_wait: &mut LockWait,
    ) {
        if t.cb_seq.is_none() {
            return; // 콜백 도중: 재생 카운터와 시각이 어긋날 수 있다
        }
        self.rt.refresh_plan(&mut self.plan);
        let site = &stats.lock_sites.peer_clock;
        let (gen, plan) = (self.plan.0, &self.plan.1);
        let ref_peer = match (&plan.ref_peer_id, peers) {
            (Some(id), Some(c)) if plan.running => c.peers().iter().find(|p| p.id() == &**id),
            _ => None,
        };
        // 마디 수만큼 다 쳤으면 추정만 읽는다: 빠른 Ping을 붙들지 않는다(다음 계획이 오면 `finished`가 풀린다)
        let est = ref_peer.and_then(|p| p.clock_estimate(t.wall_us, !self.beats.finished(), lock_wait, site));
        let offset = match &plan.ref_peer_id {
            None => Some(0.0),
            Some(_) => est.map(|e| e.offset_us),
        };
        let rate = t.out_rate as f64;
        let hidden = self.hidden_out(info, counters, t);
        let extra_out_us = hidden.map_or(0.0, |h| h.0);
        let clock = OutClock { dev_now_us: t.dev_now_us as f64, played: t.played, rate, burst: t.out_burst as u64, extra_out_us };
        let beat = self.beats.tick(gen, plan, offset, &clock, self.rt.click());
        let finished = self.beats.finished();
        if t.wall_us.saturating_sub(self.stats_at) >= 100_000 || gen != self.stats_gen || finished != self.stats_finished {
            self.stats_at = t.wall_us;
            self.stats_gen = gen;
            self.stats_finished = finished;
            let report = MetroReport {
                applied_gen: gen,
                running: plan.running,
                synced: offset.is_some(),
                bpm: plan.bpm,
                beats_per_bar: plan.beats_per_bar,
                beat_unit: plan.beat_unit,
                start_us: plan.start_us,
                bars: plan.bars,
                finished,
                clock_offset_ms: offset.map(|o| o / 1000.0),
                clock_rtt_ms: est.map(|e| e.rtt_us / 1000.0),
                drift_ppm: est.map(|e| e.drift_ppm),
                beat,
                output_latency_ms: hidden.map(|h| h.0 / 1000.0),
                output_latency_source: hidden.map(|h| h.1),
                ref_clock_unsupported: est.is_none() && ref_peer.is_some_and(|p| p.clock_unsupported(lock_wait, site)),
                clock_extrapolation_ms: est.map(|e| e.extrapolation_us / 1000.0),
            };
            self.rt.publish(&report);
        }
    }
}

/// 시험 입구(엔진 ⑨a 방식, `test-support`): 실제 `MetronomeStage`를 워커와 같은 입력 경로로 돌린다 — 계획은 `MetronomeCtl`
/// (세대 + `try_lock` 복사본), 기준 피어 시계는 워커처럼 피어 표 **복사본**에서 찾은 `Peer`의 `clock_estimate`, 숨은 출력 지연은
/// 드라이버 보고 없음(루프백 보정값은 `ctl`로 넣을 수 있다). `tests/metronome.rs`가 가상 시간(`CallbackTracker`의 `FeedTiming`)으로 부른다.
/// 네트워크는 스레드를 멈춘 실제 `Net`에 피어만 등록한다(`Net::stopped_with_peers`). 시계 표본은 `clock_sample`로 넣는다.
#[cfg(any(test, feature = "test-support"))]
pub struct MetronomeStageProbe {
    stage: MetronomeStage,
    ctl: std::sync::Arc<crate::engine::metronome::MetronomeCtl>,
    net: crate::net::Net,
    copy: PeerTableCopy,
    info: StreamInfo,
    counters: AudioCounters,
    stats: WorkerStats,
    lock_wait: LockWait,
}

#[cfg(any(test, feature = "test-support"))]
impl MetronomeStageProbe {
    /// `peers` = 등록할 피어 id(기준 피어 후보). `out_rate`·`buffer` = 장치 출력 레이트·버퍼(프레임).
    pub fn new(peers: &[&str], out_rate: u32, buffer: u32) -> Result<Self, String> {
        use crate::engine::device::BackendKind;
        let (ctl, rt) = crate::engine::metronome::MetronomeCtl::pair();
        let net = crate::net::Net::stopped_with_peers(peers)?;
        let mut copy = PeerTableCopy::for_worker();
        net.shared().refresh_copy(&mut copy);
        let info = StreamInfo {
            in_rate: out_rate,
            out_rate,
            in_channels: 2,
            out_channels: 2,
            buffer_frames: buffer,
            in_backend: BackendKind::Fake,
            out_backend: BackendKind::Fake,
            in_period_frames: buffer,
            out_period_frames: buffer,
            in_reported_latency_frames: 0,
            out_reported_latency_frames: 0,
            in_device_tag: 0,
            out_device_tag: 0,
        };
        Ok(Self {
            stage: MetronomeStage::new(rt),
            ctl,
            net,
            copy,
            info,
            counters: AudioCounters::default(),
            stats: WorkerStats::default(),
            lock_wait: LockWait::default(),
        })
    }

    /// 계획을 넣는 제어 쪽 끝(`set_plan`). 엔진이 `engine_set_metronome`에서 부르는 것과 같다.
    pub fn ctl(&self) -> &std::sync::Arc<crate::engine::metronome::MetronomeCtl> {
        &self.ctl
    }

    /// 출력 콜백(`ClickRt`)에 붙일 클릭 공유 상태(이 단계가 클릭을 올리는 곳).
    pub fn click(&self) -> std::sync::Arc<crate::engine::metronome::ClickShared> {
        self.ctl.click.clone()
    }

    /// 피어 `peer`의 시계 표본(내 시계 `t0`·`t3`, 그쪽 시계 `remote`, µs). 피어가 없으면 false.
    pub fn clock_sample(&self, peer: &str, t0_us: f64, t3_us: f64, remote_us: f64) -> bool {
        self.net.inject_clock_sample(peer, t0_us, t3_us, remote_us)
    }

    /// 워커 반복 한 번의 메트로놈 단계(`Worker`가 `FeedTiming`을 만든 뒤 부르는 것과 같다).
    pub fn service(&mut self, t: &FeedTiming) {
        self.stage.service(&self.info, &self.counters, &self.stats, t, Some(&self.copy), &mut self.lock_wait);
    }
}
