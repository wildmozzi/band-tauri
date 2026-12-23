//! `band-dsp` 경계: 옮기면 안 되는 노드, 시험 전용 표면, 외부 의존, 스레드·I/O·벽시계 금지.

use super::rt::RT_FORBIDDEN;
use super::*;

/// `band-dsp`로 옮기면 안 되는 노드(7.1절 표의 "아니오"와 "나눈다"의 제어 쪽). 이 크레이트의 `NODES`에 있어야 하고, 같은 이름의
/// 모듈이 `DSP_NODES`에 생기면 실패한다(`dsp_excluded_nodes_stay_in_band`).
const DSP_EXCLUDED: &[&str] = &[
    // OS 난수(키 생성). engine에 남겨 dsp에서 암호 의존을 뺀다(PR #125 검토 L10).
    "net::crypto",
    // 파일 I/O·벽시계(녹음 쓰기 스레드).
    "engine::wav",
    "engine::flac",
    // OS 호출(MMCSS·타이머 해상도·스레드 시간·벽시계).
    "sys",
    "sys::prio",
    "sys::cpu",
    "sys::placement",
    "sys::time",
    // `regex`·`sha2`. 쓰는 곳이 record·diag뿐.
    "diag::mask",
    // 제어 쪽 끝(Mutex·수면·시계), 송신 지연·락 대기 계측(Mutex·Instant::now).
    "engine::media_port",
    "net::txlat",
];

/// `band-dsp`의 시험 전용 표면(⑩-1, #159 리뷰 M1의 경계 항목 처리 결과): `#[cfg(any(test, feature = "test-support"))] pub` 항목.
/// `band-dsp`의 `cfg(test)`는 이 크레이트의 시험 빌드에서 꺼지므로, 이 크레이트(통합 시험·하네스·단위 시험)가 쓰는 시험 훅은
/// `band-dsp`의 `test-support` 피처 뒤에 두고 이 크레이트의 `test-support`가 켠다. (파일(`band-dsp/src` 기준), 이름, 쓰는 곳
/// (매니페스트 기준, 쉼표)). 검사(`dsp_test_support_items_are_listed`): 실제 집합 = 이 목록(새 훅이 생기면 여기 적는다 — 제품 API가
/// 아니라 시험 표면이 늘어난다는 뜻이다), 적힌 사용처는 `band-dsp` 밖이고 실제로 그 이름을 부른다.
///
/// ⑩-0의 나머지 경계 항목(`pub(crate)` 9개 — `histo`의 칸 함수 셋, `PeerMedia`의 공급·수신 다섯, `SeqCell::write`)은 `pub`이 됐다.
/// `histo::bucket_value`는 쓰는 곳이 `net::txlat` 시험의 대조 하나라 그 대조를 `histo` 시험으로 옮기고 `pub(crate)`로 남겼다.
/// `pub(crate)`가 크레이트 밖에서 안 보이는 것은 이제 컴파일러가 막으므로 목록으로 고정하지 않는다.
///
/// ⑨b-1(공개 표면 좁히기, 6.3절): `band-dsp` 밖(이 크레이트·앱·하네스)이 쓰지 않는 `pub`은 `pub(crate)`로 내렸다. 밖에서는
/// 시험만 쓰고 `band-dsp` 안에서는 안 쓰는 항목은 여기로 옮겼다(`JitterStats::corrections`). 안에서도 쓰는 항목(하네스가 직접
/// 모는 `JitterBuffer::{new, insert, stats}`·`JitterStats`의 칸 등)은 `pub`으로 남는다 — 가시성을 피처로 가를 수 없다.
/// 모듈 단위는 `dsp_public_surface_is_used_outside`가 지킨다.
const DSP_TEST_SUPPORT: &[(&str, &str, &str)] = &[
    ("codec.rs", "opus_decoders_created", "tests/rt_alloc.rs"),
    ("peer_media.rs", "has_feed_resampler", "src/engine/worker/tests.rs"),
    ("peer_media.rs", "jitter", "tests/sim/tune.rs"),
    ("peer_media.rs", "rx_dropped", "tests/sim/tune.rs"),
    ("peer_media.rs", "drain", "src/engine/media_port.rs"),
    // ⑨b-1: 밖은 시험만 부른다(제품 보고는 `MediaStats`의 칸을 읽는다).
    ("jitter/stats.rs", "corrections", "src/engine/worker/tests.rs, tests/loopback.rs"),
];

