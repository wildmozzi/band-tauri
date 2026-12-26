//! 프론트 계약 대조(계약 감사): 코드와 설계 문서(`docs/overhaul/native-engine-design.md` 4절)가 어긋나지 않게 소스 텍스트로 본다.
//!
//! - 커맨드: `lib.rs`의 `generate_handler!` 목록 = 프론트(`client/src`)가 `invoke('…')`로 부르는 이름 = 문서 4절 커맨드 표.
//! - 계약 타입: Rust 구조체(serde camelCase, `#[serde(skip)]` 제외)의 필드 = `client/src/native/engineTypes.ts`(engineApi.ts가 다시 내보냄)의 같은 interface 필드
//!   = (문서에 `interface X { … }` 발췌가 있으면) 그 발췌의 필드.
//!
//! - 오류 코드: `band_engine::error::Code` = 문서 4절 "오류 코드" 표 = 프론트 목록(`engineErrors.ts`, 음원은 `backingMessages.ts`).
//!   `"코드: 설명"`을 손으로 쓴 곳이 없는지도 본다(#309 H1).
//!
//! 새 커맨드·필드를 더하면 세 곳(또는 두 곳)을 같이 고쳐야 이 시험이 통과한다. 파서는 이 저장소의 서식(한 줄 필드, 4칸/2칸 들여쓰기)만 가정한다.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("..")
}

fn read(rel: &str) -> String {
    let p = root().join(rel);
    std::fs::read_to_string(&p).unwrap_or_else(|e| panic!("{} 읽기 실패: {e}", p.display())).replace('\r', "")
}

fn walk(dir: &Path, exts: &[&str], out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            walk(&p, exts, out);
        } else if p.extension().and_then(|x| x.to_str()).is_some_and(|x| exts.contains(&x)) {
            out.push(p);
        }
    }
}

/// `lib.rs` `generate_handler![commands::a, commands::b, …]`의 이름.
fn registered_commands() -> BTreeSet<String> {
    let src = read("client/src-tauri/src/lib.rs");
    let start = src.find("generate_handler![").expect("generate_handler! 없음");
    let end = start + src[start..].find(']').expect("generate_handler! 닫힘 없음");
    src[start..end].split("commands::").skip(1).map(|s| s.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).next().unwrap_or("").to_string()).collect()
}

