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

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};

use serde::Serialize;

use band_dsp::config::ThreadPolicyConfig;

use super::pin_adapt::{AdaptivePin, AdaptiveStats, Collector, Decider};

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
    kinds: Vec<Option<CoreKind>>,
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

/// 엔진 시작 때 한 번 만드는 표: 코어 종류 표(없으면 None), P 코어 CPU set ID(하이브리드가 아니면 빈 목록), 그리고 같은
/// P 코어들의 논리 프로세서 (그룹, 번호)(선호 힌트가 돌아가며 고르는 순서 — `performance_procs`).
struct Tables {
    map: Option<CoreMap>,
    p_set_ids: Vec<u32>,
    p_procs: Vec<(u16, u8)>,
}

static TABLES: OnceLock<Tables> = OnceLock::new();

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

/// 엔진 하나가 워커·수신 스레드에 걸 정책(P1-21). 이 타입의 `Default`는 **정책 없음**(둘 다 꺼짐 — 스레드는 OS 호출 없이
/// 돈다)이고, 엔진 없이 따로 여는 `Net::start`(시험·프로브)가 쓴다. **엔진의 기본값은 여기가 아니라
/// `ThreadPolicyConfig::default()`**(HighQoS 켬, P 코어 끔)다 — 엔진 시작이 설정에서 이 타입으로 옮긴다(`PolicyRequest::for_config`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct PolicyChoice {
    pub(crate) high_qos: bool,
    pub(crate) p_cores: PCoreMode,
}

/// 설정 → 정책: `high_qos`는 그대로, P 코어 정책은 옛 필드(`prefer_p_cores`)까지 풀어서(`ThreadPolicyConfig::p_core_mode`).
impl From<ThreadPolicyConfig> for PolicyChoice {
    fn from(t: ThreadPolicyConfig) -> Self {
        Self { high_qos: t.high_qos, p_cores: t.p_core_mode() }
    }
}

/// P 코어 정책(파일 머리 주석). 설정의 타입 그대로다(#309 L3 — 전에는 같은 뜻의 열거형이 여기 한 벌 더 있었다).
/// `EngineStats.threadPolicy.pCoreMode`로 나간다.
pub(crate) use band_dsp::config::PCoreMode;

/// 원자 칸(`PolicySlot.want_p_cores`)에 넣는 번호. 설정 타입의 선언 순서에 기대지 않게 여기서 정한다.
fn p_core_code(m: PCoreMode) -> u8 {
    match m {
        PCoreMode::Off => 0,
        PCoreMode::Pin => 1,
        PCoreMode::Prefer => 2,
        PCoreMode::Adaptive => 3,
    }
}

fn p_core_from_code(v: u8) -> PCoreMode {
    match v {
        1 => PCoreMode::Pin,
        2 => PCoreMode::Prefer,
        3 => PCoreMode::Adaptive,
        _ => PCoreMode::Off,
    }
}

/// 환경변수 `BAND_THREAD_POLICY` 이름(제품 빌드에서도 읽는다 — 설정 화면 없이 켜고 끄는 수단, PR #245 리뷰 H2).
pub(crate) const POLICY_ENV: &str = "BAND_THREAD_POLICY";

/// `BAND_THREAD_POLICY` 값 → 정책(대소문자·공백 무시). `+`로 이은 낱말:
/// - `highqos`(옛 이름 `qos`) — HighQoS.
/// - P 코어 정책 하나: `pin`(옛 이름 `pcores`) | `prefer` | `adaptive`.
/// - `off`(혼자만) — 전부 끔. `both`(혼자만) — `highqos+pin`.
///
/// 그래서 2단계의 값 `off` | `highqos` | `pcores` | `both`(와 측정 도구의 `qos`·`qos+pcores`)는 뜻이 그대로다. 모르는 낱말·빈 값·
/// P 코어 정책 둘 이상·`off`/`both`를 다른 낱말과 이은 값은 None(설정을 따른다 — 설정도 없으면 엔진 기본값).
/// 값은 정확히 그 조합이다(기본값에 더하는 것이 아니다): `off` = HighQoS도 끔, `prefer` = 선호 힌트만(HighQoS 끔).
pub(crate) fn parse_policy(v: &str) -> Option<PolicyChoice> {
    let v = v.trim().to_ascii_lowercase();
    match v.as_str() {
        "off" => return Some(PolicyChoice::default()),
        "both" => return Some(PolicyChoice { high_qos: true, p_cores: PCoreMode::Pin }),
        "" => return None,
        _ => {}
    }
    let mut c = PolicyChoice::default();
    let mut mode: Option<PCoreMode> = None;
    for word in v.split('+') {
        let m = match word.trim() {
            "highqos" | "qos" if !c.high_qos => {
                c.high_qos = true;
                continue;
            }
            "pin" | "pcores" => PCoreMode::Pin,
            "prefer" => PCoreMode::Prefer,
            "adaptive" => PCoreMode::Adaptive,
            _ => return None,
        };
        if mode.replace(m).is_some() {
            return None;
        }
    }
    c.p_cores = mode.unwrap_or_default();
    Some(c)
}

/// 엔진 설정(`EngineConfig.threadPolicy`, 없으면 호출자가 기본값을 넣는다)과 환경변수로 정책을 정한다: 환경변수가 유효하면
/// 그것이 이기고, 아니면 설정. 엔진 시작(제어 평면)에서 한 번 부른다.
pub(crate) fn resolve_policy(config: PolicyChoice, env: Option<&str>) -> PolicyChoice {
    env.and_then(parse_policy).unwrap_or(config)
}

/// 엔진 시작 때의 정책: 설정 + 실제 환경변수. 환경변수가 설정을 바꿨으면 로그에 남긴다.
pub(crate) fn policy_for_engine(config: PolicyChoice) -> PolicyChoice {
    let env = std::env::var(POLICY_ENV).ok();
    let p = resolve_policy(config, env.as_deref());
    match env.as_deref() {
        Some(v) if parse_policy(v).is_none() && !v.trim().is_empty() => {
            log::warn!("{POLICY_ENV}={v}: 모르는 값이라 설정을 따른다(off | highqos | pin | prefer | adaptive | highqos+pin(=both) | highqos+prefer | highqos+adaptive)")
        }
        Some(v) if p != config => log::info!("{POLICY_ENV}={v}: 엔진 설정의 스레드 정책을 덮어쓴다 → {p:?}"),
        _ => {}
    }
    p
}

/// 정책 한 항목의 적용 결과(`EngineStats.threadPolicy.*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PolicyResult {
    /// 스레드가 아직 정책을 적용하기 전이다(시작 직후 잠깐).
    Pending,
    /// 옵션이 꺼져 있다(P 코어의 기본, HighQoS는 사용자가 껐을 때). OS 호출을 하지 않았다.
    Off,
    /// OS 호출 성공.
    Applied,
    /// OS 호출 실패(무시하고 기본 스케줄링으로 돈다).
    Failed,
    /// P 코어 정책만: 걸 코어가 없어 걸지 않았다(하이브리드 아님·표 없음·물리 P 코어 4개 미만).
    Skipped,
    /// 조건부 고정(3안)만: 지금은 풀려 있다(끊김·기상 지연이 늘어 풀었고, 안정되면 다시 `applied`가 된다).
    Released,
}

impl PolicyResult {
    fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Off,
            2 => Self::Applied,
            3 => Self::Failed,
            4 => Self::Skipped,
            5 => Self::Released,
            _ => Self::Pending,
        }
    }
}

/// 스레드 하나에 적용한 정책(`EngineStats.threadPolicy.worker` / `.netRecv`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThreadPolicy {
    pub(crate) high_qos: PolicyResult,
    pub(crate) p_cores: PolicyResult,
}

/// `EngineStats.threadPolicy`: 워커와 네트워크 수신 스레드(네트워크 없이 시작했으면 None)의 적용 결과, 이 엔진이 고른 P 코어
/// 정책, 조건부 고정이면 그 상태(아니면 None).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ThreadPolicyStats {
    pub(crate) worker: ThreadPolicy,
    pub(crate) net_recv: Option<ThreadPolicy>,
    pub(crate) p_core_mode: PCoreMode,
    pub(crate) adaptive: Option<AdaptiveStats>,
}

impl ThreadPolicyStats {
    /// "상태가 바뀌었는가"를 견줄 때 쓰는 값: 창마다 흔들리는 P 코어 바쁨 추정(`adaptive.pBusyPct`)을 뺀다. 진단 타임라인은
    /// 이 값이 바뀐 줄에만 `threadPolicy`를 넣는다 — 조건부 고정이어도 풀거나 묶은 때에만 줄이 늘게.
    pub(crate) fn state_key(&self) -> Self {
        Self { adaptive: self.adaptive.map(|a| AdaptiveStats { p_busy_pct: None, ..a }), ..*self }
    }
}

/// 엔진 하나의 정책 요청: 고른 정책과, 조건부 고정이면 워커·수신 스레드가 함께 보는 공유 상태. 엔진이 스레드를 만들기 전에
/// 한 번 만들어(`for_engine`) 워커 슬롯과 수신 슬롯에 같은 것을 넘긴다. `Default`는 정책 없음.
#[derive(Debug, Clone, Default)]
pub(crate) struct PolicyRequest {
    pub(crate) choice: PolicyChoice,
    adaptive: Option<Arc<AdaptivePin>>,
}

