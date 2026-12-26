//! 계층·금지 간선·예외 래칫(위 `main.rs` 머리 1·2번)과 이 크레이트·앱의 매니페스트 의존 그래프.

use super::*;

/// 현재 어긋남(고정): (from, to, 풀 단계). 위 계층으로 가는 간선, 같은 계층 순환을 끊을 간선, 어댑터의 직접 의존.
/// 문서 5.3절 표와 같다. 단계를 끝내면 여기서 지운다(남아 있으면 `module_dependencies_follow_layers`가 실패).
const EXCEPTIONS: &[(&str, &str, &str)] = &[];

/// 예외 수 상한(래칫). 단계를 끝내 예외를 지우면 이 값도 내린다. 올리는 것은 금지(위 주석).
const MAX_EXCEPTIONS: usize = 0;

/// 아직 끝나지 않은 단계(문서 9절). 단계를 끝내면 지운다.
const OPEN_STAGES: &[&str] = &["③"];

/// 계층 규칙상 허용(아래로 가는 간선)이지만 금지하는 간선(엔진 ③, `engine-stage3-design.md` 7.1절):
/// net은 미디어 상태(지터 버퍼·믹스 제어)를 모른다. 미디어 쪽과는 `band_dsp::media_link`로만 잇는다.
/// `from`이 `"net"`이면 `net`과 `net::*` 모든 노드에 적용한다.
const FORBIDDEN: &[(&str, &str, &str)] = &[
    ("net", "band_dsp::jitter", "③-b"),
    ("net", "band_dsp::mixer", "③-b"),
    // net은 수신 큐(`band_dsp::media_link`)에 넣기만 한다. 피어 미디어 상태는 워커 소유(③-a3).
    ("net", "band_dsp::peer_media", "③-a3"),
    // ⑩-0~⑨b-1의 `engine::worker → engine::media_port`(#159 L2)는 ⑨b-2에서 `media_port`를 계층 5로 올려 계층 규칙이 대신한다.
];

/// 어댑터(계층 6)가 쓸 수 있는 노드: 제어 평면과 계약 DTO(설정·보고·디스크립터)를 가진 모듈만. 로직은 제어 평면에서 부른다.
const ADAPTER_MAY_USE: &[&str] = &[
    "manager",
    // 오류 코드(어댑터가 내는 `backing-*` 코드도 같은 `Code`로 만든다, #309 H1).
    "error",
    // 앱 설정(녹음 폴더, ⑦-2). 저장 형식·우선순위는 여기, Tauri 경로 조회·대화상자는 어댑터.
    "settings",
    "diag",
    "diag::export",
    "band_dsp::config",
    "engine::device::types",
    "engine::device::select",
    "engine::backing::types",
    // 연주자별 레벨 묶음의 계약 DTO(`MixLevels` — `engine_subscribe_mix`의 `onLevels` 채널 타입, P2-32).
    "engine::levels",
    "engine::measure",
    "engine::metronome::plan",
    "engine::record::sidecar",
    "engine::report",
    "net",
    "net::peer",
    // 벽시계(진단 내보내기 파일 이름 시각). 로직이 아닌 계층 0 함수(④-1에서 diag::now_ms를 옮김).
    "sys::time",
    "band_lib::commands",
    // 창 바탕색 테마(P2-42 ⑥): 앱 안 모듈, 엔진과 무관
    "band_lib::theme",
];

#[test]
fn module_dependencies_follow_layers() {
    let edges = edges();
    for ((from, to), files) in &edges {
        println!("{from} → {to}  [{}]", files.iter().cloned().collect::<Vec<_>>().join(", "));
    }
    let exc: BTreeSet<(&str, &str)> = EXCEPTIONS.iter().map(|(a, b, _)| (*a, *b)).collect();
    let mut bad = Vec::new();
    for &(from, to) in edges.keys() {
        let (lf, lt) = (layer(from), layer(to));
        if exc.contains(&(from, to)) {
            continue;
        }
        if lt > lf {
            bad.push(format!("  {from} → {to}: 위 계층 사용({lf} → {lt}) [{}]", files_of(&edges, (from, to))));
        } else if lf == 6 && !ADAPTER_MAY_USE.contains(&to) {
            bad.push(format!("  {from} → {to}: 어댑터는 제어 평면·계약 DTO만(ADAPTER_MAY_USE) [{}]", files_of(&edges, (from, to))));
        }
    }
    // 같은 계층 순환: 예외 간선을 뺀 뒤에도 남는 순환(강한 연결 요소)은 위반.
    for scc in same_layer_cycles(&edges, &exc) {
        for &(a, b) in edges.keys() {
            if scc.contains(a) && scc.contains(b) && !exc.contains(&(a, b)) {
                bad.push(format!("  {a} → {b}: 같은 계층 순환 {scc:?} [{}]", files_of(&edges, (a, b))));
            }
        }
    }
    let stale: Vec<String> = EXCEPTIONS
        .iter()
        .filter(|(a, b, _)| !edges.contains_key(&(*a, *b)))
        .map(|(a, b, s)| format!("  {a} → {b} (단계 {s})"))
        .collect();
    assert!(
        bad.is_empty(),
        "의존 방향 위반(engine-architecture.md 5절) — 코드를 고칠 것. 예외 추가는 금지(이 파일 머리 주석):\n{}",
        bad.join("\n")
    );
    assert!(
        stale.is_empty(),
        "해소된 예외 — EXCEPTIONS와 문서 5.3절에서 지우고 MAX_EXCEPTIONS를 내릴 것:\n{}",
        stale.join("\n")
    );
}

