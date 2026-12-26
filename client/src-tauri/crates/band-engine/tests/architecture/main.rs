//! 모듈 의존 방향 검사(`docs/overhaul/engine-architecture.md` 5절).
//!
//! `src/**/*.rs`의 `use`·경로(`crate::…`, `super::…`, `self::…`, 자식 모듈 이름으로 시작하는 상대 경로)를 읽어
//! 모듈 노드 사이 간선을 만들고 규칙을 본다.
//!
//! 크레이트 셋(엔진 R-1 ⑩-1·⑩-2, `engine-stage5-10-scope.md` 7.2절), 파서 하나:
//! - 이 크레이트 `band-engine`(`crates/band-engine/src`, 노드 표 `NODES` — 이름에 접두가 없다, 뿌리 `lib.rs`는 `band_engine`),
//! - 결정적 코어 `band-dsp`(`crates/band-dsp/src`, 노드 표 `DSP_NODES` — 이름이 `band_dsp::`로 시작),
//! - 앱 `band`(워크스페이스 루트 `src`, 노드 표 `APP_NODES` — 이름이 `band_lib::`로 시작, 계층 6 어댑터).
//!
//! `band-dsp`·앱의 모듈은 앞에 크레이트 이름을 붙인 경로로 보고(`crate::`도 그 뿌리), 위 크레이트의 `band_dsp::…`·
//! `band_engine::…` 경로는 그 노드로 가는 간선이다 — 계층·`FORBIDDEN`("net은 미디어 상태를 모른다")·`ADAPTER_MAY_USE`
//! ("어댑터는 제어 평면·계약 DTO만")가 크레이트 경계를 넘어서도 그대로 선다. 반대 방향(아래 크레이트 → 위 크레이트)과
//! 매니페스트에 없는 외부 크레이트는 컴파일러가 막는다(의존이 없다) — 그래서 의존 목록은 매니페스트 검사
//! (`dsp_crate_uses_only_dsp_deps`, `engine_crate_deps_follow_graph`)로 고정한다.
//! 1. 계층: 노드는 자기 계층 이하만 쓴다. 같은 계층은 허용하되 순환(강한 연결 요소, 길이 무관)은 금지.
//!    어댑터(6)는 `ADAPTER_MAY_USE`만. 테스트 표면 `testing`(7)은 맨 위라 무엇이든 쓰고, 아무도 그것을 쓰지 못한다.
//! 2. 예외 래칫: 지금 어긋난 간선은 `EXCEPTIONS`에 "풀 단계"와 함께 고정돼 있다.
//!    - 목록 밖 위반은 0이어야 한다. **새 예외 추가는 금지**: 새 어긋남은 고친다. 꼭 필요하면 PR 본문에 사유를 적고
//!      리뷰에서 High로 다룬다(`MAX_EXCEPTIONS`를 올려야 해서 diff에 보인다).
//!    - 목록 안 항목이 해소되면(간선이 사라지면) 실패한다 → 지우고 `MAX_EXCEPTIONS`를 내린다.
//!    - 풀 단계는 아직 열린 단계(`OPEN_STAGES`)여야 한다.
//!
//! 파서 전제(어기면 `parser_assumptions_hold`가 실패):
//! - 단위 테스트 모듈 `#[cfg(test)] mod tests { … }`는 파일 끝에 있다. 그 안은 보지 않는다(테스트는 계층을 건너 도우미를 쓸 수 있다).
//! - 원시 문자열 `r"…"`, `r#"…"#`는 지운다(`#` 개수 일치). 주석·문자열·문자 리터럴 안의 경로는 간선이 아니다.
//!
//! 간선 목록 보기: `cargo test --test architecture -- --nocapture`.
//!
//! 파일 나눔(#309 L7, `tests/sim/`처럼 한 시험 바이너리): 이 파일은 소스 해석기(주석·문자열 지우기, `use`·경로 → 모듈 간선,
//! 함수 본문 자르기)와 노드 표, 해석기 자체 검사. 검사는 `layers.rs`(계층·금지 간선·예외 래칫·매니페스트 의존),
//! `dsp.rs`(`band-dsp` 경계), `surface.rs`(공개 표면·시험 표면), `locks.rs`(워커·송신 경로 락), `rt.rs`(RT 콜백 규칙)에 있다.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

mod dsp;
mod layers;
mod locks;
mod rt;
mod surface;

