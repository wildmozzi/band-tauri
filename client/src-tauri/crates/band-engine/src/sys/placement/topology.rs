//! 코어 종류 판정(순수 함수 — OS 없이 시험한다)과 P 코어 목록.

/// 코어 종류.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CoreKind {
    Performance,
    Efficiency,
    LowPowerEfficiency,
}

/// `GetSystemCpuSetInformation` 한 항목에서 쓰는 값(시험이 OS 없이 만들 수 있게 따로 둔다).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CpuSetEntry {
    /// CPU set ID(`SetThreadSelectedCpuSets`에 넘기는 값).
    pub(crate) id: u32,
    pub(crate) group: u16,
    pub(crate) number: u8,
    pub(crate) efficiency_class: u8,
    pub(crate) llc: u8,
    /// 물리 코어 번호(`CoreIndex` — 하이퍼스레딩 형제끼리 같다).
    pub(crate) core: u8,
    /// 다른 프로세스가 독점한 집합이다(`Allocated`이고 `AllocatedToTargetProcess`가 아님) — 골라도 쓸 수 없다.
    pub(crate) allocated_elsewhere: bool,
}

/// 항목마다 코어 종류(같은 순서).
/// - 효율 등급이 가장 높은 것 = P.
/// - 나머지 중 P와 LLC를 함께 쓰는 것 = E.
/// - P와 LLC를 함께 쓰지 않는 섬: E 클러스터가 따로 있거나(P LLC를 쓰는 비P가 있음) 그런 섬이 둘 이상이면 그중 가장 작은
///   섬 = LP-E, 나머지 = E. 섬이 하나뿐이고 P LLC를 쓰는 비P도 없으면 그 섬이 E 클러스터다.
pub(crate) fn classify(cpus: &[CpuSetEntry]) -> Vec<CoreKind> {
    let Some(top) = cpus.iter().map(|c| c.efficiency_class).max() else {
        return Vec::new();
    };
    let is_p = |c: &CpuSetEntry| c.efficiency_class == top;
    let p_llc: Vec<u8> = cpus.iter().filter(|c| is_p(c)).map(|c| c.llc).collect();
    let island_size = |llc: u8| cpus.iter().filter(|c| !is_p(c) && c.llc == llc).count();
    let mut islands: Vec<u8> = cpus.iter().filter(|c| !is_p(c) && !p_llc.contains(&c.llc)).map(|c| c.llc).collect();
    islands.sort_unstable();
    islands.dedup();
    let e_with_p = cpus.iter().any(|c| !is_p(c) && p_llc.contains(&c.llc));
    let smallest = islands.iter().map(|&l| island_size(l)).min().unwrap_or(0);
    let has_lpe = e_with_p || islands.len() >= 2;
    cpus.iter()
        .map(|c| {
            if is_p(c) {
                CoreKind::Performance
            } else if p_llc.contains(&c.llc) || !has_lpe {
                CoreKind::Efficiency
            } else if island_size(c.llc) == smallest && (e_with_p || islands.iter().any(|&l| island_size(l) > smallest)) {
                CoreKind::LowPowerEfficiency
            } else {
                CoreKind::Efficiency
            }
        })
        .collect()
}

/// 논리 프로세서(그룹, 번호) → 코어 종류. 엔진 시작 때 한 번 만든다.
#[derive(Debug)]
pub(crate) struct CoreMap {
    /// 그룹 × 64 + 번호 → 종류(없는 칸은 None).
    pub(super) kinds: Vec<Option<CoreKind>>,
}

impl CoreMap {
    pub(crate) fn from_entries(cpus: &[CpuSetEntry]) -> Option<Self> {
        if cpus.is_empty() {
            return None;
        }
        let kinds = classify(cpus);
        let len = cpus.iter().map(|c| c.group as usize * 64 + c.number as usize + 1).max()?;
        let mut table = vec![None; len];
        for (c, k) in cpus.iter().zip(kinds) {
            table[c.group as usize * 64 + c.number as usize] = Some(k);
        }
        Some(Self { kinds: table })
    }