#[test]
fn forbidden_edges_absent() {
    let edges = edges();
    let covers = |rule: &str, node: &str| node == rule || node.starts_with(&format!("{rule}::"));
    let mut bad = Vec::new();
    for &(from, to) in edges.keys() {
        for (rf, rt, stage) in FORBIDDEN {
            if covers(rf, from) && to == *rt {
                bad.push(format!("  {from} → {to}: 금지 간선(단계 {stage}) [{}]", files_of(&edges, (from, to))));
            }
        }
    }
    assert!(bad.is_empty(), "금지 간선(FORBIDDEN) — net은 미디어 상태를, 워커는 미디어 명령 큐의 제어 쪽 끝을 직접 쓰지 않는다:\n{}", bad.join("\n"));
}

/// 앱(`band`)의 `[dependencies]`(7.2절 그래프, ⑩-2): Tauri와 플러그인, 직렬화·로그, 아래 두 크레이트뿐. 장치·네트워크·암호
/// 크레이트(`cpal`·`windows`·`socket2`…)가 앱에 다시 생기면 엔진 코드가 앱으로 새고 있다는 뜻이다.
const APP_EXTERN_ALLOWED: &[&str] = &[
    "tauri",
    "tauri_plugin_shell",
    "tauri_plugin_log",
    "tauri_plugin_process",
    "tauri_plugin_dialog",
    "tauri_plugin_updater",
    "serde",
    "serde_json",
    "log",
    // 커맨드 어댑터가 IPC 본문의 대체 모양 `{ base64 }`를 푼다(P2-38 C1). 암호·네트워크 용도가 아니다.
    "base64",
    "band_engine",
    "band_dsp",
];

/// 장치 백엔드 피처 하나(7.4절).
struct Backend {
    /// 피처 이름.
    feature: &'static str,
    /// 그 피처가 켜는 선택 의존(크레이트 경로 첫 마디와 같다).
    dep: &'static str,
    /// 그 크레이트 경로를 쓸 수 있는 파일(`src` 기준 접두).
    allow: &'static str,
    /// 모듈 선언 파일과 그 안의 선언들 — 바로 앞 줄이 `gate`여야 한다.
    decl_file: &'static str,
    decls: &'static [&'static str],
    gate: &'static str,
}

const BACKENDS: &[Backend] = &[
    Backend {
        feature: "backend-cpal",
        dep: "cpal",
        allow: "engine/device/cpal.rs",
        decl_file: "engine/device/mod.rs",
        decls: &["pub(crate) mod cpal;", "pub mod select;"],
        gate: "#[cfg(feature = \"backend-cpal\")]",
    },
    Backend {
        feature: "backend-wasapi",
        dep: "windows",
        allow: "engine/wasapi/",
        decl_file: "engine/mod.rs",
        decls: &["pub(crate) mod wasapi;"],
        gate: "#[cfg(all(windows, feature = \"backend-wasapi\"))]",
    },
];

/// `krate::` 경로(앞이 식별자·`:`가 아닌 것 — `std::os::windows::`·`super::cpal::`·`windows_sys::`는 아니다)를 쓰는지.
fn uses_crate_path(code: &str, krate: &str) -> bool {
    let kw = format!("{krate}::");
    let b = code.as_bytes();
    let mut from = 0;
    while let Some(i) = code[from..].find(kw.as_str()) {
        let s = from + i;
        from = s + kw.len();
        if s == 0 || !(b[s - 1].is_ascii_alphanumeric() || b[s - 1] == b'_' || b[s - 1] == b':') {
            return true;
        }
    }
    false
}

