//! 음원 함께 재생(P2-38) — 엔진 쪽. 설계: `docs/overhaul/backing-track-design.md`, 계약: `native-engine-design.md` 1.6절.
//!
//! - `types`: 계약 DTO·한도
//! - `store`: 음원 저장소(적재·검증·색인)
//! - `ctl`: 제어 평면 ↔ 스레드 공유 상태(곡·계획·켜기/끄기·음량·진행)
//! - `feeder`: `band-backing` 스레드(디코드·섞기·리샘플 → 링)
//! - `sync`: 워커 → 스레드의 귀 시각 사상과 기준 피어 선택
//! - `rt`: 음원 링과 출력 콜백 쪽 소비
//! - `stall`: 음원 스레드 밀림 계측(늦게 깸·도는 시간·CPU 밖·페이지 폴트)
//! - `convert`: 올릴 파일 변환(해독·다운믹스·리샘플·인코드, `band-backing-convert` 스레드)
//!
//! `Backing`은 `EngineManager`가 하나 들고(엔진 재시작 — 장치 변경·드라이버 리셋 — 뒤에도 곡을 다시 받지 않는다) 엔진이
//! 시작할 때마다 스레드와 링을 붙인다(`attach`).
//!
//! 계획은 공통 시간축 위에 있다("기준 시계 `startUs`에 `posFrames`가 귀에 닿는다", 설계 2.4절). `startUs`는 기준 엔진의 시계
//! (`Engine::now_us`)라 계획을 다루는 호출은 지금 시각을 인자로 받는다 — 이 모듈은 시계를 갖지 않는다.

pub(crate) mod ctl;
pub(crate) mod convert;
pub(crate) mod feeder;
pub mod rt;
pub(crate) mod stall;
pub(crate) mod store;
pub(crate) mod sync;
pub mod types;

use crate::error::Code;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;

use band_dsp::backing::plan::START_LEAD_US;
use band_dsp::mixer::clamp_gain;
use band_dsp::stats::AudioCounters;

use ctl::Ctl;
use convert::job::{ConvertJob, ConvertWorker};
use feeder::Feeder;
use store::Store;
use sync::{BackingSyncRt, MapCell};
use types::{stem_slot, BackingAction, BackingDiag, BackingControl, BackingConvertProbe, BackingConvertStatus, BackingInfo, BackingPlan, BackingState, BackingStats, BackingStemInfo, BackingTransport};

/// 음원 저장소 + 재생 제어 + 변환. 엔진이 꺼져 있어도 적재·변환은 된다.
#[derive(Default)]
pub struct Backing {
    store: Mutex<Store>,
    ctl: Arc<Ctl>,
    convert: Mutex<Option<ConvertJob>>,
    /// 변환 작업자를 어디서 돌리나(기본 스레드 — 앱은 자식 프로세스로 바꾼다, `convert::worker` 머리 주석).
    convert_worker: Mutex<ConvertWorker>,
    /// 마지막으로 준 변환 번호(1부터). 앱이 옛 변환으로 새 변환을 건드리지 못하게 모든 변환 커맨드가 받는다(리뷰 L1).
    convert_ids: AtomicU32,
    /// 변환 정지 감시 시간(없으면 `STALL_TIMEOUT`). 시험만 바꾼다.
    convert_stall: Mutex<Option<std::time::Duration>>,
}

/// 번호가 맞는 지금 변환. 다른 변환이 이미 시작됐으면 `backing-stale-convert`.
fn job_of(slot: &mut Option<ConvertJob>, id: u32) -> Result<&mut ConvertJob, String> {
    match slot.as_mut() {
        Some(job) if job.id() == id => Ok(job),
        Some(_) => Err(Code::BackingStaleConvert.err("다른 파일의 변환이 시작됐습니다").into()),
        None => Err(no_convert()),
    }
}

fn no_convert() -> String {
    "진행 중인 음원 변환이 없습니다".into()
}

impl Backing {
    /// 적재 시작. 이전 곡(재생 중이면 멈춘다)과 진행 중 적재를 버린다. 한도를 넘으면 에러.
    pub fn begin(&self, track_id: &str, stems: Vec<BackingStemInfo>, duration_frames: u64) -> Result<(), String> {
        let mut store = self.store.lock();
        self.drop_track();
        store.begin(track_id, stems, duration_frames)
    }

    /// 스템 하나(파일 바이트).
    pub fn load_stem(&self, track_id: &str, stem: &str, bytes: Vec<u8>) -> Result<(), String> {
        self.store.lock().load_stem(track_id, stem, bytes)
    }

