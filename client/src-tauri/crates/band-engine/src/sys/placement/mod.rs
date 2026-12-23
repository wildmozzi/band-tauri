//! 하이브리드 CPU(P/E/LP-E) 코어 배치 기록(P1-21 1단계, 근거: `docs/overhaul/cpu-quiet-2026-11-17.md` 4절 2번).
//!
//! 코어 고정 없이 실행하면 같은 코드가 워커 CPU 1.6~2배로 갈렸다(워커·수신 스레드가 느린 코어에 놓인 모양). 어느 스레드가
//! 어느 종류 코어에서 도는지 먼저 기록한다:
//! - 엔진 시작(제어 평면) 때 한 번 `GetSystemCpuSetInformation`으로 논리 프로세서 → 코어 종류 표를 만든다(`init`, 할당 있음).
//! - 워커 반복·수신 루프 깨어남마다 `GetCurrentProcessorNumberEx`(사용자 모드, 시스템콜·할당 없음)로 지금 코어를 읽어 종류별
//!   카운터(원자값)를 올린다(`PlacementCounts::sample`). **RT 콜백에서는 부르지 않는다.**
//! - 결과는 `EngineStats.corePlacement`(스레드별 표본 수·종류별 비율). 비Windows·표를 못 만든 기계는 `None`.
//!
//! 종류 판정(`classify`): 효율 등급(`EfficiencyClass`)이 가장 높은 것 = P. 나머지 중 P와 마지막 단계 캐시(LLC)를 함께 쓰는 것 = E,
//! 따로 쓰는 것 = LP-E(Intel Core Ultra의 저전력 섬 — 225H에서 LP 12·13, 효율 등급은 E와 같은 0). 등급이 하나뿐이면(하이브리드
//! 아님) 모두 P다. 단 LP-E는 **P와 LLC를 함께 쓰는 E 클러스터가 있거나, P와 따로 쓰는 섬이 둘 이상일 때만** 나온다 — 비P 코어가
//! P와 다른 LLC 섬 하나에만 있는 구성(예: Lunar Lake 4P + 4LP-E, P/E가 CCX로 갈린 AMD Zen5/Zen5c)은 그 섬을 E로 센다.
//! LLC·효율 등급만으로는 "저전력 섬"과 "따로 떨어진 E 클러스터"를 가를 수 없어서다(#191 리뷰 L3).
//!
//! 스레드 정책(P1-21 2단계): 워커·수신 스레드가 시작할 때 한 번(`apply_thread_policy`, 루프 앞) 아래 둘을 옵션에 따라 건다.
//! - HighQoS: `SetThreadInformation(ThreadPowerThrottling)`으로 실행 속도 전원 조절(EcoQoS)을 끈다. 스케줄러는 여전히 코어를
//!   자유롭게 고른다.
//! - P 코어 CPU set: `SetThreadSelectedCpuSets`로 효율 등급이 가장 높은 코어 집합을 고른다. **"선호"가 아니다** — 이 OS에서
//!   스레드는 고른 집합 안에 머문다(P 코어가 가득 차도 빈 E 코어로 넘어가지 않는다. 확인: PR #245 리뷰 H1, 바쁜 스레드 8개가
//!   P 4개에 묶여 P 비율 100%). affinity 마스크와 API가 다를 뿐 효과는 고정에 가깝다. 그래서 P 코어를 같거나 높은 우선순위
//!   부하(DAW 등 다른 MMCSS "Pro Audio" 스레드)가 채우면 정책이 없을 때보다 밀릴 수 있다 — 그 상황은 재지 않았다.
//!   하이브리드가 아니거나 물리 P 코어가 4개 미만이면 걸지 않는다(`skipped`).
//!
//! P 코어 정책은 넷 중 하나다(`PCoreMode`, P1-21 3단계 ② — "고정" 대신 "우선 배치"가 되는 방식을 옵션으로 넣어 교차 측정한다):
//! - `Off`: 걸지 않는다(기본).
//! - `Pin`(고정): 위 P 코어 CPU set. 2단계의 방식.
//! - `Prefer`(선호 힌트, 2안): `SetThreadIdealProcessorEx`로 P 코어 하나를 선호 프로세서로 알린다. 문서상 "스케줄러에 주는
//!   힌트"이고 보장이 아니다 — 스레드는 다른 코어로 옮겨질 수 있다. CPU set은 걸지 않는다(문서는 CPU set을 "soft"라고 하지만 이
//!   OS에서 실제로는 집합 안에 머문다 — 위 확인). 스레드마다 다른 P 코어를 돌아가며 고른다(`next_ideal`).
//! - `Adaptive`(조건부 고정, 3안): `Pin`처럼 묶고, 끊김·기상 지연이 늘면 풀고(`SetThreadSelectedCpuSets(NULL, 0)`) 안정되면
//!   다시 묶는다. 판단은 워커가 반복 끝에서(`pin_adapt` — 순수 상태 기계), 적용은 각 스레드가 자기 자신에게
//!   (`PolicySlot::sync_adaptive`) 한다. RT 콜백 스레드는 대상이 아니다.
//!
//! 기본값(P1-21 3단계, 사용자 결정 2026-11-21): **HighQoS는 켬, P 코어 정책은 끔**(실험 옵션). 바꾸는 길은 둘: 엔진 설정
//! `EngineConfig.threadPolicy`(오디오 설정 — 없으면 기본값)와 환경변수 `BAND_THREAD_POLICY`(있으면 설정보다 우선 — 제품
//! 빌드에서도 읽는다). 환경변수 값은 `+`로 잇는 낱말이다: `highqos`, 그리고 P 코어 정책 `pin`(옛 이름 `pcores`) | `prefer` |
//! `adaptive` 중 하나 — 예: `highqos+prefer`. `off`는 전부 끔, `both`는 `highqos+pin`. 값은 **정확히 그 조합**이다: `off`는
//! 기본 켬인 HighQoS도 끄고, `pin`은 HighQoS 없이 P 코어만 건다. 측정: `docs/overhaul/core-placement-2026-11-20.md`.
//! 걸 수 없는 환경에서는 **조용히 끔과 같게** 돈다: 비Windows는 OS 호출을 하지 않고 보고는 null, Windows에서 호출이 실패하면
//! (`ThreadPowerThrottling`을 모르는 Windows 10 1709 이전 등) 무시하고 기본 스케줄링으로 돌며 결과 `failed`만
//! `EngineStats.threadPolicy`(진단 내보내기 포함)에 남긴다 — 로그는 프로세스당 한 번. RT 콜백 스레드에는 걸지 않는다.