/// 프론트 소스(시험 제외)의 `invoke('name'` · `invoke<T>('name'` 리터럴 이름.
fn invoked_commands() -> BTreeSet<String> {
    let mut files = Vec::new();
    walk(&root().join("client").join("src"), &["ts", "tsx"], &mut files);
    let mut out = BTreeSet::new();
    for f in files {
        let name = f.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name.contains(".test.") {
            continue;
        }
        let src = std::fs::read_to_string(&f).unwrap_or_default();
        for (at, _) in src.match_indices("invoke") {
            let mut rest = &src[at + "invoke".len()..];
            if let Some(r) = rest.strip_prefix('<') {
                // 타입 인자를 건너뛴다(`invoke<string | null>(`)
                let mut depth = 1;
                let mut cut = r.len();
                for (i, c) in r.char_indices() {
                    match c {
                        '<' => depth += 1,
                        '>' => {
                            depth -= 1;
                            if depth == 0 {
                                cut = i + 1;
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                rest = &r[cut..];
            }
            if let Some(r) = rest.strip_prefix("('") {
                if let Some(end) = r.find('\'') {
                    out.insert(r[..end].to_string());
                }
            }
        }
    }
    out
}

/// 설계 문서 4절 커맨드 표(`| \`engine_x\` | …`)의 이름.
fn documented_commands() -> BTreeSet<String> {
    let doc = read("docs/overhaul/native-engine-design.md");
    let start = doc.find("## 4. Tauri 커맨드").expect("4절 없음");
    let end = start + doc[start..].find("\n## 5.").unwrap_or(doc.len() - start);
    doc[start..end]
        .lines()
        .filter_map(|l| l.strip_prefix("| `"))
        .filter_map(|l| l.split('`').next())
        .filter(|n| n.starts_with("engine_") || n.starts_with("diag_") || n.starts_with("app_"))
        .map(str::to_string)
        .collect()
}

/// 창 바탕색(`theme.rs`, 웹뷰가 그리기 전) = 프론트 테마 바탕(`shared/lib/theme.ts` `THEME_COLOR`) = 설정 파일의 기본 창 색(다크)
#[test]
fn window_colors_match_frontend_theme() {
    let src = read("client/src/shared/lib/theme.ts");
    let line = src.lines().find(|l| l.contains("export const THEME_COLOR")).expect("THEME_COLOR 없음");
    let hex = |c: tauri::window::Color| format!("#{:02x}{:02x}{:02x}", c.0, c.1, c.2);
    assert!(line.contains(&format!("dark: '{}'", hex(crate::theme::DARK_BG))), "다크 바탕색이 다르다: {line}");
    assert!(line.contains(&format!("light: '{}'", hex(crate::theme::LIGHT_BG))), "라이트 바탕색이 다르다: {line}");
    let conf = read("client/src-tauri/tauri.conf.json");
    assert!(conf.contains(&format!("\"backgroundColor\": \"{}\"", hex(crate::theme::DARK_BG))), "tauri.conf.json 창 기본 바탕색");
    assert!(conf.contains("\"create\": false"), "창은 setup(theme::create_main_window)에서 만든다");
}

#[test]
fn commands_match_frontend_and_design_doc() {
    let reg = registered_commands();
    let inv = invoked_commands();
    let doc = documented_commands();
    assert!(reg.len() >= 30, "generate_handler 파싱 결과가 너무 적다({}) — 시험을 고칠 것", reg.len());
    let diff = |a: &BTreeSet<String>, b: &BTreeSet<String>| a.difference(b).cloned().collect::<Vec<_>>();
    assert!(diff(&reg, &inv).is_empty(), "등록됐지만 프론트가 부르지 않는 커맨드: {:?}", diff(&reg, &inv));
    assert!(diff(&inv, &reg).is_empty(), "프론트가 부르지만 등록되지 않은 커맨드(실행 시 오류): {:?}", diff(&inv, &reg));
    assert!(diff(&reg, &doc).is_empty(), "설계 문서 4절 표에 없는 커맨드: {:?}", diff(&reg, &doc));
    assert!(diff(&doc, &reg).is_empty(), "설계 문서에만 있는(없어진) 커맨드: {:?}", diff(&doc, &reg));
}

fn camel(s: &str) -> String {
    let mut out = String::new();
    let mut up = false;
    for c in s.chars() {
        if c == '_' {
            up = true;
        } else if up {
            out.extend(c.to_uppercase());
            up = false;
        } else {
            out.push(c);
        }
    }
    out
}

/// 모든 Rust 소스를 한 번 읽어 둔다(엔진·DSP·앱).
fn rust_sources() -> Vec<String> {
    let mut files = Vec::new();
    let base = root().join("client").join("src-tauri");
    walk(&base.join("src"), &["rs"], &mut files);
    walk(&base.join("crates"), &["rs"], &mut files);
    files.into_iter().filter(|p| !p.components().any(|c| c.as_os_str() == "tests")).map(|p| std::fs::read_to_string(p).unwrap_or_default().replace('\r', "")).collect()
}

/// Rust 구조체의 직렬화 필드(camelCase). 정의는 저장소 전체에서 하나여야 한다.
fn rust_fields(srcs: &[String], name: &str) -> Vec<String> {
    let heads = [format!("pub struct {name} {{"), format!("pub(crate) struct {name} {{")];
    let found: Vec<&str> = srcs
        .iter()
        .flat_map(|s| heads.iter().filter_map(move |h| s.find(h.as_str()).map(|i| &s[i + h.len()..])))
        .collect();
    assert_eq!(found.len(), 1, "구조체 {name} 정의가 {}개 — 하나여야 한다", found.len());
    let body = &found[0][..found[0].find("\n}").expect("구조체 닫힘 없음")];
    let mut out = Vec::new();
    let mut skip = false;
    for l in body.lines() {
        let t = l.trim_start();
        if t.starts_with("#[serde(skip)]") || t.starts_with("#[serde(skip_serializing)]") {
            skip = true;
            continue;
        }
        if l.starts_with("    ") && !l.starts_with("     ") && !t.starts_with("//") && !t.starts_with('#') {
            let t = t.strip_prefix("pub(crate) ").or_else(|| t.strip_prefix("pub ")).unwrap_or(t);
            if let Some((ident, _)) = t.split_once(':') {
                if !ident.is_empty() && ident.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
                    if !skip {
                        out.push(camel(ident));
                    }
                    skip = false;
                }
            }
        }
    }
    out
}

/// TS interface의 최상위 필드(2칸 들여쓰기 `name:`/`name?:`). `extends X`면 X의 필드도 더한다.
fn ts_fields(ts: &str, name: &str) -> Vec<String> {
    let head = format!("export interface {name} ");
    let at = ts.find(&head).unwrap_or_else(|| panic!("engineTypes.ts에 interface {name} 없음"));
    let rest = &ts[at + head.len()..];
    let (decl, body) = rest.split_once('{').expect("interface 여는 괄호 없음");
    let body = &body[..body.find("\n}").expect("interface 닫힘 없음")];
    let mut out: Vec<String> = body
        .lines()
        .filter(|l| l.starts_with("  ") && !l.starts_with("   "))
        .filter_map(|l| l.trim_start().split_once(':').map(|(n, _)| n.trim_end_matches('?').to_string()))
        .filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric()))
        .collect();
    if let Some(parent) = decl.trim().strip_prefix("extends ") {
        out.extend(ts_fields(ts, parent.trim()));
    }
    out
}

/// 설계 문서의 `interface NAME { … }` 발췌가 있으면 그 최상위 필드(중첩 `{ }` 안은 빼고, `//` 주석 줄은 무시).
fn doc_fields(doc: &str, name: &str) -> Option<Vec<String>> {
    let head = format!("interface {name} ");
    let at = doc.find(&head)?;
    let rest = &doc[at + head.len()..];
    let open = rest.find('{')?;
    let mut depth = 0;
    let mut top = String::new();
    for c in rest[open..].chars() {
        match c {
            '{' => {
                depth += 1;
                if depth > 1 {
                    continue;
                }
            }
            '}' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
                continue;
            }
            _ => {}
        }
        if depth == 1 && c != '{' {
            top.push(c);
        }
    }
    let mut out = Vec::new();
    for line in top.lines() {
        let line = line.split("//").next().unwrap_or("");
        for part in line.split(';') {
            if let Some((n, _)) = part.trim().split_once(':') {
                let n = n.trim().trim_end_matches('?');
                if !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric()) {
                    out.push(n.to_string());
                }
            }
        }
    }
    Some(out)
}

