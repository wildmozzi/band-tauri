//! 연주자별 레벨 묶음(P2-32, 설계 `docs/overhaul/performer-display-design.md` 1절): 믹스 탭 스레드(`band-mix-tap`)가 믹스 청크
//! 5개(100 ms)마다 소스 슬롯별 **관객 PA 뒤 레벨**을 한 묶음으로 낸다. 관람 방송의 연주자별 레벨 막대가 쓴다.
//!
//! 출력 콜백은 슬롯마다 누적 제곱합·프레임 수(`SourceShared.level_acc`)만 더한다. 여기(RT 아님)에서 직전에 읽은 값과의 차이로
//! 창 RMS를 내고(장치 버퍼 크기와 무관), PA 게인·PA 전체 음량을 곱하고, 슬롯 주인(ssrc)을 피어 ID로 바꾼다. 누적 값은 읽기만
//! 한다(비우지 않는다) — 콜백과 경합해도 잃거나 두 번 세지 않는다.
//!
//! 계약 DTO(`MixLevels`·`MixLevel`)도 여기 있다 — 어댑터(`commands.rs`)가 채널 타입으로 쓴다. 이 모듈은 `engine`(파사드)·net을
//! 모른다: ssrc → 피어 ID는 넘겨받은 함수로 찾는다.

use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde::Serialize;

use band_dsp::mixer::{post_pa_level, MixControls};
use band_dsp::stats::{AudioCounters, LevelMark};

use super::rt::{SourceBank, LOCAL_SOURCE, MAX_SOURCES, SLOT_ACTIVE};

/// 레벨 묶음 하나에 드는 믹스 청크 수: 20 ms × 5 = 100 ms.
pub(crate) const LEVEL_CHUNKS: usize = 5;

/// 연주자 하나의 레벨(설계 4절 `MixLevel`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MixLevel {
    /// 피어 ID. 내 입력이면 `null`.
    pub peer_id: Option<String>,
    /// 관객 PA 뒤 레벨: 지난 창(약 100 ms)의 0..1 선형 RMS × PA 게인 × PA 전체 음량.
    pub level: f32,
}

/// 레벨 묶음(설계 4절 `MixLevels`, `engine_subscribe_mix`의 `onLevels` 채널로 100 ms마다).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MixLevels {
    /// 구독마다 0부터 1씩 는다(엔진이 다시 시작해 다시 구독해도 0부터).
    pub seq: u32,
    pub levels: Vec<MixLevel>,
}

/// ssrc → 피어 ID(없으면 `None`). 엔진이 net의 표를 감싸 넘긴다 — 이 모듈은 net도 녹음(`record::PeerResolver` — 꼴은 같지만
/// 녹음 쪽 사정으로 바뀔 수 있는 별칭)도 모른다.
pub(crate) type PeerLookup = Box<dyn Fn(u32) -> Option<String> + Send>;

/// 누적 레벨을 읽다가 출력 콜백과 겹쳤을 때 다시 읽기 전에 쉬는 시간. 콜백 하나는 수~수십 µs라 한 번이면 지나간다.
const QUIET_READ_WAIT: std::time::Duration = std::time::Duration::from_millis(1);

/// 레벨 묶음 콜백(탭 스레드에서 부른다).
pub(crate) type LevelsCallback = Box<dyn FnMut(MixLevels) + Send>;

/// 탭 스레드의 레벨 쪽 상태. 만든 때(구독 직후)의 누적 값이 첫 창의 기준이다 — 구독 전 구간은 창에 들지 않는다.
pub(crate) struct LevelTap {
    bank: Arc<SourceBank>,
    controls: Arc<MixControls>,
    /// 출력 콜백의 시작·끝 횟수: 콜백이 돌지 않는 틈에 누적 값을 읽는 데 쓴다(`AudioCounters::read_between_callbacks`).
    counters: Arc<AudioCounters>,
    resolve: PeerLookup,
    cb: LevelsCallback,
    /// 슬롯별 직전에 읽은 누적 값(창의 시작).
    marks: [LevelMark; MAX_SOURCES],
    /// 직전 창 끝에서 본 슬롯 주인(활성일 때만). 창 사이에 주인이 바뀐 슬롯은 두 사람의 소리가 섞였으므로 그 창은 내지 않는다.
    occupants: [Option<u32>; MAX_SOURCES],
    /// 슬롯별로 마지막에 찾은 (ssrc, 피어 ID). 같은 주인이면 피어 표를 다시 뒤지지 않는다.
    names: [Option<(u32, String)>; MAX_SOURCES],
    seq: u32,
    /// 마지막 묶음 뒤로 낸 믹스 청크 수.
    pending: usize,
}

