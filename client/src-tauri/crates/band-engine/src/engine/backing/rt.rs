//! 음원 링과 출력 콜백(RT) 쪽 소비(설계 2.3절 링 규약·2.6절). 콜백 쪽(`BackingRt::render`)은 할당·락·시스템콜·로그 없음.
//!
//! 링 둘(SPSC): 블록 머리 `{ epoch, start, frames }`와 샘플(장치 레이트 스테레오 인터리브).
//! - 쓰는 쪽(`band-backing` 스레드, `BackingProd::push_block`)은 **샘플을 먼저, 머리를 나중에** 넣는다. 콜백은 머리를 보고 그
//!   머리가 말하는 만큼만 샘플을 읽으므로 본 머리의 샘플은 반드시 이미 있다.
//! - `start`는 블록 첫 샘플을 낼 장치 프레임(`out_played_frames` 기준)이다. 콜백은 그 프레임에 맞춰 낸다: 아직 멀면 두고,
//!   이미 지났으면 지난 만큼 버린다(`late_frames`).
//! - 현재 epoch(원자값)보다 옛 블록은 콜백 **한 번에 전부** 버린다(루프 상한 = 머리 링 칸 수).
//! - 시작·다시 맞추기·언더런 뒤에는 3 ms 선형 램프로 올린다. epoch가 바뀌면(정지·이동·곡 교체) 옛 epoch의 **이어지는 샘플**로
//!   램프를 0까지 내린 뒤 나머지를 버린다 — 내림은 콜백 경계·블록 경계를 넘어 이어진다(콜백이 램프보다 짧거나 지금 블록의
//!   남은 부분이 램프보다 짧아도 끝까지 내린다, #300 리뷰 M1). 옛 샘플이 이어지지 않으면(언더런 중) 거기서 끊는다.
//! - **이어 붙이는 epoch**(`BackingProd::join_epoch`, 다시 맞추기 — P2-38 서보 후속 3): 스레드가 새 epoch와 함께 넘어갈 장치
//!   프레임(`join_at`)을 알린다. 콜백은 그 프레임 앞까지 옛 epoch의 블록을 그대로 내고, 그 프레임부터 새 epoch의 블록을 **램프
//!   없이** 잇는다(새 epoch의 첫 블록은 옛 소리에서 시작해 새 소리로 넘어가도록 스레드가 만들었다). 옛 epoch의 나머지 블록은
//!   그때 버린다. 넘어갈 프레임이 이미 지났거나, 내던 소리가 이어지지 않거나, 그 사이 epoch가 또 바뀌었으면 위의 램프 길로 간다.
//!
//! 링은 엔진 시작 때 가장 큰 경우(상한 레이트 `MAX_DEVICE_RATE` 192 kHz · 0.5초)로 할당하고 한 바퀴 0으로 채워 페이지를 들인다.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};

use band_dsp::config::MAX_DEVICE_RATE;

/// 샘플 링 용량(프레임): 앞서 채우기 최대 250 ms + 블록 여유를 상한 레이트(192 kHz)에서도 담는다(0.5초, #309 M1).
const RING_FRAMES: usize = MAX_DEVICE_RATE as usize / 2;
/// 블록 길이(장치 프레임). `band_dsp::backing::varispeed::BLOCK_FRAMES`와 같다(스레드가 그 단위로 만든다).
const BLOCK_FRAMES: usize = 256;
/// 머리 링 칸 수.
const HEAD_CAPACITY: usize = RING_FRAMES / BLOCK_FRAMES + 16;
/// 램프 길이(초).
pub(crate) const RAMP_SECONDS: f32 = 0.003;

/// 블록 머리.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct BlockHead {
    pub(crate) epoch: u32,
    /// 이 블록(남은 부분)의 프레임 수.
    pub(crate) frames: u32,
    /// 이 블록(남은 부분)의 첫 샘플을 낼 장치 프레임.
    pub(crate) start: u64,
}

// `Consumer::skip`은 원소에 Drop 글루가 없어야 안전하다(RUSTSEC-2026-0293, `engine/mod.rs`의 탭 링 단언과 같은 이유).
const _: () = assert!(!core::mem::needs_drop::<BlockHead>() && !core::mem::needs_drop::<f32>());

/// 스레드 ↔ 콜백 공유 원자값.
#[derive(Debug)]
pub(crate) struct BackingRtShared {
    /// 현재 epoch. 스레드가 시작·이동·정지·다시 맞추기 때 올린다. 콜백은 이보다 옛 블록을 버린다.
    pub(crate) epoch: AtomicU32,
    /// 현재 epoch에서 이 장치 프레임 앞까지는 소리가 이어져야 한다(곡 끝이면 끝 프레임, 재생 중이면 `u64::MAX`).
    /// 재생이 시작된 뒤 그 앞에서 링이 비면 언더런이다.
    pub(crate) live_until: AtomicU64,
    /// 링이 비어 무음으로 낸 장치 프레임 수.
    pub(crate) underrun_frames: AtomicU64,
    /// 늦게 도착해 버린 장치 프레임 수.
    pub(crate) late_frames: AtomicU64,
    /// 램프 길이(장치 프레임). 스레드가 장치 레이트를 알고 한 번 쓴다.
    pub(crate) ramp_frames: AtomicU32,
    /// epoch가 바뀌어 램프로 내리며 낸 장치 프레임 수(시험·진단 — 내림 경로가 돌았는지 본다).
    pub(crate) faded_frames: AtomicU64,
    /// 현재 epoch가 이어 붙이는 epoch면 넘어갈 장치 프레임, 아니면 `u64::MAX`. 스레드가 epoch를 올리기 **전에** 쓴다 — 콜백이 새
    /// epoch를 봤으면 이 값은 그 epoch(또는 더 뒤 epoch)의 것이다.
    pub(crate) join_at: AtomicU64,
}

impl Default for BackingRtShared {
    fn default() -> Self {
        Self {
            epoch: AtomicU32::new(0),
            live_until: AtomicU64::new(0),
            underrun_frames: AtomicU64::new(0),
            late_frames: AtomicU64::new(0),
            ramp_frames: AtomicU32::new(144),
            faded_frames: AtomicU64::new(0),
            join_at: AtomicU64::new(u64::MAX),
        }
    }
}

/// 출력 콜백 쪽 끝.
pub struct BackingRt {
    head: HeapCons<BlockHead>,
    samples: HeapCons<f32>,
    sh: Arc<BackingRtShared>,
    /// 내는 중인 블록(남은 부분).
    cur: Option<BlockHead>,
    /// 지금 따르는 epoch.
    epoch: u32,
    /// 이 epoch에서 소리를 내기 시작했다(그 뒤로 링이 비면 언더런으로 센다).
    started: bool,
    /// 램프 이득(0..1).
    ramp: f32,
    /// 마지막으로 낸 샘플 다음의 장치 프레임(소리가 다음 콜백으로 이어지는지 본다).
    next: u64,
    /// epoch가 바뀌어 옛 epoch(`self.epoch`)의 샘플로 램프를 내리는 중이다(콜백을 넘어 이어진다).
    fading: bool,
    /// 이어 붙이는 epoch로 넘어갔는데 옛 블록이 넘어갈 프레임 전에 떨어졌다: 새 블록(`cur`)이 나올 때까지의 빈 자리를 언더런으로
    /// 센다(이어 붙이기는 소리가 이어져야 하는 자리다 — `play_join`). 새 블록이 나오거나 epoch가 또 바뀌면 내린다.
    waiting: bool,
}

/// `band-backing` 스레드 쪽 끝.
pub struct BackingProd {
    head: HeapProd<BlockHead>,
    samples: HeapProd<f32>,
    sh: Arc<BackingRtShared>,
}

