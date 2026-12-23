use std::sync::atomic::Ordering;

use super::*;
use crate::sys::pin_adapt::AdaptiveStats;
// 나눈 파일들의 이름(#309 L2). 시험이 보는 비공개 항목은 각 파일에서 `pub(super)`다.
use super::{adaptive::*, counters::*, policy::*, topology::*};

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
