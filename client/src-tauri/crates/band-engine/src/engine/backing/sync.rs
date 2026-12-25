//! 워커 → `band-backing` 스레드: 장치 프레임 ↔ 기준 시계 귀 시각 사상의 발행(설계 2.3절·2.5절 (2), P2-38 E2b).
//!
//! - 제어 평면이 "누구의 시계를 기준으로 할지"를 정하고(`RefPlan::set`) 번호(`tag`)를 받는다. 워커는 번호가 바뀐 반복에서만
//!   `try_lock`으로 복사한다(기다리지 않는다 — `MetronomeCtl`과 같은 방식).
//! - 워커는 사상에 그 번호를 실어 seqlock 칸으로 낸다(`BackingSyncRt::publish`). 스레드·통계는 번호가 지금 계획의 것일 때만
//!   쓴다 — 기준을 바꾼 직후 옛 기준으로 만든 사상으로 자리를 잡지 않게.
//!
//! 칸은 엔진마다 새로 만든다(시계의 원점이 엔진마다 다르다). 기준(`RefPlan`)은 `Ctl`에 있어 엔진 재시작 뒤에도 남는다.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use parking_lot::Mutex;

use band_dsp::backing::plan::EarMap;
use band_dsp::clock::RuleCounts;

use super::types::RefClockDiag;
use band_dsp::stats::{SeqCell, SeqWriter};

const MAP_WORDS: usize = 10;
pub(crate) type MapCell = SeqCell<MAP_WORDS>;

const F_SYNCED: u64 = 1;
const F_LIMITED: u64 = 2;
const F_REF_UNSUPPORTED: u64 = 4;
const F_SETTLED: u64 = 8;
const F_RULES: u64 = 16;

/// 워커가 내는 한 벌.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct MapReport {
    /// 이 사상의 기준(`RefPlan`의 번호). 0 = 아직 낸 적 없음.
    pub(crate) tag: u64,
    pub(crate) map: EarMap,
    /// 장치 기울기나 기준 시계 기울기가 입력 한도(±1000ppm)에 닿았다(`speedLimited`).
    pub(crate) limited: bool,
    /// 기준 피어가 시계를 싣지 않는 옛 엔진이다. 이 기준으로는 영원히 `synced = false`다.
    pub(crate) ref_unsupported: bool,
    /// 소리를 내도 될 만큼 기준 시계 표본이 모였다. 그 전(`synced`만 참)의 사상은 수 ms 틀릴 수 있어 위치를 어림하는 데만 쓴다.
    pub(crate) settled: bool,
    /// 기준 피어 시계 추정의 진단 누적(뜀 규칙·다시 시작). 내 시계가 기준이거나 추정이 없으면 None.
    pub(crate) clock: Option<RefClockDiag>,
}

impl MapReport {
    fn pack(&self) -> [u64; MAP_WORDS] {
        let flag = |on: bool, f: u64| if on { f } else { 0 };
        let flags = flag(self.map.synced, F_SYNCED) | flag(self.limited, F_LIMITED) | flag(self.ref_unsupported, F_REF_UNSUPPORTED) | flag(self.settled, F_SETTLED) | flag(self.clock.is_some(), F_RULES);
        let c = self.clock.unwrap_or_default();
        let r = c.rules;
        let pair = |a: u32, b: u32| a as u64 | (b as u64) << 32;
        [
            self.tag,
            flags | (self.map.generation as u64) << 32,
            self.map.a_us.to_bits(),
            self.map.b_us.to_bits(),
            self.map.f0,
            self.map.jump_us.to_bits(),
            pair(r.early, r.clean),
            pair(r.backoff, r.rough),
            c.restarts as u64,
            c.jump_abs_us.to_bits(),
        ]
    }

    fn unpack(w: [u64; MAP_WORDS]) -> Self {
        Self {
            tag: w[0],
            map: EarMap { a_us: f64::from_bits(w[2]), b_us: f64::from_bits(w[3]), f0: w[4], synced: w[1] & F_SYNCED != 0, generation: (w[1] >> 32) as u32, jump_us: f64::from_bits(w[5]) },
            limited: w[1] & F_LIMITED != 0,
            ref_unsupported: w[1] & F_REF_UNSUPPORTED != 0,
            settled: w[1] & F_SETTLED != 0,
            clock: (w[1] & F_RULES != 0).then(|| RefClockDiag {
                rules: RuleCounts { early: w[6] as u32, clean: (w[6] >> 32) as u32, backoff: w[7] as u32, rough: (w[7] >> 32) as u32 },
                restarts: w[8] as u32,
                jump_abs_us: f64::from_bits(w[9]),
            }),
        }
    }

