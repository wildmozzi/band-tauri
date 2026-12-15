//! `band-backing` 스레드(비RT, 보통 우선순위): 디코드 → 켠 스템 × 내 음량 → 합 → 리샘플(48 kHz → 장치 레이트) → 블록을
//! 음원 링에 앞서 채운다(설계 2.3절). 엔진 하나에 하나, 곡이 없으면 잔다.
//!
//! E2a의 계획은 **고정 위치**다: 재생 명령을 받으면 "지금 + 앞서 채우는 양"의 장치 프레임에 `pos`를 놓고 명목 비율
//! (48000 / 장치 레이트)로 이어 간다. 공통 시간축(`startUs`·기준 피어)·속도 서보는 E2b가 여기에 붙인다 — 붙는 자리는
//! `start`(시작 프레임·시작 위치를 정하는 곳)와 `produce`(블록마다 비율을 정하는 곳)다.
//!
//! 장치 프레임 ↔ 트랙 위치는 재생을 시작할 때 정한 한 직선(`anchor`)이다. 스레드가 늦어도 블록은 그 직선 위에 이어서 만들고
//! (지나간 부분은 콜백이 버린다 — `lateFrames`), 크게 뒤처졌을 때만 같은 직선 위의 "지금 + 앞서 채우는 양"으로 건너뛴다
//! (다시 맞추기, `resyncs`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use band_dsp::backing::decoder::StemDecoder;
use band_dsp::backing::varispeed::{TrackPos, Varispeed, BLOCK_FRAMES};
use band_dsp::stats::AudioCounters;

use super::ctl::Ctl;
use super::rt::{BackingProd, RAMP_SECONDS};
use super::store::BackingTrack;

/// 스레드가 깨는 간격(재생 중).
const TICK: Duration = Duration::from_millis(10);
/// 곡이 없거나 멈춰 있을 때 깨는 간격(명령이 오면 바로 깨운다).
const IDLE_TICK: Duration = Duration::from_millis(200);
/// 앞서 채우는 양(ms): 기본, 언더런마다 더하는 양, 상한(설계 2.3절 — 80~120 ms, +20 ms씩 250 ms까지).
const LEAD_BASE_MS: u32 = 100;
const LEAD_STEP_MS: u32 = 20;
const LEAD_MAX_MS: u32 = 250;
/// 언더런 없이 이만큼 지나면 여유를 한 단계 되돌린다.
const LEAD_RELAX: Duration = Duration::from_secs(10);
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
    /// 직선의 기준점: 장치 프레임 `anchor_frame`의 트랙 위치가 `anchor_x`.
    anchor_frame: u64,
    anchor_x: TrackPos,
    /// 다음 블록의 시작 프레임(여기까지 링에 넣었다).
    next_frame: u64,
    /// 곡 끝 블록까지 넣었으면 그 끝 프레임.
    end_frame: Option<u64>,
}

struct Run {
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
    lead_ms: u32,
    seen_underruns: u64,
    quiet_since: Instant,
    mix: Vec<f32>,
    stem_buf: Vec<f32>,
    out: Vec<f32>,
}