    /// 할당 없음.
    pub(crate) fn kind(&self, group: u16, number: u8) -> Option<CoreKind> {
        self.kinds.get(group as usize * 64 + number as usize).copied().flatten()
    }
}


/// P 코어 CPU set을 거는 최소 **물리** P 코어 수(PR #245 리뷰 M1). 스레드가 고른 집합 안에 머물기 때문에, P가 적은 기계에서는
/// 워커·수신 스레드가 RT 콜백·다른 앱과 좁은 집합을 다투게 된다. 하이퍼스레딩이 있는 2P + 8E(i5-1235U 등)는 P 논리 프로세서가
/// 4개지만 물리 코어는 2개라 걸지 않는다. 측정 기계(225H)는 물리 P 4개다.
pub(crate) const MIN_P_CORES: usize = 4;

/// 효율 등급(`EfficiencyClass`)이 가장 높은 코어들의 CPU set ID(입력 순서). E·LP-E는 등급이 낮아 빠지고, 다른 프로세스가
/// 독점한 집합도 뺀다. 빈 목록이면 정책을 걸지 않는다(`skipped`): 등급이 하나뿐이거나(하이브리드 아님 — 고를 것이 없다) 고를 수
/// 있는 물리 P 코어가 `MIN_P_CORES`개 미만일 때. 주차(`Parked`) 여부는 보지 않는다 — 코어 주차는 실행 중에 바뀌는 값이다.
pub(crate) fn performance_set_ids(cpus: &[CpuSetEntry]) -> Vec<u32> {
    performance_entries(cpus).iter().map(|c| c.id).collect()
}

/// `performance_set_ids`와 같은 코어들(같은 조건 — 빈 목록이면 P 코어 정책은 `skipped`).
fn performance_entries(cpus: &[CpuSetEntry]) -> Vec<&CpuSetEntry> {
    let (Some(top), Some(low)) = (cpus.iter().map(|c| c.efficiency_class).max(), cpus.iter().map(|c| c.efficiency_class).min()) else {
        return Vec::new();
    };
    if top == low {
        return Vec::new();
    }
    let usable: Vec<&CpuSetEntry> = cpus.iter().filter(|c| c.efficiency_class == top && !c.allocated_elsewhere).collect();
    let mut cores: Vec<(u16, u8)> = usable.iter().map(|c| (c.group, c.core)).collect();
    cores.sort_unstable();
    cores.dedup();
    if cores.len() < MIN_P_CORES {
        return Vec::new();
    }
    usable
}

/// 선호 힌트(2안)가 돌아가며 고를 P 코어 논리 프로세서 (그룹, 번호). `performance_set_ids`와 같은 코어이고, 순서는 **물리 코어마다
/// 하나씩 먼저**(하이퍼스레딩 형제는 뒤로) — 엔진 스레드 둘(워커·수신)이 같은 물리 코어의 형제에 몰리지 않게.
pub(crate) fn performance_procs(cpus: &[CpuSetEntry]) -> Vec<(u16, u8)> {
    let usable = performance_entries(cpus);
    let mut seen: Vec<(u16, u8)> = Vec::new();
    let (mut first, mut siblings) = (Vec::new(), Vec::new());
    for c in usable {
        if seen.contains(&(c.group, c.core)) {
            siblings.push((c.group, c.number));
        } else {
            seen.push((c.group, c.core));
            first.push((c.group, c.number));
        }
    }
    first.extend(siblings);
    first
}

/// LP-E를 뺀 논리 프로세서(P+E)의 친화성 마스크(그룹 0). 그룹이 둘 이상이거나 표가 비면 None.
/// 하이브리드가 아니면 전부(= 고정해도 바뀌는 것 없음).
#[cfg(any(test, feature = "test-support"))]
pub(crate) fn mask_without_lpe(cpus: &[CpuSetEntry]) -> Option<u64> {
    if cpus.is_empty() || cpus.iter().any(|c| c.group != 0 || c.number >= 64) {
        return None;
    }
    let mask = cpus.iter().zip(classify(cpus)).filter(|(_, k)| *k != CoreKind::LowPowerEfficiency).fold(0u64, |m, (c, _)| m | 1 << c.number);
    (mask != 0).then_some(mask)
}