/// 계약 타입 (Rust 구조체, TS interface) 짝. `MarkerTrack`은 TS에서 인라인 타입이라 따로 본다.
const CONTRACT_PAIRS: [(&str, &str); 45] = [
    ("EngineStats", "EngineStats"),
    ("LossShapeStats", "LossShapeStats"),
    ("ResamplerStats", "ResamplerStats"),
    ("PeerStats", "PeerStats"),
    ("RelayStats", "RelayStats"),
    ("QosStats", "QosStats"),
    ("SendQueueStats", "SendQueueStats"),
    ("CpuStats", "CpuStats"),
    ("ThreadPriorityStats", "ThreadPriorityStats"),
    ("ThreadPlacement", "ThreadPlacement"),
    ("CorePlacementStats", "CorePlacementStats"),
    ("ThreadPolicy", "ThreadPolicy"),
    ("ThreadPolicyConfig", "ThreadPolicyConfig"),
    ("ThreadPolicyStats", "ThreadPolicyStats"),
    ("AdaptiveStats", "AdaptivePinStats"),
    ("DeviceInfo", "DeviceInfo"),
    ("EngineConfig", "EngineConfig"),
    ("Candidate", "Candidate"),
    ("LocalDescriptor", "LocalDescriptor"),
    ("RelayArgs", "RelayConfig"),
    ("PeerPa", "PeerPa"),
    ("MixLevel", "MixLevel"),
    ("MixLevels", "MixLevels"),
    ("LoopbackRun", "LoopbackRun"),
    ("LoopbackReport", "LoopbackReport"),
    ("EchoReport", "EchoReport"),
    ("RecordOptions", "RecordOptions"),
    ("RecordStats", "RecordStats"),
    ("RecordTrack", "RecordTrack"),
    ("RecordSummary", "RecordSummary"),
    ("RecordMarker", "RecordMarker"),
    ("MarkersFile", "RecordMarkersFile"),
    ("RecordFolderPick", "RecordFolderPick"),
    ("MetronomeConfig", "MetronomeConfig"),
    ("MetronomePlan", "MetronomePlan"),
    ("MetronomeStats", "MetronomeStats"),
    ("BackingStemInfo", "BackingStemInfo"),
    ("BackingTransport", "BackingTransport"),
    ("BackingPlan", "BackingPlan"),
    ("BackingControl", "BackingControl"),
    ("BackingInfo", "BackingInfo"),
    ("BackingStats", "BackingStats"),
    ("BackingConvertProbe", "BackingConvertProbe"),
    ("BackingConvertStatus", "BackingConvertStatus"),
    ("MarkerTrack", "RecordMarkerTrackShape"),
];