    /// 색인·검증하고 곡으로 올린다(정지 상태, 위치 0, 모든 트랙 켬). 실패하면 적재분을 버린다.
    pub fn commit(&self, track_id: &str) -> Result<BackingInfo, String> {
        let mut store = self.store.lock();
        let track = store.commit(track_id)?;
        let info = track.info();
        for on in &self.ctl.stem_on {
            on.store(true, Ordering::Relaxed);
        }
        self.ctl.reset_counts();
        self.ctl.update(|c| {
            c.track = Some(track);
            c.pause_at(0, &self.ctl.refs);
            c.touched = false;
            (true, ())
        });
        Ok(info)
    }

    /// 재생을 멈추고 메모리를 돌려준다(진행 중 적재도 버린다).
    pub fn unload(&self) {
        let mut store = self.store.lock();
        self.drop_track();
        store.clear();
    }

    fn drop_track(&self) {
        self.ctl.update(|c| {
            let had = c.track.take().is_some();
            c.pause_at(0, &self.ctl.refs);
            c.touched = false;
            (had, ())
        });
    }

    /// 재생할 수 있는 엔진인가.
    fn check_playable(&self) -> Result<(), String> {
        if self.ctl.unsupported.load(Ordering::Acquire) {
            return Err(Code::BackingUnsupportedDevice.err("출력 장치 샘플레이트가 44.1~192kHz 밖입니다").into());
        }
        if !self.ctl.attached.load(Ordering::Acquire) {
            return Err(Code::EngineNotRunning.err("엔진이 실행 중이 아닙니다").into());
        }
        Ok(())
    }

    /// 계획을 적용한다(설계 2.4절). `now_us` = 이 엔진의 시계. 재생이면 "기준 시계 `start_us`에 `pos_frames`가 귀에 닿는다"이고,
    /// 이미 지났으면 지금 위치에 합류한다. `start_us`를 비우면 내 시계로 지금 + 1초다(그때 `ref_peer_id`는 쓸 수 없다).
    /// 기준 피어의 시계를 아직 모르면(또는 그 피어가 없으면) 계획만 받아 두고 알게 되는 대로 합류한다(`synced = false`).
    /// 곡 길이를 넘는 위치는 곡 끝으로 자른다. 정지 계획의 `start_us`·`ref_peer_id`는 버린다.
    ///
    /// 지금 계획과 같으면 아무것도 하지 않는다 — 서버가 돌려준 같은 상태를 다시 받아도 처음으로 되돌아가지 않는다.
    /// `start_us` 없이 온 재생은 앞의 같은 요청과 같은 계획으로 본다. 예외: 곡 끝까지 나간 뒤(`ended`) `start_us` 없이 온 재생은
    /// 새 계획이다(다시 재생 — #300 리뷰 M2. `start_us`가 있으면 같은 서버 상태이므로 그대로 `ended`).
    pub fn set_transport(&self, track_id: &str, t: &BackingTransport, now_us: f64) -> Result<BackingPlan, String> {
        let ref_peer = t.ref_peer_id.as_deref().filter(|s| t.playing && !s.is_empty());
        if t.playing {
            self.check_playable()?;
            if t.start_us.is_some_and(|s| !s.is_finite() || s < 0.0) {
                return Err(Code::BackingInvalid.err("startUs는 0 이상이어야 합니다").into());
            }
            if t.start_us.is_none() && ref_peer.is_some() {
                return Err(Code::BackingInvalid.err("refPeerId에는 그 피어 시계의 startUs가 있어야 합니다").into());
            }
        }
        self.ctl.update(|c| {
            let Some(track) = c.track.as_ref().filter(|tr| tr.id == track_id) else {
                return (false, Err(Code::BackingStaleTrack.err("적재된 곡이 아닙니다").to_string()));
            };
            let pos = t.pos_frames.min(track.frames);
            let auto = t.playing && t.start_us.is_none();
            let replay = auto && self.ctl.ended(c);
            let same_start = if auto { c.auto_start } else { !t.playing || c.start_us == t.start_us };
            let same = c.touched && c.playing == t.playing && c.pos == pos && same_start && c.ref_peer_id.as_deref() == ref_peer;
            let changed = !same || replay;
            if changed && t.playing {
                c.playing = true;
                c.pos = pos;
                c.start_us = Some(t.start_us.unwrap_or_else(|| (now_us + START_LEAD_US).round()));
                c.ref_peer_id = ref_peer.map(String::from);
                c.auto_start = auto;
                c.ref_tag = self.ctl.refs.set(ref_peer);
            } else if changed {
                c.pause_at(pos, &self.ctl.refs);
            }
            c.touched = true;
            (changed, Ok(BackingPlan { playing: c.playing, pos_frames: c.pos, start_us: c.start_us, ref_peer_id: c.ref_peer_id.clone() }))
        })
    }

