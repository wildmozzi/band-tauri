//! `band-backing` 스레드(비RT, 보통 우선순위): 디코드 → 켠 스템 × 내 음량 → 합 → 리샘플(48 kHz → 장치 레이트) → 블록을
//! 음원 링에 앞서 채운다(설계 2.3절). 엔진 하나에 하나, 곡이 없으면 잔다.
//!
//! 계획은 공통 시간축 위에 있다(설계 2.4절): 워커가 낸 귀 시각 사상(`MapReport`)과 계획(`Transport`)으로 첫 블록의 자리를
//! 정하고(`try_start` — 시작 전이면 그 프레임, 지났으면 지금 위치에 합류), 블록마다 서보가 비율을 정한다(`produce`, 2.5절 (3)).
//! - 사상이 없거나 아직 못 쓰면(`MapReport::ready` — 기준 시계 표본이 모자람 포함) 시작하지 않고 기다린다. 이미 내던 중이면 마지막 비율로 잇는다(서보·적분을 멈춘다 —
//!   기준 피어가 나가면 서버가 방을 일시정지한다).
//! - 서보가 다시 맞추라고 하면(오차 20 ms, 장치 공백·시계 추정의 다시 시작이면 1.5 ms) 흐름을 끊지 않고 **이어 붙인다**(`splice`): 이미 채운
//!   블록은 그대로 내고, 다음 블록에서 옛 위치의 소리를 새 위치의 소리로 한 블록(약 5 ms)에 걸쳐 넘긴다 — 무음이 없다(P2-38-CS 서보
//!   후속 2, 설계 2.5절 (10)). 전에는 채운 것을 버리고 다시 놓아 앞서 채운 양(약 97 ms)만큼 조용했다.
//! - 이어 붙일 수 없으면(사상이 없다, 새 위치가 곡 밖이다) 또는 스레드가 500 ms 넘게 밀렸으면 새 epoch로 지금 위치에 다시 놓는다(앞서
//!   채운 양만큼 무음). 둘 다 `resyncs`로 센다. 시간축의 세대가 오른 것만으로는 다시 맞추지 않는다.
//!
//! 시계를 읽지 않는다: 시간은 워커의 사상과 콜백의 재생 프레임으로만 안다(2피어 시뮬레이션이 같은 코드를 가상 시간으로 돈다).

use crate::error::Code;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use band_dsp::backing::decoder::StemDecoder;
use band_dsp::backing::plan::{Placement, Transport};
use band_dsp::backing::servo::Servo;
use band_dsp::backing::varispeed::{TrackPos, Varispeed, BLOCK_FRAMES};
use band_dsp::stats::AudioCounters;

use super::ctl::Ctl;
use super::rt::{BackingProd, RAMP_SECONDS};
use super::store::BackingTrack;
use super::sync::{MapCell, MapReport};

/// 스레드가 깨는 간격(재생 중).
const TICK: Duration = Duration::from_millis(10);
/// 곡이 없거나 멈춰 있을 때 깨는 간격(명령이 오면 바로 깨운다).
const IDLE_TICK: Duration = Duration::from_millis(200);
/// 앞서 채우는 양(ms): 기본, 언더런마다 더하는 양, 상한(설계 2.3절 — 80~120 ms, +20 ms씩 250 ms까지).
const LEAD_BASE_MS: u32 = 100;
const LEAD_STEP_MS: u32 = 20;
const LEAD_MAX_MS: u32 = 250;
/// 언더런 없이 이만큼(장치 시간, ms) 지나면 여유를 한 단계 되돌린다.
const LEAD_RELAX_MS: u64 = 10_000;
/// 제때 시작하는 계획의 첫 블록은 재생 위치보다 적어도 이만큼 앞이어야 한다(ms). 더 가까우면(늦게 받음) 앞서 채우는 양만큼 뒤에서
/// 합류한다 — 첫 블록을 만드는 시간(스템마다 pre-roll 240 ms 디코드)을 남긴다.
const START_MARGIN_MS: u64 = 30;
/// 앞서 채우는 양보다 이만큼 일찍 시작 자리를 정한다(ms). 스레드가 두어 번 늦게 깨도 제때 시작하고, 그 전까지는 사상이 나아지기를
/// 기다린다.
const START_EARLY_MS: u64 = 30;
/// 스레드가 재생 위치보다 이만큼 넘게 뒤처지면 이어서 만들지 않고 건너뛴다(ms). 그보다 작으면 이어 만들어 따라잡는다 —
/// 건너뛰면 스템마다 pre-roll 240 ms를 다시 디코드해야 해서 작은 지각에는 손해다.
const RESYNC_BEHIND_MS: u64 = 500;
/// 한 번에 섞는 입력 프레임 수.
const MIX_CHUNK: usize = 1024;
/// 트랙 켜기/끄기·음량이 바뀔 때의 램프: 이득 1을 5 ms(240프레임)에 지난다.
const GAIN_STEP: f32 = 1.0 / 240.0;