#[test]
fn contract_types_match_engine_api_and_design_doc() {
    let srcs = rust_sources();
    let ts = read("client/src/native/engineTypes.ts");
    let doc = read("docs/overhaul/native-engine-design.md");
    let mut problems = Vec::new();
    let mut doc_checked = 0;
    for (rs, tsn) in CONTRACT_PAIRS {
        // MarkersFile.tracks의 원소는 TS에서 인라인 타입이다 — 그 필드는 아래에서 따로 본다
        if tsn == "RecordMarkerTrackShape" {
            let r: BTreeSet<String> = rust_fields(&srcs, rs).into_iter().collect();
            let want: BTreeSet<String> = ["file", "name", "kind", "peerId", "markers"].iter().map(|s| s.to_string()).collect();
            let inline = ts.find("tracks:{ file: string; name: string; kind: RecordTrack['kind']; peerId: string | null; markers: RecordMarker[] }[]");
            if r != want || inline.is_none() {
                problems.push(format!("MarkerTrack: Rust {r:?} / TS 인라인 tracks 타입 {}", if inline.is_some() { "있음" } else { "없음(형태 바뀜)" }));
            }
            continue;
        }
        let r: BTreeSet<String> = rust_fields(&srcs, rs).into_iter().collect();
        let t: BTreeSet<String> = ts_fields(&ts, tsn).into_iter().collect();
        if r != t {
            problems.push(format!(
                "{rs} ↔ {tsn}: Rust에만 {:?}, TS에만 {:?}",
                r.difference(&t).collect::<Vec<_>>(),
                t.difference(&r).collect::<Vec<_>>()
            ));
        }
        if let Some(d) = doc_fields(&doc, tsn) {
            doc_checked += 1;
            let d: BTreeSet<String> = d.into_iter().collect();
            // 발췌가 extends를 쓰면 부모 필드는 발췌에 없다 — 부모의 발췌와 합쳐 본다
            let parent = [("MetronomeStats", "MetronomePlan"), ("BackingStats", "BackingPlan")].iter().find(|(c, _)| *c == tsn).map(|(_, p)| *p);
            let d: BTreeSet<String> = match parent {
                Some(p) => d.union(&doc_fields(&doc, p).unwrap_or_default().into_iter().collect()).cloned().collect(),
                None => d,
            };
            if d != t {
                problems.push(format!(
                    "문서 interface {tsn}: 문서에만 {:?}, 코드에만 {:?}",
                    d.difference(&t).collect::<Vec<_>>(),
                    t.difference(&d).collect::<Vec<_>>()
                ));
            }
        }
    }
    assert!(doc_checked >= 20, "문서 interface 발췌를 {doc_checked}개만 찾았다 — 문서 형태가 바뀌었으면 시험을 고칠 것");
    assert!(problems.is_empty(), "계약 어긋남:\n{}", problems.join("\n"));
}