/// `band-dsp`의 `[dependencies]`(7.2절 그래프). 개발 의존(`rand`·`sha2`·`serde_json` — 지터 단위 테스트)은 보지 않는다.
const DSP_EXTERN_ALLOWED: &[&str] = &["opus", "rubato", "ringbuf", "serde", "log"];

/// 코드(파일 끝 단위 시험을 지운 것, 문자열은 그대로 — 피처 이름을 읽어야 한다)의 시험 전용 항목: (이름, 종류).
/// - `support`: `test-support` 피처를 이름으로 든 `#[cfg(…)]`(`any(test, feature = "test-support")`, `feature = "test-support"`,
///   `all(…)` 등) 뒤의 비공개 아닌 항목. **모든 파일**에서 본다 — 하위 파일(`jitter/target.rs` 등)이 비공개 모듈이어도
///   그 안 `impl JitterBuffer`의 `pub fn`은 타입이 공개라 크레이트 밖에서 부를 수 있다(#160 리뷰 M1).
/// - `test`: `#[cfg(test)]` 뒤의 비공개 아닌 항목. 뿌리 파일(`root`)만(`band-dsp` 단위 시험에서만 보인다 — 참고용).
///
/// 줄 단위로 보고 `//`로 시작하는 주석 줄은 건너뛴다. ⑩-0에서는 `pub(crate)`·`pub(super)`도 경계 항목으로 봤으나
/// (`DSP_BOUNDARY`) 크레이트를 가른 뒤에는 컴파일러가 막는다.
fn test_only_items(code: &str, root: bool) -> Vec<(String, &'static str)> {
    let mut out = Vec::new();
    let mut gate: Option<&'static str> = None;
    for line in code.lines().map(str::trim) {
        if line.starts_with("//") {
            continue;
        }
        let mut l = line;
        while l.starts_with("#[") {
            // 속성 끝: 괄호 짝이 맞는 `]`(피처 이름 문자열 안에 `]`는 없다).
            let mut depth = 0i32;
            let end = l.char_indices().skip(1).find(|&(_, c)| {
                match c {
                    '[' | '(' => depth += 1,
                    ']' | ')' => depth -= 1,
                    _ => {}
                }
                depth == 0
            });
            let attr = &l[..end.map_or(l.len(), |(e, _)| e + 1)];
            if attr == "#[cfg(test)]" {
                gate = Some("test");
            } else if attr.starts_with("#[cfg(") && attr.contains("\"test-support\"") {
                gate = Some("support");
            }
            match end {
                Some((e, _)) => l = l[e + 1..].trim_start(),
                None => break,
            }
        }
        if l.is_empty() || l.starts_with("#[") {
            continue;
        }
        let rest = ["pub(crate) ", "pub(super) ", "pub "].iter().find_map(|v| l.strip_prefix(v));
        let mut rest = rest.unwrap_or("");
        for q in ["const fn ", "unsafe fn ", "async fn "] {
            if rest.starts_with(q) {
                rest = &rest[q.len() - 3..];
            }
        }
        let item = ["fn ", "const ", "static ", "struct ", "enum ", "type ", "trait "].iter().find_map(|k| rest.strip_prefix(k));
        let was = gate.take();
        let (Some(item), Some(kind)) = (item, was) else { continue };
        if kind == "test" && !root {
            continue;
        }
        let name: String = item.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
        if !name.is_empty() {
            out.push((name, kind));
        }
    }
    out
}