//! 파일 나눔(#309 L2): 코어 종류 판정 `topology`, 정책 해석·적용 `policy`, 조건부 고정의 판단기 `adaptive`, 배치 카운터
//! `counters`, OS 호출 `os`. 바깥이 쓰는 이름은 여기서 다시 내보낸다(`crate::sys::placement::…` 경로는 그대로다). 엔진 시작 때
//! 한 번 만드는 코어 표(`TABLES`)와 측정 도구용 함수(`test-support`)는 여기 있다.

use std::sync::OnceLock;

mod adaptive;
mod counters;
mod os;
mod policy;
mod topology;

pub(crate) use counters::{CorePlacementStats, PlacementCounts, PlacementWindow};
pub(crate) use policy::{apply_thread_policy, PolicyRequest, PolicySlot, ThreadPolicyStats};
// 바깥의 단위 시험만 쓰는 이름(`diag`·`engine` 시험이 보고값을 만들어 견준다).
#[cfg(test)]
pub(crate) use counters::ThreadPlacement;
#[cfg(test)]
pub(crate) use policy::{PCoreMode, PolicyResult, ThreadPolicy, POLICY_ENV};

use topology::{performance_procs, performance_set_ids, CoreKind, CoreMap};
#[cfg(any(test, feature = "test-support"))]
use policy::parse_policy;
#[cfg(any(test, feature = "test-support"))]
use topology::{classify, mask_without_lpe};