    /// 이 사상으로 소리를 맞춰도 된다(통계 `synced`).
    pub(crate) fn ready(&self) -> bool {
        self.map.synced && self.settled
    }

    /// 칸에서 읽는다(비RT 스레드만 — 발행과 겹치면 다시 읽는다). 기준이 `tag`가 아니면 None.
    pub(crate) fn read(cell: &MapCell, tag: u64) -> Option<Self> {
        Some(Self::unpack(cell.read())).filter(|r| r.tag == tag)
    }
}

/// 기준 피어 선택(제어 쪽 끝).
#[derive(Debug)]
pub(crate) struct RefPlan {
    /// (번호, 기준 피어 — None = 내 시계).
    cur: Mutex<(u64, Option<Arc<str>>)>,
    gen: AtomicU64,
    /// 이 번호의 계획이 곡 끝까지 나갔다(0 = 없음). 음원 스레드가 적고 워커가 읽는다: 끝난 뒤에는 기준 피어의 시계를 "쓰는 중"으로
    /// 표시하지 않는다(P2-38-CS — 빠른 Ping이 다음 계획까지 이어지지 않게).
    ended: AtomicU64,
    /// 워커가 마지막으로 복사한 번호.
    applied: AtomicU64,
    /// 계획에서 내려온 옛 문자열과 그때의 번호. 워커가 그 번호 이상을 복사한 뒤의 `set`에서 놓는다 — 워커가 마지막 참조가 되어
    /// 해제하지 않게(`MetronomeCtl::retired`와 같은 이유).
    retired: Mutex<Vec<(u64, Arc<str>)>>,
}

/// 워커가 이만큼의 변경을 복사하지 못한 채 더 쌓이면 가장 옛 것부터 놓는다.
const RETIRED_CAP: usize = 16;

impl Default for RefPlan {
    fn default() -> Self {
        // 번호는 1부터다(0 = 낸 적 없는 칸)
        Self { cur: Mutex::new((1, None)), gen: AtomicU64::new(1), ended: AtomicU64::new(0), applied: AtomicU64::new(0), retired: Mutex::new(Vec::with_capacity(RETIRED_CAP)) }
    }
}

impl RefPlan {
    /// 번호 `tag`의 계획이 곡 끝까지 나갔는가를 적는다(음원 스레드 — 계획을 받을 때와 곡 끝에 닿을 때).
    pub(crate) fn set_ended(&self, tag: u64, ended: bool) {
        self.ended.store(if ended { tag } else { 0 }, Ordering::Release);
    }

    /// 기준을 정하고 그 번호를 돌려준다. 지금과 같은 기준이면 번호가 그대로다(사상을 새로 기다리지 않는다).
    pub(crate) fn set(&self, id: Option<&str>) -> u64 {
        let applied = self.applied.load(Ordering::Acquire);
        let (tag, old) = {
            let mut c = self.cur.lock();
            if c.1.as_deref() == id {
                return c.0;
            }
            c.0 += 1;
            let old = std::mem::replace(&mut c.1, id.map(Arc::from));
            self.gen.store(c.0, Ordering::Release);
            (c.0, old)
        };
        let mut r = self.retired.lock();
        r.retain(|(g, _)| *g > applied);
        if let Some(o) = old {
            if r.len() == RETIRED_CAP {
                r.remove(0);
            }
            r.push((tag, o));
        }
        tag
    }
}

/// 워커 쪽 끝. 엔진마다 하나이고 `Clone`이 아니다(칸의 작성자가 하나).
#[derive(Debug)]
pub(crate) struct BackingSyncRt {
    refs: Arc<RefPlan>,
    cell: SeqWriter<MAP_WORDS>,
    mine: (u64, Option<Arc<str>>),
}

impl BackingSyncRt {
    pub(crate) fn new(refs: Arc<RefPlan>) -> (Self, Arc<MapCell>) {
        let (cell, writer) = SeqCell::pair();
        (Self { refs, cell: writer, mine: (0, None) }, cell)
    }

    /// 번호가 바뀌었으면 기준을 복사한다(기다리지 않는다 — 못 잡으면 다음 반복). 할당·해제 없음. 바뀌었으면 true.
    pub(crate) fn refresh(&mut self) -> bool {
        if self.refs.gen.load(Ordering::Acquire) == self.mine.0 {
            return false;
        }
        let Some(c) = self.refs.cur.try_lock() else { return false };
        self.mine.0 = c.0;
        self.mine.1.clone_from(&c.1);
        drop(c);
        self.refs.applied.store(self.mine.0, Ordering::Release);
        true
    }

