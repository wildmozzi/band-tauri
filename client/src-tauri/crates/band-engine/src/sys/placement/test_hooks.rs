//! 측정 도구용 함수(`test-support`, 제품 빌드에는 없다 — `mod.rs`가 `cfg`로 이 모듈째 가른다, #309 L1). 크레이트 밖에서는
//! `testing::sys::placement`로 보인다.

use super::policy::{apply_thread_policy, parse_policy, PolicyRequest, PolicySlot};
use super::topology::{classify, mask_without_lpe, performance_set_ids, CoreKind};
use super::{init, map, os, TABLES};

/// 측정 도구용 코어 고정(P1-21b, ADR D6): 이 프로세스(이후 만드는 스레드 포함)를 친화성 마스크 `mask`(그룹 0)에 묶는다.
/// `None`이면 LP-E를 뺀 P+E(`mask_without_lpe`) — `cpu-quiet-2026-11-17.md`의 `start /affinity FFF`(225H)를 기계마다 자동으로.
/// 반환: 적용한 마스크. 제품 빌드에는 없다(측정 빌드 `test-support`).
pub fn pin_process(mask: Option<u64>) -> Result<u64, String> {
    let mask = match mask {
        Some(m) => m,
        None => mask_without_lpe(&os::cpu_sets()).ok_or("코어 표를 만들 수 없다(비Windows·프로세서 그룹 둘 이상)")?,
    };
    os::set_process_affinity(mask)?;
    Ok(mask)
}

/// 측정 도구용(`examples/policy_matrix.rs`의 부하 생성기·soft 확인 프로브): 지금 스레드에 `BAND_THREAD_POLICY` 문법의 정책을
/// 엔진 스레드와 같은 경로로 건다. 돌려주는 값은 적용 결과 JSON(`{"highQos":…,"pCores":…}`, 비Windows는 `null`).
/// 조건부 고정(`adaptive`)은 여기서는 처음 묶기까지만 한다(판단기는 엔진 워커에만 있다).
pub fn apply_policy_to_current_thread(policy: &str) -> Result<String, String> {
    let choice = parse_policy(policy).ok_or_else(|| format!("모르는 정책 값: {policy}"))?;
    let slot = PolicySlot::requested(&PolicyRequest::for_engine(choice));
    apply_thread_policy(&slot);
    serde_json::to_string(&slot.stats()).map_err(|e| e.to_string())
}

/// 측정 도구용: 지금 스레드가 도는 코어 종류 — 0 = P, 1 = E, 2 = LP-E. 표가 없거나(비Windows) 모르는 코어면 None.
pub fn current_core_kind() -> Option<usize> {
    init();
    let (group, number) = os::current_processor()?;
    map()?.kind(group, number).map(|k| match k {
        CoreKind::Performance => 0,
        CoreKind::Efficiency => 1,
        CoreKind::LowPowerEfficiency => 2,
    })
}

/// 측정 도구용: P 코어 정책이 고르는 논리 프로세서 수(0이면 이 기계에서 P 코어 정책은 `skipped`).
pub fn p_core_count() -> usize {
    init();
    TABLES.get().map_or(0, |t| t.p_set_ids.len())
}

/// 이 기계의 코어 구성 한 줄(측정 도구 출력용): 종류별 논리 프로세서 수와 P 코어 CPU set 수(0이면 P 코어 CPU set 정책은 `skipped`).
pub fn describe_cores() -> String {
    let cpus = os::cpu_sets();
    let kinds = classify(&cpus);
    let count = |k| kinds.iter().filter(|x| **x == k).count();
    let mut classes: Vec<u8> = cpus.iter().map(|c| c.efficiency_class).collect();
    classes.sort_unstable();
    classes.dedup();
    format!(
        "논리 {} = P {} · E {} · LP-E {} (효율 등급 {:?}, P 코어 CPU set {}개)",
        cpus.len(),
        count(CoreKind::Performance),
        count(CoreKind::Efficiency),
        count(CoreKind::LowPowerEfficiency),
        classes,
        performance_set_ids(&cpus).len()
    )
}