impl PolicyRequest {
    pub(crate) fn for_engine(choice: PolicyChoice) -> Self {
        Self { choice, adaptive: (choice.p_cores == PCoreMode::Adaptive).then(Arc::default) }
    }

    /// 엔진 시작 때: 설정(`EngineConfig.thread_policy`, 없으면 기본 — HighQoS 켬, P 코어 끔) + 환경변수 `BAND_THREAD_POLICY`.
    /// 스레드를 만들기 전에 한 번 부른다.
    pub(crate) fn for_config(config: Option<ThreadPolicyConfig>) -> Self {
        Self::for_engine(policy_for_engine(config.unwrap_or_default().into()))
    }
}

/// 조건부 고정에서 이 스레드의 지금 상태(`PolicySlot.pin_state`).
const PIN_NOT_LIVE: u8 = 0;
const PIN_PINNED: u8 = 1;
const PIN_RELEASED: u8 = 2;

/// 스레드 하나의 정책: 엔진이 스레드를 만들기 전에 정한 요청(`requested`)과, 그 스레드가 적는 적용 결과(원자값).
#[derive(Debug, Default)]
pub(crate) struct PolicySlot {
    want_high_qos: AtomicBool,
    want_p_cores: AtomicU8,
    high_qos: AtomicU8,
    p_cores: AtomicU8,
    /// 조건부 고정의 공유 상태(그 정책일 때만 Some).
    adaptive: Option<Arc<AdaptivePin>>,
    /// 조건부 고정에서 이 스레드가 지금 묶여 있는지. 처음 묶기가 성공했을 때만 살아난다(`PIN_NOT_LIVE`면 `sync_adaptive`는
    /// 아무것도 하지 않는다 — 걸 코어가 없거나 실패한 스레드를 풀고 묶지 않는다).
    pin_state: AtomicU8,
}

impl PolicySlot {
    /// 이 정책을 걸 슬롯(스레드를 만들기 전에). `Default`는 둘 다 꺼짐이다.
    pub(crate) fn requested(req: &PolicyRequest) -> Self {
        Self {
            want_high_qos: AtomicBool::new(req.choice.high_qos),
            want_p_cores: AtomicU8::new(p_core_code(req.choice.p_cores)),
            adaptive: req.adaptive.clone(),
            ..Default::default()
        }
    }

    fn choice(&self) -> PolicyChoice {
        PolicyChoice { high_qos: self.want_high_qos.load(Ordering::Relaxed), p_cores: p_core_from_code(self.want_p_cores.load(Ordering::Relaxed)) }
    }

    /// 이 슬롯이 요청받은 P 코어 정책(`EngineStats.threadPolicy.pCoreMode`).
    pub(crate) fn p_core_mode(&self) -> PCoreMode {
        self.choice().p_cores
    }

    /// 조건부 고정의 상태(그 정책이 아니면 None).
    pub(crate) fn adaptive_stats(&self) -> Option<AdaptiveStats> {
        self.adaptive.as_ref().map(|a| a.stats())
    }

    fn store(&self, p: ThreadPolicy) {
        self.high_qos.store(p.high_qos as u8, Ordering::Relaxed);
        self.p_cores.store(p.p_cores as u8, Ordering::Relaxed);
        if self.adaptive.is_some() && p.p_cores == PolicyResult::Applied {
            self.pin_state.store(PIN_PINNED, Ordering::Relaxed);
        }
    }

    /// 조건부 고정(3안): 판단(`AdaptivePin`)이 바라는 상태와 이 스레드의 상태가 다르면 맞춘다. **자기 스레드에서** 부른다 —
    /// 워커는 반복마다, 수신 스레드는 패킷마다. 평소 비용은 분기 하나(다른 정책) 또는 원자값 읽기 둘(조건부 고정)이고, OS 호출은
    /// 상태가 바뀌는 순간에만 한 번 한다(할당·락·로그 없음). RT 콜백에서는 부르지 않는다.
    #[inline]
    pub(crate) fn sync_adaptive(&self) {
        let Some(a) = &self.adaptive else { return };
        let state = self.pin_state.load(Ordering::Relaxed);
        if state == PIN_NOT_LIVE || (state == PIN_PINNED) == a.want_pinned() {
            return;
        }
        let ids = TABLES.get().map(|t| t.p_set_ids.as_slice()).unwrap_or(&[]);
        self.resync(a.want_pinned(), ids, os::select_cpu_sets, os::clear_cpu_sets);
    }

    /// `sync_adaptive`의 느린 길(OS 호출은 인자 — 시험이 넣는다). 실패해도 상태는 바란 쪽으로 넘긴다(반복마다 다시 부르지 않게).
    /// 결과만 `failed`로 남는다.
    #[cold]
    fn resync(&self, want_pinned: bool, p_ids: &[u32], select_sets: impl FnOnce(&[u32]) -> bool, clear_sets: impl FnOnce() -> bool) {
        let result = match (want_pinned, if want_pinned { select_sets(p_ids) } else { clear_sets() }) {
            (_, false) => PolicyResult::Failed,
            (true, true) => PolicyResult::Applied,
            (false, true) => PolicyResult::Released,
        };
        self.pin_state.store(if want_pinned { PIN_PINNED } else { PIN_RELEASED }, Ordering::Relaxed);
        self.p_cores.store(result as u8, Ordering::Relaxed);
    }

    /// 조건부 고정의 판단기(워커가 루프 앞에서 한 번 만든다 — `apply_thread_policy` 뒤). 그 정책이 아니거나 이 스레드의 처음
    /// 묶기가 되지 않았으면(`skipped`·`failed`) None. 판단기는 워커에만 있으므로, 워커는 묶이지 못하고 수신 스레드만 묶인 경우
    /// 수신 스레드는 판단 없이 계속 묶여 있다(두 스레드가 같은 코어 표를 써서 실제로는 둘 다 되거나 둘 다 안 된다 — #258 리뷰 L4).
    pub(crate) fn adaptive_driver(&self, now: std::time::Instant, xruns_total: u64) -> Option<AdaptiveDriver> {
        let shared = self.adaptive.clone()?;
        (self.pin_state.load(Ordering::Relaxed) == PIN_PINNED).then(|| AdaptiveDriver {
            shared,
            decider: Decider::default(),
            window: Collector::new(now, xruns_total),
            busy: PBusy::new(TABLES.get().map(|t| t.p_procs.as_slice()).unwrap_or(&[])),
            #[cfg(test)]
            fixed_busy: None,
        })
    }

    /// 보고값. 비Windows는 None(정책이 Windows 전용).
    pub(crate) fn stats(&self) -> Option<ThreadPolicy> {
        cfg!(windows).then(|| ThreadPolicy {
            high_qos: PolicyResult::from_u8(self.high_qos.load(Ordering::Relaxed)),
            p_cores: PolicyResult::from_u8(self.p_cores.load(Ordering::Relaxed)),
        })
    }
}

/// 조건부 고정의 판단기: 워커가 반복마다 관측을 올리고(`note_*`), 1초 창이 차면 판단해 공유 상태에 적는다(`tick`).
/// 워커 스레드만 만지는 지역 값이다(반복 안 할당 없음 — 버퍼는 만들 때 잡는다).
#[derive(Debug)]
pub(crate) struct AdaptiveDriver {
    shared: Arc<AdaptivePin>,
    decider: Decider,
    window: Collector,
    busy: PBusy,
    /// 시험 전용: 판단에 넣을 P 코어 바쁨을 고정한다. OS 조회는 그대로 해서 할당·시스템콜 경로는 지나가되, 판단은 실제 기계
    /// 상태에 좌우되지 않게 한다(#258 재리뷰 M2).
    #[cfg(test)]
    fixed_busy: Option<Option<u8>>,
}

impl AdaptiveDriver {
    /// 수면에서 깬 뒤: 요청보다 늦게 깬 양.
    #[inline]
    pub(crate) fn note_wake(&mut self, overshoot: std::time::Duration) {
        self.window.note_wake(overshoot);
    }

    /// 반복 본문 하나가 끝난 뒤: 본문 시간과 지금 시각, RT 콜백이 올린 누적 xrun(원자값을 읽은 값). 창이 찼으면 판단한다
    /// (그때만 P 코어 바쁨 추정 — 시스템콜 하나).
    #[inline]
    pub(crate) fn tick(&mut self, body: std::time::Duration, now: std::time::Instant, xruns_total: u64) {
        self.window.note_body(body);
        let busy = &mut self.busy;
        #[cfg(test)]
        let fixed = self.fixed_busy;
        let sample = || {
            let got = busy.sample();
            #[cfg(test)]
            if let Some(f) = fixed {
                return f;
            }
            got
        };
        if let Some(w) = self.window.roll(now, xruns_total, sample) {
            let v = self.decider.step(w);
            self.shared.publish(v, w.p_busy_pct);
        }
    }
}

