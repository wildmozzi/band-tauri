//! 음원 함께 재생(P2-38) — 엔진 쪽. 설계: `docs/overhaul/backing-track-design.md`, 계약: `native-engine-design.md` 1.6절.
//!
//! - `types`: 계약 DTO·한도
//! - `store`: 음원 저장소(적재·검증·색인)
//! - `ctl`: 제어 평면 ↔ 스레드 공유 상태(곡·계획·켜기/끄기·음량·진행)
//! - `feeder`: `band-backing` 스레드(디코드·섞기·리샘플 → 링)
//! - `rt`: 음원 링과 출력 콜백 쪽 소비
//! - `encode`: 올릴 파일 변환(`band-backing-encode` 스레드)
//!
//! `Backing`은 `EngineManager`가 하나 들고(엔진 재시작 — 장치 변경·드라이버 리셋 — 뒤에도 곡을 다시 받지 않는다) 엔진이
//! 시작할 때마다 스레드와 링을 붙인다(`attach`).
//!
//! **E2a 범위**: 계획은 고정 위치다("지금부터 재생"). 공통 시간축(`startUs`·기준 피어)·속도 서보·합류는 E2b.

pub(crate) mod ctl;
pub(crate) mod encode;
pub(crate) mod feeder;
pub mod rt;
pub(crate) mod store;
pub mod types;

use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use parking_lot::Mutex;

use band_dsp::mixer::clamp_gain;
use band_dsp::stats::AudioCounters;

use ctl::Ctl;
use encode::EncodeJob;
use feeder::Feeder;
use store::Store;
use types::{stem_slot, BackingInfo, BackingPlan, BackingState, BackingStats, BackingStemInfo, BackingTransport};