/// 스템 하나의 디코더와 지금 이득.
struct StemDec {
    slot: usize,
    frames: u64,
    dec: StemDecoder,
    /// 섞을 때 쓰는 이득(목표 = 켜짐 ? 내 음량 : 0 으로 램프).
    gain: f32,
    /// 이득 0이라 디코드를 쉬는 중이다(다시 켜면 그 자리로 seek).
    parked: bool,
}

/// 재생 중인 흐름.
struct Play {
    epoch: u32,
    /// 다음 블록의 시작 프레임(여기까지 링에 넣었다). 그 프레임의 트랙 위치가 리샘플러의 지금 위치다.
    next_frame: u64,
    /// 곡 끝 블록까지 넣었으면 그 끝 프레임.
    end_frame: Option<u64>,
}

pub(crate) struct Run {
    ctl: Arc<Ctl>,
    prod: BackingProd,
    counters: Arc<AudioCounters>,
    vs: Varispeed,
    out_rate: u32,
    seen_gen: u64,
    seq: u64,
    track: Option<Arc<BackingTrack>>,
    decs: Vec<StemDec>,
    play: Option<Play>,
    /// 지금 계획(곡이 있고 재생이면). 끝났거나 정지면 None.
    plan: Option<Transport>,
    servo: Servo,
    /// 적용한 명령의 기준 번호.
    ref_tag: u64,
    map: Arc<MapCell>,
    lead_ms: u32,
    seen_underruns: u64,
    /// 마지막 언더런(또는 여유를 되돌린 때)의 재생 프레임.
    quiet_since: u64,
    /// 시험 신호: 있으면 디코드·섞기 대신 트랙 프레임 → 샘플 함수를 쓴다(위치 부호 톱니, `tests/backing_sync.rs`).
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) signal: Option<fn(i64) -> [f32; 2]>,
    mix: Vec<f32>,
    stem_buf: Vec<f32>,
    out: Vec<f32>,
    /// 이어 붙일 때 옛 위치에서 이어 만든 블록(`splice`).
    tail: Vec<f32>,
}

/// 실행 중인 스레드의 손잡이(엔진이 든다).
pub(crate) struct Feeder {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl Feeder {
    /// 스레드를 만든다. 장치 레이트가 지원 범위 밖이면 만들지 않고 `Err`(엔진은 그대로 돈다 — 음원만 못 튼다).
    pub(crate) fn spawn(ctl: Arc<Ctl>, prod: BackingProd, counters: Arc<AudioCounters>, map: Arc<MapCell>, out_rate: u32) -> Result<Feeder, String> {
        let rt_shared = prod.shared().clone();
        let mut run = Run::new(ctl.clone(), prod, counters, map.clone(), out_rate)?;
        let stop = Arc::new(AtomicBool::new(false));
        let s = stop.clone();
        let handle = std::thread::Builder::new()
            .name("band-backing".into())
            .spawn(move || {
                while !s.load(Ordering::Acquire) {
                    let busy = run.tick();
                    std::thread::park_timeout(if busy { TICK } else { IDLE_TICK });
                }
                // 남은 블록은 콜백이 버린다(엔진이 곧 멈춘다)
                run.halt();
            })
            .map_err(|e| format!("음원 스레드 생성 실패: {e}"))?;
        ctl.attach(rt_shared, map, Some(handle.thread().clone()));
        Ok(Feeder { stop, handle: Some(handle) })
    }

    pub(crate) fn handle(&self) -> Option<&JoinHandle<()>> {
        self.handle.as_ref()
    }

    /// 스레드를 멈추고 기다린다.
    pub(crate) fn stop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(h) = self.handle.take() {
            h.thread().unpark();
            if h.join().is_err() {
                log::error!("음원 스레드가 패닉으로 끝났습니다");
            }
        }
    }
}