/// P 코어 포화 추정(조건부 고정의 신호 ③): P 코어 논리 프로세서들의 **유휴 스레드 사이클**(`QueryIdleProcessorCycleTimeEx`)
/// 증분을 TSC 증분으로 나눠 "바쁜 비율"을 낸다(P 코어 평균, %). 창마다 한 번(1초) 워커가 부른다 — 시스템콜 하나, 할당 없음
/// (버퍼는 `new`에서 잡는다). x86_64 Windows이고 P 코어가 모두 프로세서 그룹 하나에 있을 때만 값을 낸다(아니면 None — 그때
/// 판단은 xrun·멈칫과 기다림만으로 한다).
#[derive(Debug)]
pub(crate) struct PBusy {
    /// P 코어 논리 프로세서 번호(그룹 `group` 안).
    numbers: Vec<u8>,
    group: u16,
    /// 그룹의 프로세서별 유휴 사이클(지금·직전). 길이 = 그룹의 논리 프로세서 수.
    cur: Vec<u64>,
    prev: Vec<u64>,
    prev_tsc: Option<u64>,
}

impl PBusy {
    pub(crate) fn new(p_procs: &[(u16, u8)]) -> Self {
        let group = p_procs.first().map_or(0, |p| p.0);
        let one_group = !p_procs.is_empty() && p_procs.iter().all(|p| p.0 == group);
        let len = if one_group { os::idle_cycles_len(group) } else { 0 };
        let numbers: Vec<u8> = if len > 0 { p_procs.iter().map(|p| p.1).filter(|&n| (n as usize) < len).collect() } else { Vec::new() };
        let mut s = Self { numbers, group, cur: vec![0; len], prev: vec![0; len], prev_tsc: None };
        // 기준점(첫 창은 여기부터 잰다)
        s.sample();
        s
    }

    /// 직전 호출 뒤 구간의 P 코어 바쁨(%). 처음 호출·못 읽음·지원 안 함은 None.
    pub(crate) fn sample(&mut self) -> Option<u8> {
        if self.numbers.is_empty() {
            return None;
        }
        let tsc = super::cpu::tsc_now()?;
        if !os::idle_cycles(self.group, &mut self.cur) {
            return None;
        }
        let out = self.prev_tsc.and_then(|t0| p_busy_pct(&self.cur, &self.prev, &self.numbers, tsc.checked_sub(t0)?));
        std::mem::swap(&mut self.cur, &mut self.prev);
        self.prev_tsc = Some(tsc);
        out
    }
}

/// 유휴 사이클 증분 → P 코어 평균 바쁨(%). `tsc_delta`가 0이면 None. 유휴 증분이 TSC 증분을 넘으면(읽는 시점 차이) 0%로 자른다.
fn p_busy_pct(cur: &[u64], prev: &[u64], numbers: &[u8], tsc_delta: u64) -> Option<u8> {
    if tsc_delta == 0 || numbers.is_empty() {
        return None;
    }
    let idle: f64 = numbers
        .iter()
        .map(|&n| {
            let d = cur[n as usize].saturating_sub(prev[n as usize]);
            (d as f64 / tsc_delta as f64).min(1.0)
        })
        .sum();
    Some(((1.0 - idle / numbers.len() as f64) * 100.0).round().clamp(0.0, 100.0) as u8)
}

/// 선호 힌트(2안)가 다음에 고를 P 코어 논리 프로세서: 목록을 돌아가며 하나씩(프로세스 전체 카운터 — 한 프로세스의 엔진 스레드들이
/// 서로 다른 P 코어를 선호하게).
fn next_ideal(p_procs: &[(u16, u8)]) -> Option<(u16, u8)> {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    (!p_procs.is_empty()).then(|| p_procs[NEXT.fetch_add(1, Ordering::Relaxed) % p_procs.len()])
}

/// 적용에 쓰는 OS 호출 묶음(시험이 실패 경로·호출 여부를 넣는다).
struct OsCalls<Q, S, I> {
    disable_throttling: Q,
    select_sets: S,
    set_ideal: I,
}