/// 엔진 시작 때 한 번 만드는 표: 코어 종류 표(없으면 None), P 코어 CPU set ID(하이브리드가 아니면 빈 목록), 그리고 같은
/// P 코어들의 논리 프로세서 (그룹, 번호)(선호 힌트가 돌아가며 고르는 순서 — `performance_procs`).
struct Tables {
    map: Option<CoreMap>,
    p_set_ids: Vec<u32>,
    p_procs: Vec<(u16, u8)>,
}

static TABLES: OnceLock<Tables> = OnceLock::new();

/// 측정 도구용 코어 고정(P1-21b, ADR D6): 이 프로세스(이후 만드는 스레드 포함)를 친화성 마스크 `mask`(그룹 0)에 묶는다.
/// `None`이면 LP-E를 뺀 P+E(`mask_without_lpe`) — `cpu-quiet-2026-11-17.md`의 `start /affinity FFF`(225H)를 기계마다 자동으로.
/// 반환: 적용한 마스크. 제품 빌드에는 없다(측정 빌드 `test-support`).
#[cfg(any(test, feature = "test-support"))]
pub fn pin_process(mask: Option<u64>) -> Result<u64, String> {
    let mask = match mask {
        Some(m) => m,
        None => mask_without_lpe(&os::cpu_sets()).ok_or("코어 표를 만들 수 없다(비Windows·프로세서 그룹 둘 이상)")?,
    };
    os::set_process_affinity(mask)?;
    Ok(mask)
}

/// 코어 표를 만든다(처음 한 번, 이후는 아무것도 안 함). 엔진 시작·워커/수신 스레드가 루프 **앞**에서 부른다 — 표본 함수는
/// 표가 없으면 세지 않을 뿐 만들지 않는다(반복 안 할당 0, 엔진 ⑧ 후속).
pub(crate) fn init() {
    TABLES.get_or_init(|| {
        let cpus = os::cpu_sets();
        let map = CoreMap::from_entries(&cpus);
        let p_set_ids = performance_set_ids(&cpus);
        let p_procs = performance_procs(&cpus);
        if let Some(m) = &map {
            let count = |k| m.kinds.iter().filter(|x| **x == Some(k)).count();
            log::info!(
                "코어 표: P {} · E {} · LP-E {} (P 코어 CPU set {}개)",
                count(CoreKind::Performance),
                count(CoreKind::Efficiency),
                count(CoreKind::LowPowerEfficiency),
                p_set_ids.len()
            );
        }
        Tables { map, p_set_ids, p_procs }
    });
}

fn map() -> Option<&'static CoreMap> {
    TABLES.get().and_then(|t| t.map.as_ref())
}

/// 측정 도구용(`examples/policy_matrix.rs`의 부하 생성기·soft 확인 프로브): 지금 스레드에 `BAND_THREAD_POLICY` 문법의 정책을
/// 엔진 스레드와 같은 경로로 건다. 돌려주는 값은 적용 결과 JSON(`{"highQos":…,"pCores":…}`, 비Windows는 `null`).
/// 조건부 고정(`adaptive`)은 여기서는 처음 묶기까지만 한다(판단기는 엔진 워커에만 있다).
#[cfg(any(test, feature = "test-support"))]
pub fn apply_policy_to_current_thread(policy: &str) -> Result<String, String> {
    let choice = parse_policy(policy).ok_or_else(|| format!("모르는 정책 값: {policy}"))?;
    let slot = PolicySlot::requested(&PolicyRequest::for_engine(choice));
    apply_thread_policy(&slot);
    serde_json::to_string(&slot.stats()).map_err(|e| e.to_string())
}

/// 측정 도구용: 지금 스레드가 도는 코어 종류 — 0 = P, 1 = E, 2 = LP-E. 표가 없거나(비Windows) 모르는 코어면 None.
#[cfg(any(test, feature = "test-support"))]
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
#[cfg(any(test, feature = "test-support"))]
pub fn p_core_count() -> usize {
    init();
    TABLES.get().map_or(0, |t| t.p_set_ids.len())
}

/// 이 기계의 코어 구성 한 줄(측정 도구 출력용): 종류별 논리 프로세서 수와 P 코어 CPU set 수(0이면 P 코어 CPU set 정책은 `skipped`).
#[cfg(any(test, feature = "test-support"))]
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

#[cfg(test)]
mod tests;