impl Drop for Feeder {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Run {
    pub(crate) fn new(ctl: Arc<Ctl>, prod: BackingProd, counters: Arc<AudioCounters>, map: Arc<MapCell>, out_rate: u32) -> Result<Run, String> {
        let vs = Varispeed::new(out_rate).map_err(|_| Code::BackingUnsupportedDevice.err(format!("장치 레이트 {out_rate}Hz")))?;
        prod.shared().ramp_frames.store(((out_rate as f32 * RAMP_SECONDS) as u32).max(1), Ordering::Relaxed);
        Ok(Run {
            ctl,
            prod,
            counters,
            vs,
            out_rate,
            // 첫 반복에서 지금 곡·계획을 읽게 한다
            seen_gen: u64::MAX,
            seq: 0,
            track: None,
            decs: Vec::new(),
            play: None,
            plan: None,
            servo: Servo::new(),
            ref_tag: 0,
            map,
            lead_ms: LEAD_BASE_MS,
            seen_underruns: 0,
            quiet_since: 0,
            #[cfg(any(test, feature = "test-support"))]
            signal: None,
            mix: vec![0.0; MIX_CHUNK * 2],
            stem_buf: vec![0.0; MIX_CHUNK * 2],
            out: vec![0.0; BLOCK_FRAMES * 2],
            tail: vec![0.0; BLOCK_FRAMES * 2],
        })
    }

    fn played(&self) -> u64 {
        self.counters.out_played_frames.load(Ordering::Relaxed)
    }

    fn ms_to_frames(&self, ms: u64) -> u64 {
        ms * self.out_rate as u64 / 1000
    }

    /// 한 번 깬다. 돌려주는 값 = 재생 계획이 살아 있는가(짧은 간격으로 다시 깬다 — 시작·동기를 기다리는 동안도).
    pub(crate) fn tick(&mut self) -> bool {
        self.sync_cmd();
        self.adapt_lead();
        if self.plan.is_none() {
            return false;
        }
        let map = MapReport::read(&self.map, self.ref_tag).filter(MapReport::ready);
        match self.play {
            Some(_) => self.fill(map.as_ref()),
            None => self.try_start(map.as_ref()),
        }
        self.publish();
        self.plan.is_some()
    }

    /// 곡·계획이 바뀌었으면 받아 적용한다.
    fn sync_cmd(&mut self) {
        let gen = self.ctl.generation();
        if gen == self.seen_gen {
            return;
        }
        self.seen_gen = gen;
        let cmd = self.ctl.cmd();
        let same_track = match (&self.track, &cmd.track) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            (None, None) => true,
            _ => false,
        };
        if same_track && cmd.seq == self.seq {
            return;
        }
        self.halt();
        if !same_track {
            self.decs.clear();
            self.track = None;
            if let Some(t) = &cmd.track {
                let made: Result<Vec<StemDec>, String> = t
                    .stems
                    .iter()
                    .map(|s| Ok(StemDec { slot: s.slot, frames: s.data.frames(), dec: StemDecoder::new(s.data.clone())?, gain: 0.0, parked: true }))
                    .collect();
                match made {
                    Ok(d) => {
                        self.decs = d;
                        self.track = Some(t.clone());
                    }
                    // 커밋 때 한 번 만들어 본 디코더라 여기서 실패하지 않는다(메모리 부족뿐)
                    Err(e) => log::error!("음원 디코더 생성 실패: {e}"),
                }
            }
        }
        self.seq = cmd.seq;
        // 곡 끝까지 나간 계획은 다시 틀지 않는다(엔진을 다시 시작해도 `ended`로 남는다)
        let ended = self.ctl.ended_seq.load(Ordering::Acquire) == cmd.seq;
        self.ref_tag = cmd.ref_tag;
        self.ctl.refs.set_ended(cmd.ref_tag, cmd.playing && ended);
        self.plan = match cmd.start_us {
            Some(start_us) if cmd.playing && !ended && self.track.is_some() => Some(Transport { playing: true, pos_frames: cmd.pos, start_us }),
            _ => None,
        };
        self.ctl.pos_frames.store(cmd.pos, Ordering::Relaxed);
        self.ctl.applied_seq.store(cmd.seq, Ordering::Release);
    }