    /// 조작 값을 계산한다(아무것도 바꾸지 않는다). 조작한 사람이 이 값을 서버로 보내고, 서버가 돌려준 상태를 모두가
    /// `set_transport`로 적용한다.
    /// - 재생: `pos`(없으면 지금 위치, 곡 끝이면 처음)부터 지금 + 1초에.
    /// - 일시정지: 방이 지금 듣는 위치 — 아직 소리를 못 낸 사람이 눌러도 같다(`pos`는 보지 않는다).
    /// - 다른 피어를 따르는데 그 시계를 아직 몰라 지금 위치를 알 수 없으면 `backing-unsynced`로 거부한다(일시정지, `pos` 없는 재생).
    ///   `pos`를 준 재생·이동은 된다.
    /// - 이동: `pos`로. 재생 중이면 지금 + 1초에 이어 재생하고, 멈춰 있으면 멈춘 위치만 옮긴다.
    pub fn plan_transport(&self, track_id: &str, action: BackingAction, pos: Option<u64>, now_us: f64) -> Result<BackingControl, String> {
        self.check_playable()?;
        let (cmd, ended, _) = self.ctl.progress().ok_or_else(|| Code::BackingStaleTrack.err("적재된 곡이 아닙니다"))?;
        let track = cmd.track.as_ref().filter(|t| t.id == track_id).ok_or_else(|| Code::BackingStaleTrack.err("적재된 곡이 아닙니다"))?;
        let at = || self.ctl.shared_pos(&cmd, now_us).ok_or_else(|| Code::BackingUnsynced.err("기준 연주자의 시계를 아직 몰라 지금 위치를 알 수 없습니다"));
        let (playing, pos) = match action {
            BackingAction::Play => match pos {
                Some(p) => (true, p),
                None => (true, Some(at()?).filter(|p| *p < track.frames).unwrap_or(0)),
            },
            BackingAction::Pause => (false, at()?),
            BackingAction::Seek => (cmd.playing && !ended, pos.ok_or_else(|| Code::BackingInvalid.err("이동할 posFrames가 없습니다"))?),
        };
        Ok(BackingControl { playing, pos_frames: pos.min(track.frames), start_us: playing.then(|| (now_us + START_LEAD_US).round()) })
    }

    /// 트랙 켜기/끄기(방 공통 값). 모르는 이름은 에러, 이 곡에 없는 이름은 값만 기억한다.
    pub fn set_stems(&self, track_id: &str, on: &HashMap<String, bool>) -> Result<(), String> {
        if self.ctl.cmd().track.is_none_or(|t| t.id != track_id) {
            return Err(Code::BackingStaleTrack.err("적재된 곡이 아닙니다").into());
        }
        let slots = on.iter().map(|(name, v)| stem_slot(name).map(|s| (s, *v)).ok_or_else(|| Code::BackingInvalid.err(format!("모르는 스템 이름 {name}")))).collect::<Result<Vec<_>, _>>()?;
        for (slot, v) in slots {
            self.ctl.stem_on[slot].store(v, Ordering::Relaxed);
        }
        Ok(())
    }

    /// 트랙별 음량(0..4, 각자 — 엔진 재시작·곡 교체 간 유지). 모르는 이름은 에러.
    pub fn set_stem_gains(&self, gains: &HashMap<String, f32>) -> Result<(), String> {
        let slots = gains.iter().map(|(name, g)| stem_slot(name).map(|s| (s, *g)).ok_or_else(|| Code::BackingInvalid.err(format!("모르는 스템 이름 {name}")))).collect::<Result<Vec<_>, _>>()?;
        for (slot, g) in slots {
            self.ctl.stem_gain[slot].store(clamp_gain(g));
        }
        Ok(())
    }