impl LevelTap {
    pub(crate) fn new(bank: Arc<SourceBank>, controls: Arc<MixControls>, counters: Arc<AudioCounters>, resolve: PeerLookup, cb: LevelsCallback) -> Self {
        let marks = read_marks(&bank, &counters);
        let occupants = std::array::from_fn(|s| bank.slots.get(s).and_then(occupant));
        Self { bank, controls, counters, resolve, cb, marks, occupants, names: std::array::from_fn(|_| None), seq: 0, pending: 0 }
    }

    /// 탭 스레드 반복 하나가 낸 믹스 청크 수를 알린다. 5개가 차면 묶음 하나를 낸다. 스레드가 밀려 한 번에 10개 넘게 냈어도
    /// 묶음은 하나다(창은 직전 묶음부터 지금까지) — 같은 순간에 길이 0인 창을 또 내지 않는다.
    pub(crate) fn chunks(&mut self, n: usize) {
        self.pending += n;
        if self.pending < LEVEL_CHUNKS {
            return;
        }
        self.pending %= LEVEL_CHUNKS;
        let levels = self.collect();
        (self.cb)(levels);
    }

    /// 지난 창의 묶음을 만들고 창을 지금으로 옮긴다.
    fn collect(&mut self) -> MixLevels {
        let master = self.controls.pa_master.load();
        let mut levels = Vec::with_capacity(MAX_SOURCES);
        // 모든 슬롯의 누적 값을 콜백이 돌지 않는 틈에 한 번에 읽는다: 슬롯마다 제곱합·프레임 수가 같은 콜백까지의 값이다.
        let ends = read_marks(&self.bank, &self.counters);
        let slots = self.bank.slots.iter().zip(self.marks.iter_mut().zip(ends)).zip(self.occupants.iter_mut()).zip(self.names.iter_mut());
        for (s, (((sh, (mark, now)), seen), name)) in slots.enumerate() {
            let from = std::mem::replace(mark, now);
            let who = occupant(sh);
            let before = std::mem::replace(seen, who);
            let Some(ssrc) = who else { continue };
            if before != who {
                continue;
            }
            let peer_id = if s == LOCAL_SOURCE {
                None
            } else {
                if name.as_ref().is_none_or(|(known, _)| *known != ssrc) {
                    *name = (self.resolve)(ssrc).map(|id| (ssrc, id));
                }
                // 피어 ID를 찾지 못한 주인은 내지 않는다. (찾는 함수는 막 빠진 피어의 기록도 본다 — 그 피어가 한 묶음 더 실릴 수 있다.)
                let Some((_, id)) = name.as_ref() else { continue };
                Some(id.clone())
            };
            let level = post_pa_level(from.rms_until(&now), sh.pa_l.load(), sh.pa_r.load(), master);
            levels.push(MixLevel { peer_id, level });
        }
        let seq = self.seq;
        self.seq = seq.wrapping_add(1);
        MixLevels { seq, levels }
    }
}

/// 모든 슬롯의 누적 레벨을 한 시점의 값으로 읽는다: 출력 콜백이 돌지 않는 틈에(겹치면 1 ms 쉬고 다시, 몇 번 안에 안 되면 읽은
/// 대로 — 콜백 한 번 몫이 어긋날 수 있다). 제곱합과 프레임 수를 따로 읽는 사이에 콜백이 끼어 창이 어긋나는 일(1024프레임 콜백·
/// 100 ms 창에서 약 ±1 dB)을 없앤다. 콜백 쪽은 달라지지 않는다.
fn read_marks(bank: &SourceBank, counters: &AudioCounters) -> [LevelMark; MAX_SOURCES] {
    counters.read_between_callbacks(
        || std::array::from_fn(|s| bank.slots.get(s).map(|sh| sh.level_acc.mark()).unwrap_or_default()),
        || std::thread::sleep(QUIET_READ_WAIT),
    )
}

/// 콜백이 지금 섞고 있는 슬롯의 주인(ssrc, 로컬은 0). 비었거나 비우는 중이면 없음.
fn occupant(sh: &super::rt::SourceShared) -> Option<u32> {
    (sh.state.load(Ordering::Acquire) == SLOT_ACTIVE).then(|| sh.occupant.load(Ordering::Relaxed))
}