/// 음원 링을 만든다(엔진 시작 때, 제어 평면). 한 바퀴 0으로 채웠다 비워 페이지를 들인다.
pub fn backing_ring() -> (BackingRt, BackingProd) {
    let (mut hp, mut hc) = HeapRb::<BlockHead>::new(HEAD_CAPACITY).split();
    let (mut sp, mut sc) = HeapRb::<f32>::new(RING_FRAMES * 2).split();
    sp.push_iter(std::iter::repeat_n(0.0f32, RING_FRAMES * 2));
    sc.clear();
    hp.push_iter(std::iter::repeat_n(BlockHead { epoch: 0, frames: 0, start: 0 }, HEAD_CAPACITY));
    hc.clear();
    let sh = Arc::new(BackingRtShared::default());
    (BackingRt { head: hc, samples: sc, sh: sh.clone(), cur: None, epoch: 0, started: false, ramp: 0.0, next: 0, fading: false, waiting: false }, BackingProd { head: hp, samples: sp, sh })
}

impl BackingProd {
    pub(crate) fn shared(&self) -> &Arc<BackingRtShared> {
        &self.sh
    }

    /// `frames`프레임 블록 하나를 넣을 자리가 있는가.
    pub(crate) fn has_room(&self, frames: usize) -> bool {
        self.samples.vacant_len() >= frames * 2 && self.head.vacant_len() >= 1
    }

    /// 블록 하나(`data` = 스테레오 인터리브)를 넣는다 — 샘플 먼저, 머리 나중. 자리가 없으면 넣지 않고 false.
    pub fn push_block(&mut self, epoch: u32, start: u64, data: &[f32]) -> bool {
        let frames = data.len() / 2;
        if frames == 0 || !self.has_room(frames) {
            return false;
        }
        self.samples.push_slice(&data[..frames * 2]);
        self.head.try_push(BlockHead { epoch, frames: frames as u32, start }).is_ok()
    }

    /// 현재 epoch에서 장치 프레임 `frame` 앞까지는 소리가 이어진다고 알린다(재생 중이면 `u64::MAX`, 곡 끝 블록을 넣기 전에는
    /// 그 끝 프레임). 그 앞에서 링이 비면 콜백이 언더런으로 센다.
    pub fn set_live_until(&self, frame: u64) {
        self.sh.live_until.store(frame, Ordering::Release);
    }

    /// (언더런 프레임, 늦은 프레임) 누적.
    pub fn counts(&self) -> (u64, u64) {
        (self.sh.underrun_frames.load(Ordering::Relaxed), self.sh.late_frames.load(Ordering::Relaxed))
    }

    /// epoch가 바뀌어 램프로 내리며 낸 장치 프레임 수(누적).
    pub fn faded_frames(&self) -> u64 {
        self.sh.faded_frames.load(Ordering::Relaxed)
    }

    /// 새 epoch를 연다(이전 블록은 콜백이 버린다). 돌려주는 값 = 새 epoch.
    pub fn next_epoch(&mut self) -> u32 {
        // 새 epoch의 첫 블록이 들어가기 전까지는 기대하는 소리가 없다
        self.sh.live_until.store(0, Ordering::Release);
        self.sh.join_at.store(u64::MAX, Ordering::Release);
        self.sh.epoch.fetch_add(1, Ordering::AcqRel).wrapping_add(1)
    }

    /// 지금 epoch(이 끝만 올린다).
    pub(crate) fn epoch(&self) -> u32 {
        self.sh.epoch.load(Ordering::Relaxed)
    }

    /// 새 epoch를 **이어 붙여** 연다(다시 맞추기): 콜백은 장치 프레임 `frame` 앞까지 옛 epoch의 블록을 내고 그 프레임부터 새
    /// epoch의 블록으로 램프 없이 넘어간다. 부르는 쪽은 `frame`에서 시작하는 새 epoch(`epoch() + 1`)의 블록(옛 소리 → 새 소리)을
    /// **먼저 넣고** 이것을 부른다 — 블록 먼저, epoch 나중(링의 "샘플 먼저, 머리 나중"과 같은 생각, PR #368 리뷰 L1). 거꾸로면 그
    /// 사이에 `frame`이 든 콜백이 옛 소리를 램프 없이 끊고 새 블록이 없어 조용했다. 머리 링은 FIFO라 콜백은 옛 블록을 다 낸
    /// 뒤에야 새 머리를 보고(채워 둔 옛 블록은 `frame`보다 뒤까지 있다), 이것이 늦어 `frame`이 지나면 옛 블록을 그대로 내다가
    /// 램프 길로 넘어간다(딸깍 없음). 소리는 끊기지 않으므로 `live_until`은 그대로다. 돌려주는 값 = 새 epoch.
    pub(crate) fn join_epoch(&mut self, frame: u64) -> u32 {
        self.sh.join_at.store(frame, Ordering::Release);
        self.sh.epoch.fetch_add(1, Ordering::AcqRel).wrapping_add(1)
    }
}

impl BackingRt {
    /// RT: 장치 프레임 `first`부터 `out.len() / 2`프레임의 음원을 `out`(스테레오 인터리브)에 쓴다. 소리가 없는 자리는 0.
    /// 돌려주는 값 = `out`에 쓴 것이 있는가(false면 `out`을 건드리지 않았을 수 있다 — 부르는 쪽은 더하지 않는다).
    #[inline]
    pub(crate) fn render(&mut self, first: u64, out: &mut [f32]) -> bool {
        // 곡이 없으면(내는 블록 없음·링 빔·재생 전) 비용은 이 검사뿐이다.
        if self.cur.is_none() && !self.started && self.head.is_empty() {
            return false;
        }
        let epoch = self.sh.epoch.load(Ordering::Acquire);
        self.render_at(epoch, first, out)
    }

    /// RT: `render`의 본문. `epoch` = 이 콜백이 처음 읽은 현재 epoch(시험이 "읽은 뒤 바뀐" 경우를 만들 수 있게 나눴다).
    /// 단계(#309 M3): ① epoch가 바뀌었으면 옛 epoch 소리를 램프로 내린다(`fade_old_epoch`, 콜백을 넘어 이어질 수 있다) →
    /// ② 지금 epoch의 블록을 제 프레임에 낸다(`play_epoch`, ①이 내림 도중 꺼낸 머리를 먼저 본다) →
    /// ③ 링이 빈 자리를 언더런으로 센다(`count_underrun`).
    #[inline]
    fn render_at(&mut self, epoch: u32, first: u64, out: &mut [f32]) -> bool {
        out.fill(0.0);
        let ramp_frames = self.sh.ramp_frames.load(Ordering::Relaxed).max(1) as usize;
        let mut p = Pass { first, n: out.len() / 2, ramp_frames, step: 1.0 / ramp_frames as f32, pos: 0, wrote: false };
        let carry = if epoch != self.epoch {
            if let Some(at) = self.join_frame(epoch, first) {
                self.play_join(epoch, at, out, &mut p);
                return p.wrote;
            }
            match self.fade_old_epoch(epoch, out, &mut p) {
                // 콜백이 먼저 끝났다: 다음 콜백에서 이어 내린다(옛 epoch를 그대로 따른다)
                Faded::Ongoing => return p.wrote,
                Faded::Done { carry } => carry,
            }
        } else {
            None
        };
        self.play_epoch(epoch, carry, out, &mut p);
        self.count_underrun(&p);
        p.wrote
    }