/// 노드 → (계층, 이름). 계층 번호가 작을수록 아래(기초)다. 문서 5절 표와 같다.
const NODES: &[(&str, u8)] = &[
    // 0 공용 기초(플랫폼 호출 포함 — `sys::*`는 OS API를 부르므로 `band-dsp`에 들지 않는다, ⑩-0). 결정적 기초는 `DSP_NODES`.
    ("sys", 0),
    ("sys::prio", 0),
    ("sys::cpu", 0),
    ("sys::pin_adapt", 0),
    ("sys::placement", 0),
    ("sys::time", 0),
    // 오류 코드(`Code`·`EngineError` — 커맨드 오류의 `"코드: 설명"` 꼴, #309 H1). 어느 계층이든 쓴다.
    ("error", 0),
    // 1 알고리즘·상태(스레드·소켓 없음). 이 크레이트에 남은 것 — `band-dsp`가 쓰지 않는 순수 노드와 OS 난수·정규식을 쓰는 노드.
    ("engine::device::types", 1),
    ("net::connlog", 1),
    ("net::crypto", 1),
    // Ping 평문 조립·해석과 에코 상태(순수 — 소켓·스레드·락 없음, ⑥-7). 하네스(`tests/sim/loss_codec.rs`)가 쓴다.
    ("net::peer::ping", 1),
    ("diag::mask", 1),
    ("engine::measure::analysis", 1),
    ("engine::metronome::plan", 1),
    // 음원 함께 재생 계약 DTO·한도(P2-38): serde만 쓴다. 어댑터(`commands.rs`)가 쓴다.
    ("engine::backing::types", 1),
    ("engine::wasapi::format", 1),
    // 2 E 장치 I/O·RT
    ("engine::rt", 2),
    // 연주자별 레벨 묶음(P2-32): 믹스 탭 스레드가 소스 슬롯(`engine::rt`)의 누적 레벨을 읽어 100 ms 묶음을 만든다. 계약 DTO
    // (`MixLevels`)도 여기 있어 어댑터가 쓴다. `engine`(파사드)·net을 모른다(ssrc → 피어 ID는 넘겨받은 함수).
    ("engine::levels", 2),
    // 녹음 파일 쓰기(파일 I/O·벽시계, 녹음 쓰기 스레드 전용). ⑩-0에서 계층 1에서 올림(`engine-stage5-10-scope.md` 7.1절).
    ("engine::wav", 2),
    ("engine::flac", 2),
    ("engine::device", 2),
    ("engine::device::backend", 2),
    ("engine::device::cpal", 2),
    ("engine::device::select", 2),
    ("engine::device::fake", 2),
    ("engine::wasapi", 2),
    ("engine::wasapi::enumerate", 2),
    ("engine::wasapi::stream", 2),
    ("engine::wasapi::probe", 2),
    ("engine::record", 2),
    ("engine::record::rt_ring", 2),
    ("engine::record::marks", 2),
    ("engine::record::sidecar", 2),
    ("engine::record::writer", 2),
    // 음원 함께 재생(P2-38): 저장소·제어·`band-backing` 스레드·링·인코딩 스레드. `types`는 계약 DTO·한도(순수).
    ("engine::backing", 2),
    ("engine::backing::rt", 2),
    ("engine::backing::store", 2),
    ("engine::backing::ctl", 2),
    ("engine::backing::feeder", 2),
    // 음원 스레드 밀림 계측(P1-14d): 스레드 루프가 시계·스레드 사이클·페이지 폴트를 읽어 원자값 칸에 적는다.
    ("engine::backing::stall", 2),
    ("engine::backing::encode", 2),
    // 워커 → `band-backing`의 귀 시각 사상 슬롯과 기준 피어(E2b).
    ("engine::backing::sync", 2),
    ("engine::metronome", 2),
    ("engine::metronome::click", 2),
    ("engine::metronome::sched", 2),
    // 3 D 네트워크
    ("net", 3),
    ("net::peer", 3),
    // 계약 DTO(어댑터가 쓰는 디스크립터). `net::peer`의 다른 항목을 쓰지 않는다(⑥-7). `conn`은 `Peer`와 서로 불러 `net::peer`로 접힌다.
    ("net::peer::descriptor", 3),
    ("net::relay", 3),
    ("net::stun", 3),
    ("net::qos", 3),
    // 송신 큐 지연·락 대기 계측(`Mutex`·`Instant::now`). 칸 함수는 `band_dsp::histo`로 내리고 나머지는 계층 3(⑩-0).
    ("net::txlat", 3),
    // 4 C 워커 파이프라인
    ("engine::worker", 4),
    ("engine::measure", 4),
    ("engine::measure::loopback", 4),
    ("engine::measure::echo", 4),
    // 5 B 제어 평면
    // 미디어 명령 큐의 제어 평면 쪽 끝(`MediaPort`: Mutex·수면·시계). 링은 `band_dsp::peer_media`가 만든다(⑩-0). ⑩-0~⑩-3에는
    // 하네스(당시 `engine::sim`, 계층 4)가 써서 계층 4였다. 하네스가 테스트 타깃(`tests/sim`, `testing` 경유)으로 나간 뒤 제품에서
    // 쓰는 곳은 `engine`(5)뿐이라 ⑨b-2에서 문서 7.3절 처음 안대로 5로 올렸다 — 이제 워커(4)가 부르면 계층 규칙으로 실패한다
    // (전에는 `FORBIDDEN`의 `engine::worker → engine::media_port`가 막았다, #159 L2).
    ("engine::media_port", 5),
    ("engine", 5),
    ("engine::cpuprof", 5),
    ("engine::report", 5),
    ("manager", 5),
    ("settings", 5),
    ("diag", 5),
    ("diag::timeline", 5),
    ("diag::export", 5),
    // 크레이트 뿌리(`lib.rs` — 모듈 선언뿐). ⑩-1까지는 앱 뿌리(`crate`, 계층 6)였다. 어댑터(6)는 앱 크레이트의 `APP_NODES`.
    ("band_engine", 5),
    // 7 테스트 표면(`cfg(any(test, feature = "test-support"))`, ⑨a). 모든 계층을 다시 내보낸다. 제품 노드는 위 계층을 못 쓰므로
    // 이 노드를 쓰는 제품 코드도 계층 규칙으로 실패한다(제품 빌드에서는 컴파일도 안 된다 — CI `Clippy (제품 구성)`).
    ("testing", 7),
];

/// `band-dsp`(`crates/band-dsp/src`)의 노드(⑩-1). 계층은 옮기기 전(`engine::*`·`net::*`일 때)과 같다. 이 크레이트의
/// `band_dsp::…` 경로도 이 노드로 간다. 정의(ADR 제안 3): 스레드를 만들지 않고, 소켓·파일·장치·OS API를 부르지 않고,
/// 벽시계를 읽지 않는 코드.
const DSP_NODES: &[(&str, u8)] = &[
    // 0
    ("band_dsp::config", 0),
    ("band_dsp::packet", 0),
    // 스레드 우선순위 결과 슬롯(원자값·enum). `sys::prio`(OS 호출)가 쓰고 `band_dsp::stats`가 필드로 갖는다(⑩-0).
    ("band_dsp::prio_slot", 0),
    // 1
    ("band_dsp::codec", 1),
    ("band_dsp::resample", 1),
    ("band_dsp::jitter", 1),
    ("band_dsp::relay_codec", 1),
    ("band_dsp::mixer", 1),
    ("band_dsp::peer_media", 1),
    ("band_dsp::stats", 1),
    ("band_dsp::rt_timing", 1),
    // 지연 히스토그램 칸 함수(순수). `rt_timing`·`net::txlat`이 쓴다(⑩-0).
    ("band_dsp::histo", 1),
    ("band_dsp::clock", 1),
    ("band_dsp::media_link", 1),
    ("band_dsp::types", 1),
    // 음원 함께 재생(P2-38): Ogg 읽기·쓰기·색인·검증, 스템 디코더, 올리기 인코더, 가변 비율 리샘플러·기울기 보정 시간축·계획 계산·속도 서보. 스레드·I/O·시계 없음.
    ("band_dsp::backing", 1),
    // 크레이트 뿌리(`lib.rs` — 모듈 선언뿐)
    ("band_dsp", 1),
];