/// 정책과 P 코어 목록으로 적용하고 결과를 낸다. 꺼진 항목은 OS를 부르지 않는다.
/// P 코어 정책: 고정·조건부 고정은 CPU set(`p_ids`), 선호 힌트는 선호 프로세서 하나(`ideal`). 걸 코어가 없으면 `skipped`.
fn apply_with<Q, S, I>(choice: PolicyChoice, p_ids: &[u32], ideal: Option<(u16, u8)>, os: OsCalls<Q, S, I>) -> ThreadPolicy
where
    Q: FnOnce() -> bool,
    S: FnOnce(&[u32]) -> bool,
    I: FnOnce(u16, u8) -> bool,
{
    let done = |ok: bool| if ok { PolicyResult::Applied } else { PolicyResult::Failed };
    ThreadPolicy {
        high_qos: if choice.high_qos { done((os.disable_throttling)()) } else { PolicyResult::Off },
        p_cores: match choice.p_cores {
            PCoreMode::Off => PolicyResult::Off,
            PCoreMode::Pin | PCoreMode::Adaptive if p_ids.is_empty() => PolicyResult::Skipped,
            PCoreMode::Pin | PCoreMode::Adaptive => done((os.select_sets)(p_ids)),
            PCoreMode::Prefer => match ideal {
                None => PolicyResult::Skipped,
                Some((group, number)) => done((os.set_ideal)(group, number)),
            },
        },
    }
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

/// 지금 스레드에 `slot`이 요청한 정책을 적용하고 결과를 `slot`에 적는다. 스레드 시작 때 한 번, 루프 앞에서(시스템콜·로그
/// 있음 — RT 콜백에서 부르지 않는다). 둘 다 꺼져 있으면 OS 호출이 없다 — 스레드는 이 정책이 없던 때와 똑같이 돈다.
/// 실패해도 스레드는 그대로 돈다(결과 `failed`만 남는다).
pub(crate) fn apply_thread_policy(slot: &PolicySlot) {
    init();
    // 정책은 Windows 전용이다 — 다른 OS에서는 걸지도, 실패로 적지도 않는다(보고는 null).
    if !cfg!(windows) {
        return;
    }
    let (ids, procs) = TABLES.get().map(|t| (t.p_set_ids.as_slice(), t.p_procs.as_slice())).unwrap_or((&[], &[]));
    let ideal = if slot.p_core_mode() == PCoreMode::Prefer { next_ideal(procs) } else { None };
    apply_to_slot(slot, ids, ideal, OsCalls { disable_throttling: os::disable_power_throttling, select_sets: os::select_cpu_sets, set_ideal: os::set_ideal_processor });
}

/// `apply_thread_policy`의 본체(OS 호출은 인자 — 시험이 실패 경로를 넣는다). 실패는 여기서 삼킨다: 패닉·오류 반환 없이
/// 결과만 슬롯에 적고, 로그는 **프로세스당 한 번**만 남긴다 — HighQoS가 기본 켬이라 API가 없는 Windows에서는 엔진을 시작할
/// 때마다 스레드 둘이 실패하는데, 그때마다 경고를 쌓지 않는다.
fn apply_to_slot<Q, S, I>(slot: &PolicySlot, p_ids: &[u32], ideal: Option<(u16, u8)>, os: OsCalls<Q, S, I>)
where
    Q: FnOnce() -> bool,
    S: FnOnce(&[u32]) -> bool,
    I: FnOnce(u16, u8) -> bool,
{
    static LOGGED: AtomicBool = AtomicBool::new(false);
    let p = apply_with(slot.choice(), p_ids, ideal, os);
    if (p.high_qos == PolicyResult::Failed || p.p_cores == PolicyResult::Failed) && !LOGGED.swap(true, Ordering::Relaxed) {
        log::warn!("스레드 정책을 걸 수 없어 기본 스케줄링으로 돈다(무시, 이후 같은 실패는 로그 생략): {p:?}");
    }
    slot.store(p);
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

/// 스레드 하나의 코어 종류별 표본 수(원자값, 작성자는 그 스레드 하나).
#[derive(Debug, Default)]
pub(crate) struct PlacementCounts {
    p: AtomicU64,
    e: AtomicU64,
    lp_e: AtomicU64,
}

impl PlacementCounts {
    /// 지금 이 스레드가 도는 코어를 한 번 센다. 표가 없거나(비Windows·`init` 전) 모르는 코어면 세지 않는다. 할당·락 없음.
    #[inline]
    pub(crate) fn sample(&self) {
        let Some(m) = map() else { return };
        let Some((group, number)) = os::current_processor() else { return };
        self.add(m.kind(group, number));
    }

    fn add(&self, k: Option<CoreKind>) {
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

#[cfg(windows)]
mod os {
    use super::CpuSetEntry;
    use windows_sys::Win32::System::Kernel::PROCESSOR_NUMBER;
    use windows_sys::Win32::System::SystemInformation::{CpuSetInformation, GetSystemCpuSetInformation, SYSTEM_CPU_SET_INFORMATION};
    use windows_sys::Win32::System::Threading::GetCurrentProcessorNumberEx;

    /// 시스템의 CPU set 목록(실패하면 빈 목록). 할당 있음 — 엔진 시작 때만.
    pub(super) fn cpu_sets() -> Vec<CpuSetEntry> {
        let mut len = 0u32;
        // SAFETY: 길이만 묻는 호출(버퍼 null, 길이 0). 실패(버퍼 부족)가 정상이고 `len`에 필요한 바이트가 온다.
        unsafe { GetSystemCpuSetInformation(std::ptr::null_mut(), 0, &mut len, std::ptr::null_mut(), 0) };
        if len == 0 {
            return Vec::new();
        }
        // 항목은 가변 길이(`Size`)라 바이트 버퍼로 받는다. u64 정렬을 위해 u64 벡터로 잡는다.
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        // SAFETY: `buf`는 `len` 바이트 이상이다.
        let ok = unsafe { GetSystemCpuSetInformation(buf.as_mut_ptr().cast(), len, &mut len, std::ptr::null_mut(), 0) };
        if ok == 0 {
            return Vec::new();
        }
        let bytes = len as usize;
        let base = buf.as_ptr().cast::<u8>();
        let mut out = Vec::new();
        let mut off = 0usize;
        while off + std::mem::size_of::<u32>() * 2 <= bytes {
            // SAFETY: `off`는 OS가 채운 `bytes` 안의 항목 시작이다. 머리(Size·Type)를 먼저 읽고, 전체 구조체가 들어갈 때만 본문을 읽는다.
            let p = unsafe { base.add(off) }.cast::<SYSTEM_CPU_SET_INFORMATION>();
            let size = unsafe { std::ptr::addr_of!((*p).Size).read_unaligned() } as usize;
            if size == 0 {
                break;
            }
            if off + std::mem::size_of::<SYSTEM_CPU_SET_INFORMATION>() <= bytes {
                // SAFETY: 위에서 크기를 확인했다. `Type == CpuSetInformation`이면 공용체의 `CpuSet`이 유효하다.
                let info = unsafe { p.read_unaligned() };
                if info.Type == CpuSetInformation {
                    let c = unsafe { info.Anonymous.CpuSet };
                    // SAFETY: 플래그 공용체는 어느 쪽으로 읽어도 유효한 u8이다. 비트 1 = Allocated, 비트 2 = AllocatedToTargetProcess.
                    let flags = unsafe { c.Anonymous1.AllFlags };
                    out.push(CpuSetEntry {
                        id: c.Id,
                        group: c.Group,
                        number: c.LogicalProcessorIndex,
                        efficiency_class: c.EfficiencyClass,
                        llc: c.LastLevelCacheIndex,
                        core: c.CoreIndex,
                        allocated_elsewhere: flags & 0b10 != 0 && flags & 0b100 == 0,
                    });
                }
            }
            off += size;
        }
        out
    }

    /// 지금 스레드의 실행 속도 전원 조절(EcoQoS)을 끈다. 성공하면 true.
    pub(super) fn disable_power_throttling() -> bool {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadInformation, ThreadPowerThrottling, THREAD_POWER_THROTTLING_CURRENT_VERSION, THREAD_POWER_THROTTLING_EXECUTION_SPEED, THREAD_POWER_THROTTLING_STATE};
        // ControlMask에 실행 속도 비트를 켜고 StateMask에서 끈다 = "이 스레드는 전원 조절하지 않음"(HighQoS).
        let st = THREAD_POWER_THROTTLING_STATE { Version: THREAD_POWER_THROTTLING_CURRENT_VERSION, ControlMask: THREAD_POWER_THROTTLING_EXECUTION_SPEED, StateMask: 0 };
        // SAFETY: 현재 스레드 의사 핸들과 크기가 맞는 입력 구조체.
        unsafe { SetThreadInformation(GetCurrentThread(), ThreadPowerThrottling, std::ptr::addr_of!(st).cast(), std::mem::size_of::<THREAD_POWER_THROTTLING_STATE>() as u32) != 0 }
    }

    /// 지금 스레드가 고른 CPU set을 `ids`로 정한다. 스레드는 그 집합 안에 머문다(affinity 마스크와 API만 다르다). 성공하면 true.
    pub(super) fn select_cpu_sets(ids: &[u32]) -> bool {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadSelectedCpuSets};
        // SAFETY: 현재 스레드 의사 핸들과 `ids.len()`개의 유효한 u32 배열.
        unsafe { SetThreadSelectedCpuSets(GetCurrentThread(), ids.as_ptr(), ids.len() as u32) != 0 }
    }

    /// 지금 스레드가 고른 CPU set을 지운다(프로세스 기본값 — 이 앱은 걸지 않으므로 "제한 없음" — 으로 돌아간다). 문서:
    /// "If this is NULL, the API clears out any assignment, reverting to process default assignment if one is set." 성공하면 true.
    pub(super) fn clear_cpu_sets() -> bool {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadSelectedCpuSets};
        // SAFETY: 현재 스레드 의사 핸들, 목록 NULL·개수 0(문서가 정한 "지우기" 인자).
        unsafe { SetThreadSelectedCpuSets(GetCurrentThread(), std::ptr::null(), 0) != 0 }
    }

    /// 지금 스레드의 선호 프로세서(ideal processor)를 정한다. 문서: "provides a hint to the scheduler about the preferred
    /// processor for a thread. The scheduler runs the thread on the thread's ideal processor when possible." — 힌트이고 보장이 아니다.
    /// 스레드의 주 그룹도 그 프로세서의 그룹이 된다. 성공하면 true.
    pub(super) fn set_ideal_processor(group: u16, number: u8) -> bool {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadIdealProcessorEx};
        let n = PROCESSOR_NUMBER { Group: group, Number: number, Reserved: 0 };
        // SAFETY: 현재 스레드 의사 핸들과 유효한 입력 구조체. 이전 값은 받지 않는다(NULL 허용).
        unsafe { SetThreadIdealProcessorEx(GetCurrentThread(), &n, std::ptr::null_mut()) != 0 }
    }

    /// 프로세서 그룹 `group`의 논리 프로세서 수(= 유휴 사이클 배열 길이). 못 읽으면 0.
    pub(super) fn idle_cycles_len(group: u16) -> usize {
        use windows_sys::Win32::System::WindowsProgramming::QueryIdleProcessorCycleTimeEx;
        let mut bytes = 0u32;
        // SAFETY: 길이만 묻는 호출(버퍼 NULL, 길이 0) — 필요한 바이트 수가 `bytes`에 온다.
        unsafe { QueryIdleProcessorCycleTimeEx(group, &mut bytes, std::ptr::null_mut()) };
        bytes as usize / std::mem::size_of::<u64>()
    }

    /// 그룹의 프로세서별 유휴 스레드 누적 사이클을 `out`에 채운다(길이 = `idle_cycles_len`). 할당 없음. 성공하면 true.
    pub(super) fn idle_cycles(group: u16, out: &mut [u64]) -> bool {
        use windows_sys::Win32::System::WindowsProgramming::QueryIdleProcessorCycleTimeEx;
        let mut bytes = std::mem::size_of_val(out) as u32;
        // SAFETY: `out`은 `bytes` 바이트의 쓸 수 있는 u64 배열이다.
        unsafe { QueryIdleProcessorCycleTimeEx(group, &mut bytes, out.as_mut_ptr()) != 0 }
    }

    /// 프로세스 친화성 마스크(측정 도구용 코어 고정).
    #[cfg(any(test, feature = "test-support"))]
    pub(super) fn set_process_affinity(mask: u64) -> Result<(), String> {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, SetProcessAffinityMask};
        // SAFETY: 현재 프로세스 의사 핸들과 마스크 값 하나.
        if unsafe { SetProcessAffinityMask(GetCurrentProcess(), mask as usize) } != 0 {
            Ok(())
        } else {
            Err(format!("SetProcessAffinityMask(0x{mask:X}) 실패: {}", std::io::Error::last_os_error()))
        }
    }

    /// 지금 스레드가 도는 논리 프로세서(그룹, 번호). 사용자 모드 읽기(시스템콜·할당 없음).
    #[inline]
    pub(super) fn current_processor() -> Option<(u16, u8)> {
        let mut n = PROCESSOR_NUMBER { Group: 0, Number: 0, Reserved: 0 };
        // SAFETY: 출력 구조체 하나를 채우는 호출.
        unsafe { GetCurrentProcessorNumberEx(&mut n) };
        Some((n.Group, n.Number))
    }
}

#[cfg(not(windows))]
mod os {
    use super::CpuSetEntry;

    pub(super) fn cpu_sets() -> Vec<CpuSetEntry> {
        Vec::new()
    }

    pub(super) fn disable_power_throttling() -> bool {
        false
    }

    pub(super) fn select_cpu_sets(_ids: &[u32]) -> bool {
        false
    }

    pub(super) fn clear_cpu_sets() -> bool {
        false
    }

    pub(super) fn set_ideal_processor(_group: u16, _number: u8) -> bool {
        false
    }

    pub(super) fn idle_cycles_len(_group: u16) -> usize {
        0
    }

