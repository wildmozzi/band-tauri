//! 음원 링과 출력 콜백(RT) 쪽 소비(설계 2.3절 링 규약·2.6절). 콜백 쪽(`BackingRt::render`)은 할당·락·시스템콜·로그 없음.
//!
//! 링 둘(SPSC): 블록 머리 `{ epoch, start, frames }`와 샘플(장치 레이트 스테레오 인터리브).
//! - 쓰는 쪽(`band-backing` 스레드, `BackingProd::push_block`)은 **샘플을 먼저, 머리를 나중에** 넣는다. 콜백은 머리를 보고 그
//!   머리가 말하는 만큼만 샘플을 읽으므로 본 머리의 샘플은 반드시 이미 있다.
//! - `start`는 블록 첫 샘플을 낼 장치 프레임(`out_played_frames` 기준)이다. 콜백은 그 프레임에 맞춰 낸다: 아직 멀면 두고,
//!   이미 지났으면 지난 만큼 버린다(`late_frames`).
//! - 현재 epoch(원자값)보다 옛 블록은 콜백 **한 번에 전부** 버린다(루프 상한 = 머리 링 칸 수).
//! - 시작·다시 맞추기·언더런 뒤에는 3 ms 선형 램프로 올리고, epoch가 바뀌면 지금 블록의 남은 샘플로 램프를 내린 뒤 버린다.
//!
//! 링은 엔진 시작 때 가장 큰 경우(192 kHz · 0.5초)로 할당하고 한 바퀴 0으로 채워 페이지를 들인다.

use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;

use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};

/// 샘플 링 용량(프레임): 앞서 채우기 최대 250 ms + 블록 여유를 192 kHz에서도 담는다(0.5초).
const RING_FRAMES: usize = 96_000;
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
}

impl Default for BackingRtShared {
    fn default() -> Self {
        Self {
            epoch: AtomicU32::new(0),
            live_until: AtomicU64::new(0),
            underrun_frames: AtomicU64::new(0),
            late_frames: AtomicU64::new(0),
            ramp_frames: AtomicU32::new(144),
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
    (BackingRt { head: hc, samples: sc, sh: sh.clone(), cur: None, epoch: 0, started: false, ramp: 0.0 }, BackingProd { head: hp, samples: sp, sh })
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

    /// 새 epoch를 연다(이전 블록은 콜백이 버린다). 돌려주는 값 = 새 epoch.
    pub fn next_epoch(&mut self) -> u32 {
        // 새 epoch의 첫 블록이 들어가기 전까지는 기대하는 소리가 없다
        self.sh.live_until.store(0, Ordering::Release);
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
        let n = out.len() / 2;
        out.fill(0.0);
        let epoch = self.sh.epoch.load(Ordering::Acquire);
        let ramp_frames = self.sh.ramp_frames.load(Ordering::Relaxed).max(1);
        let step = 1.0 / ramp_frames as f32;
        let mut pos = 0usize;
        let mut wrote = false;
        if epoch != self.epoch {
            // 계획이 바뀌었다: 지금 블록의 남은 샘플로 램프를 내리고 나머지는 버린다.
            if let Some(b) = self.cur {
                self.cur = None;
                let mut left = b.frames as usize;
                if b.start == first && self.ramp > 0.0 {
                    let fade = ((self.ramp * ramp_frames as f32) as usize + 1).min(left).min(n);
                    let got = self.samples.pop_slice(&mut out[..fade * 2]) / 2;
                    for f in out[..got * 2].as_chunks_mut::<2>().0 {
                        self.ramp = (self.ramp - step).max(0.0);
                        f[0] *= self.ramp;
                        f[1] *= self.ramp;
                    }
                    left -= got.min(left);
                    pos = got;
                    wrote = got > 0;
                }
                self.samples.skip(left * 2);
            }
            self.epoch = epoch;
            self.started = false;
            self.ramp = 0.0;
        }
        // 옛 epoch 블록은 이번 콜백에서 전부 버린다(상한 = 머리 링 칸 수 + 이번에 낼 블록 수)
        let mut budget = HEAD_CAPACITY + n;
        while pos < n {
            let mut b = match self.cur {
                Some(b) => {
                    self.cur = None;
                    b
                }
                None => {
                    if budget == 0 {
                        break;
                    }
                    budget -= 1;
                    match self.head.try_pop() {
                        Some(h) if h.epoch == epoch => h,
                        Some(h) => {
                            self.samples.skip(h.frames as usize * 2);
                            continue;
                        }
                        None => break,
                    }
                }
            };
            let at = first + pos as u64;
            if b.start > at {
                // 아직 멀다: 이번 콜백 범위 밖이면 둔다
                let gap = b.start - at;
                if gap >= (n - pos) as u64 {
                    self.cur = Some(b);
                    break;
                }
                pos += gap as usize;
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
            let want = (b.frames as usize).min(n - pos);
            let dst = &mut out[pos * 2..(pos + want) * 2];
            // 머리가 말한 샘플은 이미 있다(샘플 먼저 규약). 모자라면(규약 위반) 받은 만큼만 낸다.
            let take = self.samples.pop_slice(dst) / 2;
            if self.ramp < 1.0 {
                for f in dst[..take * 2].as_chunks_mut::<2>().0 {
                    f[0] *= self.ramp;
                    f[1] *= self.ramp;
                    self.ramp = (self.ramp + step).min(1.0);
                }
            }
            if take < want {
                break;
            }
            b.start += take as u64;
            b.frames -= take as u32;
            pos += take;
            wrote = true;
            self.started = true;
            if b.frames > 0 {
                self.cur = Some(b);
            }
        }
        // 재생이 시작된 뒤 링이 비었다: 소리가 이어져야 하는 자리(`live_until` 앞)면 언더런
        if pos < n && self.started && self.cur.is_none() {
            let from = first + pos as u64;
            let to = (first + n as u64).min(self.sh.live_until.load(Ordering::Acquire));
            if to > from {
                self.sh.underrun_frames.fetch_add(to - from, Ordering::Relaxed);
                self.ramp = 0.0;
            }
        }
        wrote
    }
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
        let writer = std::thread::spawn(move || {
            let mut start = 0u64;
            while start < total {
                if prod.push_block(E, start, &block(start, 256)) {
                    start += 256;
                } else {
                    std::thread::yield_now();
                }
            }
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
            if rt.samples.occupied_len() < n * 2 {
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
}