#[cfg(test)]
mod tests {
    use super::super::rt::{output_path, OutputFeed, OutputRt};
    use super::*;
    use parking_lot::Mutex;
    use ringbuf::traits::{Consumer, Producer};

    const PEER: usize = 2;
    const PEER_SSRC: u32 = 77;

    struct Rig {
        rt: OutputRt,
        feed: OutputFeed,
        controls: Arc<MixControls>,
        counters: Arc<AudioCounters>,
        got: Arc<Mutex<Vec<MixLevels>>>,
    }

    impl Rig {
        /// 내 입력(슬롯 0)과 피어 하나(ssrc 77 = "alice")가 활성인 출력 경로.
        fn new() -> Self {
            let controls = Arc::new(MixControls::default());
            let counters = Arc::new(AudioCounters::default());
            let (rt, feed) = output_path(counters.clone(), controls.clone());
            let rig = Self { rt, feed, controls, counters, got: Arc::new(Mutex::new(Vec::new())) };
            rig.activate(LOCAL_SOURCE, 0);
            rig.activate(PEER, PEER_SSRC);
            rig
        }

        fn activate(&self, s: usize, ssrc: u32) {
            let sh = &self.feed.bank.slots[s];
            sh.set_gains((1.0, 1.0), (1.0, 1.0), (1.0, 1.0));
            sh.occupant.store(ssrc, Ordering::Relaxed);
            sh.state.store(SLOT_ACTIVE, Ordering::Release);
        }

        fn tap(&self) -> LevelTap {
            let got = self.got.clone();
            let resolve: PeerLookup = Box::new(|ssrc| match ssrc {
                PEER_SSRC => Some("alice".into()),
                78 => Some("bob".into()),
                _ => None,
            });
            LevelTap::new(self.feed.bank.clone(), self.controls.clone(), self.counters.clone(), resolve, Box::new(move |l| got.lock().push(l)))
        }

        /// 콜백을 `n`번(128프레임씩) 돌린다: 내 입력은 `local`, 피어는 `peer` 값의 직류(RMS = 그 값).
        fn run(&mut self, n: usize, local: f32, peer: f32) {
            let mut dev = [0f32; 256];
            let mut sink = [0f32; 4096];
            for _ in 0..n {
                self.feed.prods[LOCAL_SOURCE].push_slice(&[local; 256]);
                self.feed.prods[PEER].push_slice(&[peer; 256]);
                self.rt.process(&mut dev, 2);
                while self.feed.tap.pop_slice(&mut sink) > 0 {}
            }
        }

        fn last(&self) -> MixLevels {
            self.got.lock().last().cloned().expect("묶음 없음")
        }
    }

    fn level_of(l: &MixLevels, peer: Option<&str>) -> f32 {
        l.levels.iter().find(|x| x.peer_id.as_deref() == peer).unwrap_or_else(|| panic!("{peer:?} 없음: {l:?}")).level
    }

    fn near(x: f32, want: f32) -> bool {
        (x - want).abs() < 1e-4
    }

    #[test]
    fn bundle_every_five_chunks_with_seq_from_zero() {
        let mut rig = Rig::new();
        let mut tap = rig.tap();
        for k in 0..4 {
            rig.run(4, 0.1, 0.5);
            tap.chunks(1);
            assert!(rig.got.lock().is_empty(), "청크 {}개에서 묶음이 나왔다", k + 1);
        }
        tap.chunks(1);
        assert_eq!(rig.got.lock().len(), 1);
        // 반복 하나가 청크 둘·셋을 내도 다섯마다 하나
        for n in [2, 3, 2, 2, 1] {
            rig.run(4, 0.1, 0.5);
            tap.chunks(n);
        }
        // 밀려서 한 번에 12개: 묶음은 하나(남은 2개는 다음 묶음으로 넘어간다)
        rig.run(4, 0.1, 0.5);
        tap.chunks(12);
        rig.run(4, 0.1, 0.5);
        tap.chunks(3);
        let got = rig.got.lock().clone();
        assert_eq!(got.iter().map(|l| l.seq).collect::<Vec<_>>(), [0, 1, 2, 3, 4]);
        // 다시 구독하면 0부터
        let mut again = rig.tap();
        rig.run(4, 0.1, 0.5);
        again.chunks(5);
        assert_eq!(rig.last().seq, 0);
    }

