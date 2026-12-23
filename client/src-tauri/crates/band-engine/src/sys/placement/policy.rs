//! 스레드 정책: 설정·환경변수 해석, 요청·적용 결과 슬롯, 스레드 시작 때의 적용.

use std::sync::atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering};
use std::sync::Arc;

use serde::Serialize;

use band_dsp::config::ThreadPolicyConfig;

use super::adaptive::{AdaptiveDriver, PBusy};
use super::{init, os, TABLES};
use crate::sys::pin_adapt::{AdaptivePin, AdaptiveStats, Collector, Decider};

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
    pub(super) fn from_u8(v: u8) -> Self {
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
    pub(super) adaptive: Option<Arc<AdaptivePin>>,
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
pub(super) const PIN_NOT_LIVE: u8 = 0;
pub(super) const PIN_PINNED: u8 = 1;
pub(super) const PIN_RELEASED: u8 = 2;

/// 스레드 하나의 정책: 엔진이 스레드를 만들기 전에 정한 요청(`requested`)과, 그 스레드가 적는 적용 결과(원자값).
#[derive(Debug, Default)]
pub(crate) struct PolicySlot {
    want_high_qos: AtomicBool,
    want_p_cores: AtomicU8,
    pub(super) high_qos: AtomicU8,
    pub(super) p_cores: AtomicU8,
    /// 조건부 고정의 공유 상태(그 정책일 때만 Some).
    adaptive: Option<Arc<AdaptivePin>>,
    /// 조건부 고정에서 이 스레드가 지금 묶여 있는지. 처음 묶기가 성공했을 때만 살아난다(`PIN_NOT_LIVE`면 `sync_adaptive`는
    /// 아무것도 하지 않는다 — 걸 코어가 없거나 실패한 스레드를 풀고 묶지 않는다).
    pub(super) pin_state: AtomicU8,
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

    pub(super) fn choice(&self) -> PolicyChoice {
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

    pub(super) fn store(&self, p: ThreadPolicy) {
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
    pub(super) fn resync(&self, want_pinned: bool, p_ids: &[u32], select_sets: impl FnOnce(&[u32]) -> bool, clear_sets: impl FnOnce() -> bool) {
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

/// 선호 힌트(2안)가 다음에 고를 P 코어 논리 프로세서: 목록을 돌아가며 하나씩(프로세스 전체 카운터 — 한 프로세스의 엔진 스레드들이
/// 서로 다른 P 코어를 선호하게).
pub(super) fn next_ideal(p_procs: &[(u16, u8)]) -> Option<(u16, u8)> {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    (!p_procs.is_empty()).then(|| p_procs[NEXT.fetch_add(1, Ordering::Relaxed) % p_procs.len()])
}

/// 적용에 쓰는 OS 호출 묶음(시험이 실패 경로·호출 여부를 넣는다).
pub(super) struct OsCalls<Q, S, I> {
    pub(super) disable_throttling: Q,
    pub(super) select_sets: S,
    pub(super) set_ideal: I,
}

/// 정책과 P 코어 목록으로 적용하고 결과를 낸다. 꺼진 항목은 OS를 부르지 않는다.
/// P 코어 정책: 고정·조건부 고정은 CPU set(`p_ids`), 선호 힌트는 선호 프로세서 하나(`ideal`). 걸 코어가 없으면 `skipped`.
pub(super) fn apply_with<Q, S, I>(choice: PolicyChoice, p_ids: &[u32], ideal: Option<(u16, u8)>, os: OsCalls<Q, S, I>) -> ThreadPolicy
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
pub(super) fn apply_to_slot<Q, S, I>(slot: &PolicySlot, p_ids: &[u32], ideal: Option<(u16, u8)>, os: OsCalls<Q, S, I>)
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