/// 앱 `band`(워크스페이스 루트 `src`, lib 이름 `band_lib`)의 노드(⑩-2). 전부 계층 6 어댑터 — Tauri 진입점(`lib.rs`의 `run`),
/// 커맨드(`commands`), 창 바탕색 테마(`theme`, P2-42 ⑥), 실행 파일(`main.rs`). `ADAPTER_MAY_USE`만 쓸 수 있다. 엔진·dsp는 앱에 의존하지 않으므로(컴파일러가
/// 막는다) 이 노드로 오는 간선은 앱 안에서만 생긴다.
const APP_NODES: &[(&str, u8)] = &[("band_lib", 6), ("band_lib::commands", 6), ("band_lib::theme", 6), ("band_lib::main", 6)];

/// 이 크레이트(`band-engine`) 소스.
fn src_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

/// 워크스페이스 루트(`client/src-tauri` — 앱 패키지 `band`).
fn ws_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
}

/// 앱(`band`) 소스(⑩-2).
fn app_src_dir() -> PathBuf {
    ws_dir().join("src")
}

/// `band-dsp` 소스(⑩-1).
fn dsp_dir() -> PathBuf {
    ws_dir().join("crates").join("band-dsp")
}

fn dsp_src_dir() -> PathBuf {
    dsp_dir().join("src")
}

/// 진단 zip → 결과표 도구 크레이트(#309 M4, 엔진의 `diag::report`에서 옮김). 엔진을 개발 의존으로만 쓰는 바깥 사용처다 —
/// 시험 표면(`testing`)·공개 표면의 "밖에서 쓰는가" 검사와 `tests_use_only_testing_surface`가 이 크레이트의 src·examples도 본다.
fn diag_report_dirs() -> [PathBuf; 2] {
    let d = ws_dir().join("crates").join("band-diag-report");
    [d.join("src"), d.join("examples")]
}

/// 이 검사기 자신의 파일들(`tests/architecture/`, #309 L7 전에는 `tests/architecture.rs` 한 파일). 검사 문자열·이름을 담고 있어
/// "밖에서 쓰는가"(`identifiers`·`path_or_call_identifiers`)와 `tests_use_only_testing_surface`에서 뺀다.
fn checker_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("architecture")
}

/// `band-dsp` 모듈 경로의 첫 마디(노드 이름 `band_dsp::…`와 같다).
const DSP_ROOT: &str = "band_dsp";
/// 앱 모듈 경로의 첫 마디(lib 이름, 노드 이름 `band_lib::…`와 같다).
const APP_ROOT: &str = "band_lib";
/// 이 크레이트의 이름(앱이 쓰는 경로 `band_engine::…`의 첫 마디, 뿌리 노드 이름).
const ENGINE_ROOT: &str = "band_engine";

/// 파일 → 보고용 상대 경로: 이 크레이트는 `src` 기준(`engine/rt.rs`), 다른 크레이트는 워크스페이스 루트 기준
/// (`crates/band-dsp/src/jitter/mod.rs`, `src/commands.rs`).
fn rel_of(f: &Path) -> String {
    let r = f.strip_prefix(src_dir()).or_else(|_| f.strip_prefix(ws_dir())).unwrap_or(f);
    r.display().to_string().replace('\\', "/")
}

/// `rel_of`의 반대: `crates/…`·`src/…`면 워크스페이스 루트 기준, 아니면 이 크레이트 `src` 기준.
fn src_file(rel: &str) -> PathBuf {
    if rel.starts_with("crates/") || rel.starts_with("src/") {
        ws_dir().join(rel)
    } else {
        src_dir().join(rel)
    }
}