    /// RT: 새 epoch(`epoch`)가 이어 붙이는 epoch고 이 콜백에서 그렇게 넘어갈 수 있으면 넘어갈 장치 프레임. 조건: 바로 다음
    /// epoch다(그 사이 또 바뀌었으면 옛 블록과 새 블록이 이어지지 않는다), 내던 소리가 이 콜백으로 이어진다, 넘어갈 프레임이
    /// 지나지 않았다(이 콜백의 첫 프레임이어도 된다), 램프로 내리던 중이 아니다. 아니면 `None` — 램프 길(`fade_old_epoch`)로 간다.
    #[inline]
    fn join_frame(&self, epoch: u32, first: u64) -> Option<u64> {
        if self.fading || !self.started || self.next != first || epoch != self.epoch.wrapping_add(1) {
            return None;
        }
        let at = self.sh.join_at.load(Ordering::Acquire);
        (at != u64::MAX && at >= first).then_some(at)
    }

    /// RT: 이어 붙이는 epoch — 장치 프레임 `at` 앞까지 옛 epoch의 블록을 내고, `at`부터 새 epoch(`epoch`)의 블록을 램프 없이 잇는다.
    /// `at`이 이 콜백 뒤면 옛 epoch를 그대로 따른다(다음 콜백이 다시 본다). 옛 블록이 `at` 전에 떨어졌으면 거기서 `at`까지가
    /// 언더런이고(새 머리를 이미 꺼냈어도 센다 — `waiting`, PR #368 리뷰 L3) 새 블록은 램프로 올라온다.
    #[inline]
    fn play_join(&mut self, epoch: u32, at: u64, out: &mut [f32], p: &mut Pass) {
        let (n, old) = (p.n, self.epoch);
        let split = (at - p.first).min(n as u64) as usize;
        p.n = split;
        if split > 0 {
            self.play_epoch(old, None, out, p);
        }
        if self.epoch != old {
            // 옛 블록이 떨어져 `play_epoch`가 새 epoch의 머리를 꺼냈다: 이미 넘어가 있다(그 블록은 `cur`에서 `at`을 기다린다).
            // 이어 붙이는 epoch라 소리는 이어져야 했다 — 새 블록이 나올 때까지의 빈 자리를 언더런으로 센다
            self.waiting = self.cur.is_some();
        }
        self.count_underrun(p);
        if self.epoch == old && split < n {
            // `at`에 닿았다: 내던 옛 블록의 나머지를 버리고 넘어간다. 그 뒤의 옛 블록은 `next_block`이 버린다
            if let Some(b) = self.cur {
                self.cur = None;
                self.samples.skip(b.frames as usize * 2);
            }
            self.epoch = epoch;
        }
        p.n = n;
        if split < n {
            p.pos = split;
            self.play_epoch(epoch, None, out, p);
            self.count_underrun(p);
        }
    }

    /// RT 단계 ①: 계획이 바뀌었다(정지·이동·곡 교체) — 옛 epoch의 이어지는 샘플로 램프를 0까지 내린 뒤 나머지를 버린다.
    /// 내림은 콜백·블록 경계를 넘어 이어진다(`fading`). 내던 소리가 이 콜백으로 이어지지 않으면 내릴 것이 없다.
    /// 돌려주는 값 = 아직 내리는 중(`Ongoing` — 이 콜백은 여기서 끝난다)인지, 다 내려 새 epoch(`epoch`)로 넘어갔는지(`Done`).
    #[inline]
    fn fade_old_epoch(&mut self, epoch: u32, out: &mut [f32], p: &mut Pass) -> Faded {
        // 내림 도중 꺼낸, 옛 epoch가 아닌 머리(`play_epoch`가 먼저 본다).
        let mut carry: Option<BlockHead> = None;
        if !self.fading {
            self.fading = true;
            if !(self.started && self.next == p.first) {
                self.ramp = 0.0;
            }
        }
        let mut faded = 0u64;
        while self.ramp > 0.0 && p.pos < p.n {
            let mut b = match self.cur {
                Some(b) => {
                    self.cur = None;
                    b
                }
                None => match self.head.try_pop() {
                    Some(h) if h.epoch == self.epoch => h,
                    Some(h) => {
                        // 옛 블록이 떨어졌다
                        carry = Some(h);
                        self.ramp = 0.0;
                        break;
                    }
                    None => {
                        self.ramp = 0.0;
                        break;
                    }
                },
            };
            if b.start != p.first + p.pos as u64 {
                // 이어지지 않는다(늦음·빈 자리): 여기서 끊는다
                self.samples.skip(b.frames as usize * 2);
                self.ramp = 0.0;
                break;
            }
            // 램프가 0에 닿기까지 남은 프레임(올림)
            let left = ((self.ramp * p.ramp_frames as f32) as usize).max(1);
            let want = (b.frames as usize).min(p.n - p.pos).min(left);
            // `pos + want <= n`, `n * 2 <= out.len()`라 늘 있다. 없으면(계산 실수) 머리를 되돌리고 이 콜백을 끝낸다 — RT에서 panic하지 않는다(#309 M2).
            let Some(dst) = out.get_mut(p.pos * 2..(p.pos + want) * 2) else {
                self.cur = Some(b);
                break;
            };
            let take = self.samples.pop_slice(dst) / 2;
            if let Some(got) = dst.get_mut(..take * 2) {
                self.ramp_down(got, p.step);
            }
            b.start += take as u64;
            b.frames -= take as u32;
            p.pos += take;
            faded += take as u64;
            p.wrote |= take > 0;
            if take < want {
                // 규약 위반(머리가 말한 샘플이 없다): 끊는다
                self.ramp = 0.0;
            }
            if b.frames > 0 {
                self.cur = Some(b);
            }
        }
        if faded > 0 {
            self.sh.faded_frames.fetch_add(faded, Ordering::Relaxed);
        }
        self.next = p.first + p.pos as u64;
        if self.ramp > 0.0 {
            return Faded::Ongoing;
        }
        // 다 내렸다(또는 내릴 것이 없다): 내던 블록의 나머지를 버리고 새 epoch로 넘어간다
        if let Some(b) = self.cur {
            self.cur = None;
            self.samples.skip(b.frames as usize * 2);
        }
        self.fading = false;
        self.waiting = false;
        self.epoch = epoch;
        self.started = false;
        Faded::Done { carry }
    }

    /// RT 단계 ②: 지금 epoch의 블록을 제 장치 프레임에 낸다 — 아직 멀면 두고, 이미 지났으면 지난 만큼 버리고(`late_frames`) 남은 부분을 낸다.
    /// `carry`(①이 내림 도중 꺼낸 머리)는 첫 `next_block`이 반드시 가져간다 — ①은 `pos < n`이고 내는 블록(`cur`)이 없을 때만 그것을
    /// 꺼내고, 그 뒤 `pos`는 그대로라 이 루프가 적어도 한 번 돌고 `budget`도 0이 아니다(#334 리뷰: 남은 머리를 따로 정리할 일이 없다).
    #[inline]
    fn play_epoch(&mut self, mut epoch: u32, mut carry: Option<BlockHead>, out: &mut [f32], p: &mut Pass) {
        // 옛 epoch 블록은 이번 콜백에서 전부 버린다(상한 = 머리 링 칸 수 + 이번에 낼 블록 수)
        let mut budget = HEAD_CAPACITY + p.n;
        while p.pos < p.n {
            let mut b = match self.cur {
                Some(b) => {
                    self.cur = None;
                    b
                }
                None => match self.next_block(&mut epoch, &mut budget, &mut carry) {
                    Some(h) => h,
                    None => break,
                },
            };
            let at = p.first + p.pos as u64;
            if b.start > at {
                // 아직 멀다: 이번 콜백 범위 밖이면 둔다
                let gap = b.start - at;
                if gap >= (p.n - p.pos) as u64 {
                    self.cur = Some(b);
                    break;
                }
                // 소리가 이어져야 했는데 비었다(이어 붙이기 전에 옛 블록이 떨어졌다 — `play_join`): 블록까지가 언더런이다
                if self.waiting {
                    self.underrun(at, b.start);
                }
                p.pos += gap as usize;
            } else if b.start < at {
                // 이미 지났다: 지난 만큼 버리고 남은 부분을 제자리에 낸다
                let d = (at - b.start).min(b.frames as u64) as u32;
                self.samples.skip(d as usize * 2);
                self.sh.late_frames.fetch_add(d as u64, Ordering::Relaxed);
                b.start += d as u64;
                b.frames -= d;
                self.ramp = 0.0;
                if b.frames == 0 {
                    continue;
                }
            }
            let want = (b.frames as usize).min(p.n - p.pos);
            // 내림 단계와 같다: 늘 있고, 없으면 머리를 되돌리고 끝낸다(#309 M2).
            let Some(dst) = out.get_mut(p.pos * 2..(p.pos + want) * 2) else {
                self.cur = Some(b);
                break;
            };
            // 머리가 말한 샘플은 이미 있다(샘플 먼저 규약). 모자라면(규약 위반) 받은 만큼만 낸다.
            let take = self.samples.pop_slice(dst) / 2;
            if self.ramp < 1.0 {
                if let Some(got) = dst.get_mut(..take * 2) {
                    self.ramp_up(got, p.step);
                }
            }
            if take < want {
                break;
            }
            b.start += take as u64;
            b.frames -= take as u32;
            p.pos += take;
            p.wrote = true;
            self.started = true;
            self.waiting = false;
            self.next = b.start;
            if b.frames > 0 {
                self.cur = Some(b);
            }
        }
    }