/// 필드 하나의 null·선택 여부.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Kind {
    /// Rust: `Option<T>`. TS·문서: 타입에 `null`이 있다.
    nullable: bool,
    /// Rust: `#[serde(default)]`(필드 또는 구조체). TS·문서: `name?:`.
    optional: bool,
    /// Rust: `#[serde(skip_serializing_if = …)]` — 엔진이 이 필드를 빼고 보낼 수 있다(출력 타입에서 TS `?`가 맞는 유일한 경우). TS·문서는 늘 false.
    omitted: bool,
}

/// Rust 구조체 필드별 `Option` 여부와 serde 기본값(필드·구조체 `#[serde(default)]`). `#[serde(skip)]` 필드는 뺀다.
fn rust_kinds(srcs: &[String], name: &str) -> Vec<(String, Kind)> {
    let heads = [format!("pub struct {name} {{"), format!("pub(crate) struct {name} {{")];
    let (src, at, head) = srcs
        .iter()
        .find_map(|s| heads.iter().find_map(|h| s.find(h.as_str()).map(|i| (s, i, h.len()))))
        .unwrap_or_else(|| panic!("구조체 {name} 없음"));
    // 구조체 바로 위 속성 줄들(빈 줄·주석 전까지)에 `#[serde(default)]`가 있으면 모든 필드가 기본값을 가진다
    let struct_default = src[..at].lines().rev().take_while(|l| l.trim_start().starts_with("#[") || l.trim_start().starts_with("///")).any(|l| l.contains("#[serde(") && (l.contains("(default") || l.contains(", default") || l.contains("default,")));
    let body = &src[at + head..];
    let body = &body[..body.find("\n}").expect("구조체 닫힘 없음")];
    let mut out = Vec::new();
    let (mut skip, mut default, mut omitted) = (false, false, false);
    for l in body.lines() {
        let t = l.trim_start();
        if t.starts_with("#[serde(skip)]") || t.starts_with("#[serde(skip_serializing)]") {
            skip = true;
            continue;
        }
        if t.starts_with("#[serde(") && (t.contains("default") || t.contains("skip_serializing_if")) {
            default |= t.contains("default");
            omitted |= t.contains("skip_serializing_if");
            continue;
        }
        if l.starts_with("    ") && !l.starts_with("     ") && !t.starts_with("//") && !t.starts_with('#') {
            let t = t.strip_prefix("pub(crate) ").or_else(|| t.strip_prefix("pub ")).unwrap_or(t);
            if let Some((ident, ty)) = t.split_once(':') {
                if !ident.is_empty() && ident.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
                    if !skip {
                        out.push((camel(ident), Kind { nullable: ty.trim_start().starts_with("Option<"), optional: default || struct_default, omitted }));
                    }
                    skip = false;
                    default = false;
                    omitted = false;
                }
            }
        }
    }
    out
}

/// 타입 글 `T | null` 등에 최상위 `null`이 있는가(제네릭·객체 안의 null은 보지 않음).
fn has_top_null(ty: &str) -> bool {
    let mut depth = 0i32;
    let mut tok = String::new();
    let mut toks = Vec::new();
    for c in ty.chars() {
        match c {
            '<' | '{' | '(' | '[' => depth += 1,
            '>' | '}' | ')' | ']' => depth -= 1,
            '|' if depth == 0 => {
                toks.push(std::mem::take(&mut tok));
                continue;
            }
            _ => {}
        }
        if depth == 0 {
            tok.push(c);
        }
    }
    toks.push(tok);
    toks.iter().any(|t| t.trim() == "null")
}