fn rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).expect("src 읽기") {
        let p = e.expect("항목").path();
        if p.is_dir() {
            rs_files(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

/// `#[path = "x.rs"] mod name;`로 붙인 파일 → 그 모듈 경로(부모 모듈 + name).
fn path_attr_modules(files: &[PathBuf]) -> BTreeMap<PathBuf, Vec<String>> {
    let mut out = BTreeMap::new();
    for f in files {
        let text = std::fs::read_to_string(f).expect("읽기");
        let mut lines = text.lines().map(str::trim).peekable();
        while let Some(l) = lines.next() {
            let Some(rest) = l.strip_prefix("#[path = \"") else { continue };
            let target = rest.trim_end_matches("\"]");
            while lines.peek().is_some_and(|n| n.starts_with("#[")) {
                lines.next();
            }
            let Some(name) = lines.next().and_then(|n| n.strip_prefix("mod ")).map(|n| n.trim_end_matches(';').trim()) else {
                continue;
            };
            let dir = f.parent().expect("부모");
            let mut module = module_of_file(f);
            module.push(name.to_string());
            out.insert(dir.join(target), module);
        }
    }
    out
}

/// 파일 → 모듈 경로(세그먼트). `src/engine/mod.rs` → [engine], `src/engine/worker/send.rs` → [engine, worker, send].
/// `band-dsp`는 앞에 `band_dsp`: `crates/band-dsp/src/jitter/target.rs` → [band_dsp, jitter, target], `lib.rs` → [band_dsp].
/// 앱은 앞에 `band_lib`: `src/commands.rs`(워크스페이스 루트) → [band_lib, commands], `main.rs` → [band_lib, main].
fn module_of_file(file: &Path) -> Vec<String> {
    let (rel, mut segs) = if let Ok(r) = file.strip_prefix(dsp_src_dir()) {
        (r, vec![DSP_ROOT.to_string()])
    } else if let Ok(r) = file.strip_prefix(app_src_dir()) {
        (r, vec![APP_ROOT.to_string()])
    } else {
        (file.strip_prefix(src_dir()).expect("src 아래"), Vec::new())
    };
    segs.extend(rel.iter().map(|s| s.to_string_lossy().into_owned()));
    let last = segs.pop().unwrap_or_default();
    let stem = last.trim_end_matches(".rs");
    if stem != "mod" && stem != "lib" {
        segs.push(stem.to_string());
    }
    segs
}

/// 세 크레이트의 노드 표.
fn all_nodes() -> impl Iterator<Item = &'static (&'static str, u8)> {
    NODES.iter().chain(DSP_NODES).chain(APP_NODES)
}

/// 모듈 경로 → 노드: 가장 긴 접두가 노드 표(`NODES`·`DSP_NODES`·`APP_NODES`)에 있는 것. 이 크레이트의 뿌리 `lib.rs`(빈 경로)는 `band_engine`.
fn node_of(path: &[String]) -> Option<&'static str> {
    if path.is_empty() {
        return Some(ENGINE_ROOT);
    }
    (1..=path.len()).rev().find_map(|n| {
        let key = path[..n].join("::");
        all_nodes().find(|(k, _)| *k == key).map(|(k, _)| *k)
    })
}

/// 주석과 문자열 리터럴을 지운다(경로처럼 보이는 문서·메시지를 간선으로 세지 않게).
fn strip(src: &str) -> String {
    let b = src.as_bytes();
    let mut out = String::with_capacity(src.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'/' && b.get(i + 1) == Some(&b'/') {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
        } else if b[i] == b'/' && b.get(i + 1) == Some(&b'*') {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i += 2;
        } else if let Some(end) = raw_string_end(b, i) {
            i = end;
            out.push_str("\"\"");
        } else if b[i] == b'"' {
            i += 1;
            while i < b.len() && b[i] != b'"' {
                if b[i] == b'\\' {
                    i += 1;
                }
                i += 1;
            }
            i += 1;
            out.push_str("\"\"");
        } else if b[i] == b'\'' && b.get(i + 1) == Some(&b'\\') {
            // 이스케이프 문자 리터럴 '\n', '\"', '\u{..}'
            i += 2;
            while i < b.len() && b[i] != b'\'' {
                i += 1;
            }
            i += 1;
        } else if b[i] == b'\'' && b.get(i + 2) == Some(&b'\'') {
            // 문자 리터럴 'x'(수명 'a는 그대로 둔다)
            i += 3;
        } else {
            let ch = src[i..].chars().next().unwrap_or(' ');
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// `i`가 원시 문자열(`r"…"`, `r#"…"#`, `br"…"`) 시작이면 그 끝 다음 위치.
fn raw_string_end(b: &[u8], i: usize) -> Option<usize> {
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let byte_prefix = i > 0 && b[i - 1] == b'b' && (i < 2 || !ident(b[i - 2]));
    if b[i] != b'r' || (i > 0 && ident(b[i - 1]) && !byte_prefix) {
        return None;
    }
    let mut j = i + 1;
    let mut hashes = 0;
    while b.get(j) == Some(&b'#') {
        hashes += 1;
        j += 1;
    }
    if b.get(j) != Some(&b'"') {
        return None;
    }
    j += 1;
    while j < b.len() {
        if b[j] == b'"' && b[j + 1..].iter().take(hashes).filter(|&&c| c == b'#').count() == hashes {
            return Some(j + 1 + hashes);
        }
        j += 1;
    }
    Some(b.len())
}

/// 단위 테스트 모듈이 파일 끝에 있는지(그 뒤에 코드가 없는지). 주석·문자열을 지운 코드 기준.
fn unit_tests_at_end(src: &str) -> bool {
    let code = strip(src);
    let cut = without_unit_tests(&code).len();
    if cut == code.len() {
        return true;
    }
    let rest = &code[cut..];
    let Some(open) = rest.find('{') else { return false };
    let mut depth = 0usize;
    for (k, c) in rest[open..].char_indices() {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return rest[open + k + 1..].trim().is_empty();
                }
            }
            _ => {}
        }
    }
    false
}

/// 단위 테스트 모듈 앞까지만 남긴다.
fn without_unit_tests(src: &str) -> &str {
    let mut at = 0;
    for line in src.split_inclusive('\n') {
        let rest = src[at + line.len()..].trim_start();
        if line.trim() == "#[cfg(test)]" && rest.strip_prefix("mod tests").is_some_and(|r| r.trim_start().starts_with('{')) {
            return &src[..at];
        }
        at += line.len();
    }
    src
}

/// `use a::{b, c::{d, e}};`를 펼친다.
fn expand_use(tree: &str, prefix: &str, out: &mut Vec<String>) {
    let tree = tree.trim();
    if let Some(open) = tree.find('{') {
        let head = tree[..open].trim().trim_end_matches("::");
        let inner = &tree[open + 1..tree.rfind('}').unwrap_or(tree.len())];
        let base = join(prefix, head);
        let mut depth = 0;
        let mut start = 0;
        for (i, c) in inner.char_indices() {
            match c {
                '{' => depth += 1,
                '}' => depth -= 1,
                ',' if depth == 0 => {
                    expand_use(&inner[start..i], &base, out);
                    start = i + 1;
                }
                _ => {}
            }
        }
        expand_use(&inner[start..], &base, out);
    } else if !tree.is_empty() {
        let path = tree.split(" as ").next().unwrap_or(tree).trim();
        out.push(join(prefix, path));
    }
}

fn join(a: &str, b: &str) -> String {
    match (a.is_empty(), b.is_empty()) {
        (true, _) => b.to_string(),
        (_, true) => a.to_string(),
        _ => format!("{a}::{b}"),
    }
}

/// 이 파일이 선언한 자식 모듈 이름(`mod a;`, `pub mod a;`, 인라인 `mod a { … }`). 상대 경로 `a::…`의 해석에 쓴다.
fn declared_children(code: &str) -> BTreeSet<String> {
    let b = code.as_bytes();
    let mut out = BTreeSet::new();
    let mut from = 0;
    while let Some(i) = find_word(&code[from..], "mod ") {
        let at = from + i;
        let rest = &code[at + 4..];
        let n = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(rest.len());
        let after = rest[n..].trim_start();
        if n > 0 && (after.starts_with(';') || after.starts_with('{')) && (at == 0 || b[at - 1] != b':') {
            out.insert(rest[..n].to_string());
        }
        from = at + 4;
    }
    out
}

/// 파일 안의 크레이트 내부 경로와 그 위치(모듈 경로로 해석 전): `use` 문(펼침), 본문의 `crate::`/`super::`/`self::`
/// 경로, 자식 모듈 이름으로 시작하는 상대 경로(`peer::Peer`).
fn raw_paths(code: &str, children: &BTreeSet<String>) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    // use 문(범위는 본문 스캔에서 뺀다 — `use crate::{a, b}`의 `crate::`를 거짓 간선으로 다시 잡지 않게)
    let mut uses: Vec<(usize, usize)> = Vec::new();
    let mut base = 0;
    while let Some(i) = find_word(&code[base..], "use ") {
        let at = base + i;
        let after = &code[at + 4..];
        let end = after.find(';').unwrap_or(after.len());
        let mut v = Vec::new();
        expand_use(&after[..end], "", &mut v);
        out.extend(v.into_iter().map(|p| (at, p)));
        uses.push((at, at + 4 + end));
        base = at + 4 + end;
    }
    let in_use = |s: usize| uses.iter().any(|&(a, e)| a <= s && s < e);
    // 본문의 경로(타입·함수 경로)
    let b = code.as_bytes();
    let mut kws: Vec<String> = vec!["crate::".into(), "super::".into(), "self::".into(), format!("{DSP_ROOT}::"), format!("{ENGINE_ROOT}::")];
    kws.extend(children.iter().map(|c| format!("{c}::")));
    for kw in &kws {
        let mut from = 0;
        while let Some(i) = code[from..].find(kw.as_str()) {
            let s = from + i;
            from = s + kw.len();
            if in_use(s) || (s > 0 && (b[s - 1].is_ascii_alphanumeric() || b[s - 1] == b'_' || b[s - 1] == b':')) {
                continue;
            }
            let end = code[s..]
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == ':'))
                .map_or(code.len(), |e| s + e);
            if code[end..].starts_with('{') {
                continue; // `crate::{…}` 묶음은 use 문에서만 나온다
            }
            out.push((s, code[s..end].trim_end_matches(':').to_string()));
        }
    }
    out
}