    /// RT: 다음 블록 머리 — 내림 도중 꺼낸 머리(`carry`)가 먼저, 없으면 링에서. 옛 epoch 블록은 샘플째 버리고 다음을 본다
    /// (`budget`번까지). `None` = 링이 비었거나 상한에 닿았다.
    #[inline]
    fn next_block(&mut self, epoch: &mut u32, budget: &mut usize, carry: &mut Option<BlockHead>) -> Option<BlockHead> {
        loop {
            if *budget == 0 {
                return None;
            }
            *budget -= 1;
            let h = match *carry {
                Some(h) => {
                    *carry = None;
                    h
                }
                None => self.head.try_pop()?,
            };
            if h.epoch == *epoch {
                return Some(h);
            }
            // 읽어 둔 epoch와 다르다. 콜백이 epoch를 읽은 뒤 스레드가 새 epoch를 열고 넣은 블록일 수 있다 —
            // 원자값을 다시 읽어 그 값과 같으면 버리지 않고 새 epoch로 넘어간다(#300 리뷰 L1).
            let now = self.sh.epoch.load(Ordering::Acquire);
            if h.epoch == now && now != *epoch {
                *epoch = now;
                self.epoch = now;
                self.started = false;
                self.ramp = 0.0;
                return Some(h);
            }
            self.samples.skip(h.frames as usize * 2);
        }
    }

    /// RT 단계 ③: 재생이 시작된 뒤 링이 비었다 — 소리가 이어져야 하는 자리(`live_until` 앞)면 언더런으로 세고 램프를 다시 올리게 한다.
    /// 들고 있는 블록(`cur`)이 아직 먼 것이면(이어 붙이기 전에 옛 블록이 떨어졌다) 그 블록 앞까지가 빈 자리다.
    #[inline]
    fn count_underrun(&mut self, p: &Pass) {
        let end = p.first + p.n as u64;
        match self.cur {
            None if p.pos < p.n && self.started => self.underrun(p.first + p.pos as u64, end),
            Some(b) if p.pos < p.n && self.waiting => self.underrun(p.first + p.pos as u64, end.min(b.start)),
            _ => {}
        }
    }

    /// RT: 장치 프레임 `from..to`가 비었다 — `live_until` 앞의 몫을 언더런으로 세고 램프를 다시 올리게 한다.
    #[inline]
    fn underrun(&mut self, from: u64, to: u64) {
        let to = to.min(self.sh.live_until.load(Ordering::Acquire));
        if to > from {
            self.sh.underrun_frames.fetch_add(to - from, Ordering::Relaxed);
            self.ramp = 0.0;
        }
    }

    /// RT: 램프를 한 걸음씩 내리며 곱한다(마지막 걸음은 정확히 0).
    #[inline]
    fn ramp_down(&mut self, frames: &mut [f32], step: f32) {
        for f in frames.as_chunks_mut::<2>().0 {
            self.ramp -= step;
            // 부동소수 찌꺼기: 반 걸음보다 작으면 다 내린 것이다
            if self.ramp < step * 0.5 {
                self.ramp = 0.0;
            }
            f[0] *= self.ramp;
            f[1] *= self.ramp;
        }
    }

    /// RT: 지금 램프 이득을 곱하고 한 걸음씩 올린다(1에서 멈춘다).
    #[inline]
    fn ramp_up(&mut self, frames: &mut [f32], step: f32) {
        for f in frames.as_chunks_mut::<2>().0 {
            f[0] *= self.ramp;
            f[1] *= self.ramp;
            self.ramp = (self.ramp + step).min(1.0);
        }
    }
}

/// 콜백 하나 동안 렌더 단계들이 함께 쓰는 커서(스택 값, RT).
struct Pass {
    /// 이 콜백 첫 프레임의 장치 프레임.
    first: u64,
    /// 이 콜백의 프레임 수.
    n: usize,
    /// 램프 길이(장치 프레임, 1 이상)와 한 걸음.
    ramp_frames: usize,
    step: f32,
    /// 다음에 쓸 콜백 안 프레임.
    pos: usize,
    /// `out`에 쓴 것이 있다.
    wrote: bool,
}

/// 렌더 단계 ①(`fade_old_epoch`)의 결과.
enum Faded {
    /// 아직 내리는 중이다(콜백이 먼저 끝났다).
    Ongoing,
    /// 다 내려 새 epoch로 넘어갔다. `carry` = 내림 도중 꺼낸, 옛 epoch가 아닌 머리(`play_epoch`가 먼저 본다).
    Done { carry: Option<BlockHead> },
}

#[cfg(test)]
mod tests {
    use super::*;

    const E: u32 = 1;

    fn ring() -> (BackingRt, BackingProd) {
        let (rt, mut prod) = backing_ring();
        prod.sh.ramp_frames.store(1, Ordering::Relaxed); // 램프 한 프레임(값 대조를 쉽게)
        assert_eq!(prod.next_epoch(), E);
        prod.sh.live_until.store(u64::MAX, Ordering::Release);
        (rt, prod)
    }

    /// 프레임 f의 L = f + 1(0이 아닌 값), R = −(f + 1).
    fn block(start: u64, frames: usize) -> Vec<f32> {
        (0..frames).flat_map(|i| [(start + i as u64 + 1) as f32, -((start + i as u64 + 1) as f32)]).collect()
    }

    fn render(rt: &mut BackingRt, first: u64, n: usize) -> (bool, Vec<f32>) {
        let mut out = vec![9.0f32; n * 2];
        let wrote = rt.render(first, &mut out);
        (wrote, out)
    }

    #[test]
    fn ring_is_prefaulted_and_empty() {
        let (mut rt, prod) = backing_ring();
        assert!(prod.has_room(RING_FRAMES) && !prod.has_room(RING_FRAMES + 1));
        assert_eq!(prod.head.vacant_len(), HEAD_CAPACITY);
        // 곡이 없으면 출력을 건드리지 않는다
        let (wrote, out) = render(&mut rt, 0, 64);
        assert!(!wrote && out.iter().all(|&x| x == 9.0));
    }