/// 실행 중인 스레드의 손잡이(엔진이 든다).
pub(crate) struct Feeder {
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl Feeder {
    /// 스레드를 만든다. 장치 레이트가 지원 범위 밖이면 만들지 않고 `Err`(엔진은 그대로 돈다 — 음원만 못 튼다).
    pub(crate) fn spawn(ctl: Arc<Ctl>, prod: BackingProd, counters: Arc<AudioCounters>, out_rate: u32) -> Result<Feeder, String> {
        let vs = Varispeed::new(out_rate).map_err(|_| format!("backing-unsupported-device: 장치 레이트 {out_rate}Hz"))?;
        prod.shared().ramp_frames.store(((out_rate as f32 * RAMP_SECONDS) as u32).max(1), Ordering::Relaxed);
        let stop = Arc::new(AtomicBool::new(false));
        let rt_shared = prod.shared().clone();
        let mut run = Run {
            ctl: ctl.clone(),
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
            lead_ms: LEAD_BASE_MS,
            seen_underruns: 0,
            quiet_since: Instant::now(),
            mix: vec![0.0; MIX_CHUNK * 2],
            stem_buf: vec![0.0; MIX_CHUNK * 2],
            out: vec![0.0; BLOCK_FRAMES * 2],
        };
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
        ctl.attach(rt_shared, handle.thread().clone());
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
    fn played(&self) -> u64 {
        self.counters.out_played_frames.load(Ordering::Relaxed)
    }

    fn ms_to_frames(&self, ms: u64) -> u64 {
        ms * self.out_rate as u64 / 1000
    }

    /// 한 번 깬다. 돌려주는 값 = 재생 중인가(짧은 간격으로 다시 깬다).
    fn tick(&mut self) -> bool {
        self.sync_cmd();
        self.adapt_lead();
        if self.play.is_none() {
            return false;
        }
        self.fill();
        self.publish();
        self.play.is_some()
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
        if cmd.playing && !ended && self.track.is_some() {
            self.start(cmd.pos);
        }
        self.ctl.pos_frames.store(cmd.pos, Ordering::Relaxed);
        self.ctl.applied_seq.store(cmd.seq, Ordering::Release);
    }

    /// 지금 흐름을 끝낸다(새 epoch — 콜백이 남은 블록을 램프로 내리고 버린다).
    fn halt(&mut self) {
        if self.play.take().is_some() {
            self.prod.next_epoch();
        }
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

    /// "지금부터 `pos`에서" 재생을 시작한다. E2b: 시작 프레임과 시작 위치를 계획(`Transport::place`)에서 받는 자리.
    fn start(&mut self, pos: u64) {
        let Some(dur) = self.track.as_ref().map(|t| t.frames) else { return };
        if pos >= dur {
            self.ctl.ended_seq.store(self.seq, Ordering::Release);
            return;
        }
        let start_frame = self.played() + self.ms_to_frames(self.lead_ms as u64);
        self.begin_stream(start_frame, TrackPos::from_frames(pos as i64), start_frame, TrackPos::from_frames(pos as i64));
    }

    /// 새 epoch로 흐름을 연다: 장치 프레임 `frame`에 트랙 위치 `x`. 직선의 기준점은 `(anchor_frame, anchor_x)`.
    fn begin_stream(&mut self, frame: u64, x: TrackPos, anchor_frame: u64, anchor_x: TrackPos) {
        let epoch = self.prod.next_epoch();
        self.vs.reset(x);
        // 시작·이동·다시 맞추기에서는 이득을 램프 없이 목표에 둔다(콜백이 3 ms 램프로 올린다)
        for i in 0..self.decs.len() {
            let g = self.target_gain(self.decs[i].slot);
            self.decs[i].gain = g;
            self.decs[i].parked = true;
        }
        self.prod.set_live_until(u64::MAX);
        self.play = Some(Play { epoch, anchor_frame, anchor_x, next_frame: frame, end_frame: None });
    }

    /// 언더런이 나면 앞서 채우는 양을 20 ms씩 250 ms까지 올리고, 10초 무사고면 한 단계씩 되돌린다.
    fn adapt_lead(&mut self) {
        let u = self.prod.counts().0;
        let now = Instant::now();
        if u != self.seen_underruns {
            self.seen_underruns = u;
            self.lead_ms = (self.lead_ms + LEAD_STEP_MS).min(LEAD_MAX_MS);
            self.quiet_since = now;
        } else if self.lead_ms > LEAD_BASE_MS && now.duration_since(self.quiet_since) >= LEAD_RELAX {
            self.lead_ms -= LEAD_STEP_MS;
            self.quiet_since = now;
        }
        self.ctl.lead_ms.store(self.lead_ms, Ordering::Relaxed);
    }

    /// 재생 위치보다 `lead_ms` 앞까지 블록을 만든다.
    fn fill(&mut self) {
        let played = self.played();
        let Some(p) = &self.play else { return };
        if let Some(end) = p.end_frame {
            if played >= end {
                // 곡 끝까지 나갔다: 스스로 멈춘다
                self.ctl.ended_seq.store(self.seq, Ordering::Release);
                self.halt();
            }
            return;
        }
        // 크게 뒤처졌으면(스레드가 오래 못 돌았다) 같은 직선 위의 "지금 + 앞서 채우는 양"으로 건너뛴다
        if p.next_frame + self.ms_to_frames(RESYNC_BEHIND_MS) < played {
            let (af, ax) = (p.anchor_frame, p.anchor_x);
            let frame = played + self.ms_to_frames(self.lead_ms as u64);
            let x = TrackPos::from_raw(ax.raw() + self.vs.step_raw() * (frame - af) as i64);
            self.begin_stream(frame, x, af, ax);
            self.ctl.resyncs.fetch_add(1, Ordering::Relaxed);
        }
        let until = played + self.ms_to_frames(self.lead_ms as u64) + BLOCK_FRAMES as u64;
        while self.play.as_ref().is_some_and(|p| p.end_frame.is_none() && p.next_frame < until) && self.prod.has_room(BLOCK_FRAMES) {
            self.produce();
        }
    }

    /// 블록 하나(장치 256프레임)를 만들어 링에 넣는다. E2b: 블록마다 서보가 비율을 정하는 자리(`vs.set_ratio`).
    fn produce(&mut self) {
        let Some(dur) = self.track.as_ref().map(|t| t.frames) else { return };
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

    /// 지금 들리는 트랙 위치를 알린다(통계의 `playPosFrames`).
    fn publish(&mut self) {
        let Some(p) = &self.play else { return };
        let Some(dur) = self.track.as_ref().map(|t| t.frames) else { return };
        let k = self.played().saturating_sub(p.anchor_frame) as i64;
        let x = TrackPos::from_raw(p.anchor_x.raw() + self.vs.step_raw() * k).floor().clamp(0, dur as i64);
        self.ctl.pos_frames.store(x as u64, Ordering::Relaxed);
    }
}