/// 파일 안의 인라인 모듈(`mod name { … }`) 범위: (시작, 끝, 이름 경로).
fn inline_modules(code: &str) -> Vec<(usize, usize, Vec<String>)> {
    let b = code.as_bytes();
    let mut ranges = Vec::new();
    let mut stack: Vec<(usize, usize, String)> = Vec::new(); // (여는 위치, 깊이, 이름)
    let mut depth = 0usize;
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'{' => depth += 1,
            b'}' => {
                if let Some(&(start, d, _)) = stack.last() {
                    if d == depth {
                        let names: Vec<String> = stack.iter().map(|s| s.2.clone()).collect();
                        ranges.push((start, i, names));
                        stack.pop();
                    }
                }
                depth = depth.saturating_sub(1);
            }
            b'm' if code[i..].starts_with("mod ") && (i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_')) => {
                let rest = &code[i + 4..];
                let name_len = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(rest.len());
                let after = rest[name_len..].trim_start();
                if name_len > 0 && after.starts_with('{') {
                    let open = i + 4 + name_len + (rest[name_len..].len() - after.len());
                    stack.push((open, depth + 1, rest[..name_len].to_string()));
                    i = open; // 다음 반복에서 '{'를 센다
                    continue;
                }
            }
            _ => {}
        }
        i += 1;
    }
    ranges
}

/// 위치 `at`의 모듈 경로(파일 모듈 + 가장 안쪽 인라인 모듈).
fn module_at(file_module: &[String], inline: &[(usize, usize, Vec<String>)], at: usize) -> Vec<String> {
    let inner = inline.iter().filter(|(s, e, _)| *s <= at && at <= *e).max_by_key(|(_, _, n)| n.len());
    let mut m = file_module.to_vec();
    if let Some((_, _, names)) = inner {
        m.extend(names.iter().cloned());
    }
    m
}

fn find_word(s: &str, w: &str) -> Option<usize> {
    let b = s.as_bytes();
    let mut from = 0;
    while let Some(i) = s[from..].find(w) {
        let p = from + i;
        if p == 0 || !(b[p - 1].is_ascii_alphanumeric() || b[p - 1] == b'_') {
            return Some(p);
        }
        from = p + w.len();
    }
    None
}

/// 경로를 이 파일의 모듈 기준으로 절대 모듈 경로로 바꾼다. 첫 세그먼트가 자식 모듈 이름(`children`)이면 `self::`로 본다.
/// `crate::`는 그 파일 크레이트의 뿌리(`band-dsp`면 [band_dsp], 앱이면 [band_lib]), `band_dsp::`는 `band-dsp` 노드로(⑩-1),
/// `band_engine::`은 이 크레이트 노드로(접두 없음, ⑩-2) 간다. 그 밖의 크레이트(std, 외부 크레이트, 실행 파일의 `band_lib::`)면 None.
fn resolve(path: &str, module: &[String], children: &BTreeSet<String>) -> Option<Vec<String>> {
    let segs: Vec<&str> = path.split("::").filter(|s| !s.is_empty()).collect();
    let mut cur: Vec<String>;
    let mut it = segs.iter().peekable();
    match it.peek().copied() {
        Some(&"crate") => {
            it.next();
            cur = match module.first().map(String::as_str) {
                Some(r @ (DSP_ROOT | APP_ROOT)) => vec![r.to_string()],
                _ => Vec::new(),
            };
        }
        Some(&DSP_ROOT) => cur = Vec::new(),
        Some(&ENGINE_ROOT) => {
            it.next();
            cur = Vec::new();
        }
        Some(&"super") | Some(&"self") => {
            cur = module.to_vec();
            while let Some(&&s) = it.peek() {
                match s {
                    "super" => {
                        cur.pop();
                    }
                    "self" => {}
                    _ => break,
                }
                it.next();
            }
        }
        Some(first) if children.contains(*first) => cur = module.to_vec(),
        _ => return None,
    }
    cur.extend(it.map(|s| s.to_string()));
    Some(cur)
}

fn layer(node: &str) -> u8 {
    all_nodes().find(|(k, _)| *k == node).map(|(_, l)| *l).expect("NODES·DSP_NODES·APP_NODES에 있는 노드")
}

/// 세 크레이트(이 크레이트, `band-dsp`, 앱)의 소스 파일과 그 모듈 경로.
fn source_files() -> Vec<(PathBuf, Vec<String>)> {
    let mut files = Vec::new();
    rs_files(&src_dir(), &mut files);
    rs_files(&dsp_src_dir(), &mut files);
    rs_files(&app_src_dir(), &mut files);
    let attached = path_attr_modules(&files);
    files
        .into_iter()
        .map(|f| {
            let m = attached.get(&f).cloned().unwrap_or_else(|| module_of_file(&f));
            (f, m)
        })
        .collect()
}

/// 실제 간선(from → to, 노드 단위)과 그 간선이 나온 파일.
fn edges() -> BTreeMap<(&'static str, &'static str), BTreeSet<String>> {
    let mut edges: BTreeMap<(&str, &str), BTreeSet<String>> = BTreeMap::new();
    for (f, module) in source_files() {
        // 파일로 뗀 단위 테스트 모듈(`#[cfg(test)] mod tests;` → `tests.rs`)도 보지 않는다.
        if module.last().is_some_and(|m| m == "tests") {
            continue;
        }
        let from = node_of(&module).unwrap_or_else(|| panic!("{}: NODES에 없는 모듈 {:?} — 표에 계층을 정해 넣을 것", f.display(), module));
        let text = std::fs::read_to_string(&f).expect("읽기");
        let code = strip(without_unit_tests(&text));
        let inline = inline_modules(&code);
        let children = declared_children(&code);
        for (at, p) in raw_paths(&code, &children) {
            let Some(abs) = resolve(&p, &module_at(&module, &inline, at), &children) else { continue };
            let Some(to) = node_of(&abs) else { continue };
            if to != from {
                edges.entry((from, to)).or_default().insert(rel_of(&f));
            }
        }
    }
    edges
}