/// TS interface 필드별 `?`·`| null`(`extends` 부모 포함). 2칸 들여쓰기 한 줄 필드만.
fn ts_kinds(ts: &str, name: &str) -> Vec<(String, Kind)> {
    let head = format!("export interface {name} ");
    let at = ts.find(&head).unwrap_or_else(|| panic!("engineTypes.ts에 interface {name} 없음"));
    let rest = &ts[at + head.len()..];
    let (decl, body) = rest.split_once('{').expect("interface 여는 괄호 없음");
    let body = &body[..body.find("\n}").expect("interface 닫힘 없음")];
    let mut out: Vec<(String, Kind)> = body
        .lines()
        .filter(|l| l.starts_with("  ") && !l.starts_with("   "))
        .filter_map(|l| {
            let (n, ty) = l.trim_start().split_once(':')?;
            let optional = n.ends_with('?');
            let n = n.trim_end_matches('?');
            (!n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric())).then(|| (n.to_string(), Kind { nullable: has_top_null(ty.split("//").next().unwrap_or(ty)), optional, omitted: false }))
        })
        .collect();
    if let Some(parent) = decl.trim().strip_prefix("extends ") {
        // 자식이 다시 적은 필드(예: 통계가 계획의 `bars?`를 `bars`로 좁힘)는 자식 것이 이긴다
        for (n, k) in ts_kinds(ts, parent.trim()) {
            if !out.iter().any(|(m, _)| *m == n) {
                out.push((n, k));
            }
        }
    }
    out
}

/// 설계 문서 `interface NAME { … }` 발췌의 최상위 필드별 `?`·`| null`(중첩 객체 타입은 통째로 하나의 타입 글).
fn doc_kinds(doc: &str, name: &str) -> Option<Vec<(String, Kind)>> {
    let head = format!("interface {name} ");
    let at = doc.find(&head)?;
    let rest = &doc[at + head.len()..];
    let open = rest.find('{')?;
    // 최상위 `;`·줄바꿈으로 필드를 나눈다(중첩 `{ }`·`< >` 안의 `;`는 나누지 않음)
    let mut depth = 0i32;
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut in_comment = false;
    let chars: Vec<char> = rest[open + 1..].chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if in_comment {
            if c == '\n' {
                in_comment = false;
            } else {
                i += 1;
                continue;
            }
        }
        if c == '/' && chars.get(i + 1) == Some(&'/') {
            in_comment = true;
            i += 2;
            continue;
        }
        match c {
            '{' | '<' | '(' => depth += 1,
            '}' if depth == 0 => {
                parts.push(std::mem::take(&mut cur));
                break;
            }
            '}' | '>' | ')' => depth -= 1,
            ';' | '\n' if depth == 0 => {
                parts.push(std::mem::take(&mut cur));
                i += 1;
                continue;
            }
            _ => {}
        }
        cur.push(c);
        i += 1;
    }
    let mut out = Vec::new();
    for p in parts {
        if let Some((n, ty)) = p.trim().split_once(':') {
            let optional = n.trim().ends_with('?');
            let n = n.trim().trim_end_matches('?');
            if !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric()) {
                out.push((n.to_string(), Kind { nullable: has_top_null(ty), optional, omitted: false }));
            }
        }
    }
    Some(out)
}