    /// 통계(`EngineStats.backing`). 곡이 없으면 None.
    pub fn stats(&self) -> Option<BackingStats> {
        let (cmd, ended, play_pos) = self.ctl.progress()?;
        let track = cmd.track.as_ref()?;
        let attached = self.ctl.attached.load(Ordering::Acquire);
        let playing = cmd.playing && !ended && attached;
        let state = if ended {
            BackingState::Ended
        } else if playing {
            BackingState::Playing
        } else if cmd.touched {
            BackingState::Paused
        } else {
            BackingState::Ready
        };
        let (underrun_frames, late_frames) = self.ctl.rt_counts();
        let map = self.ctl.map(&cmd).filter(|_| attached);
        let servo = |v: f32| (playing && !v.is_nan()).then_some(v);
        Some(BackingStats {
            track_id: track.id.clone(),
            state,
            playing,
            pos_frames: cmd.pos,
            start_us: cmd.start_us,
            ref_peer_id: cmd.ref_peer_id.clone(),
            play_pos_frames: play_pos,
            duration_frames: track.frames,
            synced: map.is_some_and(|m| m.ready()),
            ref_clock_unsupported: map.is_some_and(|m| m.ref_unsupported),
            sync_error_ms: servo(self.ctl.err_frames.load()).map(|f| f / 48.0),
            speed_ppm: servo(self.ctl.speed_ppm.load()),
            speed_limited: self.ctl.speed_limited.load(Ordering::Relaxed),
            resyncs: self.ctl.resyncs.load(Ordering::Relaxed),
            underrun_frames,
            late_frames,
            memory_bytes: track.memory_bytes,
        })
    }

    /// 진단 기록용 누적 값(서보 오차 히스토그램, 기준 시계의 뜀 규칙). 곡이 없으면 None.
    pub fn diag(&self) -> Option<BackingDiag> {
        let cmd = self.ctl.cmd();
        let track = cmd.track.as_ref()?;
        let attached = self.ctl.attached.load(Ordering::Acquire);
        let clock = self.ctl.map(&cmd).filter(|_| attached && cmd.ref_peer_id.is_some()).and_then(|m| m.clock);
        let sized_resyncs = self.ctl.sized_resyncs.load(Ordering::Relaxed);
        Some(BackingDiag { track_id: track.id.clone(), err_hist: self.ctl.err_hist(), sized_resyncs, clock, feeder: self.ctl.timing.read() })
    }

    /// 변환 작업자를 정한다(앱: `ConvertWorker::current_exe()`). 다음 `convert_begin`부터.
    pub fn set_convert_worker(&self, worker: ConvertWorker) {
        *self.convert_worker.lock() = worker;
    }

    /// 올릴 파일 변환 시작: 원본 `source_bytes`바이트(50 MB까지)를 받을 작업자를 띄우고 변환 번호를 돌려준다. 진행 중이던 변환은 버린다.
    pub fn convert_begin(&self, source_bytes: u64) -> Result<u32, String> {
        let mut slot = self.convert.lock();
        *slot = None;
        let id = self.convert_ids.fetch_add(1, Ordering::Relaxed).wrapping_add(1).max(1);
        let stall = self.convert_stall.lock().unwrap_or(convert::job::STALL_TIMEOUT);
        *slot = Some(ConvertJob::begin(id, source_bytes, &self.convert_worker.lock(), stall)?);
        Ok(id)
    }

    /// 원본 조각(4 MiB까지)을 넘기고 받은 바이트 수를 돌려준다. 빈 조각은 변환·번호와 상관없이 0이다(앱의 raw 확인용).
    pub fn convert_push(&self, id: u32, body: &[u8]) -> Result<u64, String> {
        convert::job::check_chunk(body)?;
        if body.is_empty() {
            return Ok(0);
        }
        job_of(&mut self.convert.lock(), id)?.push(body)
    }

    /// 다 받은 원본을 열어 모양(형식·채널·길이·품질 경고)을 알려 준다. 실패하면 그 변환은 끝난다. 작업자를 기다리는 동안
    /// (최대 30초)은 변환 슬롯의 락을 놓는다 — 취소·새 변환·상태가 막히지 않는다(PR #306 재리뷰 M-2). 그사이 버려졌으면 `backing-cancelled`.
    pub fn convert_open(&self, id: u32) -> Result<BackingConvertProbe, String> {
        let wait = {
            let mut slot = self.convert.lock();
            match job_of(&mut slot, id)?.open() {
                Ok(w) => w,
                Err(e) => {
                    *slot = None;
                    return Err(e);
                }
            }
        };
        let probe = wait.wait();
        let mut slot = self.convert.lock();
        match slot.as_mut() {
            Some(job) if job.id() == id => {
                job.opened(&probe);
                if probe.is_err() {
                    *slot = None;
                }
                probe
            }
            _ => Err(convert::job::open_abandoned()),
        }
    }