/// ⑩-1: `band-dsp`의 `test-support` 훅은 `DSP_TEST_SUPPORT`와 같다. 적힌 사용처는 `band-dsp` 밖이고 실제로 부른다.
/// 그리고 `band`의 `test-support`가 `band-dsp/test-support`를 켠다(안 켜면 훅이 이 크레이트 시험 빌드에서 사라진다 — 컴파일
/// 오류로도 드러나지만 피처 전달이 끊긴 이유를 바로 말해 준다).
#[test]
fn dsp_test_support_items_are_listed() {
    let mut found = BTreeSet::new();
    let mut roots = 0;
    for (f, module) in source_files() {
        if module.first().is_none_or(|m| m != DSP_ROOT) || module.last().is_some_and(|m| m == "tests") {
            continue;
        }
        let Some(node) = node_of(&module) else { continue };
        let root = module.join("::") == node;
        roots += usize::from(root);
        let rel = f.strip_prefix(dsp_src_dir()).unwrap_or(&f).display().to_string().replace('\\', "/");
        let text = std::fs::read_to_string(&f).expect("읽기");
        for (name, kind) in test_only_items(without_unit_tests(&text), root) {
            if kind == "support" {
                found.insert((rel.clone(), name));
            }
        }
    }
    assert!(roots >= DSP_NODES.len() - 1, "band-dsp 뿌리 파일을 다 보지 못했다: {roots}");
    let listed: BTreeSet<(String, String)> = DSP_TEST_SUPPORT.iter().map(|(f, n, _)| (f.to_string(), n.to_string())).collect();
    let new: Vec<String> = found.difference(&listed).map(|(f, n)| format!("  {f}: {n}")).collect();
    let gone: Vec<String> = listed.difference(&found).map(|(f, n)| format!("  {f}: {n}")).collect();
    assert!(new.is_empty(), "band-dsp에 새 test-support 훅 — DSP_TEST_SUPPORT에 쓰는 곳을 적을 것:\n{}", new.join("\n"));
    assert!(gone.is_empty(), "DSP_TEST_SUPPORT의 훅이 없어졌다 — 목록에서 지울 것:\n{}", gone.join("\n"));
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    for (f, name, users) in DSP_TEST_SUPPORT {
        for u in users.split(", ") {
            assert!(!u.starts_with("crates/band-dsp/"), "{f}: {name} — 사용처 {u}는 band-dsp 안이다(cfg(test)로 충분)");
            let code = strip(&std::fs::read_to_string(manifest.join(u)).unwrap_or_else(|e| panic!("{u}: {e}")));
            let calls = [format!(".{name}("), format!("{name}("), format!("{name}::<")];
            assert!(calls.iter().any(|c| code.contains(c.as_str())), "{f}: {name} — 적힌 사용처 {u}가 부르지 않는다(목록 갱신)");
        }
    }
    let toml = std::fs::read_to_string(manifest.join("Cargo.toml")).expect("Cargo.toml");
    let line = toml.lines().map(str::trim).find(|l| l.starts_with("test-support =")).expect("band의 test-support 피처");
    assert!(line.contains("\"band-dsp/test-support\""), "band의 test-support가 band-dsp/test-support를 켜지 않는다: {line}");
}