    #[test]
    fn block_starts_at_its_frame_sample_accurately() {
        let (mut rt, mut prod) = ring();
        assert!(prod.push_block(E, 1000, &block(1000, 256)));
        // 아직 멀다: 무음, 블록은 남는다
        let (wrote, _) = render(&mut rt, 0, 512);
        assert!(!wrote);
        // 콜백 [900, 1028): 100프레임 무음 뒤 블록 28프레임(첫 프레임은 램프 0)
        let (wrote, out) = render(&mut rt, 900, 128);
        assert!(wrote);
        assert!(out[..200].iter().all(|&x| x == 0.0));
        assert_eq!(out[200], 0.0, "램프 시작");
        assert_eq!(&out[202..206], &[1002.0, -1002.0, 1003.0, -1003.0]);
        // 이어지는 콜백은 블록의 나머지
        let (_, out) = render(&mut rt, 1028, 228);
        assert_eq!(out[0], 1029.0);
        assert_eq!(out[454], 1256.0);
        assert_eq!(rt.sh.late_frames.load(Ordering::Relaxed), 0);
        assert_eq!(rt.sh.underrun_frames.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn late_block_drops_the_past_and_plays_the_rest_in_place() {
        let (mut rt, mut prod) = ring();
        assert!(prod.push_block(E, 1000, &block(1000, 256)));
        assert!(prod.push_block(E, 1256, &block(1256, 256)));
        // 콜백이 1100부터: 앞 100프레임은 버리고 1100부터 제자리에
        let (wrote, out) = render(&mut rt, 1100, 300);
        assert!(wrote);
        assert_eq!(out[2], 1102.0, "제자리(프레임 1101의 값 = 1102)");
        assert_eq!(out[2 * 299], 1400.0, "다음 블록으로 이어진다");
        assert_eq!(rt.sh.late_frames.load(Ordering::Relaxed), 100);
        // 통째로 지난 블록은 전부 버린다
        assert!(prod.push_block(E, 1512, &block(1512, 256)));
        let (wrote, _) = render(&mut rt, 5000, 64);
        assert!(!wrote);
        assert_eq!(rt.sh.late_frames.load(Ordering::Relaxed), 100 + 112 + 256);
    }

    #[test]
    fn stale_epoch_blocks_are_all_dropped_in_one_callback() {
        let (mut rt, mut prod) = ring();
        // 옛 epoch 블록으로 머리 링을 거의 채운다
        let mut start = 0u64;
        let mut pushed = 0;
        while prod.push_block(E, start, &block(start, 256)) {
            start += 256;
            pushed += 1;
        }
        assert!(pushed > 300, "{pushed}");
        // 새 epoch(이동): 스레드가 옛 블록을 둔 채 새 블록을 넣으려 하면 자리가 없다 → 콜백이 한 번 돌면 전부 빈다
        let e2 = prod.next_epoch();
        prod.sh.live_until.store(u64::MAX, Ordering::Release);
        assert!(!prod.has_room(256));
        let (wrote, _) = render(&mut rt, 10, 64);
        assert!(!wrote, "옛 소리는 나가지 않는다(내던 블록이 없었다)");
        assert!(prod.has_room(RING_FRAMES), "옛 블록을 콜백 한 번에 전부 버린다");
        assert_eq!(prod.head.vacant_len(), HEAD_CAPACITY);
        // 새 epoch 블록은 제 프레임에 나온다
        assert!(prod.push_block(e2, 200, &block(200, 256)));
        let (wrote, out) = render(&mut rt, 200, 64);
        assert!(wrote);
        assert_eq!(out[2], 202.0);
    }

    #[test]
    fn epoch_change_fades_out_the_current_block_then_drops_it() {
        let (mut rt, mut prod) = backing_ring();
        prod.sh.ramp_frames.store(8, Ordering::Relaxed);
        let e = prod.next_epoch();
        prod.sh.live_until.store(u64::MAX, Ordering::Release);
        let ones = vec![1.0f32; 512];
        assert!(prod.push_block(e, 0, &ones));
        assert!(prod.push_block(e, 256, &ones));
        // 램프 올림: 8프레임에 걸쳐 0 → 1
        let (_, out) = render(&mut rt, 0, 64);
        assert_eq!(out[0], 0.0);
        assert!((out[2 * 4] - 0.5).abs() < 1e-6);
        assert_eq!(out[2 * 8], 1.0);
        assert_eq!(out[2 * 63], 1.0);
        // 일시정지(새 epoch): 지금 블록의 남은 샘플로 8프레임에 걸쳐 내린 뒤 무음, 남은 블록은 버린다
        prod.next_epoch();
        let (wrote, out) = render(&mut rt, 64, 64);
        assert!(wrote);
        assert!(out[0] < 1.0 && out[0] > 0.8, "{}", out[0]);
        assert!(out[2 * 6] > 0.0 && out[2 * 6] < 0.3, "{}", out[2 * 6]);
        assert!(out[2 * 9..].iter().all(|&x| x == 0.0));
        assert!(prod.has_room(RING_FRAMES), "남은 블록을 버렸다");
        // 그 뒤로는 곡이 없는 것과 같다
        let (wrote, out) = render(&mut rt, 128, 64);
        assert!(!wrote && out.iter().all(|&x| x == 9.0));
    }

    /// #300 리뷰 M1: 내림은 콜백이 램프(144프레임)보다 짧아도, 지금 블록의 남은 부분이 램프보다 짧아도(블록 경계가 램프 안),
    /// 블록이 막 끝난 자리여도 끝까지 이어진다 — 이득은 한 걸음씩 단조롭게 내려가 0에 닿는다.
    #[test]
    fn fade_out_runs_the_full_ramp_across_callbacks_and_block_boundaries() {
        const RAMP: usize = 144;
        // (콜백 프레임, 내림을 시작할 때 지금 블록에 남은 프레임)
        for (cb, left) in [(32usize, 200usize), (64, 200), (128, 200), (256, 20), (64, 20), (32, 100), (64, 0), (32, 0), (256, 0), (96, 143)] {
            let (mut rt, mut prod) = backing_ring();
            prod.sh.ramp_frames.store(RAMP as u32, Ordering::Relaxed);
            let e = prod.next_epoch();
            prod.set_live_until(u64::MAX);
            let ones = vec![1.0f32; 512];
            for k in 0..8u64 {
                assert!(prod.push_block(e, k * 256, &ones));
            }
            // 램프가 다 오른 뒤(둘째 블록 안) `left`프레임을 남기고 멈춘다
            let warm = 512 - left;
            let (_, out) = render(&mut rt, 0, warm);
            assert_eq!(out[2 * (warm - 1)], 1.0, "cb {cb} left {left}: 램프가 다 올랐다");
            // 정지(새 epoch)
            prod.next_epoch();
            let mut heard = Vec::new();
            let mut first = warm as u64;
            for _ in 0..(RAMP / cb + 3) {
                let mut out = vec![9.0f32; cb * 2];
                if rt.render(first, &mut out) {
                    assert!(out.as_chunks::<2>().0.iter().all(|f| f[0] == f[1]), "좌우 같은 이득");
                    heard.extend(out.iter().step_by(2).copied());
                } else {
                    heard.extend(std::iter::repeat_n(0.0f32, cb));
                }
                first += cb as u64;
            }
            let tag = format!("cb {cb} left {left}");
            assert!((heard[0] - (1.0 - 1.0 / RAMP as f32)).abs() < 1e-5, "{tag}: 첫 샘플 {}", heard[0]);
            for (i, w) in heard.windows(2).enumerate() {
                assert!(w[1] <= w[0], "{tag}: 프레임 {i}에서 이득이 올라갔다 {} → {}", w[0], w[1]);
                assert!(w[0] - w[1] < 1.5 / RAMP as f32, "{tag}: 프레임 {i}에서 뛰었다 {} → {}", w[0], w[1]);
            }
            let nonzero = heard.iter().filter(|x| **x > 0.0).count();
            assert_eq!(nonzero, RAMP - 1, "{tag}: 램프 전체(마지막 걸음은 0)");
            assert!(heard[RAMP - 1..].iter().all(|&x| x == 0.0), "{tag}: 0에 닿은 뒤 무음");
            assert_eq!(prod.faded_frames(), RAMP as u64, "{tag}");
            assert!(prod.has_room(RING_FRAMES), "{tag}: 남은 옛 블록을 버렸다");
            assert_eq!(prod.counts(), (0, 0), "{tag}: 내림은 언더런·늦음이 아니다");
            // 그 뒤로는 곡이 없는 것과 같다
            let (wrote, out) = render(&mut rt, first, 64);
            assert!(!wrote && out.iter().all(|&x| x == 9.0), "{tag}");
        }
    }

    /// 내리는 도중 새 epoch의 블록이 이미 링에 있어도(이동) 옛 소리를 끝까지 내리고, 새 블록은 버리지 않고 제 프레임에 낸다.
    /// 옛 샘플이 램프보다 먼저 떨어지면 거기서 끊고 넘어간다.
    #[test]
    fn fade_out_then_new_epoch_block_plays_at_its_frame() {
        let (mut rt, mut prod) = backing_ring();
        prod.sh.ramp_frames.store(144, Ordering::Relaxed);
        let e = prod.next_epoch();
        prod.set_live_until(u64::MAX);
        let ones = vec![1.0f32; 512];
        for k in 0..3u64 {
            assert!(prod.push_block(e, k * 256, &ones));
        }
        render(&mut rt, 0, 300);
        // 이동: 새 epoch의 첫 블록은 앞서 채우는 양 뒤(여기서는 프레임 1000)
        let e2 = prod.next_epoch();
        prod.set_live_until(u64::MAX);
        let twos = vec![2.0f32; 512];
        assert!(prod.push_block(e2, 1000, &twos));
        let mut heard = Vec::new();
        for first in (300..1300).step_by(100) {
            let (_, out) = render(&mut rt, first, 100);
            heard.extend(out.iter().step_by(2).map(|&x| if x == 9.0 { 0.0 } else { x }));
        }
        assert_eq!(heard.iter().take(200).filter(|x| **x > 0.0).count(), 143, "옛 소리는 램프 전체로 내린다");
        assert!(heard[143..700].iter().all(|&x| x == 0.0));
        assert_eq!(heard[700], 0.0, "새 블록은 프레임 1000에서 램프로 올라온다");
        assert!(heard[701] > 0.0 && heard[701] < 0.1);
        assert_eq!(heard[700 + 200], 2.0);
        assert_eq!(prod.counts().1, 0, "새 블록을 늦음으로 버리지 않았다");

        // 옛 샘플이 램프보다 먼저 떨어진다(남은 것 50프레임): 있는 만큼 내리고 끊는다
        let (mut rt, mut prod) = backing_ring();
        prod.sh.ramp_frames.store(144, Ordering::Relaxed);
        let e = prod.next_epoch();
        prod.set_live_until(u64::MAX);
        assert!(prod.push_block(e, 0, &ones));
        render(&mut rt, 0, 206);
        prod.next_epoch();
        let (wrote, out) = render(&mut rt, 206, 128);
        assert!(wrote);
        assert!(out[2 * 49] > 0.0 && out[2 * 49] < 1.0 && out[2 * 50..].iter().all(|&x| x == 0.0));
        assert_eq!(prod.faded_frames(), 50);
        let (wrote, _) = render(&mut rt, 334, 64);
        assert!(!wrote);
    }

    /// 이어 붙이는 epoch(`join_epoch`)로 한 판을 돌린다: 옛 epoch의 블록(값 = 프레임 + 1)을 프레임 `queued`까지 넣고 `warm`까지
    /// 낸 뒤, `join` 프레임에서 넘어가는 새 epoch를 열어 그 프레임부터 새 블록(값 = 프레임 + 1 + 100000)을 `fresh`개 넣는다.
    /// `cb`프레임 콜백으로 `until`까지 낸 왼쪽 채널과 (rt, prod)를 돌려준다.
    fn joined(queued: u64, warm: usize, join: u64, fresh: u64, cb: usize, until: u64, ramp: u32) -> (Vec<f32>, BackingRt, BackingProd) {
        let (mut rt, mut prod) = ring();
        prod.sh.ramp_frames.store(ramp, Ordering::Relaxed);
        for k in 0..queued / 256 {
            assert!(prod.push_block(E, k * 256, &block(k * 256, 256)));
        }
        let (_, out) = render(&mut rt, 0, warm);
        let mut heard: Vec<f32> = out.iter().step_by(2).copied().collect();
        // 블록 먼저, epoch 나중(`join_epoch`)
        let e2 = prod.epoch() + 1;
        for k in 0..fresh {
            let start = join + k * 256;
            assert!(prod.push_block(e2, start, &block(start + 100_000, 256)));
        }
        assert_eq!(prod.join_epoch(join), e2);
        while (heard.len() as u64) < until {
            let (wrote, out) = render(&mut rt, heard.len() as u64, cb);
            heard.extend(out.iter().step_by(2).map(|&x| if wrote { x } else { 0.0 }));
        }
        (heard, rt, prod)
    }

    /// 이어 붙이는 epoch: 넘어갈 프레임 앞까지 옛 블록을, 그 프레임부터 새 블록을 램프 없이 낸다 — 콜백 크기·넘어갈 자리(블록
    /// 가운데 · 콜백의 첫 프레임 포함)와 상관없이 샘플 하나 빠지지 않는다. 그 뒤의 옛 블록은 버린다. 내림·언더런·늦음으로 세지 않는다.
    #[test]
    fn a_joining_epoch_switches_at_its_frame_without_a_ramp() {
        for (cb, join) in [(64usize, 1024u64), (128, 1024), (96, 768), (480, 1280), (1024, 1536), (64, 900), (32, 2048), (100, 400), (100, 300), (441, 1182)] {
            let (heard, rt, prod) = joined(4096, 300, join, 10, cb, join + 1024, 37);
            for (f, &v) in heard.iter().enumerate().skip(64) {
                let want = if (f as u64) < join { f as f32 + 1.0 } else { f as f32 + 100_001.0 };
                assert_eq!(v, want, "cb {cb} join {join}: 프레임 {f}");
            }
            assert_eq!((prod.counts(), prod.faded_frames()), ((0, 0), 0), "cb {cb} join {join}");
            assert_eq!(rt.epoch, E + 1);
            assert!(prod.head.occupied_len() <= 6, "cb {cb} join {join}: 옛 블록을 버렸다(남은 것은 새 블록뿐)");
        }
    }

    /// 이어 붙일 수 없으면 램프 길로 간다(무음 없이 3 ms 내림 뒤 새 블록이 램프로 올라온다): 넘어갈 프레임이 이미 지났다,
    /// 그 사이 epoch가 또 바뀌었다.
    #[test]
    fn a_joining_epoch_falls_back_to_the_ramp_when_it_cannot_join() {
        // 넘어갈 프레임(256)이 이미 지났다(300까지 냈다): 옛 소리를 내리고, 새 블록(256~1280)은 지난 만큼 버리고 올린다
        let (heard, _rt, prod) = joined(4096, 300, 256, 4, 64, 1024, 1);
        assert!(prod.faded_frames() > 0, "램프로 내렸다");
        assert_eq!(heard[300], 0.0, "램프가 한 프레임이라 바로 0");
        assert_eq!(heard[400], 100_401.0, "새 블록의 남은 부분은 제자리에");
        assert_eq!(prod.counts().0, 0);
        // 이어 붙이는 epoch 뒤에 epoch가 또 열렸다(정지): 옛 블록과 이어지지 않는다 — 내리고 끝
        let (mut rt, mut prod) = ring();
        for k in 0..8u64 {
            assert!(prod.push_block(E, k * 256, &block(k * 256, 256)));
        }
        render(&mut rt, 0, 300);
        assert!(prod.push_block(E + 1, 1024, &block(101_024, 256)));
        assert_eq!(prod.join_epoch(1024), E + 1);
        prod.next_epoch();
        let (wrote, out) = render(&mut rt, 300, 200);
        assert!(wrote && out[2..].iter().all(|&x| x == 0.0), "옛 소리를 내리고 조용하다");
        assert!(prod.faded_frames() > 0 && prod.has_room(RING_FRAMES), "남은 블록(이어 붙이려던 것 포함)을 버렸다");
    }

    /// PR #368 리뷰 L3: 이어 붙이기를 기다리는 중에 옛 블록이 넘어갈 프레임 전에 떨어지면 그 사이(옛 블록의 끝 ~ 넘어갈 프레임)는
    /// 언더런으로 센다 — 콜백 크기와 상관없이 빈 프레임 수 그대로(앞서 채울 양을 정하는 쪽이 본다). 새 블록은 제 프레임에 램프로
    /// 올라오고 늦음으로 세지 않는다. 고치기 전에는 새 머리를 꺼내며 "아직 소리를 내기 전"으로 넘어가 0으로 셌다.
    #[test]
    fn old_blocks_running_out_before_the_join_count_as_underrun() {
        for cb in [64usize, 100, 128, 480, 1024] {
            // 옛 블록은 512까지, 넘어갈 프레임은 1024, 새 블록은 1024~1536. 1536에서 끝나게 낸다(그 뒤의 언더런이 섞이지 않게)
            let (mut rt, mut prod) = ring();
            prod.sh.ramp_frames.store(1, Ordering::Relaxed);
            for k in 0..2u64 {
                assert!(prod.push_block(E, k * 256, &block(k * 256, 256)));
            }
            let (_, out) = render(&mut rt, 0, 300);
            let mut heard: Vec<f32> = out.iter().step_by(2).copied().collect();
            for k in 0..2u64 {
                assert!(prod.push_block(E + 1, 1024 + k * 256, &block(101_024 + k * 256, 256)));
            }
            prod.join_epoch(1024);
            while heard.len() < 1536 {
                let n = cb.min(1536 - heard.len());
                let (wrote, out) = render(&mut rt, heard.len() as u64, n);
                heard.extend(out.iter().step_by(2).map(|&x| if wrote { x } else { 0.0 }));
            }
            assert_eq!(prod.counts(), (512, 0), "cb {cb}: 512~1024가 언더런, 새 블록은 늦지 않았다");
            assert_eq!(heard[511], 512.0, "cb {cb}");
            assert!(heard[512..1024].iter().all(|&x| x == 0.0), "cb {cb}");
            assert_eq!((heard[1024], heard[1025], heard[1535]), (0.0, 101_026.0, 101_536.0), "cb {cb}: 새 블록은 제 프레임에(첫 프레임은 램프 0)");
            assert_eq!((rt.epoch, prod.faded_frames()), (E + 1, 0), "cb {cb}");
        }
    }

    /// PR #368 리뷰 L1: 새 블록은 epoch를 올리기 **전에** 들어 있다. 그 사이에 넘어갈 프레임이 든 콜백이 돌아도 콜백은 옛 블록을
    /// 그대로 낸다(끊지 않는다 — 언더런 · 내림 0). epoch가 오른 뒤의 콜백은 넘어갈 프레임이 지났으므로 램프 길로 넘어간다(옛 소리를
    /// 내리고 새 블록의 남은 부분을 올린다 — 딸깍 없음). 거꾸로(epoch 먼저)였을 때는 그 콜백이 옛 소리를 1024에서 램프 없이 끊고
    /// 64프레임을 언더런으로 셌다.
    #[test]
    fn a_callback_between_the_block_and_the_epoch_keeps_playing_the_old_blocks() {
        let (mut rt, mut prod) = ring();
        prod.sh.ramp_frames.store(16, Ordering::Relaxed);
        for k in 0..8u64 {
            assert!(prod.push_block(E, k * 256, &block(k * 256, 256)));
        }
        render(&mut rt, 0, 960);
        assert!(prod.push_block(E + 1, 1024, &block(101_024, 256)));
        assert!(prod.push_block(E + 1, 1280, &block(101_280, 256)));
        // epoch를 올리기 전의 콜백(960~1088 — 넘어갈 프레임 1024가 들었다)
        let (wrote, out) = render(&mut rt, 960, 128);
        assert!(wrote);
        for (i, f) in out.as_chunks::<2>().0.iter().enumerate() {
            assert_eq!(f[0], (960 + i) as f32 + 1.0, "옛 블록이 그대로 이어진다");
        }
        assert_eq!((prod.counts(), prod.faded_frames()), ((0, 0), 0));
        prod.join_epoch(1024);
        // epoch가 오른 뒤: 넘어갈 프레임이 지났다 — 옛 소리를 16프레임 내리고 새 블록의 남은 부분(1104~)을 올린다
        let (_, out) = render(&mut rt, 1088, 256);
        let left: Vec<f32> = out.iter().step_by(2).copied().collect();
        assert!(left[0] > 0.0 && left[0] < 1089.0 && left[15] == 0.0, "옛 소리를 내린다: {:?}", &left[..17]);
        assert_eq!(prod.faded_frames(), 16);
        assert!(left[16] < 1.0 && left[40] == 101_129.0, "새 블록이 올라온다: {:?}", &left[16..41]);
        assert_eq!((rt.epoch, prod.counts().0), (E + 1, 0));
    }
    /// #300 리뷰 L1: 콜백이 epoch를 읽은 뒤 스레드가 새 epoch를 열고 블록을 넣었다. 콜백은 그 블록을 옛 것으로 버리지 않고
    /// 원자값을 다시 읽어 새 epoch로 넘어간다.
    #[test]
    fn block_of_an_epoch_opened_after_the_callback_read_it_is_not_dropped() {
        let (mut rt, mut prod) = ring();
        let (_, _) = render(&mut rt, 0, 64); // rt가 E를 따른다(곡 없음 — 건드리지 않음)
        let e2 = prod.next_epoch();
        prod.set_live_until(u64::MAX);
        assert!(prod.push_block(e2, 100, &block(100, 256)));
        // 콜백은 E를 읽은 채로 돈다
        let mut out = vec![9.0f32; 2 * 64];
        let wrote = rt.render_at(E, 64, &mut out);
        assert!(wrote, "새 epoch 블록을 썼다");
        assert_eq!(out[2 * 37], 102.0, "프레임 101(값 102) — 첫 프레임 100은 램프 0");
        assert_eq!(rt.epoch, e2);
        let (_, out) = render(&mut rt, 128, 64);
        assert_eq!(out[0], 129.0, "버린 것 없이 이어진다");
        assert_eq!(prod.counts(), (0, 0));
        // 진짜 옛 블록(현재 epoch도 아니다)은 그대로 버린다
        assert!(prod.push_block(E, 192, &block(192, 256)));
        let before = prod.samples.vacant_len();
        let mut out = vec![9.0f32; 2 * 64];
        rt.render_at(e2, 192, &mut out);
        assert!(prod.samples.vacant_len() > before, "옛 블록을 버렸다");
    }

    #[test]
    fn underrun_counts_silence_until_live_end_and_ramps_back() {
        let (mut rt, mut prod) = backing_ring();
        prod.sh.ramp_frames.store(4, Ordering::Relaxed);
        let e = prod.next_epoch();
        prod.sh.live_until.store(u64::MAX, Ordering::Release);
        let ones = vec![1.0f32; 512];
        assert!(prod.push_block(e, 0, &ones));
        let (_, out) = render(&mut rt, 0, 300);
        assert_eq!(out[2 * 255], 1.0);
        assert!(out[2 * 256..].iter().all(|&x| x == 0.0));
        assert_eq!(rt.sh.underrun_frames.load(Ordering::Relaxed), 44, "링이 빈 44프레임");
        let (wrote, _) = render(&mut rt, 300, 100);
        assert!(!wrote);
        assert_eq!(rt.sh.underrun_frames.load(Ordering::Relaxed), 144);
        // 스레드가 따라온다: 이어지는 블록(256~)은 지난 144프레임을 버리고 제자리에서 램프로 올라온다
        assert!(prod.push_block(e, 256, &ones));
        let (wrote, out) = render(&mut rt, 400, 64);
        assert!(wrote);
        assert_eq!(out[0], 0.0, "언더런 뒤 램프");
        assert_eq!(out[2 * 4], 1.0);
        assert_eq!(rt.sh.late_frames.load(Ordering::Relaxed), 144);
        // 곡 끝(live_until) 뒤의 빈 링은 언더런이 아니다
        prod.sh.live_until.store(512, Ordering::Release);
        let before = rt.sh.underrun_frames.load(Ordering::Relaxed);
        let (_, _) = render(&mut rt, 464, 200);
        assert_eq!(rt.sh.underrun_frames.load(Ordering::Relaxed), before, "464~512는 블록이 채웠고 512 뒤는 곡 끝");
    }

    #[test]
    fn full_ring_rejects_block_without_partial_write() {
        let (_rt, mut prod) = ring();
        let big = vec![0.5f32; RING_FRAMES * 2];
        assert!(prod.push_block(E, 0, &big));
        assert!(!prod.push_block(E, RING_FRAMES as u64, &block(0, 256)));
        assert_eq!(prod.samples.vacant_len(), 0);
        assert_eq!(prod.head.occupied_len(), 1, "머리 없이 샘플만 들어간 블록은 없다");
    }

    /// 쓰는 스레드와 읽는 스레드를 실제로 돌린다: 콜백이 본 머리의 샘플은 늘 있다(샘플 먼저 규약) — 값이 프레임 번호와 맞는다.
    #[test]
    fn concurrent_writer_and_reader_keep_blocks_aligned() {
        let (mut rt, mut prod) = ring();
        let total = 20u64 * 256 * 96; // 블록(256)·콜백(96) 모두로 나누어떨어진다
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let d = done.clone();
        let writer = std::thread::spawn(move || {
            let mut start = 0u64;
            while start < total {
                if prod.push_block(E, start, &block(start, 256)) {
                    start += 256;
                } else {
                    std::thread::yield_now();
                }
            }
            d.store(true, Ordering::Release);
            prod
        });
        let mut first = 0u64;
        let mut out = vec![0.0f32; 2 * 96];
        let mut checked = 0u64;
        while first < total {
            // 쓰는 쪽이 앞서 있을 때만 읽는다(늦음 없이) — 머리가 보이면 샘플도 보인다
            if rt.head.is_empty() && rt.cur.is_none() {
                std::thread::yield_now();
                continue;
            }
            let n = out.len() / 2;
            // 샘플이 머리보다 먼저 보인다. 마지막 블록의 머리는 아직일 수 있으므로 블록 하나만큼 더 찼을 때(그 앞 블록들의
            // 머리는 이미 있다) 또는 쓰는 쪽이 끝났을 때만 읽는다 — 그러지 않으면 머리가 안 보인 자리를 언더런으로 낸다.
            if rt.samples.occupied_len() < (n + 256) * 2 && !done.load(Ordering::Acquire) {
                std::thread::yield_now();
                continue;
            }
            rt.render(first, &mut out);
            for (i, f) in out.as_chunks::<2>().0.iter().enumerate() {
                let frame = first + i as u64;
                if frame == 0 {
                    continue;
                }
                assert_eq!(f[0], (frame + 1) as f32, "프레임 {frame}");
                assert_eq!(f[1], -((frame + 1) as f32));
                checked += 1;
            }
            first += n as u64;
        }
        let prod = writer.join().unwrap();
        assert!(checked > total - 200);
        assert_eq!(prod.sh.late_frames.load(Ordering::Relaxed), 0);
    }

    /// 렌더 결과를 고정한다(#309 M3 — `render_at`을 단계 함수로 나눌 때 출력이 한 샘플도 바뀌지 않았음을 본다).
    /// 결정적 의사난수로 블록 넣기(제자리·빈 자리·늦음·옛 epoch)·epoch 바꾸기·`live_until`·콜백(길이·건너뛰기·"읽은 뒤 바뀐"
    /// epoch)을 섞어 돌리고, 모든 출력 샘플의 비트·`wrote`·누적 계수를 FNV-1a로 묶는다. 값은 나누기 전 코드에서 얻었다.
    /// 렌더 논리를 **일부러** 바꾸면 새 값으로 고치고 그 이유를 PR에 적는다.
    #[test]
    fn render_output_is_pinned_across_mixed_scenarios() {
        struct Fnv(u64);
        impl Fnv {
            fn eat(&mut self, v: u64) {
                for b in v.to_le_bytes() {
                    self.0 = (self.0 ^ b as u64).wrapping_mul(0x100_0000_01b3);
                }
            }
        }
        let mut seed = 0x9e37_79b9_7f4a_7c15u64;
        let mut rnd = move || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) as u32
        };
        let mut h = Fnv(0xcbf2_9ce4_8422_2325);
        let (mut faded, mut late, mut under) = (0u64, 0u64, 0u64);
        for scenario in 0..48 {
            let (mut rt, mut prod) = backing_ring();
            prod.sh.ramp_frames.store([1u32, 5, 37, 144][scenario % 4], Ordering::Relaxed);
            let mut e = prod.next_epoch();
            let mut before = e;
            prod.set_live_until(u64::MAX);
            let (mut first, mut wstart) = (0u64, 0u64);
            let mut out = vec![0.0f32; 2 * 320];
            for _ in 0..400 {
                let r = rnd();
                match r % 16 {
                    0..=6 | 15 => {
                        let frames = 1 + (r >> 4) as usize % 256;
                        let start = match (r >> 12) % 8 {
                            0 => wstart + 1 + (r >> 15) as u64 % 300,
                            1 => wstart.saturating_sub(1 + (r >> 15) as u64 % 300),
                            _ => wstart,
                        };
                        let ep = if r % 16 == 15 { e.wrapping_sub(1) } else { e };
                        if prod.push_block(ep, start, &block(start, frames)) {
                            wstart = start + frames as u64;
                        }
                    }
                    7..=11 | 14 => {
                        if r % 16 == 14 {
                            first += (r >> 4) as u64 % 100;
                        }
                        let n = 1 + (r >> 8) as usize % 320;
                        let o = &mut out[..n * 2];
                        o.fill(9.0);
                        let wrote = if (r >> 20) % 8 == 0 { rt.render_at(before, first, o) } else { rt.render(first, o) };
                        h.eat(wrote as u64);
                        for x in o.iter() {
                            h.eat(x.to_bits() as u64);
                        }
                        let (u, l) = prod.counts();
                        h.eat(u);
                        h.eat(l);
                        h.eat(prod.faded_frames());
                        first += n as u64;
                    }
                    12 => {
                        before = e;
                        e = prod.next_epoch();
                        wstart = first + (r >> 4) as u64 % 500;
                        prod.set_live_until(u64::MAX);
                    }
                    _ => prod.set_live_until(if (r >> 4) % 2 == 0 { u64::MAX } else { first + (r >> 5) as u64 % 1000 }),
                }
            }
            let (u, l) = prod.counts();
            faded += prod.faded_frames();
            late += l;
            under += u;
        }
        // 시나리오가 모든 갈래(내림·늦음·언더런)를 실제로 지난다
        assert!(faded > 0 && late > 0 && under > 0, "faded {faded} late {late} under {under}");
        assert_eq!(h.0, 0x1c3d_0759_66e7_b4b0, "렌더 출력 지문(faded {faded} late {late} under {under})");
    }
}
