//! 코어 배치 카운터(스레드별 코어 종류 표본)와 보고값.

use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

use super::topology::CoreKind;
use super::{map, os};

/// 스레드 하나의 코어 종류별 표본 수(원자값, 작성자는 그 스레드 하나).
#[derive(Debug, Default)]
pub(crate) struct PlacementCounts {
    pub(super) p: AtomicU64,
    pub(super) e: AtomicU64,
    pub(super) lp_e: AtomicU64,
}

impl PlacementCounts {
    /// 지금 이 스레드가 도는 코어를 한 번 센다. 표가 없거나(비Windows·`init` 전) 모르는 코어면 세지 않는다. 할당·락 없음.
    #[inline]
    pub(crate) fn sample(&self) {
        let Some(m) = map() else { return };
        let Some((group, number)) = os::current_processor() else { return };
        self.add(m.kind(group, number));
    }

    pub(super) fn add(&self, k: Option<CoreKind>) {
        let c = match k {
            Some(CoreKind::Performance) => &self.p,
            Some(CoreKind::Efficiency) => &self.e,
            Some(CoreKind::LowPowerEfficiency) => &self.lp_e,
            None => return,
        };
        c.fetch_add(1, Ordering::Relaxed);
    }

    /// 보고값. 표가 없으면 None(비Windows).
    pub(crate) fn stats(&self) -> Option<ThreadPlacement> {
        map()?;
        Some(ThreadPlacement::from_counts(self.p.load(Ordering::Relaxed), self.e.load(Ordering::Relaxed), self.lp_e.load(Ordering::Relaxed)))
    }
}

/// 스레드 하나의 코어 배치(`EngineStats.corePlacement.*`): 시작부터 누적 표본 수와 종류별 비율(%).
///
/// 표본은 **깨어남 가중**이다(시간 가중 아님): 워커는 반복마다, 수신 스레드는 패킷마다 한 번 센다. 그래서 비율은
/// "깨어난 순간 그 종류 코어에 있던 빈도"이고 실행 시간 비율이 아니다 — 반복이 잦은 구간(촘촘한 폴링·패킷 몰림)의 코어로
/// 치우칠 수 있다. 실행 시간으로 읽으려면 같은 구간의 `cpu.workerPct`와 함께 본다(#191 리뷰 L2).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThreadPlacement {
    pub(crate) samples: u64,
    pub(crate) p_pct: f32,
    pub(crate) e_pct: f32,
    pub(crate) lp_e_pct: f32,
    /// 원시 표본 수 [P, E, LP-E](누적). 계약 JSON에는 넣지 않는다 — 진단 타임라인의 구간 차분(`PlacementWindow`)에만 쓴다.
    #[serde(skip)]
    pub(crate) counts: [u64; 3],
}

impl ThreadPlacement {
    pub(crate) fn from_counts(p: u64, e: u64, lp_e: u64) -> Self {
        let n = p + e + lp_e;
        let pct = |x: u64| if n == 0 { 0.0 } else { (x as f64 * 100.0 / n as f64) as f32 };
        Self { samples: n, p_pct: pct(p), e_pct: pct(e), lp_e_pct: pct(lp_e), counts: [p, e, lp_e] }
    }
}

/// 진단 타임라인 샘플의 `corePlacement`(P1-21 후속, #191 리뷰 L1·L4): 스레드별 원시 표본 수 `[P, E, LP-E]`.
/// 기록기(`diag`)가 같은 엔진 세션의 직전 샘플과 차분해 **구간 값**(직전 샘플 뒤로 센 수)으로 넣는다 — 누적 비율은 긴 연주
/// 중간의 배치 변화를 희석하기 때문이다. 정수 배열이라 줄당 크기도 비율 객체보다 작다.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlacementWindow {
    pub(crate) worker: [u64; 3],
    pub(crate) net_recv: Option<[u64; 3]>,
}

impl PlacementWindow {
    /// 엔진 시작부터 누적한 수.
    pub(crate) fn cumulative(s: &CorePlacementStats) -> Self {
        Self { worker: s.worker.counts, net_recv: s.net_recv.map(|r| r.counts) }
    }

    /// 두 구간의 합(진단 링 넘침 합치기·세션 누적, P1-21a). 수신 스레드는 한쪽에만 있으면 그쪽 값.
    pub(crate) fn plus(&self, o: &Self) -> Self {
        let a = |x: [u64; 3], y: [u64; 3]| [x[0] + y[0], x[1] + y[1], x[2] + y[2]];
        let net_recv = match (self.net_recv, o.net_recv) {
            (Some(x), Some(y)) => Some(a(x, y)),
            (x, y) => x.or(y),
        };
        Self { worker: a(self.worker, o.worker), net_recv }
    }

    /// `prev`(같은 세션의 직전 누적) 뒤로 늘어난 수. 카운터는 세션 안에서 줄지 않지만 0에서 멈춘다.
    pub(crate) fn since(&self, prev: &Self) -> Self {
        let d = |a: [u64; 3], b: [u64; 3]| [a[0].saturating_sub(b[0]), a[1].saturating_sub(b[1]), a[2].saturating_sub(b[2])];
        Self { worker: d(self.worker, prev.worker), net_recv: self.net_recv.map(|r| d(r, prev.net_recv.unwrap_or([0; 3]))) }
    }
}

/// `EngineStats.corePlacement`: 워커와 네트워크 수신 스레드(네트워크 없이 시작했으면 None).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CorePlacementStats {
    pub(crate) worker: ThreadPlacement,
    pub(crate) net_recv: Option<ThreadPlacement>,
}