    /// 지금 흐름을 끝낸다(새 epoch — 콜백이 남은 블록을 램프로 내리고 버린다).
    fn halt(&mut self) {
        if self.play.take().is_some() {
            self.prod.next_epoch();
        }
        self.ctl.live_seq.store(0, Ordering::Release);
        self.ctl.clear_servo();
    }

    /// 스템의 목표 이득: 켜져 있으면 내 음량, 꺼져 있으면 0.
    fn target_gain(&self, slot: usize) -> f32 {
        let on = self.ctl.stem_on.get(slot).is_some_and(|a| a.load(Ordering::Relaxed));
        if on {
            self.ctl.stem_gain.get(slot).map_or(1.0, |g| g.load())
        } else {
            0.0
        }
    }

    /// 곡 끝에 닿았다: 스스로 멈춘다.
    fn finish(&mut self) {
        self.ctl.ended_seq.store(self.seq, Ordering::Release);
        self.ctl.refs.set_ended(self.ref_tag, true);
        self.halt();
        self.plan = None;
    }

    /// 첫 블록의 자리를 정해 흐름을 연다(설계 2.4절). 사상이 없으면(동기 전) 다음에 다시 본다. 시작이 아직 멀면 기다린다 —
    /// 자리는 채우기 직전의 사상으로 정하는 것이 가장 정확하다.
    fn try_start(&mut self, map: Option<&MapReport>) {
        let (Some(m), Some(plan), Some(dur)) = (map, self.plan, self.track.as_ref().map(|t| t.frames)) else { return };
        let played = self.played();
        let lead = played + self.ms_to_frames(self.lead_ms as u64);
        let placed = match plan.place(&m.map, played + self.ms_to_frames(START_MARGIN_MS), dur) {
            Placement::Start { joined: true, .. } => plan.place(&m.map, lead, dur),
            p => p,
        };
        match placed {
            Placement::Start { frame, x, .. } if frame <= lead + self.ms_to_frames(START_EARLY_MS) => {
                self.begin_stream(frame, x);
                self.fill(map);
            }
            Placement::Start { .. } | Placement::Stopped | Placement::Unsynced => {}
            // 합류할 자리(앞서 채우는 양 뒤)가 곡 끝을 넘었다. 남은 소리는 못 내지만, 남들이 아직 듣는 동안 `ended`를 알리면 서버가 방을
            // 멈춰 끝이 잘린다 — 지금 위치도 끝을 넘을 때까지 기다린다(#301 리뷰 L5)
            Placement::Ended => {
                if plan.place(&m.map, played, dur) == Placement::Ended {
                    self.finish();
                }
            }
        }
    }

    /// 이어 붙이기: 장치 프레임 `frame`에서 시작하는 블록부터 사상이 말하는 위치로 옮긴다. 이미 채운 블록은 그대로 나가고(앞서 채운
    /// 양만큼은 옛 자리의 소리다), 이 블록은 옛 위치에서 이어 만든 소리에서 새 위치의 소리로 올림 코사인으로 넘어간다 — 같은 곡의
    /// 수 ms~수십 ms 떨어진 두 자리라 넘어가는 동안(256프레임, 48 kHz에서 5.3 ms) 소리가 끊기지 않는다. 디코더는 새 자리로
    /// 옮긴다(스템마다 pre-roll 240 ms — 다시 놓을 때와 같은 비용). false = 못 한다(부르는 쪽이 다시 놓는다).
    fn splice(&mut self, map: Option<&MapReport>, frame: u64) -> bool {
        let (Some(m), Some(plan), Some(dur)) = (map, self.plan, self.track.as_ref().map(|t| t.frames)) else { return false };
        // 새 위치가 계획의 시작 앞이거나 곡 끝 뒤면 이어 붙일 소리가 없다
        let Placement::Start { x, joined: true, .. } = plan.place(&m.map, frame, dur) else { return false };
        self.render_block();
        self.tail.copy_from_slice(&self.out);
        self.vs.reset(x);
        self.servo.reset();
        for d in &mut self.decs {
            d.parked = true;
        }
        // 새 자리의 첫 블록: 오차 0에서 시작하므로 피드포워드 비율이다
        self.steer(map, frame);
        self.render_block();
        let n = BLOCK_FRAMES as f32;
        for (i, (o, t)) in self.out.as_chunks_mut::<2>().0.iter_mut().zip(self.tail.as_chunks::<2>().0).enumerate() {
            let w = 0.5 - 0.5 * (std::f32::consts::PI * (i as f32 + 0.5) / n).cos();
            o[0] = t[0] + (o[0] - t[0]) * w;
            o[1] = t[1] + (o[1] - t[1]) * w;
        }
        self.push_out(dur);
        self.ctl.resyncs.fetch_add(1, Ordering::Relaxed);
        true
    }