    #[test]
    fn levels_are_post_pa_and_local_has_no_peer_id() {
        let mut rig = Rig::new();
        let mut tap = rig.tap();
        let mut window = |rig: &mut Rig| {
            rig.run(38, 0.1, 0.5);
            tap.chunks(5);
            rig.last()
        };
        // 기본값(PA 0 dB): 게인 전 레벨 그대로. 슬롯 순서대로 내 입력(null) → 피어
        let l = window(&mut rig);
        assert_eq!(l.levels.iter().map(|x| x.peer_id.as_deref()).collect::<Vec<_>>(), [None, Some("alice")]);
        assert!(near(level_of(&l, None), 0.1) && near(level_of(&l, Some("alice")), 0.5), "{l:?}");
        // PA 게인 0.5 → 0.25. 개인 믹서(버스 게인)를 0으로 해도 그대로
        rig.feed.bank.slots[PEER].set_gains((0.0, 0.0), (0.0, 0.0), (0.5, 0.5));
        assert!(near(level_of(&window(&mut rig), Some("alice")), 0.25));
        // PA 전체 음량 0.5 → 다시 절반(내 입력도)
        rig.controls.pa_master.store(0.5);
        let l = window(&mut rig);
        assert!(near(level_of(&l, Some("alice")), 0.125) && near(level_of(&l, None), 0.05), "{l:?}");
        rig.controls.pa_master.store(1.0);
        // 좌우 치우침(등전력: 오른쪽 끝 = (0, √2 g)) → 가운데와 같은 값
        rig.feed.bank.slots[PEER].set_gains((1.0, 1.0), (1.0, 1.0), (0.0, 0.5 * 2f32.sqrt()));
        assert!(near(level_of(&window(&mut rig), Some("alice")), 0.25));
        // PA 음소거 → 0
        rig.feed.bank.slots[PEER].set_gains((1.0, 1.0), (1.0, 1.0), (0.0, 0.0));
        assert_eq!(level_of(&window(&mut rig), Some("alice")), 0.0);
        // 0..1로 자른다
        rig.feed.bank.slots[PEER].set_gains((1.0, 1.0), (1.0, 1.0), (4.0, 4.0));
        assert_eq!(level_of(&window(&mut rig), Some("alice")), 1.0);
    }

    #[test]
    fn first_window_starts_at_subscribe_and_stalled_callback_reads_zero() {
        let mut rig = Rig::new();
        // 구독 전: 큰 소리
        rig.run(100, 0.9, 0.9);
        let mut tap = rig.tap();
        // 구독 뒤: 작은 소리 — 첫 창에 앞의 큰 소리가 들지 않는다
        rig.run(38, 0.1, 0.2);
        tap.chunks(5);
        let l = rig.last();
        assert!(near(level_of(&l, None), 0.1) && near(level_of(&l, Some("alice")), 0.2), "{l:?}");
        // 콜백이 멎으면(창에 프레임 없음) 0
        tap.chunks(5);
        let l = rig.last();
        assert_eq!((level_of(&l, None), level_of(&l, Some("alice"))), (0.0, 0.0));
        // 다시 돌면 그 창의 값(멎은 동안은 창에 들지 않는다)
        rig.run(38, 0.1, 0.2);
        tap.chunks(5);
        assert!(near(level_of(&rig.last(), Some("alice")), 0.2));
    }

    #[test]
    fn slot_owner_changes_are_not_mixed_and_unknown_owner_is_skipped() {
        let mut rig = Rig::new();
        let mut tap = rig.tap();
        let names = |l: &MixLevels| l.levels.iter().map(|x| x.peer_id.clone()).collect::<Vec<_>>();
        rig.run(38, 0.1, 0.5);
        tap.chunks(5);
        assert_eq!(names(&rig.last()), [None, Some("alice".to_string())]);
        // 슬롯 주인이 창 사이에 바뀜(alice → bob): 그 창은 두 사람이 섞여 내지 않고, 다음 창부터 bob
        rig.run(19, 0.1, 0.5);
        rig.feed.bank.slots[PEER].occupant.store(78, Ordering::Relaxed);
        rig.run(19, 0.1, 0.3);
        tap.chunks(5);
        assert_eq!(names(&rig.last()), [None]);
        rig.run(38, 0.1, 0.3);
        tap.chunks(5);
        let l = rig.last();
        assert!(near(level_of(&l, Some("bob")), 0.3), "{l:?}");
        // 새로 켜진 슬롯: 첫 창은 건너뛰고(켜지기 전 구간이 섞인다) 다음 창부터. 피어 ID를 찾지 못한 주인(ssrc 99)은 내지 않는다
        rig.activate(5, 99);
        rig.run(38, 0.1, 0.3);
        tap.chunks(5);
        rig.run(38, 0.1, 0.3);
        tap.chunks(5);
        assert_eq!(names(&rig.last()), [None, Some("bob".to_string())]);
        // 비운 슬롯은 빠진다
        rig.feed.bank.slots[PEER].state.store(super::super::rt::SLOT_FREE, Ordering::Release);
        rig.run(38, 0.1, 0.3);
        tap.chunks(5);
        assert_eq!(names(&rig.last()), [None]);
    }