    /// 변환을 시작한다(`open` 뒤).
    pub fn convert_start(&self, id: u32) -> Result<(), String> {
        job_of(&mut self.convert.lock(), id)?.start()
    }

    pub fn convert_status(&self, id: u32) -> Result<BackingConvertStatus, String> {
        Ok(job_of(&mut self.convert.lock(), id)?.status())
    }

    /// 끝난 변환의 Ogg Opus 바이트(실패했으면 그 에러). 아직 도는 중이면 `backing-convert-busy`.
    pub fn convert_finish(&self, id: u32) -> Result<Vec<u8>, String> {
        let mut slot = self.convert.lock();
        job_of(&mut slot, id)?;
        let job = slot.take().ok_or_else(no_convert)?;
        match job.take_result() {
            Ok(result) => result,
            Err(job) => {
                *slot = Some(job);
                Err(Code::BackingConvertBusy.err("아직 변환 중입니다").into())
            }
        }
    }

    /// 변환 취소. 번호가 지금 변환이 아니면(이미 새 변환이 시작됨) 아무것도 하지 않는다.
    pub fn convert_cancel(&self, id: u32) {
        let mut slot = self.convert.lock();
        if slot.as_ref().is_some_and(|j| j.id() == id) {
            *slot = None;
        }
    }

    /// 이 엔진의 워커가 귀 시각 사상을 낼 끝과, 스레드가 읽을 칸.
    pub(crate) fn sync_port(&self) -> (BackingSyncRt, Arc<MapCell>) {
        BackingSyncRt::new(self.ctl.refs.clone())
    }

    /// 엔진 시작: `band-backing` 스레드를 만들어 링의 쓰는 끝을 넘긴다. 장치 레이트가 지원 범위 밖이면 스레드 없이
    /// 돈다(재생 명령이 `backing-unsupported-device`로 거부된다).
    pub(crate) fn attach(&self, prod: rt::BackingProd, counters: Arc<AudioCounters>, map: Arc<MapCell>, out_rate: u32) -> Option<Feeder> {
        match Feeder::spawn(self.ctl.clone(), prod, counters, map, out_rate) {
            Ok(f) => Some(f),
            Err(e) => {
                log::warn!("음원 재생을 켤 수 없습니다: {e}");
                self.ctl.unsupported.store(true, Ordering::Release);
                None
            }
        }
    }

    /// 엔진 정지(스레드를 멈춘 뒤): 내 시계가 기준이던 재생은 그 위치에서 일시정지로 남기고, 다른 피어를 따르던 계획은 둔다.
    pub(crate) fn detach(&self) {
        self.ctl.detach();
    }
}

// 시험 갈고리(`test-support`·단위 시험 전용, 제품 빌드에는 없다)를 한 곳에 모은다(#309 L1).
#[cfg(any(test, feature = "test-support"))]
impl Backing {
    /// 지금 앞서 채우는 목표(ms, 진단·시험).
    pub fn lead_ms(&self) -> u32 {
        self.ctl.lead_ms.load(Ordering::Relaxed)
    }

    /// 시험: 변환 정지 감시 시간(다음 `convert_begin`부터).
    pub fn set_convert_stall_timeout(&self, stall: std::time::Duration) {
        *self.convert_stall.lock() = Some(stall);
    }

    /// 시험 입구(`BackingSyncProbe`): 스레드 없이 붙인다 — `Run::tick`을 시험이 가상 시간으로 부른다. 길이 `frames`의 곡을 올리고
    /// 소리는 디코더 대신 `signal`(트랙 프레임 → 샘플)이 낸다.
    pub(crate) fn attach_unthreaded(
        &self,
        prod: rt::BackingProd,
        counters: Arc<AudioCounters>,
        out_rate: u32,
        frames: u64,
        signal: fn(i64) -> [f32; 2],
    ) -> Result<(feeder::Run, BackingSyncRt), String> {
        let (sync, map) = self.sync_port();
        let shared = prod.shared().clone();
        let mut run = feeder::Run::new(self.ctl.clone(), prod, counters, map.clone(), out_rate)?;
        run.signal = Some(signal);
        self.ctl.attach(shared, map, None);
        self.ctl.update(|c| {
            c.track = Some(Arc::new(store::BackingTrack { id: "sim".into(), stems: Vec::new(), frames, memory_bytes: 0 }));
            c.pause_at(0, &self.ctl.refs);
            (true, ())
        });
        Ok((run, sync))
    }
}