    /// 다시 맞추기: 채운 것을 버리고 지금 위치에 다시 놓는다. 사상이 없으면 동기가 돌아올 때까지 조용하다.
    fn resync(&mut self, map: Option<&MapReport>) {
        self.halt();
        self.ctl.resyncs.fetch_add(1, Ordering::Relaxed);
        self.try_start(map);
    }

    /// 새 epoch로 흐름을 연다: 장치 프레임 `frame`에 트랙 위치 `x`.
    fn begin_stream(&mut self, frame: u64, x: TrackPos) {
        let epoch = self.prod.next_epoch();
        self.vs.reset(x);
        self.servo.reset();
        // 시작·이동·다시 맞추기에서는 이득을 램프 없이 목표에 둔다(콜백이 3 ms 램프로 올린다)
        for i in 0..self.decs.len() {
            let g = self.target_gain(self.decs[i].slot);
            self.decs[i].gain = g;
            self.decs[i].parked = true;
        }
        self.prod.set_live_until(u64::MAX);
        self.play = Some(Play { epoch, next_frame: frame, end_frame: None });
    }

    /// 언더런이 나면 앞서 채우는 양을 20 ms씩 250 ms까지 올리고, 10초 무사고면 한 단계씩 되돌린다.
    fn adapt_lead(&mut self) {
        let u = self.prod.counts().0;
        let now = self.played();
        if u != self.seen_underruns {
            self.seen_underruns = u;
            self.lead_ms = (self.lead_ms + LEAD_STEP_MS).min(LEAD_MAX_MS);
            self.quiet_since = now;
        } else if self.lead_ms > LEAD_BASE_MS && now.saturating_sub(self.quiet_since) >= self.ms_to_frames(LEAD_RELAX_MS) {
            // 상한(250)에서 20씩 내리면 기본값에 딱 떨어지지 않는다
            self.lead_ms = (self.lead_ms - LEAD_STEP_MS).max(LEAD_BASE_MS);
            self.quiet_since = now;
        }
        self.ctl.lead_ms.store(self.lead_ms, Ordering::Relaxed);
    }

    /// 재생 위치보다 `lead_ms` 앞까지 블록을 만든다.
    fn fill(&mut self, map: Option<&MapReport>) {
        let played = self.played();
        let Some(p) = &self.play else { return };
        if let Some(end) = p.end_frame {
            if played >= end {
                self.finish();
            }
            return;
        }
        // 크게 뒤처졌다(스레드가 오래 못 돌았다): 이어 만들지 않고 지금 위치로 건너뛴다
        if p.next_frame + self.ms_to_frames(RESYNC_BEHIND_MS) < played {
            return self.resync(map);
        }
        let until = played + self.ms_to_frames(self.lead_ms as u64) + BLOCK_FRAMES as u64;
        while let Some(next) = self.play.as_ref().filter(|p| p.end_frame.is_none()).map(|p| p.next_frame) {
            if next >= until || !self.prod.has_room(BLOCK_FRAMES) {
                break;
            }
            if !self.steer(map, next) {
                // 같은 사상으로 옮기면 오차가 0이라 되풀이되지 않는다
                if !self.splice(map, next) {
                    return self.resync(map);
                }
                continue;
            }
            self.produce();
        }
    }

    /// 다음 블록(첫 프레임 `frame`)의 비율을 정한다. 사상이 없으면 마지막 비율을 그대로 쓴다. false = 다시 맞춰야 한다.
    fn steer(&mut self, map: Option<&MapReport>, frame: u64) -> bool {
        let (Some(m), Some(plan)) = (map, &self.plan) else { return true };
        let s = self.servo.step(&m.map, plan, frame, self.vs.position(), BLOCK_FRAMES);
        if s.resync {
            return false;
        }
        let clamped = self.vs.set_ratio(s.ratio);
        if s.limited || m.limited || clamped {
            self.ctl.speed_limited.fetch_add(1, Ordering::Relaxed);
        }
        self.ctl.err_frames.store(s.err_frames as f32);
        self.ctl.speed_ppm.store(((s.ratio / self.vs.nominal_ratio() - 1.0) * 1e6) as f32);
        true
    }