    /// #374 리뷰 M1: 수가 아닌 샘플(f32 장치의 글리치)이 한 번 들어와도 그 슬롯의 레벨이 0에 갇히지 않는다 — 그 콜백만 무음으로
    /// 치고 다음 창부터 정상이다. 같은 슬롯을 이어받는 다음 피어도 정상이다.
    #[test]
    fn non_finite_sample_does_not_stick_the_slot_at_zero() {
        let mut rig = Rig::new();
        let mut tap = rig.tap();
        for bad in [f32::NAN, f32::INFINITY] {
            rig.run(19, 0.1, 0.5);
            rig.run(1, bad, bad);
            rig.run(18, 0.1, 0.5);
            tap.chunks(5);
            // 나쁜 콜백 하나가 낀 창: 38번 가운데 37번 몫(무음 한 번)
            let l = rig.last();
            assert!((level_of(&l, Some("alice")) - (0.25f32 * 37.0 / 38.0).sqrt()).abs() < 1e-4, "{bad}: {l:?}");
            rig.run(38, 0.1, 0.5);
            tap.chunks(5);
            let l = rig.last();
            assert!(near(level_of(&l, Some("alice")), 0.5) && near(level_of(&l, None), 0.1), "{bad} 뒤의 창: {l:?}");
        }
        // 슬롯이 다음 피어(bob)에게 넘어가도 정상
        rig.feed.bank.slots[PEER].occupant.store(78, Ordering::Relaxed);
        rig.run(38, 0.1, 0.3);
        tap.chunks(5);
        rig.run(38, 0.1, 0.3);
        tap.chunks(5);
        assert!(near(level_of(&rig.last(), Some("bob")), 0.3));
    }

    /// #374 리뷰 L2: 누적 값은 콜백이 돌지 않는 틈에 읽는다. 콜백이 도는 중으로 보이면(시작 > 끝) 기다렸다가 읽고, 끝내 안 끝나도
    /// (콜백이 멎음) 멈추지 않고 읽은 대로 낸다.
    #[test]
    fn marks_are_read_between_callbacks() {
        let mut rig = Rig::new();
        let mut tap = rig.tap();
        rig.run(38, 0.1, 0.5);
        // 콜백이 도는 중인 것처럼: 시작만 올린다. 다른 스레드가 2 ms 뒤 끝을 올린다 → 그 뒤에 읽은 값으로 묶음이 나온다
        rig.counters.out_cb_begin.fetch_add(1, Ordering::SeqCst);
        let c = rig.counters.clone();
        let done = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(2));
            c.out_cb_end.fetch_add(1, Ordering::SeqCst);
        });
        tap.chunks(5);
        done.join().unwrap();
        assert!(near(level_of(&rig.last(), Some("alice")), 0.5));
        // 끝이 오지 않아도 묶음은 나온다
        rig.run(38, 0.1, 0.2);
        rig.counters.out_cb_begin.fetch_add(1, Ordering::SeqCst);
        tap.chunks(5);
        assert!(near(level_of(&rig.last(), Some("alice")), 0.2));
    }

    #[test]
    fn serializes_as_contract_json() {
        let l = MixLevels { seq: 3, levels: vec![MixLevel { peer_id: None, level: 0.5 }, MixLevel { peer_id: Some("p".into()), level: 0.25 }] };
        assert_eq!(serde_json::to_string(&l).unwrap(), r#"{"seq":3,"levels":[{"peerId":null,"level":0.5},{"peerId":"p","level":0.25}]}"#);
    }
}