/// ⑩-2: 크레이트 사이 외부 의존 배치(7.2절 표)와 백엔드 피처(7.4절).
/// - 앱 `[dependencies]` = `APP_EXTERN_ALLOWED`, 앱에는 빌드 스크립트(`tauri-build`)가 있다.
/// - `band-engine`은 tauri·플러그인에 의존하지 않고 빌드 스크립트가 없다(`tauri-build`의 프런트 `dist` 요구가 하네스·시험에 오지 않게).
/// - `cpal`·`windows`는 `band-engine`의 선택 의존이고 각각 `backend-cpal`·`backend-wasapi`가 켠다. 기본 피처는 둘 다.
/// - 그 크레이트 경로는 백엔드 파일에서만 쓰고, 그 모듈 선언은 피처 게이트 뒤에 있다. 게이트가 빠지면 CI `Clippy (band-engine,
///   백엔드 없음)`이 컴파일 오류로도 잡지만, 여기서는 어느 줄인지 바로 말해 준다.
#[test]
fn engine_crate_deps_follow_graph() {
    let app = extern_crates(&ws_dir().join("Cargo.toml"));
    let allowed: BTreeSet<String> = APP_EXTERN_ALLOWED.iter().map(|s| s.to_string()).collect();
    assert_eq!(app, allowed, "앱 [dependencies]가 7.2절(APP_EXTERN_ALLOWED)과 다르다 — 엔진 의존은 band-engine으로");
    assert!(ws_dir().join("build.rs").exists(), "앱 빌드 스크립트(tauri-build)");
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
    let engine = extern_crates(&manifest);
    assert!(!engine.iter().any(|d| d.starts_with("tauri")), "band-engine이 tauri에 의존한다: {engine:?}");
    // 진단 zip 도구(#309 M4)는 엔진 밖에 둔다: 엔진·앱·band-dsp는 그것에 의존하지 않고(판정 기준을 고쳐도 제품 크레이트가 바뀌지
    // 않게), 도구는 엔진을 개발 의존(형식 호환 시험)으로만 쓴다 — 일반 의존이면 엔진 전체가 도구의 제품 의존이 된다.
    for (who, deps) in [("앱", &app), ("band-engine", &engine), ("band-dsp", &extern_crates(&dsp_dir().join("Cargo.toml")))] {
        assert!(!deps.contains("band_diag_report"), "{who}가 band-diag-report에 일반 의존한다 — 도구 크레이트는 제품이 쓰지 않는다");
    }
    let report = extern_crates(&ws_dir().join("crates").join("band-diag-report").join("Cargo.toml"));
    assert!(report.contains("band_dsp") && !report.contains("band_engine"), "band-diag-report의 일반 의존: {report:?} — 엔진은 개발 의존으로만");
    assert!(!Path::new(env!("CARGO_MANIFEST_DIR")).join("build.rs").exists(), "band-engine에 빌드 스크립트를 두지 않는다");
    let toml = std::fs::read_to_string(&manifest).expect("Cargo.toml");
    let line = |key: &str| toml.lines().map(str::trim).find(|l| l.starts_with(&format!("{key} ="))).unwrap_or_else(|| panic!("band-engine Cargo.toml: {key} 없음"));
    let default = line("default");
    for Backend { feature, dep, allow, decl_file, decls, gate } in BACKENDS {
        assert!(engine.contains(*dep), "band-engine 의존에 {dep} 없음");
        assert!(line(dep).contains("optional = true"), "{dep}는 선택 의존이어야 한다(백엔드 피처 뒤): {}", line(dep));
        assert!(line(feature).contains(&format!("\"dep:{dep}\"")), "{feature}가 dep:{dep}를 켜지 않는다: {}", line(feature));
        assert!(default.contains(&format!("\"{feature}\"")), "기본 피처에 {feature} 없음(앱은 기본으로 켠다): {default}");
        assert!(!app.contains(*dep), "앱이 {dep}에 직접 의존한다");
        // 크레이트 경로를 쓰는 파일
        let mut files = Vec::new();
        rs_files(&src_dir(), &mut files);
        let users: Vec<String> = files
            .iter()
            .filter(|f| uses_crate_path(&strip(&std::fs::read_to_string(f).expect("읽기")), dep))
            .map(|f| rel_of(f))
            .collect();
        assert!(!users.is_empty(), "{dep}:: 사용처를 찾지 못했다(검사기 확인)");
        let outside: Vec<&String> = users.iter().filter(|r| !r.starts_with(allow)).collect();
        assert!(outside.is_empty(), "{dep}::를 백엔드 파일({allow}) 밖에서 쓴다 — {feature} 없이 컴파일되지 않는다: {outside:?}");
        // 모듈 선언의 게이트(바로 앞 비어 있지 않은 줄)
        let text = std::fs::read_to_string(src_file(decl_file)).expect("읽기");
        let lines: Vec<&str> = text.lines().map(str::trim).collect();
        for d in *decls {
            let i = lines.iter().position(|l| l == d).unwrap_or_else(|| panic!("{decl_file}: `{d}` 없음"));
            let prev = lines[..i].iter().rev().find(|p| !p.is_empty()).copied().unwrap_or("");
            assert_eq!(prev, *gate, "{decl_file}: `{d}`는 {feature} 게이트 뒤에 있어야 한다");
        }
    }
    assert!(line("asio").contains("\"backend-cpal\"") && line("asio").contains("\"band-dsp/asio\""), "asio는 cpal 백엔드와 band-dsp/asio를 켠다");
    // 앱은 asio를 엔진으로 넘긴다
    let app_toml = std::fs::read_to_string(ws_dir().join("Cargo.toml")).expect("앱 Cargo.toml");
    let app_asio = app_toml.lines().map(str::trim).find(|l| l.starts_with("asio =")).expect("앱 asio 피처");
    assert!(app_asio.contains("\"band-engine/asio\""), "앱 asio가 band-engine/asio를 켜지 않는다: {app_asio}");
    // 변이: 크레이트 경로만 잡는다.
    assert!(uses_crate_path("use cpal::traits::DeviceTrait;", "cpal"));
    assert!(uses_crate_path("fn f() { windows::Win32::Foundation::HANDLE(0); }", "windows"));
    assert!(!uses_crate_path("use super::cpal::CpalBackend;", "cpal"));
    assert!(!uses_crate_path("use std::os::windows::io::AsRawSocket;", "windows"));
    assert!(!uses_crate_path("use windows_sys::Win32::Foundation;", "windows"));
}