/// 변이: `test-support` 게이트 항목은 형태(`any`·`all`·피처만)와 위치(뿌리·하위 파일, `impl` 블록 안)와 상관없이 잡고,
/// `cfg(test)`는 뿌리에서만, 보통 `pub`·비공개 시험 도우미·다른 피처(`asio`)·주석 줄은 잡지 않는다(#160 리뷰 M1).
#[test]
fn dsp_test_only_scanner_catches_variants() {
    let code = r#"pub(crate) fn a() {}
pub(super) const B: u8 = 0;
#[cfg(test)]
#[inline]
pub fn c() {}
#[cfg(any(test, feature = "test-support"))]
pub(crate) fn d() {}
#[cfg(test)]
fn e() {}
pub fn f() {}
#[derive(Debug)]
pub(crate) struct G;
pub(crate) const fn h() {}
impl X {
    #[cfg(any(test, feature = "test-support"))]
    pub fn i(&self) {}
    #[cfg(feature = "test-support")]
    #[inline]
    pub fn j(&self) {}
    #[cfg(all(windows, feature = "test-support"))]
    pub fn k(&self) {}
    #[cfg(feature = "asio")]
    pub fn l(&self) {}
    // #[cfg(any(test, feature = "test-support"))]
    pub fn m(&self) {}
}
"#;
    let pick = |root| -> Vec<(String, &str)> { test_only_items(code, root) };
    let names = |v: &[(&str, &'static str)]| -> Vec<(String, &'static str)> { v.iter().map(|(n, k)| (n.to_string(), *k)).collect() };
    assert_eq!(pick(true), names(&[("c", "test"), ("d", "support"), ("i", "support"), ("j", "support"), ("k", "support")]));
    // 하위 파일(비공개 모듈 안의 `impl JitterBuffer` 등): test-support 게이트는 잡고 cfg(test)는 보지 않는다.
    assert_eq!(pick(false), names(&[("d", "support"), ("i", "support"), ("j", "support"), ("k", "support")]));
}

/// `band-dsp`로 옮기면 안 되는 노드(`DSP_EXCLUDED`)는 이 크레이트에 있고, 같은 이름의 모듈이 `band-dsp`에 생기지 않는다.
/// ⑩-0의 `dsp_planned_nodes_are_closed`(dsp 예정 노드에서 집합 밖으로 가는 간선 0)는 ⑩-1에서 컴파일러가 대신한다 —
/// `band-dsp`는 이 크레이트에 의존하지 않으므로 `sys`·`net::crypto` 등을 쓰면 컴파일이 안 된다.
#[test]
fn dsp_excluded_nodes_stay_in_band() {
    for n in DSP_EXCLUDED {
        assert!(NODES.iter().any(|(k, _)| k == n), "DSP_EXCLUDED의 노드가 NODES에 없음: {n}");
        let last = n.rsplit("::").next().unwrap_or(n);
        let moved = format!("{DSP_ROOT}::{last}");
        assert!(!DSP_NODES.iter().any(|(k, _)| *k == moved), "band-dsp에 넣으면 안 되는 노드가 생겼다(DSP_EXCLUDED): {moved}");
    }
}

/// ⑩-1: `band-dsp`의 외부 의존은 `DSP_EXTERN_ALLOWED`와 같다(7.2절). ⑩-0의 `dsp_planned_nodes_use_only_dsp_crates`(소스에서
/// `krate::` 사용을 찾던 검사)는 컴파일러가 대신한다 — 매니페스트에 없는 크레이트는 쓸 수 없다. 그래서 매니페스트를 고정한다:
/// 의존을 더하면(예: `parking_lot`·`rand`) 여기서 실패하고, 7.2절과 ADR 제안 3("스레드·I/O·OS API 없음")을 다시 봐야 한다.
/// 빌드 스크립트도 두지 않는다.
#[test]
fn dsp_crate_uses_only_dsp_deps() {
    let deps = extern_crates(&dsp_dir().join("Cargo.toml"));
    let allowed: BTreeSet<String> = DSP_EXTERN_ALLOWED.iter().map(|s| s.to_string()).collect();
    assert_eq!(deps, allowed, "band-dsp [dependencies]가 7.2절 목록(DSP_EXTERN_ALLOWED)과 다르다");
    assert!(!dsp_dir().join("build.rs").exists(), "band-dsp에 빌드 스크립트를 두지 않는다");
    // 읽기 확인: 이 크레이트의 의존에는 암호·OS 크레이트와 band-dsp가 있다.
    let band = extern_crates(&Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"));
    for k in ["sha2", "rand", "parking_lot", "windows_sys", "x25519_dalek", "band_dsp"] {
        assert!(band.contains(k), "Cargo.toml 의존 읽기: {k} 없음 {band:?}");
    }
    // 점 표기 섹션도 읽는다(#160 리뷰 L3).
    let dotted = "[dependencies]\nlog = \"0.4\"\n[dependencies.parking_lot]\nversion = \"0.12\"\n\
                  [target.'cfg(windows)'.dependencies.windows-sys]\nversion = \"0.59\"\n[dev-dependencies.rand]\nversion = \"0.8\"\n\
                  [target.'cfg(windows)'.dev-dependencies.sha2]\nversion = \"0.10\"\n[build-dependencies]\ncc = \"1\"\n";
    let got = extern_crates_of(dotted);
    let want: BTreeSet<String> = ["log", "parking_lot", "windows_sys"].iter().map(|s| s.to_string()).collect();
    assert_eq!(got, want, "점 표기 의존");
}

/// `band-dsp` 정의(ADR 제안 3)의 std 쪽: 스레드를 만들지 않고, 파일·소켓·프로세스·환경을 쓰지 않고, 벽시계를 읽지 않는다
/// (#160 리뷰 L1 — 외부 크레이트·`band` 모듈은 컴파일러가 막지만 std는 막지 않는다). RT 검사의 `시스템콜` 문자열 목록에
/// `Instant::now`를 더해 비시험 코드(파일 끝 단위 시험·`tests.rs` 제외, 주석·문자열 제외)에서 찾는다. `Instant` 타입 자체는
/// 허용한다(`relay_codec`이 인자로 받기만 한다). 예외는 `DSP_STD_ALLOWED`뿐.
const DSP_STD_ALLOWED: &[(&str, &str, &str)] = &[(
    "stats.rs",
    "std::thread::yield_now()",
    "SeqCell::read — 비RT 독자의 seqlock 재시도 양보. 스레드 생성·I/O·시계가 아니다(7.3절)",
)];

fn dsp_std_violations(rel: &str, code: &str) -> Vec<String> {
    let mut flat: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    for (f, ok, _) in DSP_STD_ALLOWED {
        if *f == rel {
            flat = flat.replace(ok, "");
        }
    }
    let syscalls = RT_FORBIDDEN.iter().find(|(k, _)| *k == "시스템콜").map(|(_, p)| *p).expect("RT_FORBIDDEN 시스템콜");
    syscalls.iter().copied().chain(["Instant::now"]).filter(|p| flat.contains(p)).map(|p| format!("  {rel}: {p}")).collect()
}

#[test]
fn dsp_crate_has_no_thread_io_or_clock() {
    let mut bad = Vec::new();
    let mut seen = 0;
    let mut used_allow = BTreeSet::new();
    for (f, module) in source_files() {
        if module.first().is_none_or(|m| m != DSP_ROOT) || module.last().is_some_and(|m| m == "tests") {
            continue;
        }
        seen += 1;
        let rel = f.strip_prefix(dsp_src_dir()).unwrap_or(&f).display().to_string().replace('\\', "/");
        let text = std::fs::read_to_string(&f).expect("읽기");
        let code = strip(without_unit_tests(&text));
        for (af, ok, _) in DSP_STD_ALLOWED {
            if *af == rel && code.chars().filter(|c| !c.is_whitespace()).collect::<String>().contains(ok) {
                used_allow.insert(*ok);
            }
        }
        bad.extend(dsp_std_violations(&rel, &code));
    }
    assert!(seen > DSP_NODES.len(), "band-dsp 파일을 다 보지 못했다: {seen}");
    assert!(bad.is_empty(), "band-dsp가 스레드·I/O·벽시계를 쓴다(ADR 제안 3 — band로 옮길 것):\n{}", bad.join("\n"));
    for (f, ok, _) in DSP_STD_ALLOWED {
        assert!(used_allow.contains(ok), "DSP_STD_ALLOWED의 {f}: {ok}가 없어졌다 — 목록에서 지울 것");
    }
    // 변이: 스레드 생성·벽시계·파일·네트워크는 잡고, 허용 예외·`Instant` 타입 인자는 잡지 않는다.
    assert_eq!(dsp_std_violations("x.rs", "fn a() { std::thread::spawn(|| {}); }"), ["  x.rs: thread::"]);
    assert_eq!(dsp_std_violations("x.rs", "fn a() -> u64 { let t = Instant::now(); 0 }"), ["  x.rs: Instant::now"]);
    assert_eq!(dsp_std_violations("x.rs", "fn a() { let _ = SystemTime::UNIX_EPOCH; }"), ["  x.rs: SystemTime"]);
    assert_eq!(dsp_std_violations("x.rs", "fn a() { let _ = std::fs::File::open(p); }"), ["  x.rs: std::fs", "  x.rs: File::"]);
    assert_eq!(dsp_std_violations("x.rs", "use std::net::UdpSocket;"), ["  x.rs: std::net"]);
    assert_eq!(dsp_std_violations("stats.rs", "fn r() { std::thread::yield_now(); }"), Vec::<String>::new());
    assert_eq!(dsp_std_violations("mixer.rs", "fn r() { std::thread::yield_now(); }"), ["  mixer.rs: thread::"], "허용은 그 파일에서만");
    assert!(dsp_std_violations("x.rs", "fn update(now: Instant) {}").is_empty());
}
