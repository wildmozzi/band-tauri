//! `band-backing` 스레드(비RT, 보통보다 높은 우선순위 — `sys::prio::tune_feeder_thread`): 디코드 → 켠 스템 × 내 음량 → 합 → 리샘플(48 kHz → 장치 레이트) → 블록을
//! 음원 링에 앞서 채운다(설계 2.3절). 엔진 하나에 하나, 곡이 없으면 잔다.
//!
//! 계획은 공통 시간축 위에 있다(설계 2.4절): 워커가 낸 귀 시각 사상(`MapReport`)과 계획(`Transport`)으로 첫 블록의 자리를
//! 정하고(`try_start` — 시작 전이면 그 프레임, 지났으면 지금 위치에 합류), 블록마다 서보가 비율을 정한다(`produce`, 2.5절 (3)).
//! - 사상이 없거나 아직 못 쓰면(`MapReport::ready` — 기준 시계 표본이 모자람 포함) 시작하지 않고 기다린다. 이미 내던 중이면 마지막 비율로 잇는다(서보·적분을 멈춘다 —
//!   기준 피어가 나가면 서버가 방을 일시정지한다).
//! - 서보가 다시 맞추라고 하면(오차 20 ms, 장치 공백·시계 추정의 다시 시작이면 1.5 ms) 흐름을 끊지 않고 **이어 붙인다**(`splice`): 옛
//!   위치의 소리를 새 위치의 소리로 한 블록(약 5 ms)에 걸쳐 넘긴다 — 무음이 없다(P2-38-CS 서보 후속 2, 설계 2.5절 (10)). 전에는
//!   채운 것을 버리고 다시 놓아 앞서 채운 양(약 97 ms)만큼 조용했다. 넘어가는 자리는 이미 채운 블록의 끝이 아니라 재생 위치
//!   `JOIN_MARGIN_MS` 앞이다(서보 후속 3, 설계 2.5절 (11)): 그 뒤의 채워 둔 블록은 콜백이 버리고(`BackingProd::join_epoch`) 새
//!   자리의 블록으로 바꾼다 — 옛 자리의 소리가 나는 시간이 앞서 채운 양(0.1~0.25초)에서 약 30 ms로 줄어 큰 움직임도 이어 붙인다.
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
use super::stall::TickClock;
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
/// 이어 붙일 때(`splice`) 넘어가는 자리: 재생 위치보다 이만큼 앞의 블록 경계(ms). 그 앞의 채워 둔 블록은 옛 자리의 소리로 나가고
/// 그 뒤는 버린다. 새 자리의 첫 블록을 만드는 시간(켜진 스템마다 pre-roll 240 ms 디코드)과 스레드가 늦게 깨는 것을 덮는다 —
/// 못 덮어 넘어갈 프레임이 지나 버리면 콜백이 램프(3 ms 내림 · 3 ms 올림)로 넘어간다(무음은 아니다). `START_MARGIN_MS`와 같은 뜻.
const JOIN_MARGIN_MS: u64 = 30;
/// 넘어갈 자리를 앞당길 수 없을 때(채워 둔 것이 `JOIN_MARGIN_MS`보다 짧다, 바로 앞 이어 붙이기가 아직 콜백에 닿지 않았다) 채운
/// 블록의 끝에서 이어 붙이는 가장 큰 움직임(ms). 그때는 채워 둔 블록이 모두 옛 자리의 소리로 나가므로(0.25초까지) 이보다 크게
/// 움직였으면 채운 것을 버리고 다시 놓는다(그만큼 조용하지만 바로 제자리다 — PR #359 리뷰 L2).
const SPLICE_MAX_MS: i64 = 30;
/// 트랙 위치의 1 ms(트랙은 늘 48 kHz — `band_dsp::backing`의 `TRACK_RATE`).
const TRACK_FRAMES_PER_MS: i64 = 48;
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
    /// 흐름의 첫 블록 프레임. 블록은 여기서부터 `BLOCK_FRAMES`씩 이어진다(`Run::shadow`의 칸을 정한다).
    first_frame: u64,
    /// 마지막으로 이어 붙인(`join_epoch`) 프레임. 재생 위치가 여기를 넘기 전에는 콜백이 아직 옛 epoch를 내고 있다.
    joined_at: u64,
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
    /// 링에 넣은 블록의 사본(최근 `shadow.len() / (BLOCK_FRAMES * 2)`개 — 앞서 채우는 가장 큰 양을 덮는다). 채워 둔 블록의
    /// 가운데에서 이어 붙일 때 그 자리의 옛 소리를 여기서 읽는다(링은 콜백 것이라 되읽을 수 없다). `Run::new`에서 한 번 할당한다.
    shadow: Vec<f32>,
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
                let mut prio = crate::sys::prio::AboveAppsPrio::default();
                // 시계는 여기서만 읽는다(밀림 계측 — `stall`). `Run`은 시계를 모른다
                let ctl = run.ctl.clone();
                let timing = &ctl.timing;
                while !s.load(Ordering::Acquire) {
                    // 높이가 바뀔 때만 OS를 부른다(처음, 그리고 워커·수신의 MMCSS 등록 실패가 뒤늦게 드러났을 때)
                    if crate::sys::prio::tune_feeder_thread(&mut prio) == Some(false) {
                        log::warn!("음원 스레드: 우선순위를 올리지 못했습니다(보통 우선순위로 돕니다)");
                    }
                    let clock = TickClock::begin();
                    let busy = run.tick();
                    let slept_from = clock.end(busy, timing);
                    std::thread::park_timeout(if busy { TICK } else { IDLE_TICK });
                    if busy {
                        TickClock::woke(slept_from, TICK, timing);
                    }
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
            // `fill`이 채우는 가장 큰 양(앞서 채울 양 `LEAD_MAX_MS` + 두 블록)을 덮는다 — 모자라도 `join_point`의 `kept`가
            // 사본에 있는 블록까지만 당긴다
            shadow: vec![0.0; (LEAD_MAX_MS as usize * out_rate as usize / 1000 / BLOCK_FRAMES + 4) * BLOCK_FRAMES * 2],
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

    /// 이어 붙이기: 사상이 말하는 위치로 옮긴다. `frame` = 이미 채운 블록의 끝. 넘어가는 자리는 채운 블록 가운데 재생 위치
    /// `JOIN_MARGIN_MS` 앞의 블록 경계다(`join_point`): 그 앞의 블록은 그대로 나가고(옛 자리의 소리), 그 자리의 블록은 옛 소리
    /// (넣어 둔 블록의 사본 `shadow`)에서 새 위치의 소리로 올림 코사인으로 넘어가며, 그 뒤의 채워 둔 블록은 콜백이 버린다
    /// (`BackingProd::join_epoch` — 콜백은 그 프레임에서 램프 없이 새 epoch의 블록으로 잇는다). 자리를 당길 수 없으면 `frame`에서
    /// 넘어간다(같은 epoch, 옛 소리는 옛 위치에서 이어 만든다). 같은 곡의 두 자리라 넘어가는 동안(256프레임, 48 kHz에서 5.3 ms)
    /// 소리가 끊기지 않는다. 디코더는 새 자리로
    /// 옮긴다 — 켜진 스템마다 새 자리로 seek한다(pre-roll 240 ms씩 디코드, 다시 놓을 때와 같은 비용이고 이 스레드에서 치른다.
    /// 2 ms만 움직여도 그렇다: 디코더가 든 80 ms 버퍼 안의 자리로 옮기는 지름길은 만들지 않았다 — 다시 맞추기는 드물고
    /// `JOIN_MARGIN_MS`가 그 시간을 덮는다). false = 못 한다(부르는 쪽이 다시 놓는다): 새 위치에 소리가 없거나, 자리를 당기지
    /// 못했는데 움직임이 `SPLICE_MAX_MS`보다 크다.
    fn splice(&mut self, map: Option<&MapReport>, frame: u64) -> bool {
        let (Some(m), Some(plan), Some(dur)) = (map, self.plan, self.track.as_ref().map(|t| t.frames)) else { return false };
        // 넘어갈 자리: 채워 둔 블록 가운데 재생 위치 `JOIN_MARGIN_MS` 앞(못 당기면 채운 블록의 끝 = `frame`)
        let at = self.join_point(frame);
        // 새 위치가 계획의 시작 앞이거나 곡 끝 뒤면 이어 붙일 소리가 없다
        let Placement::Start { x, joined: true, .. } = plan.place(&m.map, at, dur) else { return false };
        if at < frame {
            // 그 자리의 옛 소리는 이미 만들어 넣은 블록이다
            let slot = self.shadow_slot(at);
            self.tail.copy_from_slice(&self.shadow[slot..slot + BLOCK_FRAMES * 2]);
        } else {
            if ((x.raw() - self.vs.position().raw()) >> 32).abs() > SPLICE_MAX_MS * TRACK_FRAMES_PER_MS {
                return false;
            }
            self.render_block();
            self.tail.copy_from_slice(&self.out);
        }
        self.vs.reset(x);
        self.servo.reset();
        for d in &mut self.decs {
            d.parked = true;
        }
        // 새 자리의 첫 블록: 오차 0에서 시작하므로 피드포워드 비율이다(다시 맞추라고 하지 않는다)
        let steered = self.steer(map, at);
        debug_assert!(steered, "방금 놓은 자리에서 다시 맞추기");
        self.render_block();
        let n = BLOCK_FRAMES as f32;
        for (i, (o, t)) in self.out.as_chunks_mut::<2>().0.iter_mut().zip(self.tail.as_chunks::<2>().0).enumerate() {
            let w = 0.5 - 0.5 * (std::f32::consts::PI * (i as f32 + 0.5) / n).cos();
            o[0] = t[0] + (o[0] - t[0]) * w;
            o[1] = t[1] + (o[1] - t[1]) * w;
        }
        if at < frame {
            // 콜백은 `at` 앞까지 옛 블록을 내고 거기서 이 블록으로 넘어간다. 그 뒤의 옛 블록은 버린다
            let epoch = self.prod.epoch().wrapping_add(1);
            if let Some(p) = &mut self.play {
                (p.epoch, p.next_frame, p.joined_at) = (epoch, at, at);
            }
        }
        self.push_out(dur);
        if at < frame {
            // 블록을 넣은 **뒤에** epoch를 올린다(`BackingProd::join_epoch` — PR #368 리뷰 L1)
            let epoch = self.prod.join_epoch(at);
            debug_assert_eq!(Some(epoch), self.play.as_ref().map(|p| p.epoch));
        }
        self.ctl.resyncs.fetch_add(1, Ordering::Relaxed);
        true
    }

    /// 이어 붙일 때 넘어갈 장치 프레임: 이미 채운 블록(끝 = `next`)의 경계 가운데 재생 위치보다 `JOIN_MARGIN_MS` 이상 앞선 가장
    /// 이른 것. 당길 수 없으면 `next`다 — 채워 둔 것이 짧다, 사본이 없다, 콜백이 이 흐름을 아직 내기 전이거나 바로 앞 이어
    /// 붙이기의 프레임을 **넘지** 않았다(재생 위치가 그 프레임과 같으면 콜백은 아직 옛 epoch다 — 넘어가는 것은 그 프레임을 첫
    /// 프레임으로 가진 다음 콜백이다. 그 사이 epoch를 또 올리면 콜백은 이어 붙이지 못하고 램프로 넘어가 두 번째 자리까지 약
    /// 29 ms 조용했다 — PR #368 리뷰 L2), 링에 새 블록을 넣을 자리가 없다.
    fn join_point(&self, next: u64) -> u64 {
        let Some(p) = &self.play else { return next };
        let played = self.played();
        let earliest = played + self.ms_to_frames(JOIN_MARGIN_MS);
        if played < p.first_frame || played <= p.joined_at || next <= earliest || !self.prod.has_room(BLOCK_FRAMES) {
            return next;
        }
        let kept = ((next - p.first_frame) / BLOCK_FRAMES as u64).min((self.shadow.len() / (BLOCK_FRAMES * 2)) as u64);
        next - ((next - earliest) / BLOCK_FRAMES as u64).min(kept) * BLOCK_FRAMES as u64
    }

    /// 장치 프레임 `frame`에서 시작하는 블록의 사본 자리(`shadow`의 샘플 색인).
    fn shadow_slot(&self, frame: u64) -> usize {
        let first = self.play.as_ref().map_or(0, |p| p.first_frame);
        let blocks = self.shadow.len() / (BLOCK_FRAMES * 2);
        (frame.saturating_sub(first) / BLOCK_FRAMES as u64) as usize % blocks * BLOCK_FRAMES * 2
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
        self.play = Some(Play { epoch, next_frame: frame, end_frame: None, first_frame: frame, joined_at: 0 });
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
            // 옮기기 전 어긋난 양도 센다(#364 리뷰 M1): 장치 공백·시계 뜀이 2 ms 넘게 어긋나게 했으면 진단에 그대로 남는다
            self.ctl.note_err(s.err_frames);
            self.ctl.sized_resyncs.fetch_add(1, Ordering::Relaxed);
            return false;
        }
        let clamped = self.vs.set_ratio(s.ratio);
        if s.limited || m.limited || clamped {
            self.ctl.speed_limited.fetch_add(1, Ordering::Relaxed);
        }
        self.ctl.err_frames.store(s.err_frames as f32);
        self.ctl.note_err(s.err_frames);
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
        let slot = self.play.as_ref().map(|p| self.shadow_slot(p.next_frame));
        let Some(p) = &mut self.play else { return };
        let end = p.next_frame + BLOCK_FRAMES as u64;
        if last {
            // 머리보다 먼저: 콜백이 마지막 블록을 본 뒤 빈 링을 언더런으로 세지 않게
            self.prod.set_live_until(end);
        }
        if self.prod.push_block(p.epoch, p.next_frame, &self.out) {
            if let Some(slot) = slot {
                self.shadow[slot..slot + BLOCK_FRAMES * 2].copy_from_slice(&self.out);
            }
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

/// 실제 디코드 경로의 이어 붙이기(PR #359 리뷰 M3). 가상 시간 시뮬레이션(`tests/backing_sync.rs`)은 디코더 대신 위치를 말하는 신호를
/// 쓰므로 `mix_into` → `StemDecoder`(Ogg Opus) → 리샘플러 → 링 → 콜백(`BackingRt::render`)을 지나는 길은 여기서 본다. 스레드 없이
/// `Run::tick`을 콜백 하나(128프레임)마다 부른다.
#[cfg(test)]
mod tests {
    use super::super::rt::{backing_ring, BackingRt};
    use super::super::store::{tests::tone_ogg, Store};
    use super::super::sync::BackingSyncRt;
    use super::super::types::BackingStemInfo;
    use super::*;
    use band_dsp::backing::plan::EarMap;

    const RATE: u32 = 48_000;
    const BUF: usize = 128;
    /// 스템 둘: (이름, Hz, 진폭). 50 ms를 옮겨도 위상이 겹치지 않는 주파수다.
    const STEMS: [(&str, f32, f32); 2] = [("drums", 437.0, 0.2), ("bass", 1013.0, 0.2)];
    /// 곡 시작(트랙 프레임 0)이 귀에 닿는 장치 프레임.
    const START_FRAME: u64 = 24_000;

    struct Rig {
        ctl: Arc<Ctl>,
        run: Run,
        rt: BackingRt,
        sync: BackingSyncRt,
        counters: Arc<AudioCounters>,
        map: EarMap,
        /// 지금까지 콜백이 낸 소리(왼쪽 채널). 색인 = 장치 프레임.
        out: Vec<f32>,
    }

    impl Rig {
        /// `frames`프레임짜리 두 스템 곡을 올리고 재생 계획을 건다.
        fn new(frames: usize) -> Rig {
            let mut store = Store::default();
            let oggs: Vec<Vec<u8>> = STEMS.iter().map(|&(_, hz, amp)| tone_ogg(frames, hz, amp)).collect();
            store.begin("t", STEMS.iter().zip(&oggs).map(|(s, o)| BackingStemInfo { name: s.0.into(), bytes: o.len() as u64 }).collect(), frames as u64).unwrap();
            for (s, o) in STEMS.iter().zip(oggs) {
                store.load_stem("t", s.0, o).unwrap();
            }
            let track = store.commit("t").unwrap();
            let ctl = Arc::new(Ctl::default());
            let (sync, cell) = BackingSyncRt::new(ctl.refs.clone());
            let (rt, prod) = backing_ring();
            let counters = Arc::new(AudioCounters::default());
            ctl.attach(prod.shared().clone(), cell.clone(), None);
            let run = Run::new(ctl.clone(), prod, counters.clone(), cell, RATE).unwrap();
            let map = EarMap { a_us: 1e6, b_us: 1e6 / RATE as f64, f0: 0, synced: true, generation: 1, jump_us: 0.0 };
            ctl.update(|c| {
                c.track = Some(track);
                c.playing = true;
                c.pos = 0;
                c.start_us = Some(map.a_us + map.b_us * START_FRAME as f64);
                c.ref_tag = ctl.refs.set(None);
                (true, ())
            });
            let mut rig = Rig { ctl, run, rt, sync, counters, map, out: Vec::new() };
            rig.publish();
            rig
        }

        fn publish(&mut self) {
            self.sync.refresh();
            self.sync.publish(&MapReport { tag: self.sync.reference().0, map: self.map, limited: false, ref_unsupported: false, settled: true, clock: None });
        }

        /// 사상이 `ms`만큼 움직였다(시계 뜀): 같은 장치 프레임이 그만큼 늦은 기준 시각 = 그만큼 뒤의 트랙 위치.
        fn jump(&mut self, ms: f64) {
            self.map.a_us += ms * 1e3;
            self.map.jump_us += ms * 1e3;
            self.map.generation += 1;
            self.publish();
        }

        /// 장치 프레임 `until`까지 콜백과 스레드를 번갈아 돌린다. 돌려주는 값 = 재생 계획이 살아 있는가.
        fn run_to(&mut self, until: usize) -> bool {
            let mut live = true;
            let mut buf = [0.0f32; BUF * 2];
            while self.out.len() < until {
                live = self.run.tick();
                buf.fill(0.0);
                self.rt.render(self.out.len() as u64, &mut buf);
                self.out.extend(buf.as_chunks::<2>().0.iter().map(|f| f[0]));
                self.counters.out_played_frames.store(self.out.len() as u64, Ordering::Relaxed);
            }
            live
        }

        /// `stems`(STEMS의 색인)만 켜져 있을 때 트랙 위치 `x`의 소리.
        fn tone(x: f64, stems: &[usize]) -> f32 {
            stems.iter().map(|&i| (x * STEMS[i].1 as f64 * std::f64::consts::TAU / 48_000.0).sin() as f32 * STEMS[i].2).sum()
        }

        /// 장치 프레임 `[from, to)`의 소리가 "트랙 위치 = 장치 프레임 − START_FRAME + `shift_ms`"의 소리와 다른 정도(RMS).
        fn rms_off(&self, from: usize, to: usize, shift_ms: f64, stems: &[usize]) -> f32 {
            let sq: f32 = (from..to).map(|f| (self.out[f] - Self::tone(f as f64 - START_FRAME as f64 + shift_ms * 48.0, stems)).powi(2)).sum();
            (sq / (to - from) as f32).sqrt()
        }

        /// `[from, to)`에서 이웃한 샘플의 가장 큰 차.
        fn max_step(&self, from: usize, to: usize) -> f32 {
            self.out[from..to].windows(2).map(|w| (w[1] - w[0]).abs()).fold(0.0, f32::max)
        }

        /// `[from, to)`를 64프레임씩 잘랐을 때 가장 조용한 조각의 RMS.
        fn quietest(&self, from: usize, to: usize) -> f32 {
            self.out[from..to].chunks(64).map(|c| (c.iter().map(|v| v * v).sum::<f32>() / c.len() as f32).sqrt()).fold(f32::INFINITY, f32::min)
        }
    }

    /// 두 톤 합의 이웃 샘플 차의 상한(진폭 × 2π·Hz/48000의 합)에 코덱 잡음 여유.
    fn step_limit(stems: &[usize]) -> f32 {
        stems.iter().map(|&i| STEMS[i].2 * std::f32::consts::TAU * STEMS[i].1 / 48_000.0).sum::<f32>() * 1.25
    }

    /// 뜀 `ms`를 장치 프레임 `at`에 알린 뒤의 결과: (다시 맞춘 횟수, 뜀 앞뒤 0.5초에서 가장 큰 이웃 샘플 차, 가장 조용한 조각,
    /// 뜀 0.3~0.5초 뒤의 소리가 새 자리와 다른 정도, 뜀 전 0.2초의 소리가 옛 자리와 다른 정도).
    fn jumped(ms: f64, at: usize) -> (u64, f32, f32, f32, f32) {
        let mut rig = Rig::new(4 * 48_000);
        rig.run_to(at);
        rig.jump(ms);
        assert!(rig.run_to(at + 24_000));
        let (under, late) = rig.ctl.rt_counts();
        assert_eq!((under, late), (0, 0), "{ms} ms: 언더런·늦은 블록");
        (
            rig.ctl.resyncs.load(Ordering::Relaxed),
            rig.max_step(at - 9_600, at + 24_000),
            rig.quietest(at - 9_600, at + 24_000),
            rig.rms_off(at + 14_400, at + 24_000, ms, &[0, 1]),
            rig.rms_off(at - 9_600, at, 0.0, &[0, 1]),
        )
    }

    /// 사상이 ±2~25 ms 움직이면 무음도 딸깍도 없이 새 자리로 넘어간다: 이웃 샘플 차가 소리 자신의 것보다 크지 않고, 조용한 조각이
    /// 없고, 넘어간 뒤의 소리는 새 자리의 소리다(실제 Ogg Opus 스템 둘을 실제 디코더로).
    #[test]
    fn a_splice_through_the_real_decoder_is_seamless_and_lands_on_the_new_position() {
        for ms in [2.0, -2.0, 10.0, -10.0, 25.0, -25.0] {
            // 뜀을 알리는 때를 블록(256)·콜백(128) 경계와 어긋나게도 둔다
            for at in [72_000, 72_000 + 128 * 7] {
                let (resyncs, step, quiet, after, before) = jumped(ms, at);
                // 잰 값: 이웃 샘플 차 0.0383(소리 자신의 상한 0.0380), 가장 조용한 조각 0.12~0.17, 옛·새 자리와의 차 0.0015~0.0017
                assert_eq!(resyncs, 1, "{ms} ms");
                assert!(step <= step_limit(&[0, 1]), "{ms} ms @{at}: 이웃 샘플 차 {step} (한도 {})", step_limit(&[0, 1]));
                assert!(quiet > 0.05, "{ms} ms @{at}: 조용한 조각 RMS {quiet}");
                assert!(before < 0.02 && after < 0.02, "{ms} ms @{at}: 옛 자리와 {before}, 새 자리와 {after}");
            }
        }
    }

    /// 크게 움직여도(±32 ms ~ ±300 ms) 이어 붙인다 — 무음도 딸깍도 없고, 옛 자리의 소리는 앞서 채운 양(0.1초)이 아니라
    /// `JOIN_MARGIN_MS` 뒤의 블록에서 끝난다: 뜀을 알린 50 ms 뒤부터 이미 새 자리의 소리다(서보 후속 3 — 전에는 30 ms를 넘으면
    /// 채운 것을 버리고 다시 놓아 약 97 ms 조용했다). 작은 움직임도 같은 자리에서 넘어간다.
    #[test]
    fn a_large_move_is_spliced_early_without_silence() {
        for ms in [2.0, -10.0, 32.0, -32.0, 50.0, -50.0, 300.0, -300.0] {
            for at in [72_000, 72_000 + 128 * 7] {
                let mut rig = Rig::new(4 * 48_000);
                rig.run_to(at);
                rig.jump(ms);
                assert!(rig.run_to(at + 24_000));
                assert_eq!(rig.ctl.rt_counts(), (0, 0), "{ms} ms @{at}: 언더런·늦은 블록");
                assert_eq!(rig.ctl.resyncs.load(Ordering::Relaxed), 1, "{ms} ms @{at}");
                assert_eq!(rig.run.prod.faded_frames(), 0, "{ms} ms @{at}: 콜백이 램프로 내리지 않고 이어 붙였다");
                let (step, quiet) = (rig.max_step(at - 9_600, at + 24_000), rig.quietest(at - 9_600, at + 24_000));
                assert!(step <= step_limit(&[0, 1]), "{ms} ms @{at}: 이웃 샘플 차 {step} (한도 {})", step_limit(&[0, 1]));
                assert!(quiet > 0.05, "{ms} ms @{at}: 조용한 조각 RMS {quiet}");
                // 넘어가기 전(뜀을 알린 뒤 30 ms까지)은 옛 자리, 50 ms 뒤부터는 새 자리
                let (old, soon, after) = (rig.rms_off(at, at + 1_440, 0.0, &[0, 1]), rig.rms_off(at + 2_400, at + 4_800, ms, &[0, 1]), rig.rms_off(at + 14_400, at + 24_000, ms, &[0, 1]));
                assert!(old < 0.02 && soon < 0.02 && after < 0.02, "{ms} ms @{at}: 옛 자리와 {old}, 50 ms 뒤 새 자리와 {soon}, 그 뒤 {after}");
            }
        }
    }

    /// 바로 앞 이어 붙이기가 아직 콜백에 닿지 않았는데 또 움직이면 넘어갈 자리를 당기지 않는다(epoch를 두 번 올리면 콜백은
    /// 이어 붙이지 못한다). 그때 채운 블록의 끝에서 이어 붙이는 것은 `SPLICE_MAX_MS`까지고, 그보다 크면 전처럼 다시 놓는다 —
    /// 잠깐(앞서 채우는 양쯤) 조용하고 그 뒤는 새 자리의 소리다. 내릴 때·올릴 때는 콜백의 램프라 딸깍은 없다.
    #[test]
    fn a_second_move_before_the_join_is_reached_does_not_join_again() {
        for (second, hard) in [(10.0, false), (50.0, true)] {
            let at = 72_000;
            let mut rig = Rig::new(4 * 48_000);
            rig.run_to(at);
            rig.jump(2.0);
            rig.run_to(at + BUF);
            assert_eq!(rig.ctl.resyncs.load(Ordering::Relaxed), 1);
            rig.jump(second);
            assert!(rig.run_to(at + 24_000));
            assert_eq!(rig.ctl.resyncs.load(Ordering::Relaxed), 2, "+{second} ms");
            let (step, quiet) = (rig.max_step(at - 9_600, at + 24_000), rig.quietest(at - 9_600, at + 24_000));
            assert!(step <= step_limit(&[0, 1]), "+{second} ms: 이웃 샘플 차 {step}");
            assert_eq!(quiet < 1e-4, hard, "+{second} ms: 가장 조용한 조각 {quiet}");
            assert_eq!(rig.run.prod.faded_frames() > 0, hard, "+{second} ms");
            let after = rig.rms_off(at + 14_400, at + 24_000, 2.0 + second, &[0, 1]);
            assert!(after < 0.02, "+{second} ms: 새 자리와 {after}");
        }
    }

    /// PR #368 리뷰 L2: 콜백 경계가 바로 앞 이어 붙이기의 프레임과 **같을** 때(재생 위치 = 그 프레임) 콜백은 아직 옛 epoch다 —
    /// 넘어가는 것은 그 프레임을 첫 프레임으로 가진 다음 콜백이다. 그때 또 움직여도 넘어갈 자리를 당기지 않는다. 고치기 전
    /// (`played < joined_at`)에는 당겨서 epoch를 두 번 올렸고, 콜백은 램프 길로 가 두 번째 자리까지 약 29 ms 조용했다.
    #[test]
    fn a_second_move_exactly_on_the_join_frame_does_not_join_again() {
        let at = 72_000;
        let mut rig = Rig::new(4 * 48_000);
        rig.run_to(at);
        rig.jump(2.0);
        rig.run_to(at + BUF);
        let join = rig.run.play.as_ref().unwrap().joined_at as usize;
        assert!(join > rig.out.len(), "아직 넘어가기 전");
        // 콜백 경계를 넘어갈 프레임에 정확히 맞춘다(마지막 콜백은 짧다)
        while rig.out.len() + BUF <= join {
            rig.run_to(rig.out.len() + BUF);
        }
        let n = join - rig.out.len();
        if n > 0 {
            rig.run.tick();
            let mut buf = vec![0.0f32; n * 2];
            rig.rt.render(rig.out.len() as u64, &mut buf);
            rig.out.extend(buf.as_chunks::<2>().0.iter().map(|f| f[0]));
            rig.counters.out_played_frames.store(rig.out.len() as u64, Ordering::Relaxed);
        }
        assert_eq!(rig.out.len(), join);
        let next = rig.run.play.as_ref().unwrap().next_frame;
        assert_eq!(rig.run.join_point(next), next, "재생 위치가 넘어갈 프레임과 같다: 당기지 않는다");
        // 이번 tick이 블록을 만들게 한다(다시 맞추기는 블록을 만들 때 본다): 앞서 채울 양을 한 블록 넘게 늘린다
        rig.run.lead_ms += 6;
        rig.jump(10.0);
        rig.run.tick();
        assert_eq!(rig.ctl.resyncs.load(Ordering::Relaxed), 2, "넘어갈 프레임에 선 채로 두 번째 다시 맞춤");
        assert!(rig.run_to(at + 24_000));
        assert_eq!(rig.ctl.resyncs.load(Ordering::Relaxed), 2);
        let (step, quiet) = (rig.max_step(at - 9_600, at + 24_000), rig.quietest(at - 9_600, at + 24_000));
        assert!(step <= step_limit(&[0, 1]), "이웃 샘플 차 {step}");
        assert!(quiet > 0.05, "가장 조용한 조각 {quiet}");
        assert_eq!((rig.run.prod.faded_frames(), rig.run.prod.counts()), (0, (0, 0)), "램프 길로 가지 않았다");
        let after = rig.rms_off(at + 14_400, at + 24_000, 12.0, &[0, 1]);
        assert!(after < 0.02, "새 자리와 {after}");
    }

    /// 스템을 끄는 램프(240프레임) 도중에 이어 붙여도 딸깍이 없고, 끝난 뒤에는 켜진 스템만 새 자리에서 난다.
    #[test]
    fn a_splice_during_a_stem_toggle_ramp_is_seamless() {
        for ms in [2.0, -10.0] {
            let at = 72_000;
            let mut rig = Rig::new(4 * 48_000);
            rig.run_to(at);
            let bass = rig.run.decs[1].slot;
            rig.ctl.stem_on[bass].store(false, Ordering::Relaxed);
            rig.jump(ms);
            rig.run_to(at + 24_000);
            assert_eq!(rig.ctl.resyncs.load(Ordering::Relaxed), 1);
            let step = rig.max_step(at - 9_600, at + 24_000);
            assert!(step <= step_limit(&[0, 1]), "{ms} ms: 이웃 샘플 차 {step}");
            assert!(rig.quietest(at - 9_600, at + 24_000) > 0.05, "{ms} ms: 조용한 조각");
            let after = rig.rms_off(at + 14_400, at + 24_000, ms, &[0]);
            assert!(after < 0.02, "{ms} ms: 켜진 스템의 새 자리와 {after}");
        }
    }

    /// 곡 끝 근처에서 움직여도(이어 붙일 새 자리가 곡 끝을 넘는 때 포함) 딸깍 없이 끝난다 — 재생 계획이 끝나고 `ended`가 선다.
    #[test]
    fn a_splice_near_the_track_end_ends_cleanly() {
        let frames = 96_000usize;
        let end = START_FRAME as usize + frames;
        for ms in [2.0, 10.0, 25.0, -10.0] {
            // 뜀을 알리는 때: 곡 끝 160 ms 전부터 10 ms 간격
            for back in (0..16).map(|k| 480 * (k + 1)) {
                let mut rig = Rig::new(frames);
                rig.run_to(end - back);
                rig.jump(ms);
                let live = rig.run_to(end + 14_400);
                assert!(!live, "{ms} ms, 끝 {back}프레임 전: 계획이 끝나지 않았다");
                assert_eq!(rig.ctl.ended_seq.load(Ordering::Acquire), rig.ctl.cmd().seq, "{ms} ms, 끝 {back}프레임 전");
                let step = rig.max_step(end - 24_000, end + 14_400);
                assert!(step <= step_limit(&[0, 1]), "{ms} ms, 끝 {back}프레임 전: 이웃 샘플 차 {step}");
            }
        }
    }
}