#[test]
fn exception_list_is_a_ratchet() {
    assert_eq!(
        EXCEPTIONS.len(),
        MAX_EXCEPTIONS,
        "예외 수가 상한과 다르다. 지웠으면 MAX_EXCEPTIONS를 내리고, 늘리지 말 것(새 예외 추가 금지)"
    );
    for (a, b, s) in EXCEPTIONS {
        assert!(OPEN_STAGES.contains(s), "{a} → {b}: 풀 단계 {s}가 열린 단계(OPEN_STAGES)가 아니다");
    }
}

#[test]
fn every_node_is_listed_once() {
    let mut seen = BTreeSet::new();
    for (k, _) in all_nodes() {
        assert!(seen.insert(*k), "NODES·DSP_NODES 중복: {k}");
    }
    for (k, _) in DSP_NODES {
        assert!(*k == DSP_ROOT || k.starts_with(&format!("{DSP_ROOT}::")), "DSP_NODES는 {DSP_ROOT}::로 시작: {k}");
    }
    for (k, _) in NODES {
        assert!(!k.starts_with(DSP_ROOT) && !k.starts_with(APP_ROOT), "NODES에 band-dsp·앱 노드: {k}");
    }
    for (k, l) in APP_NODES {
        assert!(*k == APP_ROOT || k.starts_with(&format!("{APP_ROOT}::")), "APP_NODES는 {APP_ROOT}::로 시작: {k}");
        assert_eq!(*l, 6, "앱 노드는 어댑터(계층 6)뿐: {k}");
    }
    assert!(!NODES.iter().chain(DSP_NODES).any(|(_, l)| *l == 6), "계층 6(어댑터)은 앱 크레이트에만 있다(⑩-2)");
    for (a, b, _) in EXCEPTIONS {
        assert!(seen.contains(a) && seen.contains(b), "EXCEPTIONS의 노드가 NODES에 없음: {a} → {b}");
    }
    for (a, b, _) in FORBIDDEN {
        assert!(seen.contains(a) && seen.contains(b), "FORBIDDEN의 노드가 NODES에 없음: {a} → {b}");
    }
    for a in ADAPTER_MAY_USE {
        assert!(seen.contains(a), "ADAPTER_MAY_USE의 노드가 노드 표에 없음: {a}");
    }
}