/// Tarjan 강한 연결 요소 탐색 상태.
struct Scc<'a> {
    adj: BTreeMap<&'a str, Vec<&'a str>>,
    index: BTreeMap<&'a str, usize>,
    low: BTreeMap<&'a str, usize>,
    stack: Vec<&'a str>,
    on: BTreeSet<&'a str>,
    next: usize,
    out: Vec<BTreeSet<&'a str>>,
}

impl<'a> Scc<'a> {
    fn visit(&mut self, v: &'a str) {
        self.index.insert(v, self.next);
        self.low.insert(v, self.next);
        self.next += 1;
        self.stack.push(v);
        self.on.insert(v);
        for w in self.adj.get(v).cloned().unwrap_or_default() {
            let cand = if !self.index.contains_key(w) {
                self.visit(w);
                Some(self.low[w])
            } else if self.on.contains(w) {
                Some(self.index[w])
            } else {
                None
            };
            if let Some(c) = cand {
                let lv = self.low.get_mut(v).expect("방문함");
                *lv = (*lv).min(c);
            }
        }
        if self.low[v] == self.index[v] {
            let mut scc = BTreeSet::new();
            while let Some(w) = self.stack.pop() {
                self.on.remove(w);
                scc.insert(w);
                if w == v {
                    break;
                }
            }
            if scc.len() > 1 {
                self.out.push(scc);
            }
        }
    }
}

/// 같은 계층 간선 중 예외(`skip`)가 아닌 것으로 만든 그래프의 강한 연결 요소(크기 2 이상) — 길이와 무관하게 순환을 찾는다.
/// 예외 간선은 "그 단계에서 끊을 간선"이므로 빼고 본다: 순환마다 끊을 간선 하나가 예외에 있으면 통과.
fn same_layer_cycles<'a>(edges: &BTreeMap<(&'a str, &'a str), BTreeSet<String>>, skip: &BTreeSet<(&str, &str)>) -> Vec<BTreeSet<&'a str>> {
    let mut t = Scc { adj: BTreeMap::new(), index: BTreeMap::new(), low: BTreeMap::new(), stack: Vec::new(), on: BTreeSet::new(), next: 0, out: Vec::new() };
    for &(a, b) in edges.keys() {
        if layer(a) == layer(b) && !skip.contains(&(a, b)) {
            t.adj.entry(a).or_default().push(b);
        }
    }
    let nodes: Vec<&str> = t.adj.keys().copied().collect();
    for v in nodes {
        if !t.index.contains_key(v) {
            t.visit(v);
        }
    }
    t.out
}

fn files_of(edges: &BTreeMap<(&str, &str), BTreeSet<String>>, k: (&str, &str)) -> String {
    edges.get(&k).map(|f| f.iter().cloned().collect::<Vec<_>>().join(", ")).unwrap_or_default()
}

/// 매니페스트의 `[dependencies]`·`[target.*.dependencies]` 이름(`-` → `_`). 개발·빌드 의존은 뺀다.
/// 점 표기 섹션(`[dependencies.parking_lot]`, `[target.'cfg(windows)'.dependencies.windows-sys]`)은 헤더에서 이름을 읽는다
/// (#160 리뷰 L3 — 이 꼴로 의존을 더해도 `dsp_crate_uses_only_dsp_deps`가 놓치지 않게).
fn extern_crates(manifest: &Path) -> BTreeSet<String> {
    let text = std::fs::read_to_string(manifest).unwrap_or_else(|e| panic!("{}: {e}", manifest.display()));
    extern_crates_of(&text)
}

fn extern_crates_of(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut in_deps = false;
    for l in text.lines().map(str::trim) {
        if l.starts_with('[') {
            let head = l.trim_start_matches('[').trim_end_matches(']').trim();
            in_deps = head == "dependencies" || (head.starts_with("target.") && head.ends_with(".dependencies"));
            // 점 표기: `dependencies.<이름>` 또는 `target.<…>.dependencies.<이름>`(`dev-dependencies.`·`build-dependencies.`는 아님).
            let dotted = head.strip_prefix("dependencies.").or_else(|| {
                head.starts_with("target.").then(|| head.rsplit_once(".dependencies.").map(|(_, n)| n)).flatten()
            });
            if let Some(name) = dotted {
                out.insert(name.trim_matches(|c| c == '"' || c == '\'').replace('-', "_"));
            }
            continue;
        }
        if in_deps && !l.starts_with('#') {
            if let Some((name, _)) = l.split_once('=') {
                let name = name.trim();
                if !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
                    out.insert(name.replace('-', "_"));
                }
            }
        }
    }
    out
}

/// 함수 본문들(이름, 공백을 지운 본문). 주석·문자열을 지운 코드에서 `fn 이름 … {` 뒤 중괄호 짝까지. 안쪽 함수는 따로도 나온다.
fn fn_bodies(code: &str) -> Vec<(String, String)> {
    fn_bodies_ws(code, false)
}

/// [`fn_bodies`]와 같되 `keep_space`면 공백을 지우지 않고 연속 공백을 한 칸으로 줄인다(토큰 경계가 필요한 인덱싱 검사, #309 M2).
fn fn_bodies_ws(code: &str, keep_space: bool) -> Vec<(String, String)> {
    let b = code.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while let Some(off) = code[i..].find("fn ") {
        let at = i + off;
        i = at + 3;
        if at > 0 && (b[at - 1].is_ascii_alphanumeric() || b[at - 1] == b'_') {
            continue;
        }
        let name: String = code[i..].trim_start().chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
        if name.is_empty() {
            continue;
        }
        // 본문 시작: 괄호 밖의 다음 `{`(그 전에 괄호 밖 `;`가 오면 선언뿐 — `[u8; N]` 같은 인자 타입의 `;`는 건너뛴다)
        let mut paren = 0i32;
        let Some(open) = (i..b.len()).find(|&k| {
            match b[k] {
                b'(' | b'[' => paren += 1,
                b')' | b']' => paren -= 1,
                _ => {}
            }
            paren == 0 && (b[k] == b'{' || b[k] == b';')
        }) else {
            break;
        };
        if b[open] == b';' {
            continue;
        }
        let mut depth = 0;
        let mut end = open;
        for (k, &c) in b.iter().enumerate().skip(open) {
            if c == b'{' {
                depth += 1;
            } else if c == b'}' {
                depth -= 1;
                if depth == 0 {
                    end = k;
                    break;
                }
            }
        }
        out.push((name, squeeze(&code[open..=end], keep_space)));
    }
    out
}