    /// 지금 따르는 (번호, 기준 피어). 번호 0 = 아직 복사하지 못했다.
    pub(crate) fn reference(&self) -> (u64, Option<&str>) {
        (self.mine.0, self.mine.1.as_deref())
    }

    /// 지금 따르는 계획이 곡 끝까지 나갔다(`RefPlan::set_ended`).
    pub(crate) fn ended(&self) -> bool {
        self.mine.0 != 0 && self.refs.ended.load(Ordering::Acquire) == self.mine.0
    }

    pub(crate) fn publish(&mut self, r: &MapReport) {
        self.cell.write(&r.pack());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// P2-38-CS(PR #328 리뷰 L2): 곡 끝까지 나간 계획은 워커가 "끝났다"로 본다 — 그 번호일 때만이고, 같은 기준으로 다시 틀면 풀린다.
    #[test]
    fn ended_follows_the_plan_the_worker_copied() {
        let refs = Arc::new(RefPlan::default());
        let (mut rt, _cell) = BackingSyncRt::new(refs.clone());
        assert!(!rt.ended(), "복사 전");
        let tag = refs.set(Some("host"));
        refs.set_ended(tag, true);
        assert!(!rt.ended(), "아직 옛 번호를 따른다");
        assert!(rt.refresh() && rt.ended());
        // 같은 기준으로 다시 재생: 번호는 그대로이고 음원 스레드가 계획을 받으며 푼다
        assert_eq!(refs.set(Some("host")), tag);
        refs.set_ended(tag, false);
        assert!(!rt.ended());
        // 끝난 뒤 정지 계획(기준 없음)으로 넘어가면 새 번호다
        refs.set_ended(tag, true);
        refs.set(None);
        assert!(rt.refresh() && !rt.ended());
    }

    #[test]
    fn report_roundtrip_and_tag_filter() {
        let refs = Arc::new(RefPlan::default());
        let (mut rt, cell) = BackingSyncRt::new(refs.clone());
        assert!(MapReport::read(&cell, rt.reference().0.max(1)).is_none(), "낸 적 없는 칸은 어느 기준의 것도 아니다");
        assert!(rt.refresh() && !rt.refresh());
        let r = MapReport {
            tag: rt.reference().0,
            map: EarMap { a_us: -12.5, b_us: 20.8, f0: u64::MAX - 3, synced: true, generation: 0xFFFF_FFFE, jump_us: -7.5 },
            limited: false,
            ref_unsupported: true,
            settled: false,
            clock: Some(RefClockDiag { rules: RuleCounts { early: 7, clean: u32::MAX, backoff: 0, rough: 123_456 }, restarts: u32::MAX - 1, jump_abs_us: 12_345.5 }),
        };
        rt.publish(&r);
        assert_eq!(MapReport::read(&cell, rt.reference().0.max(1)), Some(r));
        let r = MapReport { clock: None, ..r };
        rt.publish(&r);
        assert_eq!(MapReport::read(&cell, rt.reference().0.max(1)), Some(r), "내 시계가 기준(규칙 없음)");
        // 기준이 바뀌면 옛 기준의 사상은 보이지 않는다
        let t = refs.set(Some("alice"));
        assert_eq!(refs.set(Some("alice")), t, "같은 기준은 번호가 그대로다");
        assert!(MapReport::read(&cell, t).is_none());
        assert!(rt.refresh());
        assert_eq!(rt.reference(), (t, Some("alice")));
    }

    /// 워커가 옛 문자열의 마지막 참조가 되지 않는다: 워커가 복사할 때까지 제어 쪽이 쥐고, 그 뒤의 `set`에서 놓는다.
    #[test]
    fn worker_never_holds_the_last_reference() {
        let refs = Arc::new(RefPlan::default());
        let (mut rt, _cell) = BackingSyncRt::new(refs.clone());
        refs.set(Some("alice"));
        rt.refresh();
        let weak = Arc::downgrade(rt.mine.1.as_ref().unwrap());
        refs.set(Some("bob"));
        assert_eq!(weak.strong_count(), 2, "워커 + retired");
        rt.refresh();
        assert_eq!(weak.strong_count(), 1, "retired만");
        refs.set(None);
        assert_eq!(weak.strong_count(), 0);
    }
}