/// 계약 감사 2차: 필드의 null·선택 여부.
/// - 엔진 → 프론트(출력) 타입: Rust `Option` ⇔ TS 타입에 `null`. TS `?` ⇔ Rust `skip_serializing_if`(엔진이 빼고 보낼 수 있는 필드만).
///   엔진은 화면과 같은 앱에 묶여 배포되므로 "옛 엔진"이 보내지 않는 필드는 없다(#308 L7 — 전에는 옛 엔진 호환으로 41필드에 `?`를 허용).
///   다른 연주자가 보고한 값(`remote…`)도 내 엔진이 늘 키를 보낸다(모르면 `null`).
/// - 프론트 → 엔진(입력) 타입(`EngineConfig`·그 안의 `ThreadPolicyConfig`·`RecordOptions`·`MetronomeConfig`·`RelayArgs`·`BackingStemInfo`·`BackingTransport`): `Option`이 아닌 필드는 TS에서
///   `null`일 수 없고(serde가 거부), 기본값(`#[serde(default)]`)도 없으면 빠뜨릴 수 없다(`?` 금지).
/// - 문서 `interface` 발췌: `| null`과 `?` 모두 TS와 같아야 한다.
#[test]
fn contract_field_nullability_matches() {
    const INPUTS: [&str; 8] = ["EngineConfig", "ThreadPolicyConfig", "RecordOptions", "MetronomeConfig", "RelayArgs", "PeerPa", "BackingStemInfo", "BackingTransport"];
    let srcs = rust_sources();
    let ts = read("client/src/native/engineTypes.ts");
    let doc = read("docs/overhaul/native-engine-design.md");
    let mut problems = Vec::new();
    let mut checked = 0;
    for (rs, tsn) in CONTRACT_PAIRS {
        if tsn == "RecordMarkerTrackShape" {
            continue;
        }
        let r = rust_kinds(&srcs, rs);
        let t: std::collections::BTreeMap<String, Kind> = ts_kinds(&ts, tsn).into_iter().collect();
        for (f, rk) in &r {
            let Some(tk) = t.get(f) else { continue }; // 이름 차이는 위 시험이 본다
            checked += 1;
            if INPUTS.contains(&rs) {
                if !rk.nullable && tk.nullable {
                    problems.push(format!("{tsn}.{f}: Rust는 Option이 아닌데 TS가 null을 허용(입력 — 엔진이 거부)"));
                }
                if !rk.nullable && !rk.optional && tk.optional {
                    problems.push(format!("{tsn}.{f}: Rust에 기본값이 없는데 TS가 선택(?)(입력 — 빠뜨리면 엔진이 거부)"));
                }
            } else {
                if rk.nullable != tk.nullable {
                    problems.push(format!(
                        "{tsn}.{f}: Rust {} ↔ TS {}",
                        if rk.nullable { "Option(null 가능)" } else { "null 아님" },
                        if tk.nullable { "| null" } else { "null 없음" }
                    ));
                }
                if rk.omitted != tk.optional {
                    problems.push(format!(
                        "{tsn}.{f}: {}",
                        if tk.optional { "엔진은 늘 보내는데 TS가 선택(?)(출력 — 옛 엔진은 없다)" } else { "엔진이 skip_serializing_if로 뺄 수 있는데 TS가 필수(출력)" }
                    ));
                }
            }
        }
        if let Some(d) = doc_kinds(&doc, tsn) {
            for (f, dk) in d {
                if let Some(tk) = t.get(&f) {
                    // null·선택 여부 모두 TS와 같아야 한다(출력 타입의 TS `?`도 이제 엔진 계약 그대로다, #308 L7)
                    if dk.nullable != tk.nullable || dk.optional != tk.optional {
                        problems.push(format!("문서 interface {tsn}.{f}: 문서 {dk:?} ↔ TS {tk:?}"));
                    }
                }
            }
        }
    }
    assert!(checked >= 200, "비교한 필드가 {checked}개뿐 — 파서가 깨졌으면 시험을 고칠 것");
    assert!(problems.is_empty(), "null·선택 여부 어긋남({}건):\n{}", problems.len(), problems.join("\n"));
}

#[test]
fn has_top_null_ignores_nested() {
    assert!(has_top_null(" number | null"));
    assert!(has_top_null(" null | 'a'"));
    assert!(!has_top_null(" Record<string, string | null>"));
    assert!(!has_top_null(" { peerId: string | null }[]"));
    assert!(!has_top_null(" nullish"));
}

/// 문서 4절 "오류 코드" 표(`| \`code\` | 뜻 | 내는 곳 |`)의 코드.
fn documented_error_codes() -> BTreeSet<String> {
    let doc = read("docs/overhaul/native-engine-design.md");
    let start = doc.find("\n**오류 코드**").expect("4절 오류 코드 표 없음");
    let end = start + doc[start..].find("\n```").expect("오류 코드 표 끝 없음");
    doc[start..end].lines().filter_map(|l| l.strip_prefix("| `")).filter_map(|l| l.split('`').next()).map(str::to_string).collect()
}