/// 공백을 지우거나(`keep_space = false`) 연속 공백(줄바꿈 포함)을 한 칸으로 줄인다.
fn squeeze(s: &str, keep_space: bool) -> String {
    if !keep_space {
        return s.chars().filter(|c| !c.is_whitespace()).collect();
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 주석·문자열을 지운 코드에서 인라인 시험 모듈(`#[cfg(test)] mod 이름 { .. }` — 이름이 `tests`가 아닌 `copy_tests`도)을
/// **그 모듈만** 들어낸다. 모듈 뒤에 이어지는 코드는 남는다(뒤에 숨길 수 없다). 선언만 있는 `mod tests;`는 건드리지 않는다.
fn without_inline_test_mods(src: &str) -> String {
    const ATTR: &str = "#[cfg(test)]";
    let code = strip(src);
    let mut out = String::new();
    let mut rest = code.as_str();
    while let Some(i) = rest.find(ATTR) {
        let after = &rest[i + ATTR.len()..];
        let body = after.trim_start().strip_prefix("mod ").and_then(|m| {
            let open = m.find(['{', ';'])?;
            m[open..].starts_with('{').then(|| &m[open..])
        });
        let Some(body) = body else {
            out.push_str(&rest[..i + ATTR.len()]);
            rest = after;
            continue;
        };
        out.push_str(&rest[..i]);
        let mut depth = 0usize;
        let mut end = body.len();
        for (k, c) in body.char_indices() {
            match c {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end = k + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        rest = &body[end..];
    }
    out.push_str(rest);
    out
}

#[test]
fn parser_assumptions_hold() {
    for (f, _) in source_files() {
        let text = std::fs::read_to_string(&f).expect("읽기");
        assert!(unit_tests_at_end(&text), "{}: `#[cfg(test)] mod tests`는 파일 끝에 둘 것(검사기 전제)", f.display());
        // `edges()`는 `tests`라는 모듈 파일을 단위 테스트로 보고 건너뛴다. 그러니 `mod tests;` 선언은 바로 앞 줄이
        // `#[cfg(test)]`여야 한다(이름만 tests인 실제 모듈이 검사에서 조용히 빠지지 않게, #81 리뷰 L1).
        let lines: Vec<&str> = text.lines().map(str::trim).collect();
        for (i, l) in lines.iter().enumerate() {
            if matches!(*l, "mod tests;" | "pub mod tests;" | "pub(crate) mod tests;") {
                let prev = lines[..i].iter().rev().find(|p| !p.is_empty()).copied().unwrap_or("");
                assert_eq!(prev, "#[cfg(test)]", "{}: `mod tests;` 앞에는 `#[cfg(test)]`가 있어야 한다(검사기 전제)", f.display());
            }
        }
    }
}

#[test]
fn parser_resolves_paths() {
    let none = BTreeSet::new();
    let m: Vec<String> = vec!["engine".into(), "jitter".into(), "target".into()];
    assert_eq!(resolve("super::State", &m, &none), Some(vec!["engine".into(), "jitter".into(), "State".into()]));
    assert_eq!(resolve("super::super::config::X", &m, &none), Some(vec!["engine".into(), "config".into(), "X".into()]));
    assert_eq!(resolve("crate::net::peer::Peer", &m, &none), Some(vec!["net".into(), "peer".into(), "Peer".into()]));
    assert_eq!(resolve("std::sync::Arc", &m, &none), None);
    let mut out = Vec::new();
    expand_use("super::{codec::Decoder, config::{A, B as C}}", "", &mut out);
    assert_eq!(out, vec!["super::codec::Decoder", "super::config::A", "super::config::B"]);
    assert_eq!(node_of(&["band_dsp".into(), "jitter".into(), "target".into()]), Some("band_dsp::jitter"));
    // 두 크레이트(⑩-1): `band-dsp` 안의 `crate::`는 그 뿌리, 이 크레이트의 `band_dsp::`는 `band-dsp` 노드, 거꾸로는 없다.
    let dsp: Vec<String> = vec!["band_dsp".into(), "jitter".into(), "conceal".into()];
    assert_eq!(resolve("crate::codec::Decoder", &dsp, &none), Some(vec!["band_dsp".into(), "codec".into(), "Decoder".into()]));
    assert_eq!(resolve("super::stats::RateRing", &dsp, &none), Some(vec!["band_dsp".into(), "jitter".into(), "stats".into(), "RateRing".into()]));
    let net: Vec<String> = vec!["net".into(), "recv_loop".into()];
    let to = resolve("band_dsp::jitter::JitterBuffer", &net, &none);
    assert_eq!(to.as_deref().and_then(node_of), Some("band_dsp::jitter"));
    assert_eq!(resolve("crate::engine::rt::X", &net, &none).as_deref().and_then(node_of), Some("engine::rt"));
    let body: Vec<String> = raw_paths("fn f() { let j = band_dsp::jitter::JitterBuffer::new(); }", &none).into_iter().map(|(_, p)| p).collect();
    assert_eq!(body, ["band_dsp::jitter::JitterBuffer::new"], "본문의 band_dsp:: 경로도 간선이다");
    assert_eq!(module_of_file(&dsp_src_dir().join("lib.rs")), vec!["band_dsp".to_string()]);
    assert_eq!(module_of_file(&dsp_src_dir().join("jitter").join("mod.rs")), vec!["band_dsp".to_string(), "jitter".to_string()]);
    assert_eq!(node_of(&["engine".into(), "Engine".into()]), Some("engine"));
    // 앱(⑩-2): 앱 안의 `crate::`는 [band_lib], 앱의 `band_engine::…`은 이 크레이트 노드(접두 없음), 본문 경로도 간선이다.
    let app: Vec<String> = vec![APP_ROOT.into(), "commands".into()];
    assert_eq!(resolve("crate::commands::EngineState", &[APP_ROOT.to_string()], &none).as_deref().and_then(node_of), Some("band_lib::commands"));
    assert_eq!(resolve("band_engine::manager::EngineManager", &app, &none).as_deref().and_then(node_of), Some("manager"));
    assert_eq!(resolve("band_engine::engine::rt::OutputRt", &app, &none).as_deref().and_then(node_of), Some("engine::rt"));
    assert_eq!(resolve("band_engine::Foo", &app, &none), Some(vec!["Foo".to_string()]), "뿌리 항목(지금은 없다)은 접두 없는 경로");
    assert_eq!(resolve("band_lib::run", &[APP_ROOT.to_string(), "main".into()], &none), None, "실행 파일의 band_lib::는 외부 크레이트 경로");
    let body: Vec<String> = raw_paths("fn f() { let n = band_engine::sys::time::unix_ms(); }", &none).into_iter().map(|(_, p)| p).collect();
    assert_eq!(body, ["band_engine::sys::time::unix_ms"]);
    assert_eq!(module_of_file(&app_src_dir().join("commands.rs")), vec![APP_ROOT.to_string(), "commands".to_string()]);
    assert_eq!(module_of_file(&app_src_dir().join("lib.rs")), vec![APP_ROOT.to_string()]);
    assert_eq!(module_of_file(&src_dir().join("lib.rs")), Vec::<String>::new());
    assert_eq!(rel_of(&app_src_dir().join("commands.rs")), "src/commands.rs");
    assert_eq!(rel_of(&dsp_src_dir().join("jitter").join("mod.rs")), "crates/band-dsp/src/jitter/mod.rs");
    assert_eq!(rel_of(&src_dir().join("engine").join("rt.rs")), "engine/rt.rs");
    assert!(src_file("src/commands.rs").exists() && src_file("crates/band-dsp/src/lib.rs").exists() && src_file("engine/rt.rs").exists());
    // 인라인 모듈 안의 super는 그 인라인 모듈 기준이다(device.rs의 `pub mod cpal_backend { use super::*; }`).
    let code = "pub mod a { use super::x; fn f() {} }\nuse super::y;";
    let inline = inline_modules(code);
    let file: Vec<String> = vec!["engine".into(), "device".into()];
    let ps = raw_paths(code, &none);
    let resolved: Vec<Vec<String>> = ps.iter().filter_map(|(at, p)| resolve(p, &module_at(&file, &inline, *at), &none)).collect();
    assert!(resolved.contains(&vec!["engine".into(), "device".into(), "x".into()]));
    assert!(resolved.contains(&vec!["engine".into(), "y".into()]));
    // 부모가 자식을 상대 경로로 쓴다(net/mod.rs의 `use peer::…`, 본문 `relay::f()`) — 부모↔자식 순환을 잡으려면 필요(#76 N1).
    let code = "pub mod peer;\nmod relay;\nuse peer::{Peer, LocalDescriptor};\nfn f() { relay::resolve(); other::g(); }";
    let children = declared_children(code);
    assert_eq!(children, ["peer".to_string(), "relay".to_string()].into_iter().collect());
    let net: Vec<String> = vec!["net".into()];
    let resolved: Vec<Vec<String>> = raw_paths(code, &children).iter().filter_map(|(_, p)| resolve(p, &net, &children)).collect();
    assert!(resolved.contains(&vec!["net".into(), "peer".into(), "Peer".into()]));
    assert!(resolved.contains(&vec!["net".into(), "relay".into(), "resolve".into()]));
    assert!(!resolved.iter().any(|p| p.first().is_some_and(|s| s == "other")));
    // `use crate::{a, b}` 묶음의 `crate::`를 본문 경로로 다시 잡지 않는다(#76 N3).
    let ps = raw_paths("use crate::{engine::config, net};", &none);
    let ps: Vec<&str> = ps.iter().map(|(_, p)| p.as_str()).collect();
    assert_eq!(ps, vec!["crate::engine::config", "crate::net"]);
    assert_eq!(strip("let s = \"crate::x\"; // crate::y\nuse crate::z;"), "let s = \"\"; \nuse crate::z;");
    assert_eq!(strip("let r = r#\"a \" crate::x\"#; use crate::y;"), "let r = \"\"; use crate::y;");
    assert!(unit_tests_at_end("fn a() {}\n#[cfg(test)]\nmod tests {\n fn t() { let x = \"}\"; }\n}\n"));
    assert!(!unit_tests_at_end("fn a() {}\n#[cfg(test)]\nmod tests {\n}\nfn after() {}\n"));
    // 파일 모듈 선언(`mod tests;`)에서는 자르지 않는다 — jitter/mod.rs처럼 선언이 파일 앞에 있어도 뒤 코드를 본다.
    let decl = "#[cfg(test)]\nmod tests;\nuse crate::x;\n";
    assert_eq!(without_unit_tests(decl), decl);
}

/// 주석·문자열을 지운 코드에서 타입 `ty`의 `impl` 블록 전부(고유 `impl ty {`, 제네릭 `impl<T> ty<T> {`, 트레이트
/// `impl Trait for ty {`)를 이어 붙인다(#154 리뷰 L-1 — 둘째 블록·트레이트 impl도 본다). 하나도 없으면 `None`.
fn impl_block(code: &str, ty: &str) -> Option<String> {
    let b = code.as_bytes();
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let mut out = String::new();
    let mut from = 0;
    while let Some(off) = code[from..].find("impl") {
        let at = from + off;
        from = at + 4;
        if (at > 0 && ident(b[at - 1])) || b.get(at + 4).is_some_and(|&c| ident(c)) {
            continue;
        }
        let Some(open) = code[at..].find(['{', ';']).map(|k| at + k) else { break };
        if b[open] == b';' {
            continue;
        }
        let head: String = code[at + 4..open].split_whitespace().collect::<Vec<_>>().join(" ");
        // 앞 제네릭 `<…>`를 건너뛴 뒤, `for` 뒤(트레이트 impl) 또는 전체가 구현 대상 타입.
        let mut h = head.as_str();
        if h.starts_with('<') {
            let mut depth = 0;
            let end = h.char_indices().find(|&(_, c)| {
                match c {
                    '<' => depth += 1,
                    '>' => depth -= 1,
                    _ => {}
                }
                depth == 0
            });
            h = end.map(|(k, _)| h[k + 1..].trim_start()).unwrap_or("");
        }
        let target = h.rsplit(" for ").next().unwrap_or("");
        let name: String = target.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
        if name != ty {
            continue;
        }
        let mut depth = 0;
        for (k, c) in code[open..].char_indices() {
            match c {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        out.push_str(&code[open..=open + k]);
                        out.push('\n');
                        break;
                    }
                }
                _ => {}
            }
        }
    }
    (!out.is_empty()).then_some(out)
}