    /// 블록 하나(장치 256프레임)를 만들어 링에 넣는다.
    fn produce(&mut self) {
        let Some(dur) = self.track.as_ref().map(|t| t.frames) else { return };
        self.render_block();
        self.push_out(dur);
    }

    /// 리샘플러의 지금 위치에서 블록 하나를 `self.out`에 만든다.
    fn render_block(&mut self) {
        let mut need = self.vs.input_needed(BLOCK_FRAMES);
        while need > 0 {
            let n = need.min(MIX_CHUNK).min(self.vs.input_space());
            if n == 0 {
                break;
            }
            let from = self.vs.next_input_frame();
            self.mix_into(from, n);
            self.vs.push(&self.mix[..n * 2]);
            need -= n;
        }
        self.out.fill(0.0);
        self.vs.render(&mut self.out);
    }

    /// `self.out`을 흐름의 다음 블록으로 링에 넣는다.
    fn push_out(&mut self, dur: u64) {
        // 다음 블록의 첫 위치가 곡 끝 이상이면 이 블록이 마지막이다(끝 뒤의 입력은 0이라 블록 뒤쪽은 무음)
        let last = self.vs.position().floor() >= dur as i64;
        let Some(p) = &mut self.play else { return };
        let end = p.next_frame + BLOCK_FRAMES as u64;
        if last {
            // 머리보다 먼저: 콜백이 마지막 블록을 본 뒤 빈 링을 언더런으로 세지 않게
            self.prod.set_live_until(end);
        }
        if self.prod.push_block(p.epoch, p.next_frame, &self.out) {
            p.next_frame = end;
            if last {
                p.end_frame = Some(end);
            }
        }
    }

    /// 트랙 프레임 `from`부터 `n`프레임을 섞어 `self.mix`에 둔다. 곡 첫머리 앞(음수)·스템 끝 뒤는 0이다.
    fn mix_into(&mut self, from: i64, n: usize) {
        #[cfg(any(test, feature = "test-support"))]
        if let Some(signal) = self.signal {
            for (o, f) in self.mix[..n * 2].as_chunks_mut::<2>().0.iter_mut().zip(from..) {
                *o = signal(f);
            }
            return;
        }
        self.mix[..n * 2].fill(0.0);
        for i in 0..self.decs.len() {
            let target = self.target_gain(self.decs[i].slot);
            let d = &mut self.decs[i];
            if d.gain == 0.0 && target == 0.0 {
                // 꺼진 스템은 디코드하지 않는다
                d.parked = true;
                continue;
            }
            let a = from.max(0) as u64;
            let b = ((from + n as i64).max(0) as u64).min(d.frames);
            if a >= b {
                d.gain = target;
                continue;
            }
            if d.parked || d.dec.position() != a {
                d.dec.seek(a);
                d.parked = false;
            }
            let len = (b - a) as usize;
            let got = d.dec.read(&mut self.stem_buf[..len * 2]);
            let at = (a as i64 - from) as usize;
            let dst = &mut self.mix[at * 2..(at + got) * 2];
            let src = &self.stem_buf[..got * 2];
            if d.gain == target {
                for (o, s) in dst.iter_mut().zip(src) {
                    *o += s * target;
                }
            } else {
                let mut g = d.gain;
                for (o, s) in dst.as_chunks_mut::<2>().0.iter_mut().zip(src.as_chunks::<2>().0) {
                    g += (target - g).clamp(-GAIN_STEP, GAIN_STEP);
                    o[0] += s[0] * g;
                    o[1] += s[1] * g;
                }
                d.gain = g;
            }
        }
    }

    /// 지금 들리는 트랙 위치를 알린다(통계의 `playPosFrames`): 리샘플러 위치에서 아직 재생하지 않은 만큼 되짚는다.
    fn publish(&mut self) {
        let (Some(p), Some(plan), Some(dur)) = (&self.play, &self.plan, self.track.as_ref().map(|t| t.frames)) else { return };
        let ahead = p.next_frame.saturating_sub(self.played()) as i64;
        let x = TrackPos::from_raw(self.vs.position().raw() - self.vs.step_raw() * ahead).floor();
        self.ctl.pos_frames.store(x.clamp(plan.pos_frames as i64, dur.max(plan.pos_frames) as i64) as u64, Ordering::Relaxed);
        self.ctl.live_seq.store(self.seq, Ordering::Release);
    }
}