    pub(super) fn idle_cycles(_group: u16, _out: &mut [u64]) -> bool {
        false
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(super) fn set_process_affinity(_mask: u64) -> Result<(), String> {
        Err("코어 고정은 Windows만 지원한다(taskset 등을 쓸 것)".into())
    }

    #[inline]
    pub(super) fn current_processor() -> Option<(u16, u8)> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(number: u8, class: u8, llc: u8) -> CpuSetEntry {
        CpuSetEntry { id: 0x100 + number as u32, group: 0, number, efficiency_class: class, llc, core: number, allocated_elsewhere: false }
    }

    /// Intel Core Ultra 5 225H(측정 기계, `cpu-quiet-2026-11-17.md` 1절): P = LP 0·1·10·11(등급 1), E = LP 2~9(LLC 공유), LP-E = 12·13(별도 LLC).
    fn core_ultra_225h() -> Vec<CpuSetEntry> {
        let mut v: Vec<CpuSetEntry> = (0..14u8).map(|n| e(n, 0, 0)).collect();
        for n in [0, 1, 10, 11] {
            v[n as usize].efficiency_class = 1;
        }
        v[12].llc = 1;
        v[13].llc = 1;
        v
    }

    #[test]
    fn classifies_core_ultra_p_e_lpe() {
        let k = classify(&core_ultra_225h());
        use CoreKind::*;
        let want = [Performance, Performance, Efficiency, Efficiency, Efficiency, Efficiency, Efficiency, Efficiency, Efficiency, Efficiency, Performance, Performance, LowPowerEfficiency, LowPowerEfficiency];
        assert_eq!(k, want);
    }

    /// 코어 고정 마스크(P1-21b): 225H는 LP-E 12·13을 뺀 0xFFF(`cpu-quiet-2026-11-17.md`의 `start /affinity FFF`와 같다).
    #[test]
    fn affinity_mask_excludes_lpe() {
        assert_eq!(mask_without_lpe(&core_ultra_225h()), Some(0xFFF));
        let sym: Vec<_> = (0..8u8).map(|n| e(n, 0, 0)).collect();
        assert_eq!(mask_without_lpe(&sym), Some(0xFF), "하이브리드 아님 → 전부");
        assert_eq!(mask_without_lpe(&[]), None);
        let mut two_groups = sym.clone();
        two_groups[7].group = 1;
        assert_eq!(mask_without_lpe(&two_groups), None, "그룹 둘 이상은 마스크로 고정 불가");
    }

    /// P 코어 CPU set(P1-21 2단계): 효율 등급이 가장 높은 코어의 CPU set ID만. 하이브리드가 아니면 빈 목록.
    #[test]
    fn performance_set_is_top_efficiency_class_only() {
        // 225H: P = LP 0·1·10·11 → ID 0x100·0x101·0x10A·0x10B. E(2~9)·LP-E(12·13)는 빠진다.
        assert_eq!(performance_set_ids(&core_ultra_225h()), vec![0x100, 0x101, 0x10A, 0x10B]);
        // 대칭 CPU·빈 표: 고를 것이 없다
        let sym: Vec<_> = (0..8u8).map(|n| e(n, 0, 0)).collect();
        assert!(performance_set_ids(&sym).is_empty());
        assert!(performance_set_ids(&[]).is_empty());
        // 등급이 셋(0·1·2)이면 가장 높은 것만
        let three: Vec<_> = (0..12u8).map(|n| e(n, n / 4, 0)).collect();
        assert_eq!(performance_set_ids(&three), vec![0x108, 0x109, 0x10A, 0x10B]);
        // 프로세서 그룹이 달라도 ID는 시스템 전체 값이라 그대로 고른다(물리 코어는 (그룹, 코어)로 센다)
        let mut groups = core_ultra_225h();
        groups[10].group = 1;
        assert_eq!(performance_set_ids(&groups).len(), 4);
    }

    /// 문턱은 **물리** P 코어 수다(PR #245 리뷰 M1): 하이퍼스레딩 2P4T + 8E는 P 논리 프로세서가 4개여도 걸지 않는다.
    #[test]
    fn performance_set_needs_four_physical_p_cores() {
        // 2P(HT 없음) + 8E
        let two_p: Vec<_> = (0..10u8).map(|n| e(n, u8::from(n < 2), 0)).collect();
        assert!(performance_set_ids(&two_p).is_empty());
        // 2P4T + 8E(i5-1235U형): 논리 0·1 = 코어 0, 논리 2·3 = 코어 1, E는 코어당 논리 하나
        let mut ht: Vec<_> = (0..12u8).map(|n| e(n, u8::from(n < 4), 0)).collect();
        for c in ht.iter_mut() {
            c.core = if c.number < 4 { c.number / 2 } else { c.number - 2 };
        }
        assert!(performance_set_ids(&ht).is_empty(), "물리 P 코어 2개");
        // 4P8T + 8E(i7-12700H형 축소): 물리 4개 → 논리 8개를 모두 고른다
        let mut four: Vec<_> = (0..16u8).map(|n| e(n, u8::from(n < 8), 0)).collect();
        for c in four.iter_mut() {
            c.core = if c.number < 8 { c.number / 2 } else { c.number - 4 };
        }
        assert_eq!(performance_set_ids(&four).len(), 8);
        // 4P(HT 없음) + 8E: 딱 문턱
        let four_p: Vec<_> = (0..12u8).map(|n| e(n, u8::from(n < MIN_P_CORES as u8), 0)).collect();
        assert_eq!(performance_set_ids(&four_p).len(), MIN_P_CORES);
        // 다른 프로세스가 독점한 P 코어는 고르지 않고, 남은 물리 코어가 문턱 아래면 걸지 않는다(리뷰 L2)
        let mut taken = core_ultra_225h();
        taken[0].allocated_elsewhere = true;
        assert!(performance_set_ids(&taken).is_empty(), "쓸 수 있는 물리 P 코어 3개");
        let mut five: Vec<_> = (0..13u8).map(|n| e(n, u8::from(n < 5), 0)).collect();
        five[4].allocated_elsewhere = true;
        assert_eq!(performance_set_ids(&five), vec![0x100, 0x101, 0x102, 0x103]);
    }

    /// 6P12T + 8E(i7-1260P형, #245 재리뷰 L1ⓐ): 물리 P 6개 → P 논리 12개를 모두 고르고 E 8개는 뺀다.
    #[test]
    fn performance_set_six_p_with_ht_takes_all_twelve_threads() {
        let mut v: Vec<_> = (0..20u8).map(|n| e(n, u8::from(n < 12), 0)).collect();
        for c in v.iter_mut() {
            c.core = if c.number < 12 { c.number / 2 } else { c.number - 6 };
        }
        assert_eq!(performance_set_ids(&v), (0x100..0x10C).collect::<Vec<u32>>());
    }

    /// `CoreIndex`는 프로세서 그룹 안의 값이다(#245 재리뷰 L1ⓑ): 그룹 0의 코어 0·1과 그룹 1의 코어 0·1은 서로 다른 물리 코어
    /// 4개로 세어 문턱을 넘는다. 같은 입력을 한 그룹에 몰면(코어 번호 중복 = HT 형제) 물리 2개라 걸지 않는다.
    #[test]
    fn performance_set_counts_core_index_per_group() {
        let entry = |id: u32, group: u16, number: u8, class: u8, core: u8| CpuSetEntry {
            id,
            group,
            number,
            efficiency_class: class,
            llc: 0,
            core,
            allocated_elsewhere: false,
        };
        let mut v = vec![entry(0x100, 0, 0, 1, 0), entry(0x101, 0, 1, 1, 1), entry(0x200, 1, 0, 1, 0), entry(0x201, 1, 1, 1, 1)];
        v.extend((0..4u8).map(|n| entry(0x110 + u32::from(n), 0, 2 + n, 0, 2 + n)));
        assert_eq!(performance_set_ids(&v), vec![0x100, 0x101, 0x200, 0x201]);
        let mut one_group = v.clone();
        for c in one_group.iter_mut() {
            c.group = 0;
        }
        assert!(performance_set_ids(&one_group).is_empty(), "한 그룹이면 코어 0·1 둘뿐");
    }

    /// 선호 힌트가 고르는 순서: 물리 코어마다 하나씩 먼저, 하이퍼스레딩 형제는 뒤. 조건은 CPU set과 같다(하이브리드·물리 P 4개 이상).
    #[test]
    fn performance_procs_spread_over_physical_cores_first() {
        assert_eq!(performance_procs(&core_ultra_225h()), vec![(0, 0), (0, 1), (0, 10), (0, 11)]);
        // 4P8T + 8E: 논리 0·1 = 코어 0, 2·3 = 코어 1, …
        let mut ht: Vec<_> = (0..16u8).map(|n| e(n, u8::from(n < 8), 0)).collect();
        for c in ht.iter_mut() {
            c.core = if c.number < 8 { c.number / 2 } else { c.number - 4 };
        }
        assert_eq!(performance_procs(&ht), vec![(0, 0), (0, 2), (0, 4), (0, 6), (0, 1), (0, 3), (0, 5), (0, 7)]);
        let sym: Vec<_> = (0..8u8).map(|n| e(n, 0, 0)).collect();
        assert!(performance_procs(&sym).is_empty(), "하이브리드 아님");
        let two_p: Vec<_> = (0..10u8).map(|n| e(n, u8::from(n < 2), 0)).collect();
        assert!(performance_procs(&two_p).is_empty(), "물리 P 코어 2개");
        // 돌아가며 고른다: 연속 두 번은 서로 다른 프로세서(목록이 둘 이상일 때), 빈 목록은 None
        let procs = performance_procs(&core_ultra_225h());
        let (x, y) = (next_ideal(&procs).unwrap(), next_ideal(&procs).unwrap());
        assert!(procs.contains(&x) && procs.contains(&y) && x != y);
        assert_eq!(next_ideal(&[]), None);
    }

    /// 환경변수 값과 우선순위(PR #245 리뷰 H2): 유효한 환경변수 > 엔진 설정 > 꺼짐. 3단계 ②: P 코어 정책 낱말.
    #[test]
    fn policy_env_parses_and_overrides_config() {
        use PCoreMode::*;
        let c = |high_qos, p_cores| PolicyChoice { high_qos, p_cores };
        // 2단계의 값은 뜻이 그대로다
        assert_eq!(parse_policy("off"), Some(c(false, Off)));
        assert_eq!(parse_policy(" HighQoS "), Some(c(true, Off)));
        assert_eq!(parse_policy("pcores"), Some(c(false, Pin)));
        assert_eq!(parse_policy("both"), Some(c(true, Pin)));
        // 측정 도구의 옛 이름
        assert_eq!(parse_policy("qos"), Some(c(true, Off)));
        assert_eq!(parse_policy("qos+pcores"), Some(c(true, Pin)));
        assert_eq!(parse_policy("highqos+pcores"), Some(c(true, Pin)));
        // 3단계: P 코어 정책 낱말(순서·공백·대소문자 무관)
        assert_eq!(parse_policy("pin"), Some(c(false, Pin)));
        assert_eq!(parse_policy("prefer"), Some(c(false, Prefer)));
        assert_eq!(parse_policy("adaptive"), Some(c(false, Adaptive)));
        assert_eq!(parse_policy("highqos+pin"), Some(c(true, Pin)));
        assert_eq!(parse_policy("HighQoS + Prefer"), Some(c(true, Prefer)));
        assert_eq!(parse_policy("adaptive+highqos"), Some(c(true, Adaptive)));
        for bad in ["", "on", "1", "default", "p", "pin+prefer", "highqos+highqos", "off+pin", "both+prefer", "highqos+", "+", "highqos+soft"] {
            assert_eq!(parse_policy(bad), None, "{bad}");
        }
        // 환경변수가 없으면 설정 그대로(엔진은 설정이 없을 때 기본값 = HighQoS 켬을 넣어 부른다 — engine::tests)
        assert_eq!(resolve_policy(PolicyChoice::default(), None), c(false, Off));
        // 값은 정확히 그 조합이다: 기본 켬인 HighQoS도 `off`·`pcores`·`prefer`로 꺼진다
        assert_eq!(resolve_policy(c(true, Off), Some("off")), c(false, Off));
        assert_eq!(resolve_policy(c(true, Off), Some("pcores")), c(false, Pin));
        assert_eq!(resolve_policy(c(true, Off), Some("prefer")), c(false, Prefer));
        assert_eq!(resolve_policy(c(true, Off), None), c(true, Off));
        assert_eq!(resolve_policy(c(true, Adaptive), Some("off")), c(false, Off), "환경변수로 끈다");
        assert_eq!(resolve_policy(c(false, Off), Some("both")), c(true, Pin), "환경변수로 켠다");
        assert_eq!(resolve_policy(c(true, Prefer), Some("이상한 값")), c(true, Prefer), "모르는 값은 설정을 따른다");
    }

    fn never_qos() -> bool {
        panic!("꺼진 옵션은 OS를 부르지 않는다")
    }
    fn never_set(_: &[u32]) -> bool {
        panic!("CPU set을 부르면 안 되는 경우다")
    }
    fn never_ideal(_: u16, _: u8) -> bool {
        panic!("선호 프로세서를 부르면 안 되는 경우다")
    }

    /// 정책 적용 결과: 꺼짐이면 OS 호출 없음, 걸 집합이 없으면 P 코어 CPU set은 걸지 않음, 실패는 `failed`로만 남는다.
    #[test]
    fn policy_results_cover_off_applied_failed_skipped() {
        use PCoreMode::{Adaptive, Pin};
        use PolicyResult::*;
        let c = |high_qos, p_cores| PolicyChoice { high_qos, p_cores };
        // 정책 없음(둘 다 꺼짐): OS 호출이 하나도 없다 — 정책이 없던 때와 같은 경로
        let none = OsCalls { disable_throttling: never_qos, select_sets: never_set, set_ideal: never_ideal };
        assert_eq!(apply_with(PolicyChoice::default(), &[1, 2], Some((0, 0)), none), ThreadPolicy { high_qos: Off, p_cores: Off });
        // 고정·조건부 고정: 걸 집합이 없으면 건너뜀, 있으면 CPU set(선호 프로세서는 부르지 않는다)
        for mode in [Pin, Adaptive] {
            let os = OsCalls { disable_throttling: || true, select_sets: never_set, set_ideal: never_ideal };
            assert_eq!(apply_with(c(true, mode), &[], Some((0, 0)), os), ThreadPolicy { high_qos: Applied, p_cores: Skipped });
            let mut got = Vec::new();
            let os = OsCalls {
                disable_throttling: never_qos,
                select_sets: |ids: &[u32]| {
                    got = ids.to_vec();
                    true
                },
                set_ideal: never_ideal,
            };
            let p = apply_with(c(false, mode), &[7, 9], None, os);
            assert_eq!((p, got), (ThreadPolicy { high_qos: Off, p_cores: Applied }, vec![7, 9]));
            let os = OsCalls { disable_throttling: || false, select_sets: |_: &[u32]| false, set_ideal: never_ideal };
            assert_eq!(apply_with(c(true, mode), &[7], None, os), ThreadPolicy { high_qos: Failed, p_cores: Failed });
        }

        // 슬롯: 적용 전은 pending, 요청은 만들 때 정해진다. 계약 JSON
        let slot = PolicySlot::requested(&PolicyRequest::for_engine(c(true, PCoreMode::Off)));
        assert_eq!(slot.choice(), c(true, PCoreMode::Off));
        assert_eq!(PolicySlot::default().choice(), PolicyChoice::default());
        assert_eq!((slot.p_core_mode(), slot.adaptive_stats()), (PCoreMode::Off, None));
        if cfg!(windows) {
            assert_eq!(slot.stats().unwrap(), ThreadPolicy { high_qos: Pending, p_cores: Pending });
            slot.store(ThreadPolicy { high_qos: Applied, p_cores: Skipped });
            let s = slot.stats().unwrap();
            assert_eq!(s, ThreadPolicy { high_qos: Applied, p_cores: Skipped });
            assert_eq!(serde_json::to_string(&s).unwrap(), r#"{"highQos":"applied","pCores":"skipped"}"#);
            assert_eq!(serde_json::to_string(&Pending).unwrap(), r#""pending""#);
            assert_eq!(serde_json::to_string(&Released).unwrap(), r#""released""#);
        } else {
            assert!(slot.stats().is_none());
        }
        assert_eq!(serde_json::to_string(&[PCoreMode::Off, Pin, PCoreMode::Prefer, Adaptive]).unwrap(), r#"["off","pin","prefer","adaptive"]"#);
    }

    /// 선호 힌트(2안): CPU set은 부르지 않고 선호 프로세서 하나만 정한다. 걸 코어가 없으면 건너뜀, 실패는 `failed`.
    #[test]
    fn prefer_sets_ideal_processor_only() {
        use PolicyResult::*;
        let prefer = PolicyChoice { high_qos: false, p_cores: PCoreMode::Prefer };
        let mut got = None;
        let os = OsCalls {
            disable_throttling: never_qos,
            select_sets: never_set,
            set_ideal: |g, n| {
                got = Some((g, n));
                true
            },
        };
        assert_eq!(apply_with(prefer, &[7, 9], Some((0, 10)), os), ThreadPolicy { high_qos: Off, p_cores: Applied });
        assert_eq!(got, Some((0, 10)));
        let os = OsCalls { disable_throttling: never_qos, select_sets: never_set, set_ideal: never_ideal };
        assert_eq!(apply_with(prefer, &[7, 9], None, os).p_cores, Skipped);
        let os = OsCalls { disable_throttling: never_qos, select_sets: never_set, set_ideal: |_, _| false };
        assert_eq!(apply_with(prefer, &[], Some((0, 1)), os).p_cores, Failed);
        // 조건부 고정이 아닌 슬롯은 풀고 묶는 길이 없다
        let slot = PolicySlot::requested(&PolicyRequest::for_engine(prefer));
        slot.store(ThreadPolicy { high_qos: Off, p_cores: Applied });
        assert!(slot.adaptive_driver(std::time::Instant::now(), 0).is_none());
        slot.sync_adaptive();
        assert_eq!(slot.pin_state.load(Ordering::Relaxed), PIN_NOT_LIVE);
    }

    /// 조건부 고정(3안)의 적용: 처음에는 고정과 같이 묶고, 판단이 바뀌면 그 스레드가 자기에게 풀기/다시 묶기를 한 번 부른다.
    #[test]
    fn adaptive_slot_releases_and_rebinds_on_verdict() {
        use super::super::pin_adapt::Verdict;
        use PolicyResult::*;
        let req = PolicyRequest::for_engine(PolicyChoice { high_qos: false, p_cores: PCoreMode::Adaptive });
        let (worker, recv) = (PolicySlot::requested(&req), PolicySlot::requested(&req));
        let shared = req.adaptive.clone().expect("조건부 고정은 공유 상태가 있다");
        for slot in [&worker, &recv] {
            apply_to_slot(slot, &[7, 9], None, OsCalls { disable_throttling: never_qos, select_sets: |_: &[u32]| true, set_ideal: never_ideal });
            assert_eq!(slot.pin_state.load(Ordering::Relaxed), PIN_PINNED);
            assert_eq!(PolicyResult::from_u8(slot.p_cores.load(Ordering::Relaxed)), Applied);
        }
        assert_eq!(worker.adaptive_stats().map(|a| a.released), Some(false));
        // 풀기: 지우기만 부른다. 두 슬롯이 같은 판단을 본다
        shared.publish(Verdict::Release, None);
        for slot in [&worker, &recv] {
            slot.resync(shared.want_pinned(), &[7, 9], never_set, || true);
            assert_eq!(slot.pin_state.load(Ordering::Relaxed), PIN_RELEASED);
            assert_eq!(PolicyResult::from_u8(slot.p_cores.load(Ordering::Relaxed)), Released);
        }
        assert_eq!(recv.adaptive_stats().map(|a| (a.released, a.releases)), Some((true, 1)));
        // 다시 묶기: 같은 집합으로 CPU set을 부른다
        shared.publish(Verdict::Rebind, None);
        let mut got = Vec::new();
        worker.resync(
            shared.want_pinned(),
            &[7, 9],
            |ids| {
                got = ids.to_vec();
                true
            },
            || panic!("묶을 때는 지우지 않는다"),
        );
        assert_eq!((got, worker.pin_state.load(Ordering::Relaxed)), (vec![7, 9], PIN_PINNED));
        assert_eq!(PolicyResult::from_u8(worker.p_cores.load(Ordering::Relaxed)), Applied);
        // OS 호출이 실패해도 상태는 넘어가고(반복마다 다시 부르지 않게) 결과만 failed
        shared.publish(Verdict::Release, None);
        worker.resync(shared.want_pinned(), &[7, 9], never_set, || false);
        assert_eq!(worker.pin_state.load(Ordering::Relaxed), PIN_RELEASED);
        assert_eq!(PolicyResult::from_u8(worker.p_cores.load(Ordering::Relaxed)), Failed);

        // 처음 묶기가 되지 않은 스레드(걸 코어 없음)는 살아나지 않는다: 판단기도 없고, 판단이 바뀌어도 OS를 부르지 않는다
        let skipped = PolicySlot::requested(&req);
        apply_to_slot(&skipped, &[], None, OsCalls { disable_throttling: never_qos, select_sets: never_set, set_ideal: never_ideal });
        assert_eq!(skipped.pin_state.load(Ordering::Relaxed), PIN_NOT_LIVE);
        assert!(skipped.adaptive_driver(std::time::Instant::now(), 0).is_none());
        skipped.sync_adaptive();
        assert_eq!(PolicyResult::from_u8(skipped.p_cores.load(Ordering::Relaxed)), Skipped);
    }

    /// 조건부 고정의 판단기(워커 쪽): 반복마다 올린 관측이 1초 창마다 판단으로 이어져 공유 상태가 바뀐다.
    #[test]
    fn adaptive_driver_publishes_release_then_rebind() {
        use super::super::pin_adapt::{HOLD_MIN, SEVERE_XRUNS, SLOW_BODY, WARMUP_WINDOWS, WINDOW};
        use std::time::Duration;
        let req = PolicyRequest::for_engine(PolicyChoice { high_qos: false, p_cores: PCoreMode::Adaptive });
        let slot = PolicySlot::requested(&req);
        slot.store(ThreadPolicy { high_qos: PolicyResult::Off, p_cores: PolicyResult::Applied });
        let t0 = std::time::Instant::now();
        let mut d = slot.adaptive_driver(t0, 1_000).expect("묶인 조건부 고정 슬롯은 판단기가 있다");
        // 시험은 P 코어 바쁨 추정을 쓰지 않는다(실제 기계 상태에 좌우되지 않게)
        d.busy = PBusy::new(&[]);
        let quiet = Duration::from_micros(50);
        // 시작 예열 창(판단하지 않음): 그대로 묶여 있다
        for w in 1..=WARMUP_WINDOWS {
            d.note_wake(quiet);
            d.tick(quiet, t0 + WINDOW * w, 1_000);
        }
        assert_eq!(slot.adaptive_stats().unwrap(), AdaptiveStats { released: false, releases: 0, rebinds: 0, p_busy_pct: None });
        // xrun이 한 창에 몰리면 바로 푼다
        d.tick(quiet, t0 + WINDOW * (WARMUP_WINDOWS + 1), 1_000 + u64::from(SEVERE_XRUNS));
        assert_eq!(slot.adaptive_stats().unwrap().releases, 1);
        assert!(slot.adaptive_stats().unwrap().released);
        // 창 사이의 호출은 판단하지 않는다(멈칫만 쌓인다)
        d.tick(SLOW_BODY, t0 + WINDOW * (WARMUP_WINDOWS + 1) + WINDOW / 2, 1_000 + u64::from(SEVERE_XRUNS));
        assert!(slot.adaptive_stats().unwrap().released);
        // 기다림이 끝날 때까지 좋은 창 → 다시 묶는다(첫 풀림이라 기다림은 HOLD_MIN, 중간의 멈칫 하나는 나쁜 창이 아니다)
        for w in (WARMUP_WINDOWS + 2)..(WARMUP_WINDOWS + 2 + HOLD_MIN) {
            d.tick(quiet, t0 + WINDOW * w, 1_000 + u64::from(SEVERE_XRUNS));
        }
        assert_eq!(slot.adaptive_stats().unwrap(), AdaptiveStats { released: false, releases: 1, rebinds: 1, p_busy_pct: None });
    }

    /// 조건부 고정이 워커 반복에 더하는 길 — 관측 올리기·창 판단(P 코어 바쁨 추정의 시스템콜 포함)·판단 공유·자기 스레드에
    /// 풀기/묶기 — 은 **할당하지 않는다**(워커 반복 규칙). 실제 OS 호출로 풀기 → 다시 묶기를 지나가며 센다. P 코어 바쁨은
    /// 실제로 조회하되(할당 계수 대상) 판단에 넣는 값은 낮게 고정한다 — 실제 P 코어가 바쁘면 다시 묶지 않아 가끔 실패했다
    /// (#258 재리뷰 M2).
    #[test]
    fn adaptive_path_does_not_allocate() {
        use super::super::pin_adapt::{HOLD_MIN, SEVERE_XRUNS, WARMUP_WINDOWS, WINDOW};
        std::thread::spawn(|| {
            init();
            let slot = PolicySlot::requested(&PolicyRequest::for_engine(PolicyChoice { high_qos: false, p_cores: PCoreMode::Adaptive }));
            apply_thread_policy(&slot);
            let t0 = std::time::Instant::now();
            // 걸 코어가 없는 기계·비Windows는 판단기가 없다 — 그때도 맞추기 호출은 할당 없이 지나간다
            let mut driver = slot.adaptive_driver(t0, 0);
            if let Some(d) = driver.as_mut() {
                d.fixed_busy = Some(Some(10));
            }
            let quiet = std::time::Duration::from_micros(50);
            let ((), allocs) = crate::sys::alloc::counted(|| {
                let mut xruns = 0u64;
                for w in 1..(WARMUP_WINDOWS + HOLD_MIN + 8) {
                    if w == WARMUP_WINDOWS + 2 {
                        xruns += u64::from(SEVERE_XRUNS); // 이 창에서 푼다
                    }
                    for step in 0..4u32 {
                        if let Some(d) = driver.as_mut() {
                            d.note_wake(quiet);
                            d.tick(quiet, t0 + WINDOW * w + quiet * step, xruns);
                        }
                        slot.sync_adaptive();
                    }
                }
            });
            assert_eq!(allocs, 0, "조건부 고정 경로가 할당했다");
            if driver.is_some() {
                let a = slot.adaptive_stats().unwrap();
                assert_eq!((a.releases, a.rebinds, a.released), (1, 1, false), "{a:?}");
                assert_eq!(slot.stats().unwrap().p_cores, PolicyResult::Applied);
            }
        })
        .join()
        .unwrap();
    }

    /// P 코어 바쁨 추정의 계산: P 코어들의 유휴 사이클 증분 / TSC 증분의 평균을 100에서 뺀다.
    #[test]
    fn p_busy_is_one_minus_mean_idle_share() {
        let prev = [0u64, 0, 0, 0];
        // P = 번호 0·1. 0은 완전 유휴(1000/1000), 1은 절반 → 평균 유휴 75% → 바쁨 25%. 번호 2·3(E)은 보지 않는다
        assert_eq!(p_busy_pct(&[1000, 500, 0, 0], &prev, &[0, 1], 1000), Some(25));
        assert_eq!(p_busy_pct(&[0, 0, 1000, 1000], &prev, &[0, 1], 1000), Some(100));
        assert_eq!(p_busy_pct(&[1000, 1000, 0, 0], &prev, &[0, 1], 1000), Some(0));
        // 유휴 증분이 TSC 증분을 넘으면(읽는 시점 차이) 0%에서 멈춘다. 카운터가 줄어도 음수가 되지 않는다
        assert_eq!(p_busy_pct(&[1200, 1100, 0, 0], &prev, &[0, 1], 1000), Some(0));
        assert_eq!(p_busy_pct(&prev, &[5, 5, 5, 5], &[0, 1], 1000), Some(100));
        assert_eq!(p_busy_pct(&[1, 1, 1, 1], &prev, &[0, 1], 0), None);
        assert_eq!(p_busy_pct(&[1, 1, 1, 1], &prev, &[], 1000), None);
        // 표가 없거나 그룹이 둘이면 재지 않는다
        assert_eq!(PBusy::new(&[]).sample(), None);
        assert_eq!(PBusy::new(&[(0, 0), (1, 0)]).sample(), None);
    }

    /// 실제 OS: P 코어 바쁨을 읽는다(x86_64 Windows — 값은 기계 상태에 달려 범위만 본다). 이 스레드가 P 코어 하나를 다 쓰는 동안은
    /// 0%일 수 없다. 다른 플랫폼은 None.
    #[test]
    fn os_p_busy_reads_idle_cycles() {
        init();
        let procs = TABLES.get().unwrap().p_procs.clone();
        let mut b = PBusy::new(&procs);
        let t = std::time::Instant::now();
        while t.elapsed() < std::time::Duration::from_millis(60) {
            std::hint::spin_loop();
        }
        let got = b.sample();
        if cfg!(all(windows, target_arch = "x86_64")) && !procs.is_empty() {
            assert!(got.is_some_and(|v| v <= 100), "{got:?}");
        } else {
            assert_eq!(got, None);
        }
    }

    /// 걸 수 없는 Windows(API 미지원 — OS 호출 실패)에서 기본 정책(HighQoS 켬): 스레드는 그대로 돌고(패닉·오류 없음) 결과만
    /// `failed`로 남는다. P 코어는 꺼져 있어 부르지 않는다. 두 번째 스레드(수신)도 같다.
    #[test]
    fn default_policy_falls_back_quietly_when_os_call_fails() {
        use PolicyResult::*;
        let default = PolicyRequest::for_engine(PolicyChoice { high_qos: true, p_cores: PCoreMode::Off });
        for _ in 0..2 {
            let slot = PolicySlot::requested(&default);
            apply_to_slot(&slot, &[1, 2, 3, 4], Some((0, 0)), OsCalls { disable_throttling: || false, select_sets: never_set, set_ideal: never_ideal });
            if cfg!(windows) {
                let s = slot.stats().unwrap();
                assert_eq!(s, ThreadPolicy { high_qos: Failed, p_cores: Off });
                assert_eq!(serde_json::to_string(&s).unwrap(), r#"{"highQos":"failed","pCores":"off"}"#);
            } else {
                assert!(slot.stats().is_none(), "비Windows는 보고가 null이다");
            }
        }
    }

    /// 비Windows: 실제 적용 함수는 OS를 부르지 않고(어떤 정책이어도) 결과를 적지도 않는다. 보고는 null — 조용히 끔과 같다.
    /// 조건부 고정도 살아나지 않는다(판단기 없음).
    #[cfg(not(windows))]
    #[test]
    fn non_windows_applies_nothing_and_reports_null() {
        for mode in [PCoreMode::Pin, PCoreMode::Prefer, PCoreMode::Adaptive] {
            let slot = PolicySlot::requested(&PolicyRequest::for_engine(PolicyChoice { high_qos: true, p_cores: mode }));
            apply_thread_policy(&slot);
            assert!(slot.stats().is_none());
            assert_eq!(slot.high_qos.load(Ordering::Relaxed), PolicyResult::Pending as u8, "결과를 적지도 않는다");
            assert!(slot.adaptive_driver(std::time::Instant::now(), 0).is_none());
            slot.sync_adaptive();
        }
    }

    /// 정책 없는 슬롯(둘 다 꺼짐)으로 실제 적용 함수를 부르면 결과는 `off`·`off`다(OS 호출 없이 — 위 시험이 호출 없음을 고정한다).
    #[test]
    fn default_slot_applies_nothing() {
        std::thread::spawn(|| {
            let slot = PolicySlot::default();
            apply_thread_policy(&slot);
            slot.sync_adaptive();
            if cfg!(windows) {
                assert_eq!(slot.stats().unwrap(), ThreadPolicy { high_qos: PolicyResult::Off, p_cores: PolicyResult::Off });
            } else {
                assert!(slot.stats().is_none());
            }
        })
        .join()
        .unwrap();
    }

    /// 실제 OS(Windows): 새 스레드에 정책을 걸면 HighQoS는 성공하고, P 코어 정책(고정·선호 힌트·조건부 고정)은 걸 코어가 있으면
    /// 성공·없으면 `skipped`다. 조건부 고정은 풀기 → 다시 묶기도 실제 호출로 지나간다. 시험 전용 스레드에서만 건다(스레드가 끝나면
    /// 사라진다).
    #[test]
    fn os_policy_applies_on_this_thread() {
        for mode in [PCoreMode::Pin, PCoreMode::Prefer, PCoreMode::Adaptive] {
            std::thread::spawn(move || {
                use super::super::pin_adapt::Verdict;
                init();
                let has_p = !TABLES.get().unwrap().p_set_ids.is_empty();
                let req = PolicyRequest::for_engine(PolicyChoice { high_qos: true, p_cores: mode });
                let slot = PolicySlot::requested(&req);
                apply_thread_policy(&slot);
                // 비Windows는 보고가 없다(걸지 않는다)
                let Some(p) = slot.stats() else { return };
                assert_eq!(p.high_qos, PolicyResult::Applied, "{mode:?}");
                assert_eq!(p.p_cores, if has_p { PolicyResult::Applied } else { PolicyResult::Skipped }, "{mode:?}");
                if mode == PCoreMode::Adaptive && has_p {
                    let shared = req.adaptive.clone().unwrap();
                    shared.publish(Verdict::Release, None);
                    slot.sync_adaptive();
                    assert_eq!(slot.stats().unwrap().p_cores, PolicyResult::Released);
                    slot.sync_adaptive();
                    assert_eq!(slot.stats().unwrap().p_cores, PolicyResult::Released, "바뀌지 않았으면 그대로");
                    shared.publish(Verdict::Rebind, None);
                    slot.sync_adaptive();
                    assert_eq!(slot.stats().unwrap().p_cores, PolicyResult::Applied);
                }
            })
            .join()
            .unwrap();
        }
    }

    #[test]
    fn non_hybrid_is_all_p_and_hybrid_without_island_has_no_lpe() {
        // 대칭 CPU: 등급 하나 → 모두 P
        let sym: Vec<_> = (0..8u8).map(|n| e(n, 0, 0)).collect();
        assert!(classify(&sym).iter().all(|k| *k == CoreKind::Performance));
        // 12세대(Alder Lake)형: P(등급 1)·E(등급 0), E 클러스터가 P와 LLC를 함께 쓴다 → LP-E 없음
        let adl: Vec<_> = (0..12u8).map(|n| e(n, u8::from(n < 4), 0)).collect();
        let k = classify(&adl);
        assert_eq!(k.iter().filter(|k| **k == CoreKind::Performance).count(), 4);
        assert_eq!(k.iter().filter(|k| **k == CoreKind::Efficiency).count(), 8);
        // 비P 코어가 P와 다른 LLC 하나에만 있으면(섬이 하나) 그것은 E 클러스터다
        let one_island: Vec<_> = (0..8u8).map(|n| e(n, u8::from(n < 2), u8::from(n >= 2))).collect();
        assert!(!classify(&one_island).contains(&CoreKind::LowPowerEfficiency));
        assert!(classify(&[]).is_empty());
    }

    #[test]
    fn map_lookup_and_counts() {
        let m = CoreMap::from_entries(&core_ultra_225h()).unwrap();
        assert_eq!(m.kind(0, 0), Some(CoreKind::Performance));
        assert_eq!(m.kind(0, 5), Some(CoreKind::Efficiency));
        assert_eq!(m.kind(0, 13), Some(CoreKind::LowPowerEfficiency));
        assert_eq!(m.kind(0, 14), None);
        assert_eq!(m.kind(1, 0), None);
        assert!(CoreMap::from_entries(&[]).is_none());

        let c = PlacementCounts::default();
        for k in [m.kind(0, 0), m.kind(0, 1), m.kind(0, 5), m.kind(0, 12), m.kind(0, 99)] {
            c.add(k);
        }
        let s = ThreadPlacement::from_counts(c.p.load(Ordering::Relaxed), c.e.load(Ordering::Relaxed), c.lp_e.load(Ordering::Relaxed));
        assert_eq!(s, ThreadPlacement { samples: 4, p_pct: 50.0, e_pct: 25.0, lp_e_pct: 25.0, counts: [2, 1, 1] });
        // 원시 수는 계약 JSON에 나가지 않는다
        let j = serde_json::to_string(&s).unwrap();
        assert!(!j.contains("counts"), "{j}");
        assert_eq!(ThreadPlacement::from_counts(0, 0, 0).p_pct, 0.0);
    }

    /// 실제 OS(Windows): 표를 만들고 이 스레드 표본이 하나 이상 세진다. 비Windows는 표가 없어 None.
    #[test]
    fn os_table_and_sample() {
        init();
        let c = PlacementCounts::default();
        for _ in 0..10 {
            c.sample();
        }
        if cfg!(windows) {
            let s = c.stats().expect("Windows는 코어 표가 있다");
            assert_eq!(s.samples, 10);
            assert!((s.p_pct + s.e_pct + s.lp_e_pct - 100.0).abs() < 0.01);
        } else {
            assert!(c.stats().is_none());
        }
    }
}
