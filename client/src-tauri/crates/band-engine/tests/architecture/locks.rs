//! 워커 소유 미디어 상태의 락 금지, 송신 경로·워커 스레드 코드의 락 대기 금지, 피어 클록 읽기 주체.

use super::*;

/// 워커 단독 소유 미디어 상태 타입(엔진 ③). 락 안에 들어가면 안 된다. `PeerMediaShared`(원자값만)는 다른 이름이라 해당 없음.
const WORKER_OWNED: &[&str] = &["JitterBuffer", "PeerMedia"];
/// 락 타입 이름(`parking_lot`·`std` 모두 같은 이름).
const LOCK_TYPES: &[&str] = &["Mutex", "RwLock", "ReentrantMutex", "FairMutex"];
/// SPSC 링 끝점: 그 안의 값은 공유가 아니라 소유 이전이다(예: 제어 평면의 반환 큐 `Mutex<HeapCons<Box<PeerMedia>>>` — 워커는
/// 생산 끝만 갖고 소비 끝을 잡지 않는다). 락 인자가 이것을 거쳐 이름에 닿으면 세지 않는다.
const QUEUE_ENDPOINTS: &[&str] = &["HeapCons", "HeapProd", "CachingCons", "CachingProd"];

/// 식별자와 구두점 한 글자씩으로 자른다(공백 무시). 경로(`a::b::C`)는 `a` `:` `:` `b` … 로 나온다.
fn tokens(code: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in code.chars() {
        if ch.is_alphanumeric() || ch == '_' {
            cur.push(ch);
            continue;
        }
        if !cur.is_empty() {
            out.push(std::mem::take(&mut cur));
        }
        if !ch.is_whitespace() {
            out.push(ch.to_string());
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// `names`를 가리키는 별칭을 `names`에 더한다: `type X = …name…;`, `use …::name as X;`. 한 번에 한 단계씩, 더 늘지 않을 때까지.
fn add_aliases(files: &[Vec<String>], names: &mut BTreeSet<String>) {
    loop {
        let before = names.len();
        for t in files {
            for i in 0..t.len() {
                if t[i] == "type" && i + 2 < t.len() {
                    let alias = &t[i + 1];
                    if let Some(end) = t[i..].iter().position(|x| x == ";") {
                        let rhs = &t[i + 2..i + end];
                        if rhs.iter().any(|x| names.contains(x)) {
                            names.insert(alias.clone());
                        }
                    }
                }
                if t[i] == "as" && i > 0 && i + 1 < t.len() && names.contains(&t[i - 1]) {
                    names.insert(t[i + 1].clone());
                }
            }
        }
        if names.len() == before {
            return;
        }
    }
}

/// 락 타입 인자(`Mutex<…>`·`Mutex::<…>`, 경로 한정 포함)에 `names`가 나오는 곳.
fn locked_names(t: &[String], locks: &BTreeSet<String>, names: &BTreeSet<String>) -> Vec<String> {
    // 꺾쇠 짝 찾기: `->`의 `>`는 세지 않는다(`fn() -> T`, #124 리뷰 L-3-4).
    let closes = |k: usize| t[k] == ">" && !(k > 0 && t[k - 1] == "-");
    let mut hits = Vec::new();
    for i in 0..t.len() {
        if !locks.contains(&t[i]) {
            continue;
        }
        let mut j = i + 1;
        if t.get(j).map(String::as_str) == Some(":") && t.get(j + 1).map(String::as_str) == Some(":") {
            j += 2;
        }
        if t.get(j).map(String::as_str) != Some("<") {
            continue;
        }
        let mut depth = 0;
        let mut k = j;
        while k < t.len() {
            match t[k].as_str() {
                "<" => depth += 1,
                ">" if closes(k) => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                ";" | "{" => break,
                // 링 끝점은 그 꺾쇠 구간만 건너뛴다(나머지 인자는 계속 본다, #124 리뷰 L-3-2)
                x if QUEUE_ENDPOINTS.contains(&x) && t.get(k + 1).map(String::as_str) == Some("<") => {
                    let mut d = 0;
                    k += 1;
                    while k < t.len() {
                        if t[k] == "<" {
                            d += 1;
                        } else if closes(k) {
                            d -= 1;
                            if d == 0 {
                                break;
                            }
                        }
                        k += 1;
                    }
                }
                x if names.contains(x) => hits.push(format!("{}<…{x}…>", t[i])),
                _ => {}
            }
            k += 1;
        }
    }
    hits
}

fn worker_owned_names() -> BTreeSet<String> {
    WORKER_OWNED.iter().map(|s| s.to_string()).collect()
}

/// 락 타입 이름과 그 별칭(`use parking_lot::Mutex as PlMutex`, `type Guarded<T> = Mutex<T>`, #124 리뷰 L-3-1).
fn lock_names(files: &[Vec<String>]) -> BTreeSet<String> {
    let mut locks: BTreeSet<String> = LOCK_TYPES.iter().map(|s| s.to_string()).collect();
    add_aliases(files, &mut locks);
    locks
}

/// 지터 버퍼·피어 미디어를 락으로 감싸지 않는다(엔진 ③-a3): `JitterBuffer`·`PeerMedia`를 만지는 스레드는 워커뿐이다
/// (생성·해제는 제어 평면). 누가 다시 넣으면 기본 우선순위 스레드와 워커의 우선순위 역전 경로가 돌아온다.
/// 경로 한정(`band_dsp::jitter::JitterBuffer`), 별칭(`type`·`use … as`, 파일을 넘어서도), 중첩(`Arc<Mutex<Box<PeerMedia>>>`)을
/// 잡는다(#118 리뷰 L-1), 락 이름의 별칭(`use … Mutex as X`, `type G<T> = Mutex<T>`)과 링 끝점 뒤 인자도(#124 리뷰 L-3).
/// 한계: 이름이 락 인자에 **직접** 나와야 한다 — 감싼 구조체(`struct H { jb: JitterBuffer }` + `Mutex<H>`)·명령 열거형
/// (`Mutex<Vec<MediaCmd>>`)은 못 잡는다. 또 `#[cfg(test)] mod tests` 뒤의 코드는 보지 않는다(테스트 모듈은 파일 끝이 관례).
/// 주석·문자열·단위 테스트는 보지 않는다. 검사기 자체의 음성 확인은 `locked_media_scanner_catches_variants`.
#[test]
fn no_locked_jitter_buffer() {
    let files: Vec<(PathBuf, Vec<String>)> = source_files()
        .into_iter()
        .map(|(f, _)| {
            let src = std::fs::read_to_string(&f).unwrap();
            let t = tokens(&strip(without_unit_tests(&src)));
            (f, t)
        })
        .collect();
    let all: Vec<Vec<String>> = files.iter().map(|(_, t)| t.clone()).collect();
    let mut names = worker_owned_names();
    add_aliases(&all, &mut names);
    let locks = lock_names(&all);
    let mut bad = Vec::new();
    for (file, t) in &files {
        for h in locked_names(t, &locks, &names) {
            bad.push(format!("  {}: {h}", file.display()));
        }
    }
    assert!(bad.is_empty(), "워커 단독 소유 미디어 상태를 락으로 감쌌다(엔진 ③, engine-stage3-design.md 7.1절):\n{}", bad.join("\n"));
}

/// 검사기 음성 확인(#118 리뷰 L-1의 표): 잡아야 할 것은 잡고, 원자값 공유 상태(`PeerMediaShared`)는 통과시킨다.
#[test]
fn locked_media_scanner_catches_variants() {
    let scan = |code: &str| {
        let t = tokens(&strip(code));
        let mut names = worker_owned_names();
        add_aliases(std::slice::from_ref(&t), &mut names);
        locked_names(&t, &lock_names(std::slice::from_ref(&t)), &names)
    };
    for bad in [
        "struct A { j: parking_lot::Mutex<JitterBuffer> }",
        "struct A { j: parking_lot::Mutex<band_dsp::jitter::JitterBuffer> }",
        "struct A { m: Arc<parking_lot::Mutex<PeerMedia>> }",
        "struct A { m: Mutex<Vec<Box<PeerMedia>>> }",
        "type Jb = JitterBuffer; struct A { j: Mutex<Jb> }",
        "type Jb = jitter::JitterBuffer; type Jb2 = Jb; struct A { j: RwLock<Option<Jb2>> }",
        "use band_dsp::jitter::JitterBuffer as Jb; struct A { j: std::sync::RwLock<Jb> }",
        "fn f() { let m = Mutex::<PeerMedia>::new(x); }",
        // #124 리뷰 L-3: 락 이름 별칭, 끝점 뒤의 인자, `->`
        "use parking_lot::Mutex as PlMutex; struct A { j: PlMutex<Option<JitterBuffer>> }",
        "type Guarded<T> = Mutex<T>; struct A { m: Guarded<PeerMedia> }",
        "struct A { m: Mutex<(HeapCons<u8>, Box<PeerMedia>)> }",
        "struct A { m: Mutex<(fn() -> u8, JitterBuffer)> }",
        "struct A { m: tokio::sync::Mutex<JitterBuffer> }",
    ] {
        assert!(!scan(bad).is_empty(), "못 잡음: {bad}");
    }
    for ok in [
        "struct E { media: Mutex<Vec<Arc<PeerMediaShared>>> }",
        "struct W { media: Vec<Box<PeerMedia>>, jb: JitterBuffer }",
        "// Mutex<JitterBuffer>\nstruct A;",
        "fn f() { log(\"Mutex<PeerMedia>\"); }",
        "struct A { m: Mutex<u32> } fn g(p: &PeerMedia) {}",
        "struct P { ret: Mutex<HeapCons<Box<PeerMedia>>> }",
    ] {
        assert!(scan(ok).is_empty(), "잘못 잡음: {ok} → {:?}", scan(ok));
    }
}

/// `Peer`의 `conn`·`echo` 락을 직접 잡는 함수(가드 생성자와 읽기 전용만). 상태를 바꾸는 곳은 모두 `conn()`·`echo()` 가드를
/// 거쳐야 송신 경로 스냅샷이 발행된다(엔진 ③c). 여기에 없는 함수가 직접 잡으면 실패한다 — 새로 넣으려면 읽기 전용인지
/// 확인하고 이 목록에 더한다.
const PEER_DIRECT_LOCK_ALLOWED: &[&str] = &["conn", "echo", "send_route", "net_stats", "hello_targets"];
const PEER_DIRECT_LOCKS: &[&str] = &[".conn.lock(", ".conn.try_lock(", ".echo.lock(", ".echo.try_lock("];

fn peer_direct_lock_violations(code: &str) -> Vec<String> {
    fn_bodies(code)
        .into_iter()
        .filter(|(name, body)| !PEER_DIRECT_LOCK_ALLOWED.contains(&name.as_str()) && PEER_DIRECT_LOCKS.iter().any(|l| body.contains(l)))
        .map(|(name, _)| name)
        .collect()
}

/// 워커 송신 경로 함수(엔진 ③c): 본문에 락 획득이 없다(`refresh_copy`의 `try_read`만 — 기다리지 않음).
const SEND_PATH_FNS: &[&str] = &["send_audio_timed", "send_audio_to", "send_sealed", "refresh_copy", "relay_audio_load"];
const LOCK_CALLS: &[&str] = &[".lock(", ".read(", ".write(", ".try_lock(", ".try_write("];

fn send_path_lock_violations(code: &str) -> Vec<String> {
    let bodies = fn_bodies(code);
    let mut bad = Vec::new();
    for f in SEND_PATH_FNS {
        // 여러 파일을 이어 보므로(⑥-6) 같은 이름이 둘이면 어느 본문을 봤는지 모른다 — 정확히 하나여야 한다(#153 리뷰 L1).
        let found: Vec<&String> = bodies.iter().filter(|(n, _)| n == f).map(|(_, b)| b).collect();
        let [body] = found[..] else {
            bad.push(if found.is_empty() {
                format!("{f}: 함수를 못 찾음(이름이 바뀌었으면 SEND_PATH_FNS를 고칠 것)")
            } else {
                format!("{f}: 같은 이름 함수가 {}개(검사 대상이 모호하다 — 이름을 바꿀 것)", found.len())
            });
            continue;
        };
        for l in LOCK_CALLS {
            if body.contains(l) {
                bad.push(format!("{f}: {l}"));
            }
        }
    }
    bad
}

/// 엔진 ③c(#126 리뷰 M-3): (1) `net/peer/`에서 `conn`·`echo` 락을 직접 잡는 함수는 허용 목록뿐(상태 변경은 스냅샷을
/// 발행하는 가드로만), (2) 워커 송신 경로 함수에 락 획득이 없다. 단위 시험 코드는 보지 않는다.
#[test]
fn send_path_takes_no_locks() {
    let read = |rel: &str| {
        let src = std::fs::read_to_string(src_dir().join(rel)).unwrap();
        strip(without_unit_tests(&src))
    };
    // `Peer`와 가드는 `net/peer/mod.rs`, 상태기계·에코 상태는 형제 파일에 있다(엔진 R-1 ⑥-7). 디렉터리의 모든 파일을 이어 본다 —
    // 가드 생성자(`conn`·`echo`)를 못 찾으면 실패하므로 파일을 옮겨도 검사가 빠지지 않는다.
    let mut files = Vec::new();
    rs_files(&src_dir().join("net/peer"), &mut files);
    files.sort();
    let code: String = files.iter().map(|f| strip(without_unit_tests(&std::fs::read_to_string(f).unwrap())) + "\n").collect();
    let names: Vec<String> = fn_bodies(&code).into_iter().map(|(n, _)| n).collect();
    // 허용 목록의 이름은 모두 정확히 하나여야 한다(#155 리뷰 L1): 형제 파일에 같은 이름의 함수가 생기면 그 함수의 직접 락이
    // 이름 허용으로 통과하기 때문이다. 가드 생성자(`conn`·`echo`)를 못 찾으면 실패하는 것도 여기서 함께 지킨다.
    for g in PEER_DIRECT_LOCK_ALLOWED {
        assert_eq!(names.iter().filter(|n| n == g).count(), 1, "net/peer/에서 허용 목록 함수 `{g}`를 정확히 하나 찾아야 한다");
    }
    let peer = peer_direct_lock_violations(&code);
    assert!(peer.is_empty(), "net/peer/에서 가드 없이 conn·echo 락을 잡는 함수(스냅샷이 발행되지 않는다): {peer:?}");
    // 송신 경로 함수는 `net/send.rs`, 피어 표 복사본(`refresh_copy`)은 `net/mod.rs`에 있다(엔진 R-1 ⑥-6). 둘을 이어 본다 —
    // 함수를 못 찾으면 실패하므로 파일을 옮겨도 검사가 빠지지 않는다.
    let send = send_path_lock_violations(&(read("net/mod.rs") + "\n" + &read("net/send.rs")));
    assert!(send.is_empty(), "워커 송신 경로에 락 획득이 있다: {send:?}");
}

/// 위 검사기의 음성 확인.
#[test]
fn send_path_scanner_catches_variants() {
    let peer = "impl Peer { fn conn(&self) -> G { G { g: self.conn.lock() } } \
                fn bad(&self) { self.conn.lock().state = X; } \
                fn net_stats(&self) { let c = self.conn.lock(); } \
                fn worse(&self) { let mut e = self.echo.try_lock(); } }";
    assert_eq!(peer_direct_lock_violations(&strip(peer)), ["bad", "worse"]);
    let send = "fn send_audio_timed(&self) { let p = self.peers.read(); } fn send_audio_to(&self) { } \
                fn send_sealed(&self) { } fn refresh_copy(&self) { let p = self.peers.try_read(); } \
                fn relay_audio_load(&self) { self.relay.lock(); }";
    assert_eq!(send_path_lock_violations(&strip(send)), ["send_audio_timed: .read(", "relay_audio_load: .lock("]);
    assert_eq!(send_path_lock_violations("fn x() {}").len(), SEND_PATH_FNS.len(), "함수를 못 찾으면 실패");
    // 같은 이름이 둘(앞 것은 깨끗, 뒤 것이 락)이면 앞 것만 보고 통과하지 않는다(#153 리뷰 L1)
    let twice = format!("{send} fn send_sealed(&self) {{ self.relay.lock(); }}");
    assert!(send_path_lock_violations(&strip(&twice)).iter().any(|v| v.starts_with("send_sealed: 같은 이름 함수가 2개")));
}

/// 워커가 **기다리는** 락 호출(엔진 ②b-6b, 설계 7.1절, #143 리뷰 M-1). 공백을 지운 본문에서 찾는 문자열이다.
/// - 메서드 꼴: `.lock(`·`.read(`·`.write(`와 parking_lot의 다른 기다리는 입구(`lock_arc`, `read_recursive`,
///   `upgradable_read`, `read_arc`·`write_arc`, `Condvar`의 `wait`·`wait_while`).
/// - 시한 대기: `_for(`·`_until(`로 끝나는 이름(`try_lock_for`, `try_read_until`, `wait_for` …) — 이름은 try여도 시한만큼 기다린다.
/// - UFCS: `::lock(`·`::read(`·`::write(`(`Mutex::lock(&m)`, `RwLock::read(&l)`).
///
/// `try_lock(`·`try_read(`·`try_write(`는 기다리지 않으므로 걸리지 않는다(`.try_lock(`에는 `.lock(`이 없다).
/// `.read(`는 seqlock 칸의 `SeqCell::read`·`MediaStatsCell::read`도 잡는다 — 거짓 양성이 아니다: 그 둘은 재시도하며
/// `yield_now`를 부르는 **비RT 독자 전용**이고 워커는 그 칸의 작성자다(읽어야 하면 `try_read`). 진단 래퍼
/// `LockWait::lock(..)`도 같은 문자열이라 함께 걸린다.
const WAITING_LOCK_CALLS: &[&str] = &[
    ".lock(",
    ".read(",
    ".write(",
    ".lock_arc(",
    ".read_recursive(",
    ".upgradable_read(",
    ".read_arc(",
    ".write_arc(",
    ".wait(",
    ".wait_while(",
    "_for(",
    "_until(",
    "::lock(",
    "::read(",
    "::write(",
];

/// 주석·문자열을 지운 본문에서 기다리는 락 호출을 찾는다(공백 무시).
pub(super) fn waiting_lock_calls(code: &str) -> Vec<&'static str> {
    let flat: String = strip(code).chars().filter(|c| !c.is_whitespace()).collect();
    WAITING_LOCK_CALLS.iter().copied().filter(|l| flat.contains(l)).collect()
}

/// 엔진 ②b 완료 조건(설계 7.1절·8절): `src/engine/worker/`(tests.rs 제외) 안에 기다리는 락 호출이 없다. 예외 0.
/// 단위 테스트 모듈은 보지 않으므로, 그 **뒤**에 코드를 숨길 수 없게 테스트 모듈이 파일 끝임도 확인한다.
/// **재발 방지용**이다 — 워커 파일이 직접 쓰는 락만 본다. 워커가 부르는 메서드 안의 락(`Peer.clock` 등)은 폭주 시험의
/// 락 대기 계측(`send_path_storm_measure`)과 `engine-architecture.md` 4.1절 표가 맡는다.
#[test]
fn worker_dir_waits_for_no_lock() {
    let dir = src_dir().join("engine/worker");
    let mut files = Vec::new();
    rs_files(&dir, &mut files);
    assert!(files.len() >= 10, "워커 파일을 못 찾음: {files:?}");
    let mut bad = Vec::new();
    for f in files.iter().filter(|f| f.file_name().is_some_and(|n| n != "tests.rs")) {
        let name = f.file_name().unwrap().to_string_lossy().into_owned();
        let src = std::fs::read_to_string(f).unwrap();
        if !unit_tests_at_end(&src) {
            bad.push(format!("{name}: 단위 테스트 모듈 뒤에 코드가 있다(검사가 보지 못한다)"));
        }
        for l in waiting_lock_calls(without_unit_tests(&src)) {
            bad.push(format!("{name}: {l}"));
        }
    }
    assert!(bad.is_empty(), "워커 디렉터리에 기다리는 락 호출이 있다(원자값·큐·try_lock으로 바꿀 것): {bad:?}");
}

/// 위 검사기의 음성 확인.
#[test]
fn worker_lock_scanner_catches_variants() {
    let hit = |code: &str| waiting_lock_calls(&format!("fn a(&self) {{ {code} }}"));
    assert_eq!(hit("let p = self.ctl.plan.lock();"), [".lock("]);
    assert_eq!(hit("let p = self.net.peers\n    .read();"), [".read("]);
    assert_eq!(hit("*self.x . write() = 1; let s = cell.read();"), [".read(", ".write("]);
    assert_eq!(hit("let g = w.lock(&self.m, site);"), [".lock("], "진단 래퍼 LockWait::lock");
    // parking_lot의 다른 기다리는 입구(#143 리뷰 M-1)
    assert_eq!(hit("let g = parking_lot::Mutex::lock(&stats.m);"), ["::lock("]);
    assert_eq!(hit("let g = RwLock::read(&net.peers); let h = RwLock :: write(&net.peers);"), ["::read(", "::write("]);
    assert_eq!(hit("let g = stats.m.try_lock_for(Duration::from_secs(1));"), ["_for("]);
    assert_eq!(hit("let g = net.peers.try_read_until(deadline);"), ["_until("]);
    assert_eq!(hit("let g = net.peers.try_write_for(d);"), ["_for("]);
    assert_eq!(hit("let g = net.peers.read_recursive();"), [".read_recursive("]);
    assert_eq!(hit("let g = net.peers.upgradable_read();"), [".upgradable_read("]);
    assert_eq!(hit("let g = stats.m.lock_arc();"), [".lock_arc("]);
    assert_eq!(hit("let g = peers.read_arc(); let h = peers.write_arc();"), [".read_arc(", ".write_arc("]);
    assert_eq!(hit("cv.wait(&mut g);"), [".wait("]);
    assert_eq!(hit("cv.wait_for(&mut g, d); cv.wait_while(&mut g, |x| *x);"), [".wait_while(", "_for("]);
    // 기다리지 않는 것, 주석·문자열 안의 것은 걸리지 않는다
    let ok = "if let Some(p) = self.plan.try_lock() {} let _ = t.try_read(); let _ = t.try_write(); \
              /* x.lock() */ log::warn!(\".lock( .read( Mutex::lock( try_lock_for(\"); // m.write()";
    assert!(hit(ok).is_empty());
    // 테스트 모듈 뒤에 숨긴 코드는 "끝이 아님"으로 잡힌다
    assert!(unit_tests_at_end("fn a() {}\n#[cfg(test)]\nmod tests {\n fn t() {}\n}\n"));
    assert!(!unit_tests_at_end("fn a() {}\n#[cfg(test)]\nmod tests {\n}\nfn hidden() { M.lock(); }\n"));
}

/// `Peer.clock`을 잡는 워커 쪽 입구. 부르는 곳은 워커 디렉터리뿐이어야 한다(#143 리뷰 L-2).
const PEER_CLOCK_CALLS: &[&str] = &[".clock_estimate(", ".clock_unsupported("];

/// 엔진 ②b-6b(ADR D1 "`Peer.clock`은 워커와 `band-net-recv`만 잡는다 — 기본 우선순위 스레드가 잡지 않는 한"):
/// `Peer::clock_estimate`·`clock_unsupported`는 `pub(crate)`라 가시성으로는 "워커 전용"을 못 적는다(`net`의 메서드를
/// `engine::worker`에만 보이게 할 수 없다). 그래서 부르는 파일이 `engine/worker/`뿐임을 여기서 고정한다 — 통계·커맨드가
/// 부르게 되면 ②b가 없앤 우선순위 역전이 돌아온다. 시험 모듈 안의 호출은 보지 않는다.
#[test]
fn peer_clock_is_read_only_by_worker() {
    let mut files = Vec::new();
    rs_files(&src_dir(), &mut files);
    let worker = src_dir().join("engine/worker");
    let mut bad = Vec::new();
    let mut seen = 0;
    for f in &files {
        let src = std::fs::read_to_string(f).unwrap();
        let flat: String = without_inline_test_mods(&src).chars().filter(|c| !c.is_whitespace()).collect();
        for c in PEER_CLOCK_CALLS.iter().filter(|c| flat.contains(*c)) {
            seen += 1;
            if !f.starts_with(&worker) {
                bad.push(format!("{}: {c}", f.strip_prefix(src_dir()).unwrap().display()));
            }
        }
    }
    assert!(seen >= 2, "호출을 못 찾음(이름이 바뀌었으면 PEER_CLOCK_CALLS를 고칠 것)");
    assert!(bad.is_empty(), "워커 밖에서 Peer.clock을 잡는 호출(기본 우선순위 스레드면 워커가 그 뒤에서 기다린다): {bad:?}");
    // 검사기 음성 확인: 시험 모듈만 들어내고 그 뒤 코드는 남긴다
    let cut = without_inline_test_mods("fn a() {}\n#[cfg(test)]\nmod copy_tests {\n fn t() { if x { p.clock_estimate(1); } }\n}\nfn b() { p.clock_unsupported(); }\n");
    assert!(!cut.contains("clock_estimate") && cut.contains("fn a()") && cut.contains("fn b() { p.clock_unsupported(); }"), "{cut}");
    let decl = "#[cfg(test)]\nmod tests;\nfn a() { p.clock_estimate(1); }\n";
    assert_eq!(without_inline_test_mods(decl), decl, "선언만 있는 모듈은 자르지 않는다");
}

// ============================================================================
// 워커 디렉터리 밖의 워커·RT 스레드 코드(#151 리뷰 L-1, #152 리뷰 L3)
// ============================================================================

/// 워커 스레드에서 도는데 `engine/worker/` 밖에 있는 코드. (파일, `impl` 블록 — `None`이면 파일 전체).
/// - `metronome/click.rs`: 출력 콜백(RT) 쪽 클릭. 락이 하나도 없어야 한다(RT 검사도 본다).
/// - `metronome/sched.rs`의 `impl MetronomeRt`(블록 전부): 워커 쪽 끝(`refresh_plan`은 `try_lock`만). 같은 파일의
///   `impl MetronomeCtl`(`set_plan`·`stats`)은 커맨드 스레드라 `.lock()`이 정당하므로 블록만 자른다.
/// - `band-dsp`의 `jitter/`: 워커 소유 `JitterBuffer`(`WORKER_OWNED`). 지터 상태는 워커만 만진다(⑩-1에서 크레이트만 옮김).
const WORKER_THREAD_CODE: &[(&str, Option<&str>)] = &[
    ("engine/metronome/click.rs", None),
    ("engine/metronome/sched.rs", Some("MetronomeRt")),
    ("crates/band-dsp/src/jitter/conceal.rs", None),
    ("crates/band-dsp/src/jitter/correction.rs", None),
    ("crates/band-dsp/src/jitter/delay.rs", None),
    ("crates/band-dsp/src/jitter/late_budget.rs", None),
    ("crates/band-dsp/src/jitter/mod.rs", None),
    ("crates/band-dsp/src/jitter/playout.rs", None),
    ("crates/band-dsp/src/jitter/shape.rs", None),
    ("crates/band-dsp/src/jitter/stats.rs", None),
    ("crates/band-dsp/src/jitter/target.rs", None),
    ("crates/band-dsp/src/jitter/tuning.rs", None),
];

/// 기다리지 않는데 `WAITING_LOCK_CALLS` 문자열에 걸리는 호출: (파일, 공백을 지운 꼴, 근거). 그 파일에서만 지운다(#154 리뷰 L-4).
const WORKER_THREAD_NOT_WAITING: &[(&str, &str, &str)] = &[(
    "engine/metronome/sched.rs",
    "self.report.write(",
    "MetronomeRt::publish — SeqCell 작성 끝 `SeqWriter::write`(seq 올리고 쓰기, 기다리지 않음). 작성 끝은 Clone 아님·&mut self 하나(#160 L2)",
)];

fn worker_thread_lock_violations(rel: &str, src: &str, block: Option<&str>) -> Vec<String> {
    let code = strip(without_unit_tests(src));
    let part = match block {
        None => code,
        Some(ty) => match impl_block(&code, ty) {
            Some(b) => b,
            None => return vec![format!("{rel}: `impl {ty}` 블록을 못 찾음(이름이 바뀌었으면 WORKER_THREAD_CODE를 고칠 것)")],
        },
    };
    let mut flat: String = part.chars().filter(|c| !c.is_whitespace()).collect();
    for (file, ok, _) in WORKER_THREAD_NOT_WAITING {
        if *file == rel {
            flat = flat.replace(ok, "");
        }
    }
    let at = block.map(|b| format!(" impl {b}")).unwrap_or_default();
    waiting_lock_calls(&flat).into_iter().map(|l| format!("{rel}{at}: {l}")).collect()
}

/// 워커 디렉터리 밖이지만 워커·RT 스레드에서 도는 코드에도 기다리는 락이 없다(#151 리뷰 L-1).
/// `worker_dir_waits_for_no_lock`과 같은 문자열 검사. 지터 디렉터리는 새 파일이 생기면 목록에 넣어야 한다(파일 수 확인).
#[test]
fn worker_thread_code_outside_worker_dir_waits_for_no_lock() {
    let mut jitter = Vec::new();
    rs_files(&dsp_src_dir().join("jitter"), &mut jitter);
    let listed = WORKER_THREAD_CODE.iter().filter(|(f, _)| f.starts_with("crates/band-dsp/src/jitter/")).count();
    assert_eq!(jitter.len(), listed + 1, "band-dsp jitter/ 파일이 늘거나 줄었다(tests.rs 빼고 WORKER_THREAD_CODE에 맞출 것): {jitter:?}");
    let mut bad = Vec::new();
    for (rel, block) in WORKER_THREAD_CODE {
        let src = std::fs::read_to_string(src_file(rel)).unwrap();
        if !unit_tests_at_end(&src) {
            bad.push(format!("{rel}: 단위 테스트 모듈 뒤에 코드가 있다(검사가 보지 못한다)"));
        }
        bad.extend(worker_thread_lock_violations(rel, &src, *block));
    }
    assert!(bad.is_empty(), "워커·RT 스레드 코드에 기다리는 락 호출이 있다(원자값·try_lock으로 바꿀 것): {bad:?}");
}

/// 위 검사기의 음성 확인.
#[test]
fn worker_thread_scanner_catches_variants() {
    let rel = "engine/metronome/sched.rs";
    let sched = "impl MetronomeCtl { fn stats(&self) { let s = self.stats.lock(); } }\n\
                 impl MetronomeRt {\n fn refresh_plan(&self) { if let Some(p) = self.ctl.plan.try_lock() {} }\n \
                 fn publish(&mut self) { self.report.write(&x); }\n}\n";
    assert!(worker_thread_lock_violations(rel, sched, Some("MetronomeRt")).is_empty(), "MetronomeCtl의 lock은 보지 않는다");
    let bad = sched.replace("self.ctl.plan.try_lock()", "Some(self.ctl.plan.lock())");
    assert_eq!(worker_thread_lock_violations(rel, &bad, Some("MetronomeRt")), [format!("{rel} impl MetronomeRt: .lock(")]);
    let bad = sched.replace("self.report.write(&x)", "self.ctl.other.write()");
    assert_eq!(worker_thread_lock_violations(rel, &bad, Some("MetronomeRt")), [format!("{rel} impl MetronomeRt: .write(")], "허용은 그 호출 하나뿐");
    assert_eq!(worker_thread_lock_violations("other.rs", sched, Some("MetronomeRt")), ["other.rs impl MetronomeRt: .write("], "허용은 그 파일에서만");
    // 둘째 블록·트레이트 impl도 본다(#154 리뷰 L-1)
    let second = format!("{sched}impl MetronomeRt {{ fn peek_plan(&self) {{ self.ctl.plan.lock(); }} }}\n");
    assert_eq!(worker_thread_lock_violations(rel, &second, Some("MetronomeRt")), [format!("{rel} impl MetronomeRt: .lock(")]);
    let tr = format!("{sched}impl Drop for MetronomeRt {{ fn drop(&mut self) {{ self.ctl.plan.lock(); }} }}\n");
    assert_eq!(worker_thread_lock_violations(rel, &tr, Some("MetronomeRt")), [format!("{rel} impl MetronomeRt: .lock(")]);
    assert_eq!(worker_thread_lock_violations(rel, sched, Some("Gone")).len(), 1, "블록을 못 찾으면 실패");
    assert_eq!(worker_thread_lock_violations("c", "fn begin(&mut self) { let g = m.lock(); }", None), ["c: .lock("]);
    assert_eq!(impl_block("impl<T> A for B { } impl A { fn f() { {} } } x", "A").as_deref(), Some("{ fn f() { {} } }\n"));
    assert_eq!(impl_block("impl<T: X<u8>> Tr<T> for A<T> { a } impl AB { b } fn implx() {}", "A").as_deref(), Some("{ a }\n"));
}