/// 음원 저장소 + 재생 제어 + 변환. 엔진이 꺼져 있어도 적재·변환은 된다.
#[derive(Default)]
pub struct Backing {
    store: Mutex<Store>,
    ctl: Arc<Ctl>,
    encode: Mutex<Option<EncodeJob>>,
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
            c.playing = false;
            c.pos = 0;
            c.start_us = None;
            c.ref_peer_id = None;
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
            c.playing = false;
            c.pos = 0;
            c.start_us = None;
            c.ref_peer_id = None;
            c.touched = false;
            (had, ())
        });
    }

    /// 계획을 적용한다. E2a: `playing`이면 지금부터 `pos_frames`에서 재생, 아니면 `pos_frames`에서 멈춤
    /// (`start_us`·`ref_peer_id`는 타이밍에 쓰지 않고 계획의 신원으로만 비교·저장한다). 곡 길이를 넘는 위치는 곡 끝으로 자른다.
    ///
    /// 지금 계획과 같으면(재생 여부·위치·`start_us`·`ref_peer_id` 모두) 아무것도 하지 않는다 — 서버가 돌려준 같은 상태를 다시
    /// 받아도 처음으로 되돌아가지 않는다. 예외: 곡 끝까지 나간 뒤(`ended`) `start_us` 없이 온 재생 요청은 같은 값이어도
    /// 새 계획이다(다시 재생 — #300 리뷰 M2. `start_us`가 있으면 같은 서버 상태이므로 그대로 `ended`).
    pub fn set_transport(&self, track_id: &str, t: &BackingTransport) -> Result<BackingPlan, String> {
        if t.playing {
            if self.ctl.unsupported.load(Ordering::Acquire) {
                return Err("backing-unsupported-device: 출력 장치 샘플레이트가 44.1~192kHz 밖입니다".into());
            }
            if !self.ctl.attached.load(Ordering::Acquire) {
                return Err("엔진이 실행 중이 아닙니다".into());
            }
        }
        self.ctl.update(|c| {
            let Some(track) = c.track.as_ref().filter(|tr| tr.id == track_id) else {
                return (false, Err("backing-stale-track: 적재된 곡이 아닙니다".to_string()));
            };
            let pos = t.pos_frames.min(track.frames);
            let plan = BackingPlan { playing: t.playing, pos_frames: pos, start_us: t.start_us, ref_peer_id: t.ref_peer_id.clone() };
            let same = c.touched && c.playing == t.playing && c.pos == pos && c.start_us == t.start_us && c.ref_peer_id == t.ref_peer_id;
            let replay = t.playing && t.start_us.is_none() && self.ctl.ended_seq.load(Ordering::Acquire) == c.seq;
            if same && !replay {
                return (false, Ok(plan));
            }
            c.playing = t.playing;
            c.pos = pos;
            c.start_us = t.start_us;
            c.ref_peer_id = t.ref_peer_id.clone();
            c.touched = true;
            (true, Ok(plan))
        })
    }

    /// 트랙 켜기/끄기(방 공통 값). 모르는 이름은 에러, 이 곡에 없는 이름은 값만 기억한다.
    pub fn set_stems(&self, track_id: &str, on: &HashMap<String, bool>) -> Result<(), String> {
        if self.ctl.cmd().track.is_none_or(|t| t.id != track_id) {
            return Err("backing-stale-track: 적재된 곡이 아닙니다".into());
        }
        let slots = on.iter().map(|(name, v)| stem_slot(name).map(|s| (s, *v)).ok_or_else(|| format!("backing-invalid: 모르는 스템 이름 {name}"))).collect::<Result<Vec<_>, _>>()?;
        for (slot, v) in slots {
            self.ctl.stem_on[slot].store(v, Ordering::Relaxed);
        }
        Ok(())
    }

    /// 트랙별 음량(0..4, 각자 — 엔진 재시작·곡 교체 간 유지). 모르는 이름은 에러.
    pub fn set_stem_gains(&self, gains: &HashMap<String, f32>) -> Result<(), String> {
        let slots = gains.iter().map(|(name, g)| stem_slot(name).map(|s| (s, *g)).ok_or_else(|| format!("backing-invalid: 모르는 스템 이름 {name}"))).collect::<Result<Vec<_>, _>>()?;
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
        Some(BackingStats {
            track_id: track.id.clone(),
            state,
            playing,
            pos_frames: cmd.pos,
            start_us: cmd.start_us,
            ref_peer_id: cmd.ref_peer_id.clone(),
            play_pos_frames: play_pos,
            duration_frames: track.frames,
            synced: attached,
            sync_error_ms: None,
            speed_ppm: None,
            speed_limited: 0,
            resyncs: self.ctl.resyncs.load(Ordering::Relaxed),
            underrun_frames,
            late_frames,
            memory_bytes: track.memory_bytes,
        })
    }

    /// 지금 앞서 채우는 목표(ms, 진단·시험).
    #[cfg(any(test, feature = "test-support"))]
    pub fn lead_ms(&self) -> u32 {
        self.ctl.lead_ms.load(Ordering::Relaxed)
    }

    /// 올릴 파일 변환 시작(진행 중이던 변환은 버린다).
    pub fn encode_begin(&self, channels: u32, total_frames: u64) -> Result<(), String> {
        let mut slot = self.encode.lock();
        *slot = None;
        *slot = Some(EncodeJob::begin(channels, total_frames)?);
        Ok(())
    }

    /// PCM 조각(f32 LE 인터리브 2채널, 48 kHz, 조각당 10초까지). 받은 프레임 수를 돌려준다. 인코더가 실패하면 그 변환은 끝난다
    /// (본문 모양·크기가 틀린 조각은 거부만 하고 변환은 이어 갈 수 있다). 조각 하나를 인코딩하는 동안(10초 조각 ≈ 0.2초)
    /// 변환 락을 쥔다 — 취소·새 변환은 그만큼만 기다린다.
    pub fn encode_push(&self, body: &[u8]) -> Result<u64, String> {
        let mut slot = self.encode.lock();
        let job = slot.as_ref().ok_or("진행 중인 음원 변환이 없습니다")?;
        encode::check_chunk(body)?;
        let r = job.push(body);
        if r.is_err() {
            *slot = None;
        }
        r
    }

    /// 변환을 끝내고 Ogg Opus 바이트를 받는다.
    pub(crate) fn encode_finish(&self) -> Result<Vec<u8>, String> {
        let job = self.encode.lock().take().ok_or("진행 중인 음원 변환이 없습니다")?;
        job.finish()
    }

    /// 변환 취소(없으면 아무것도 하지 않는다).
    pub fn encode_cancel(&self) {
        *self.encode.lock() = None;
    }

    /// 엔진 시작: `band-backing` 스레드를 만들어 링의 쓰는 끝을 넘긴다. 장치 레이트가 지원 범위 밖이면 스레드 없이
    /// 돈다(재생 명령이 `backing-unsupported-device`로 거부된다).
    pub(crate) fn attach(&self, prod: rt::BackingProd, counters: Arc<AudioCounters>, out_rate: u32) -> Option<Feeder> {
        match Feeder::spawn(self.ctl.clone(), prod, counters, out_rate) {
            Ok(f) => Some(f),
            Err(e) => {
                log::warn!("음원 재생을 켤 수 없습니다: {e}");
                self.ctl.unsupported.store(true, Ordering::Release);
                None
            }
        }
    }

    /// 엔진 정지(스레드를 멈춘 뒤): 재생 중이었으면 그 위치에서 일시정지로 남긴다.
    pub(crate) fn detach(&self) {
        self.ctl.detach();
    }
}