/// TS 소스 한 구간(`from`부터 `to` 앞까지)의 작은따옴표 kebab-case 리터럴.
fn ts_codes(src: &str, from: &str, to: &str) -> BTreeSet<String> {
    let start = src.find(from).unwrap_or_else(|| panic!("{from} 없음"));
    let end = start + src[start..].find(to).unwrap_or_else(|| panic!("{to} 없음"));
    src[start..end].split('\'').skip(1).step_by(2).filter(|s| s.contains('-') && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')).map(str::to_string).collect()
}

/// 오류 코드(#309 H1): 엔진 정의 = 문서 표 = 프론트 목록. 음원 코드는 프론트에 사용자 문구가 있어야 한다.
#[test]
fn error_codes_match_frontend_and_design_doc() {
    use band_engine::error::Code;
    let all: BTreeSet<String> = Code::ALL.iter().map(|c| c.as_str().to_string()).collect();
    assert_eq!(all, documented_error_codes(), "error.rs의 Code와 설계 문서 4절 오류 코드 표가 다르다");
    let (backing, engine): (BTreeSet<String>, BTreeSet<String>) = all.into_iter().partition(|c| c.starts_with("backing-"));
    let ts = ts_codes(&read("client/src/native/engineErrors.ts"), "export const ENGINE_ERROR_CODES = [", "] as const");
    assert_eq!(engine, ts, "error.rs의 Code(음원 제외)와 engineErrors.ts의 ENGINE_ERROR_CODES가 다르다");
    let messages = ts_codes(&read("client/src/native/backingMessages.ts"), "const MESSAGES", "\n}\n");
    let missing: Vec<_> = backing.difference(&messages).collect();
    assert!(backing.len() >= 14 && missing.is_empty(), "backingMessages.ts에 문구가 없는 음원 코드: {missing:?}");
}

/// 코드 글자는 `error.rs`에만 있다: 제품 코드가 `"코드: 설명"`을 손으로 쓰면(오타·목록에 없는 코드) 여기서 걸린다.
/// 시험 단언(`assert`·`starts_with`)과 주석은 빼고 본다 — IPC 꼴을 확인하는 시험은 글자를 그대로 쓴다.
#[test]
fn error_codes_are_not_hand_written() {
    use band_engine::error::Code;
    let mut files = Vec::new();
    let base = root().join("client").join("src-tauri");
    walk(&base.join("src"), &["rs"], &mut files);
    walk(&base.join("crates"), &["rs"], &mut files);
    // 코드의 첫 낱말(`engine`·`measure`·`device`·`backing`)
    let families: BTreeSet<&str> = Code::ALL.iter().filter_map(|c| c.as_str().split('-').next()).collect();
    let mut bad = Vec::new();
    for f in files.iter().filter(|p| !p.components().any(|c| c.as_os_str() == "tests") && !p.ends_with("error.rs") && !p.ends_with("contract_tests.rs")) {
        let src = std::fs::read_to_string(f).unwrap_or_default();
        for (n, line) in src.lines().enumerate() {
            let code_line = !line.trim_start().starts_with("//") && !line.contains("assert") && !line.contains("starts_with");
            // 다 적힌 코드(`"backing-invalid: …"`)와, 코드 글자를 이어 붙이는 꼴(`"backing-{}: …"`·`"engine-{kind}: …"` — #323 리뷰 M1).
            let literal = Code::ALL.iter().any(|c| line.contains(&format!("\"{}: ", c.as_str())));
            let built = families.iter().any(|f| line.contains(&format!("\"{f}-{{")));
            if code_line && (literal || built) {
                bad.push(format!("{}:{}", f.display(), n + 1));
            }
        }
    }
    assert!(bad.is_empty(), "`Code::X.err(..)`로 만들 것: {bad:?}");
}
