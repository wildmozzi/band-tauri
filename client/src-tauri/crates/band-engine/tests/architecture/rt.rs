//! RT 콜백 경로(`RT_CODE`): 할당·락·로그·panic·시스템콜·범위 인덱싱 금지와 그 검사기.

use super::locks::waiting_lock_calls;
use super::*;

/// RT 경로(오디오 콜백·WASAPI 이벤트 루프)에서 금지하는 것(CLAUDE.md "rt.rs와 cpal 콜백 경로: 할당·락·시스템콜·로그·panic
/// 금지"). 주석·문자열을 지우고 공백을 지운 함수 본문에서 찾는 문자열이다. **재발 방지용 문자열 검사**다 — 다른 파일·크레이트의
/// 함수 안(ringbuf `push_slice`, `AtomicF32` 등)은 보지 않는다. 범위·변수 인덱싱 panic은 `rt_index_sites`가 따로 본다(#309 M2). 런타임 무할당은 `tests/rt_alloc.rs`가 본다.
/// `Instant::now()`는 허용한다(Windows `QueryPerformanceCounter`, 사용자 모드 읽기 — 콜백 시간 계측 `rt_timing`).
pub(super) const RT_FORBIDDEN: &[(&str, &[&str])] = &[
    (
        "할당",
        &[
            "Vec::",
            "vec!",
            "Box::",
            "String::",
            "format!",
            ".to_string(",
            ".to_owned(",
            ".to_vec(",
            ".collect",
            ".into_boxed_slice(",
            "Arc::new",
            "Rc::new",
            ".clone(",
            ".push(",
            ".push_str(",
            ".insert(",
            ".extend(",
            ".reserve(",
            ".resize(",
            ".append(",
            ".join(",
            ".concat(",
            ".repeat(",
            ".entry(",
            "HashMap",
            "BTreeMap",
        ],
    ),
    ("락", &["Mutex", "RwLock", "Condvar", "OnceLock", ".get_or_init(", ".try_lock(", ".try_read(", ".try_write("]),
    // 채널: std `mpsc`·crossbeam의 송수신은 기다리거나(동기·유한 채널, recv) 할당한다(무한 채널 send). RT ↔ 다른 스레드는 SPSC 링만(#154 리뷰 M-3).
    ("채널", &["mpsc", "channel(", "channel::<", "crossbeam", ".send(", ".recv(", ".recv_timeout(", ".try_recv(", ".try_send("]),
    ("로그", &["log::", "println!", "eprintln!", "print!", "dbg!", "info!(", "warn!(", "error!(", "debug!(", "trace!("]),
    ("panic", &["panic!", ".unwrap()", ".expect(", "unreachable!", "todo!", "unimplemented!", "assert!", "assert_eq!", "assert_ne!"]),
    ("시스템콜", &["thread::", "sleep(", "std::fs", "File::", "SystemTime", "std::process", "std::env", "std::net", "std::io", "Command::"]),
];

/// RT 함수 본문에서 대문자로 시작하는 이름의 호출(`Xxx(`, `.Xxx(`, `Xxx::<T>(`) 중 허용하는 것 — 열거형·`Option`·`Result` 생성자.
const RT_CONSTRUCTOR_CALLS: &[&str] = &["Some", "Ok", "Err", "F32", "I32", "I16", "Ready", "DeviceLost", "Failed"];

/// WASAPI 이벤트 루프가 정당하게 부르는 Win32·COM 호출(대문자 이름): (이름, 허용 함수 — `None`이면 WASAPI 파일의 RT 함수 어디서나,
/// 근거). `engine/wasapi/` 밖에서는 하나도 허용하지 않는다(#154 리뷰 L-2). 여기 없는 대문자 호출(`Sleep`, `CreateEventW`,
/// `SetEvent`, `CoCreateInstance`, `GetService::<T>` …)은 실패한다(#152 리뷰 L3).
const WASAPI_LOOP_SYSCALLS: &[(&str, Option<&[&str]>, &str)] = &[
    ("WaitForMultipleObjects", Some(&["wait"]), "이벤트 대기 — 이벤트 구동 모드에서 루프의 박자(주기마다 커널 대기가 본질)"),
    ("GetNextPacketSize", Some(&["service_capture"]), "캡처 패킷 크기 — 캡처 버퍼 교환"),
    ("GetBuffer", Some(&["service_capture", "service_render", "prefill"]), "캡처·렌더 버퍼 받기 — WASAPI의 유일한 데이터 경로"),
    ("ReleaseBuffer", Some(&["service_capture", "service_render", "prefill"]), "캡처·렌더 버퍼 돌려주기 — 위와 짝"),
    ("GetCurrentPadding", Some(&["service_render", "check"]), "공유 모드 빈 칸 계산(렌더), 이벤트가 멈췄을 때 장치 무효화 확인(`check`)"),
    ("Stop", Some(&["restart"]), "일시 오류가 RESTART_AFTER번 이어졌을 때의 복구(`DirStream::restart`: Stop → Reset → prefill → Start). 실패 경로에서만"),
    ("Reset", Some(&["restart"]), "위 복구"),
    ("Start", Some(&["restart"]), "위 복구"),
];

/// 금지 문자열에 걸리지만 정당한 RT 호출: (파일, 함수, 공백을 지운 꼴, 근거). 그 함수 본문에서만 지운다(#154 리뷰 L-4).
const RT_ALLOWED_CALLS: &[(&str, &str, &str, &str)] = &[(
    "engine/wasapi/stream.rs",
    "drive_loop",
    "io.wait(WAIT_TIMEOUT_MS)",
    "LoopIo::wait — 락이 아니라 WaitForMultipleObjects 이벤트 대기(WASAPI_LOOP_SYSCALLS)",
)];

/// RT 본문에서 허용하는 인덱싱(#309 M2): (파일, 함수, 인덱싱 꼴(공백을 지운 `기준[안]`), 근거 — 왜 범위를 벗어날 수 없는지).
/// 여기 없는 범위 인덱싱(`x[a..b]`)·변수 인덱싱(`x[i]`)은 실패한다(릴리스는 `panic = "abort"`라 콜백 panic은 합주 중 앱 종료).
/// 고칠 수 있으면 `get`/`get_mut`/`let-else`로 바꾸고, 계산상 범위 안이 분명한 곳만 근거와 함께 여기 둔다.
/// 그 함수 본문에 그 꼴이 없어지면 실패한다(면제를 뺄 것).
const RT_ALLOWED_INDEX: &[(&str, &str, &str, &str)] = &[];

/// RT 본문(연속 공백을 한 칸으로 줄인 꼴)에서 panic할 수 있는 인덱싱 자리(#309 M2): 범위 인덱싱(`[..]`를 품은 `x[..]`)과 리터럴이 아닌 원소 인덱싱(`x[i]`).
/// 리터럴 원소 인덱싱(`x[0]`)은 보지 않는다 — RT 코드는 고정 길이 배열(`as_chunks::<2>`의 `[f32; 2]`, `[T; N]` 필드)에 쓰고 그때 범위는
/// 컴파일러가 본다(`unconditional_panic`). 슬라이스에 리터럴 인덱스를 쓰는 곳은 이 검사가 놓치므로 `get`으로 쓴다.
/// 타입(`&mut [f32]`, `[f32; 2]`, `&'a [f32]`)·배열 식(`= [0.0; 2]`, `in [a, b]`)·속성(`#[..]`)·매크로(`m![..]`)는 앞 글자(공백 한 칸을
/// 건너뛴 뒤 식별자·`)`·`]`가 아님)나 앞 키워드로 거른다. `x [i]`처럼 `[` 앞에 공백이 있어도 잡는다(#311 리뷰 L2).
/// 돌려주는 꼴은 공백을 지운 `기준[안]`이다(`self.scratch[..n]`).
fn rt_index_sites(body: &str) -> Vec<String> {
    let b = body.as_bytes();
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let mut out = Vec::new();
    for k in 1..b.len() {
        if b[k] != b'[' {
            continue;
        }
        // `x [i]`(앞에 공백)도 본다(#311 리뷰 L2). 본문은 연속 공백을 한 칸으로 줄인 꼴이라 많아야 한 칸이다.
        let e = if b[k - 1] == b' ' { k - 1 } else { k };
        let Some(&p) = e.checked_sub(1).and_then(|i| b.get(i)) else {
            continue;
        };
        if !(ident(p) || p == b')' || p == b']') {
            continue;
        }
        let mut s = e;
        while s > 0 && (ident(b[s - 1]) || b[s - 1] == b'.') {
            s -= 1;
        }
        let base = &body[s..e];
        // 키워드 뒤의 타입·배열 식·패턴(`&mut [f32]`, `in [a, b]`, `for [T]`, `else [..]`)과 수명 뒤 타입(`&'a [f32]`)은 인덱싱이 아니다.
        const NOT_INDEX: &[&str] =
            &["mut", "const", "let", "in", "return", "break", "dyn", "for", "if", "while", "match", "else", "unsafe", "move", "impl", "where", "as", "static", "ref"];
        if NOT_INDEX.contains(&base) || (s > 0 && b[s - 1] == b'\'') {
            continue;
        }
        let mut depth = 0i32;
        let Some(close) = (k..b.len()).find(|&j| {
            match b[j] {
                b'[' => depth += 1,
                b']' => depth -= 1,
                _ => {}
            }
            depth == 0
        }) else {
            continue;
        };
        let inner = &body[k + 1..close];
        if !inner.is_empty() && inner.bytes().all(|c| c.is_ascii_digit()) {
            continue;
        }
        out.push(squeeze(&format!("{base}[{inner}]"), false));
    }
    out
}

enum RtPick {
    /// 파일의 모든 함수(새 함수는 기본 RT). 목록은 제어 평면에서 도는 함수(근거는 `RT_CODE` 주석).
    AllExcept(&'static [&'static str]),
    /// 이 함수들만(같은 이름이 여럿이면 모두). 못 찾으면 실패. 목록 밖 함수를 RT 본문이 부르면 실패(`rt_uncovered_callees`).
    Only(&'static [&'static str]),
}

/// (파일, 고르는 방식, RT 콜백을 인자로 받는 호출 — 그 호출의 인자(클로저)도 RT 본문으로 본다).
const RT_CODE: &[(&str, RtPick, &[&str])] = &[
    ("engine/rt.rs", RtPick::AllExcept(&["measure_path", "input_ring", "output_path", "new", "attach_measure", "attach_click", "attach_record", "attach_backing"]), &[]),
    // 음원 링의 콜백 쪽 끝(P2-38): `BackingRt::render`(본문 `render_at`과 그 단계 함수 — #309 M3)만 RT다. `backing_ring`(할당·미리 들이기)과 `BackingProd`는 엔진 시작·`band-backing` 스레드.
    ("engine/backing/rt.rs", RtPick::Only(&["render", "render_at", "join_frame", "play_join", "fade_old_epoch", "play_epoch", "next_block", "count_underrun", "underrun", "ramp_down", "ramp_up"]), &[]),
    // 파형 합성(`click_wave`·`wood_wave`·`rim_wave`·`sound_waves`, P2-31)은 `ClickRt::new`(엔진 시작, RT 밖)에서만 부른다.
    ("engine/metronome/click.rs", RtPick::AllExcept(&["click_wave", "wood_wave", "rim_wave", "sound_waves", "new", "default"]), &[]),
    // 이벤트 루프(`run_loop` → `drive_loop` → `WasapiIo::{wait, service, check, restart}` → `service_*` → `feed_input`·`fill_output`)와
    // `open_engine_streams`가 `run_loop`에 넘기는 `on_capture`·`on_render` 클로저(#154 리뷰 M-1). 새 함수는 기본 RT(#154 리뷰 M-2).
    // 제외 — 루프 밖(오디오 스레드의 열기·종료 또는 다른 스레드): `open`·`open_exclusive`·`open_shared3`(장치 열기·초기화),
    // `start`(첫 시작), `period_ms`·`stream_latency_ms`(열린 뒤 정보), `open_engine_streams`(스레드 준비·종료 로그 — 클로저는 따로 본다),
    // `watch_default`(기본 장치 감시 스레드), `drop`(`DirStream`·`WasapiGuard` 정리).
    (
        "engine/wasapi/stream.rs",
        RtPick::AllExcept(&["open", "open_exclusive", "open_shared3", "start", "period_ms", "stream_latency_ms", "open_engine_streams", "watch_default", "drop"]),
        &["run_loop"],
    ),
    // 포맷 협상(열기)이 대부분이라 RT 함수만 고른다: 24비트 변환과 루프의 `on_error`가 부르는 `classify`(#154 리뷰 M-2).
    ("engine/wasapi/format.rs", RtPick::Only(&["i24_to_f32", "f32_to_i24", "classify"]), &[]),
    // 녹음 탭의 RT 끝점(`rt.rs`가 `rec.poll()`·`rec.active()` → `RecordRt::{wants_mix, begin, source, finish}`을 부른다). 나머지(`RecordPortCtl`의
    // `attach`·`reclaim`, 링 할당 `alloc_rings`)는 제어 평면·쓰기 스레드다(#162 리뷰 L-1 후속에서 찾음; `InFlight`는 #309 L6에서 `writer.rs`로 옮김).
    ("engine/record/rt_ring.rs", RtPick::Only(&["poll", "active", "wants_mix", "begin", "source", "finish"]), &[]),
    // `band-dsp`에서 RT 본문(위 파일들)이 부르는 함수(#161 리뷰 L-2, ⑩-3). 경로가 `crates/`로 시작하면 워크스페이스 루트 기준이다.
    // 출력 콜백의 소프트 클립(`rt.rs` `OutputRt::process`), 레벨·게인 원자값(`rt.rs`·`click.rs`), 콜백 실행시간 기록
    // (`counters.rt_timing.record_{in,out}` → `nanos`·`histo::bucket_of`). 같은 파일의 나머지(믹스 합산·RMS 등)는 워커·제어 평면 쪽이다 —
    // 워커 경로의 할당은 하네스(`tests/sim`)의 계수 단언과 `rt_alloc`이 동적으로 본다. RT에서 새 `band_dsp` 함수를 부르면 여기에 넣는다 — 안 넣으면 `rt_external_items`(경로로 쓰는 RT_CODE 밖 함수)나 `rt_uncovered_callees`(이 파일들의 목록 밖 함수)가 실패한다(#162 리뷰 L-1).
    ("crates/band-dsp/src/mixer.rs", RtPick::Only(&["soft_clip"]), &[]),
    ("crates/band-dsp/src/stats.rs", RtPick::Only(&["load", "store", "add", "note_dropped", "counting"]), &[]),
    ("crates/band-dsp/src/rt_timing.rs", RtPick::Only(&["record_out", "record_in", "nanos"]), &[]),
    ("crates/band-dsp/src/histo.rs", RtPick::Only(&["bucket_of"]), &[]),
];

/// `RT_CODE`의 파일 경로 → 실제 경로: `crates/`로 시작하면 워크스페이스 루트 기준(`band-dsp`), 아니면 이 크레이트의 `src` 기준.
fn rt_code_path(rel: &str) -> PathBuf {
    if rel.starts_with("crates/") {
        ws_dir().join(rel)
    } else {
        src_dir().join(rel)
    }
}

/// RT로 보지 않는 함수와 이름만 같은 호출: (파일, 함수, 공백을 지운 호출 꼴, 근거). 그 함수 본문에서만 그 꼴을 지우고
/// `rt_uncovered_callees`가 본다(#162 리뷰 L-2 — 이름 단위 면제 `new`·`default`·`drop`·`take`를 호출 단위로 좁힘). 그래서
/// 다른 함수나 다른 수신자의 같은 이름(`counters.rt_timing.take(…)` — `band-dsp` `RtTiming::take`, 진단 스레드 전용)은 실패한다.
/// 꼴이 그 함수 본문에 없으면 실패한다(낡은 면제를 남기지 않게).
const RT_SAME_NAME_CALLS: &[(&str, &str, &str, &str)] = &[
    ("engine/wasapi/stream.rs", "drive_loop", ".enumerate().take(", "`Iterator::take`(방향 수만큼) — `RtTiming::take`가 아님"),
    ("engine/wasapi/stream.rs", "drive_loop", "FailState::default(", "이 파일의 `#[derive(Default, Clone, Copy)]` 두 필드 구조체 — 할당 없음"),
    ("engine/wasapi/stream.rs", "run_loop", "HANDLE::default(", "windows `HANDLE`(null 핸들 값) — 할당·시스템콜 없음"),
    ("engine/record/rt_ring.rs", "poll", "self.active.take(", "`Option<RecordRt>::take`(필드 `active`) — `RtTiming::take`가 아님"),
];

/// RT_CODE 파일이 경로(`use`·본문 경로)로 쓰는 RT_CODE 밖의 타입(같은 크레이트·`band-dsp`, #162 리뷰 L-1): (파일, 타입, 수신자, 근거).
/// 그 타입의 메서드(고유·트레이트 impl)는 RT로 보지 않는다 — RT 본문이 부르면 실패한다. 수신자가 `None`이면 메서드 이름으로
/// 보고(`rt_uncovered_callees`), `Some(필드)`면 이름이 원자값 등과 겹쳐 `.필드.메서드(`·`타입::메서드(` 꼴로만 본다.
/// 여기 없는 타입을 RT_CODE 파일이 새로 쓰면 실패한다. 상수(정의 파일의 `const`·`static`, #166 리뷰 L-2)와 열거형 변형은 데이터라 보지 않는다. 함수는 목록 없이
/// 이름으로 본다(`band_dsp::config::frame_code_from_samples(…)`를 RT 본문이 부르면 실패).
const RT_EXTERNAL_TYPES: &[(&str, &str, Option<&[&str]>, &str)] = &[
    ("crates/band-dsp/src/config.rs", "EngineConfig", None, "`stream.rs` 장치 열기(`open_engine_streams`)의 인자. RT 본문은 메서드를 부르지 않는다"),
    ("crates/band-dsp/src/prio_slot.rs", "ThreadPriority", None, "`open_engine_streams` 열기 실패 경로가 `Unmanaged` 변형을 적는다(RT 밖)"),
    (
        "crates/band-dsp/src/prio_slot.rs",
        "PrioSlot",
        Some(&["audio_thread"]),
        "`AudioCounters::audio_thread` 필드 타입. 적는 곳은 오디오 스레드의 열기 경로, 읽는 곳은 진단 — RT 본문은 부르지 않는다",
    ),
    ("engine/device/types.rs", "BackendKind", None, "`format.rs`의 포맷 협상(열기) 결과 표시"),
    ("engine/device/types.rs", "StreamInfo", None, "`open_engine_streams`가 열린 스트림 정보를 돌려준다(RT 밖)"),
    ("engine/wasapi/enumerate.rs", "ComGuard", None, "오디오 스레드 COM 초기화 가드(`open_engine_streams`·`watch_default`) — 루프 밖"),
];

/// 공백을 지운 본문에서 이름 앞에 붙을 수 있는 키워드(`rt_uncovered_callees`의 경계).
const RT_KEYWORDS: &[&str] = &["match", "return", "if", "while", "in", "else", "mut", "move", "unsafe", "let", "for"];

/// 대문자로 시작하는 이름의 호출(공백을 지운 본문): `Xxx(`, `.Xxx(`, turbofish `Xxx::<T>(`(#154 리뷰 M-3).
fn capitalized_calls(flat: &str) -> BTreeSet<String> {
    let b = flat.as_bytes();
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let mut out = BTreeSet::new();
    for (k, _) in flat.match_indices('(') {
        let mut end = k;
        if end > 0 && b[end - 1] == b'>' {
            // `::<…>(` — 짝이 맞는 `<`까지 되돌아가 그 앞 `::` 앞의 이름
            let mut depth = 0;
            let Some(lt) = (0..end).rev().find(|&j| {
                match b[j] {
                    b'>' => depth += 1,
                    b'<' => depth -= 1,
                    _ => {}
                }
                depth == 0
            }) else {
                continue;
            };
            if lt < 2 || &b[lt - 2..lt] != b"::" {
                continue;
            }
            end = lt - 2;
        }
        if let Some(s) = (0..end).rev().take_while(|&j| ident(b[j])).last() {
            if b[s].is_ascii_uppercase() {
                out.insert(flat[s..end].to_string());
            }
        }
    }
    out
}

/// `callee(…)` 호출의 인자(괄호 안, 정의 `fn callee(`는 뺀다). 주석·문자열을 지운 코드.
fn call_args(code: &str, callee: &str) -> Vec<String> {
    let b = code.as_bytes();
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let pat = format!("{callee}(");
    let mut out = Vec::new();
    for (at, _) in code.match_indices(&pat) {
        if (at > 0 && ident(b[at - 1])) || code[..at].trim_end().ends_with("fn") {
            continue;
        }
        let open = at + callee.len();
        let mut depth = 0;
        for (k, c) in code[open..].char_indices() {
            match c {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        out.push(code[open + 1..open + k].to_string());
                        break;
                    }
                }
                _ => {}
            }
        }
    }
    out
}

/// 파일에서 RT로 보는 본문들(이름, 연속 공백을 한 칸으로 줄인 본문 — 금지 문자열 검사는 [`rt_body_violations`]가 공백을 지우고 본다)과, RT로 보지 않는 함수 이름들. 함수를 못 찾으면 `bad`에 적는다.
fn rt_bodies(rel: &str, src: &str, pick: &RtPick, callbacks: &[&str], bad: &mut Vec<String>) -> (Vec<(String, String)>, BTreeSet<String>) {
    let code = strip(without_unit_tests(src));
    let bodies = fn_bodies_ws(&code, true);
    let is_rt = |n: &str| match pick {
        RtPick::AllExcept(skip) => !skip.contains(&n),
        RtPick::Only(names) => names.contains(&n),
    };
    if let RtPick::Only(names) = pick {
        for n in *names {
            if !bodies.iter().any(|(b, _)| b == n) {
                bad.push(format!("{rel}: {n} 함수를 못 찾음(이름이 바뀌었으면 RT_CODE를 고칠 것)"));
            }
        }
    }
    let others: BTreeSet<String> = bodies.iter().filter(|(n, _)| !is_rt(n)).map(|(n, _)| n.clone()).collect();
    let mut chosen: Vec<(String, String)> = bodies.into_iter().filter(|(n, _)| is_rt(n)).collect();
    for cb in callbacks {
        let args = call_args(&code, cb);
        if args.is_empty() {
            bad.push(format!("{rel}: {cb}(…) 호출을 못 찾음(콜백을 넘기는 자리가 바뀌었으면 RT_CODE를 고칠 것)"));
        }
        for a in args {
            chosen.push((format!("{cb} 인자(콜백)"), squeeze(&a, true)));
        }
    }
    (chosen, others)
}

fn rt_body_violations(rel: &str, name: &str, spaced: &str) -> Vec<String> {
    let mut body = squeeze(spaced, false);
    for (file, f, ok, _) in RT_ALLOWED_CALLS {
        if *file == rel && *f == name {
            body = body.replace(ok, "");
        }
    }
    let mut bad = Vec::new();
    for (kind, pats) in RT_FORBIDDEN {
        for p in *pats {
            if body.contains(p) {
                bad.push(format!("{rel} {name}: {kind} {p}"));
            }
        }
    }
    for l in waiting_lock_calls(&body) {
        bad.push(format!("{rel} {name}: 락 {l}"));
    }
    for site in rt_index_sites(spaced) {
        if !RT_ALLOWED_INDEX.iter().any(|(f, n, form, _)| *f == rel && *n == name && *form == site) {
            bad.push(format!("{rel} {name}: panic 인덱싱 {site}"));
        }
    }
    let wasapi = rel.starts_with("engine/wasapi/");
    for c in capitalized_calls(&body) {
        let sys = WASAPI_LOOP_SYSCALLS.iter().any(|(s, fns, _)| *s == c && wasapi && fns.is_none_or(|f| f.contains(&name)));
        if !RT_CONSTRUCTOR_CALLS.contains(&c.as_str()) && !sys {
            bad.push(format!("{rel} {name}: 허용 목록 밖 호출 {c}("));
        }
    }
    bad
}

fn rt_violations(rel: &str, src: &str, pick: &RtPick) -> Vec<String> {
    let mut bad = Vec::new();
    let (chosen, _) = rt_bodies(rel, src, pick, &[], &mut bad);
    for (name, body) in &chosen {
        bad.extend(rt_body_violations(rel, name, body));
    }
    bad
}

/// RT 본문이 RT로 보지 않는 함수(제외·목록 밖)를 부르는지: `이름(` 앞이 `.`·`::`·식별자 아닌 문자. 이름이 같은 다른 타입의
/// 메서드도 걸릴 수 있어 보수적이다(#154 리뷰 M-2 — 목록이 닫혀 있어도 루프가 부르는 새 함수를 놓치지 않게).
/// 이름만 같은 호출(`RT_SAME_NAME_CALLS`의 그 파일·함수 꼴)은 지우고 본다(#162 리뷰 L-2).
fn rt_uncovered_callees(rt: &[(String, String, String)], others: &[(String, BTreeSet<String>)]) -> Vec<String> {
    let mut bad = Vec::new();
    for (rel, name, body) in rt {
        let mut body = body.clone();
        for (file, f, form, _) in RT_SAME_NAME_CALLS {
            if file == rel && f == name {
                body = remove_bounded(&body, form);
            }
        }
        let body = &body;
        for (orel, names) in others {
            for n in names {
                let b = body.as_bytes();
                let pat = format!("{n}(");
                // 공백을 지운 본문이라 `match classify(`가 `matchclassify(`가 된다 — 앞이 키워드면 경계로 본다.
                let called = body.match_indices(&pat).any(|(at, _)| {
                    at == 0 || !(b[at - 1].is_ascii_alphanumeric() || b[at - 1] == b'_') || RT_KEYWORDS.iter().any(|k| body[..at].ends_with(k))
                });
                if called && !body.contains(&format!("fn{n}(")) {
                    bad.push(format!("{rel} {name}: RT로 보지 않는 {orel}의 {n}( 를 부른다(RT_CODE 목록에 넣거나 제외 근거를 다시 볼 것)"));
                }
            }
        }
    }
    bad
}

/// `form`을 지운다. 단 `form`이 식별자 문자로 시작하면 앞 글자가 식별자 문자가 아닌 자리만(#166 리뷰 L-4 —
/// `FailState::default(` 면제가 `MyFailState::default(`의 뒷부분을 지우지 않게).
fn remove_bounded(body: &str, form: &str) -> String {
    let ident = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let check = form.as_bytes().first().is_some_and(|&c| ident(c));
    let b = body.as_bytes();
    let mut out = String::with_capacity(body.len());
    let mut last = 0;
    for (at, _) in body.match_indices(form) {
        if at < last || (check && at > 0 && ident(b[at - 1])) {
            continue;
        }
        out.push_str(&body[last..at]);
        last = at + form.len();
    }
    out.push_str(&body[last..]);
    out
}

/// 상수 이름 꼴(대문자·숫자·`_`만, 첫 글자 대문자).
fn is_const_name(s: &str) -> bool {
    s.starts_with(|c: char| c.is_ascii_uppercase()) && s.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
}

/// 정의 파일(주석·문자열을 지운 코드)에 `const 이름:`·`static 이름:`이 있는 상수 — 데이터라 RT 호출 검사에서 보지 않는다.
/// 이름 꼴만으로 고르면 대문자 약어 타입(`PCM`)이 빠져나간다(#166 리뷰 L-2).
fn is_defined_const(item: &str, def_code: &str) -> bool {
    let one = def_code.split_whitespace().collect::<Vec<_>>().join(" ").replace(" :", ":");
    is_const_name(item) && ["const", "static", "static mut"].iter().any(|k| find_word(&one, &format!("{k} {item}:")).is_some())
}

/// `use` 문의 항목: (경로, 이 파일에서 부르는 이름 — `as` 별칭이면 별칭, 아니면 마지막 마디). `use m::{self, x}`의 `self`는
/// 모듈 `m`으로 본다. `as _`는 이름이 없다(빈 문자열).
fn use_items(code: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut base = 0;
    while let Some(i) = find_word(&code[base..], "use ") {
        let at = base + i;
        let after = &code[at + 4..];
        let end = after.find(';').unwrap_or(after.len());
        let mut v = Vec::new();
        // `expand_use`는 ` as ` 뒤를 버린다 — 별칭을 마디로 바꿔 넘긴 뒤 다시 가른다(#166 리뷰 L-1)
        expand_use(&after[..end].replace(" as ", "::__as__::"), "", &mut v);
        for p in v {
            let (path, alias) = match p.split_once("::__as__::") {
                Some((a, b)) => (a.to_string(), Some(b.trim().to_string())),
                None => (p, None),
            };
            let path = path.strip_suffix("::self").map(str::to_string).unwrap_or(path);
            let local = alias.unwrap_or_else(|| path.rsplit("::").next().unwrap_or("").to_string());
            out.push((path, if local == "_" { String::new() } else { local }));
        }
        base = at + 4 + end;
    }
    out
}

/// RT 본문이 함수를 값으로 넘기는지(`and_then(f)`, `map(m::f)`, `g(a, f)`): 이름 앞이 `(`·`,`·`::`이고 뒤가 `)`·`,`(#166 리뷰 L-1).
/// RT_CODE 밖 함수 이름에만 쓴다(지역 변수 이름과 겹치는 대상 파일 함수 이름에는 쓰지 않는다).
fn rt_fn_values(rt: &[(String, String, String)], fns: &[(String, BTreeSet<String>)]) -> Vec<String> {
    let mut bad = Vec::new();
    for (rel, name, body) in rt {
        for (orel, names) in fns {
            for n in names {
                let hit = body.match_indices(n.as_str()).any(|(at, _)| {
                    let (pre, post) = (&body[..at], &body[at + n.len()..]);
                    (pre.ends_with('(') || pre.ends_with(',') || pre.ends_with("::")) && (post.starts_with(')') || post.starts_with(','))
                });
                if hit {
                    bad.push(format!("{rel} {name}: RT로 보지 않는 {orel}의 {n} 를 값으로 넘긴다"));
                }
            }
        }
    }
    bad
}

/// RT_CODE 밖 항목의 RT 검사 재료(#162 리뷰 L-1). `files`: (RT_CODE 파일, 원문), `defs`: 모듈 경로 → 그 모듈 파일(`rel_of` 꼴),
/// `type_src`: 정의 파일 → 원문(없으면 디스크에서 읽는다). RT_CODE 파일이 경로(`use`·본문 — `crate::`·`super::`·`band_dsp::`)로 쓰는 항목을
/// 그 정의 파일로 해석해, 정의 파일이 RT_CODE 밖이면
/// - 함수(소문자 이름)는 "RT로 보지 않는 이름"이 된다(`band_dsp::config::frame_code_from_samples`),
/// - 타입은 `RT_EXTERNAL_TYPES`에 있어야 하고 그 메서드도 RT로 보지 않는다(수신자 `None`이면 이름, `Some`이면 `.필드.메서드(`·`타입::메서드(` 꼴),
/// - 상수·열거형 변형은 넘긴다.
///
/// 돌려주는 것: (RT로 보지 않는 이름들 — `rt_uncovered_callees`의 `others` 꼴, 수신자 꼴들 — (설명, 공백 없는 꼴), 위반).
#[allow(clippy::type_complexity)]
fn rt_external_items(
    files: &[(String, String)],
    defs: &BTreeMap<Vec<String>, String>,
    type_src: &BTreeMap<String, String>,
) -> (Vec<(String, BTreeSet<String>)>, Vec<(String, BTreeSet<String>)>, Vec<(String, String)>, Vec<String>) {
    let listed: BTreeSet<&str> = RT_CODE.iter().map(|(r, _, _)| *r).collect();
    let (mut fns, mut bad) = (BTreeMap::<String, BTreeSet<String>>::new(), Vec::new());
    let mut used = BTreeSet::new();
    let mut def_code: BTreeMap<String, String> = BTreeMap::new();
    for (rel, src) in files {
        let code = strip(without_unit_tests(src));
        let children = declared_children(&code);
        let module = module_of_file(&rt_code_path(rel));
        // (절대 경로, 이 파일에서 부르는 다른 이름 — `use … as 별칭`)
        let mut refs: Vec<(Vec<String>, Option<String>)> = Vec::new();
        refs.extend(raw_paths(&code, &children).into_iter().filter_map(|(_, p)| resolve(&p, &module, &children)).map(|a| (a, None)));
        let b = code.as_bytes();
        for (path, local) in use_items(&code) {
            let Some(abs) = resolve(&path, &module, &children) else { continue };
            if !defs.contains_key(&abs) {
                refs.push((abs, Some(local)));
                continue;
            }
            // 모듈을 가져와 `모듈::함수(…)`로 부르는 꼴(#166 리뷰 M-1): 본문의 `별칭::…` 경로를 그 모듈 기준으로 푼다
            if local.is_empty() {
                continue;
            }
            let pat = format!("{local}::");
            for (at, _) in code.match_indices(&pat) {
                if at > 0 && (b[at - 1].is_ascii_alphanumeric() || b[at - 1] == b'_' || b[at - 1] == b':') {
                    continue;
                }
                let rest: String = code[at + pat.len()..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == ':').collect();
                let mut a = abs.clone();
                a.extend(rest.split("::").filter(|s| !s.is_empty()).map(str::to_string));
                refs.push((a, None));
            }
        }
        for (abs, alias) in refs {
            if defs.contains_key(&abs) {
                continue; // 모듈 자체(`use band_dsp::config;`) — 위에서 그 모듈 경로로 풀었다
            }
            let Some(k) = (1..abs.len()).rev().find(|&k| defs.contains_key(&abs[..k])) else { continue };
            let def = &defs[&abs[..k]];
            let item = abs[k].as_str();
            if listed.contains(def.as_str()) {
                continue;
            }
            let dc = def_code.entry(def.clone()).or_insert_with(|| {
                strip(without_unit_tests(&type_src.get(def).cloned().unwrap_or_else(|| std::fs::read_to_string(rt_code_path(def)).unwrap_or_default())))
            });
            if is_defined_const(item, dc) {
                continue;
            }
            if item.starts_with(|c: char| c.is_ascii_lowercase() || c == '_') {
                let e = fns.entry(def.clone()).or_default();
                e.insert(item.to_string());
                e.extend(alias.filter(|a| !a.is_empty()));
            } else if RT_EXTERNAL_TYPES.iter().any(|(f, t, _, _)| f == def && *t == item) {
                used.insert((def.clone(), item.to_string()));
            } else {
                bad.push(format!("{rel}: RT_CODE 밖 {def}의 타입 {item}을 쓴다(RT_EXTERNAL_TYPES에 근거와 함께 넣을 것)"));
            }
        }
    }
    let fns: Vec<(String, BTreeSet<String>)> = fns.into_iter().collect();
    let mut others = fns.clone();
    let mut forms = Vec::new();
    for (f, ty, receivers, _) in RT_EXTERNAL_TYPES {
        if !used.contains(&(f.to_string(), ty.to_string())) {
            bad.push(format!("RT_EXTERNAL_TYPES의 {f} {ty}를 RT_CODE 파일이 쓰지 않는다(목록에서 뺄 것)"));
        }
        let code = strip(without_unit_tests(type_src.get(*f).map_or("", String::as_str)));
        let methods: BTreeSet<String> = impl_block(&code, ty).map(|b| fn_bodies(&b).into_iter().map(|(n, _)| n).collect()).unwrap_or_default();
        match receivers {
            None => others.push((format!("{f} {ty}"), methods)),
            Some(fields) => {
                for m in &methods {
                    forms.push((format!("{f} {ty}::{m}"), format!("{ty}::{m}(")));
                    forms.extend(fields.iter().map(|fld| (format!("{f} {ty}::{m}"), format!(".{fld}.{m}("))));
                }
            }
        }
    }
    bad.sort();
    bad.dedup();
    (others, fns, forms, bad)
}

/// RT 경로 정적 검사: `rt.rs`, 출력 콜백의 클릭(`metronome/click.rs`), 녹음 탭 끝점(`record/rt_ring.rs`), RT가 부르는 `band-dsp` 함수(⑩-3),
/// 자체 WASAPI 이벤트 루프(`wasapi/stream.rs` — 루프 함수와 `run_loop`에 넘기는 콜백 클로저 — 와 `format.rs`의 변환·`classify`)에
/// 할당·락·채널·로그·panic·시스템콜 문자열이 없다. WASAPI 루프의 Win32·COM 호출은 `WASAPI_LOOP_SYSCALLS`의 (이름, 함수)만
/// (#152 리뷰 L3, #154 리뷰). RT 본문이 RT로 보지 않는 함수 — 대상 파일의 제외·목록 밖 함수, 대상 파일이 경로로 쓰는 RT_CODE 밖
/// 함수와 타입 메서드(같은 크레이트·`band-dsp`, #162 리뷰 L-1) — 를 부르면 실패한다.
#[test]
fn rt_paths_have_no_alloc_lock_log_panic_syscall() {
    let mut bad = Vec::new();
    let (mut rt, mut others, mut files) = (Vec::new(), Vec::new(), Vec::new());
    let mut index_seen: BTreeSet<(String, String, String)> = BTreeSet::new();
    for (rel, pick, callbacks) in RT_CODE {
        let src = std::fs::read_to_string(rt_code_path(rel)).unwrap();
        if !unit_tests_at_end(&src) {
            bad.push(format!("{rel}: 단위 테스트 모듈 뒤에 코드가 있다(검사가 보지 못한다)"));
        }
        let (chosen, other) = rt_bodies(rel, &src, pick, callbacks, &mut bad);
        for (name, body) in chosen {
            bad.extend(rt_body_violations(rel, &name, &body));
            for site in rt_index_sites(&body) {
                index_seen.insert((rel.to_string(), name.clone(), site));
            }
            rt.push((rel.to_string(), name, squeeze(&body, false)));
        }
        others.push((rel.to_string(), other));
        files.push((rel.to_string(), src));
    }
    // RT_CODE 밖 항목(#162 리뷰 L-1)
    let defs: BTreeMap<Vec<String>, String> = source_files().into_iter().map(|(f, m)| (m, rel_of(&f))).collect();
    let type_src: BTreeMap<String, String> =
        RT_EXTERNAL_TYPES.iter().map(|(f, ..)| (f.to_string(), std::fs::read_to_string(rt_code_path(f)).unwrap_or_default())).collect();
    let (ext, ext_fns, forms, ext_bad) = rt_external_items(&files, &defs, &type_src);
    bad.extend(ext_bad);
    others.extend(ext);
    bad.extend(rt_fn_values(&rt, &ext_fns));
    for (rel, name, body) in &rt {
        for (what, form) in &forms {
            if body.contains(form.as_str()) {
                bad.push(format!("{rel} {name}: RT로 보지 않는 {what}를 부른다({form})"));
            }
        }
    }
    // 인덱싱 면제도 그 함수 본문에 그 꼴이 있을 때만(#309 M2)
    for (file, f, form, _) in RT_ALLOWED_INDEX {
        if !index_seen.contains(&(file.to_string(), f.to_string(), form.to_string())) {
            bad.push(format!("RT_ALLOWED_INDEX: {file} {f}에 {form} 가 없다(면제를 뺄 것)"));
        }
    }
    // 이름만 같은 호출 면제는 그 함수 본문에 그 꼴이 있을 때만(#162 리뷰 L-2)
    for (file, f, form, _) in RT_SAME_NAME_CALLS {
        if !rt.iter().any(|(r, n, b)| r == file && n == f && b.contains(form)) {
            bad.push(format!("RT_SAME_NAME_CALLS: {file} {f}에 {form} 가 없다(면제를 뺄 것)"));
        }
    }
    bad.extend(rt_uncovered_callees(&rt, &others));
    assert!(bad.is_empty(), "RT 경로에 금지 호출이 있다(CLAUDE.md: 할당·락·시스템콜·로그·panic 금지): {bad:?}");
}

/// 인덱싱 검사(#309 M2)의 음성·양성 확인.
#[test]
fn rt_index_scanner_catches_slicing() {
    let sites = |b: &str| rt_index_sites(b);
    assert_eq!(sites("{ let d = &mut out[pos * 2..(pos + want) * 2]; }"), ["out[pos*2..(pos+want)*2]"]);
    assert_eq!(sites("{ p.push_slice(&self.scratch[..n]); let x = self.fresh[idx]; }"), ["self.scratch[..n]", "self.fresh[idx]"]);
    assert_eq!(sites("{ f()[..2]; v[i][j]; }"), ["[..2]", "v[i]", "[j]"]);
    // 공백을 둔 인덱싱(#311 리뷰 L2)
    assert_eq!(sites("{ let a = x [i]; let d = &mut out [a..b]; g() [..n]; }"), ["x[i]", "out[a..b]", "[..n]"]);
    assert!(sites("{ let r: &'a [f32] = s; for x in [p, q] {} if c { [1, 2] } else { [3, 4] }; impl T for [u8] {} let [m, n] = w; }").is_empty());
    // 거르는 것: 리터럴 원소, 타입, 배열 식, 속성·매크로, `in [..]`
    assert!(sites("{ x[0] = 1.0; let a: &mut [f32] = b; let z = [0.0f32; 2]; #[allow(x)] let v = vec![1]; for s in [a, b] {} matches!(q, [1, 2]); }").is_empty());
    let all = RtPick::AllExcept(&[]);
    assert_eq!(rt_violations("r", "fn process(&mut self) { let d = &mut out[a..b]; }", &all), ["r process: panic 인덱싱 out[a..b]"]);
}

/// 위 검사기의 음성 확인.
#[test]
fn rt_scanner_catches_variants() {
    let all = RtPick::AllExcept(&["new"]);
    let hit = |body: &str| rt_violations("r", &format!("fn new() {{ let v = Vec::new(); }}\nfn process(&mut self) {{ {body} }}"), &all);
    assert!(hit("let x = self.a.load(Ordering::Relaxed); let t0 = Instant::now(); if let Some(v) = o { Ok(()) } else { Err(e) }").is_empty());
    assert_eq!(hit("let v: Vec<f32> = Vec :: with_capacity(4);"), ["r process: 할당 Vec::"]);
    assert_eq!(hit("let s = format!(\"{}\", 1);"), ["r process: 할당 format!"]);
    assert_eq!(hit("s.push_str(x); v.resize(8, 0.0);"), ["r process: 할당 .push_str(", "r process: 할당 .resize("]);
    assert_eq!(hit("log::warn!(\"x\");"), ["r process: 로그 log::", "r process: 로그 warn!("]);
    assert_eq!(hit("let a = b.get(0).unwrap();"), ["r process: panic .unwrap()"]);
    assert_eq!(hit("std::thread::sleep(d);"), ["r process: 시스템콜 thread::", "r process: 시스템콜 sleep("]);
    assert_eq!(hit("let g = self.m.lock();"), ["r process: 락 .lock("]);
    assert_eq!(hit("if let Some(g) = self.m.try_lock() {}"), ["r process: 락 .try_lock("]);
    assert_eq!(hit("let v = CELL.get_or_init(f);"), ["r process: 락 .get_or_init("]);
    // 채널(#154 리뷰 M-3, 변이 V4 꼴)
    assert_eq!(
        hit("let (tx, rx) = std::sync::mpsc::sync_channel::<u8>(1); let _ = tx.send(1); let _ = rx.recv();"),
        ["r process: 채널 mpsc", "r process: 채널 channel::<", "r process: 채널 .send(", "r process: 채널 .recv("]
    );
    assert_eq!(hit("unsafe { Sleep(1) };"), ["r process: 허용 목록 밖 호출 Sleep("]);
    assert_eq!(hit("let e = unsafe { CreateEventW(None, false, false, None) };"), ["r process: 허용 목록 밖 호출 CreateEventW("]);
    // turbofish COM 호출(#154 리뷰 M-3, 변이 V2 꼴)
    assert_eq!(hit("let r = unsafe { s.client.GetService::<IAudioRenderClient>() };"), ["r process: 허용 목록 밖 호출 GetService("]);
    assert_eq!(hit("let e = CoCreateInstance::<_, IMMDeviceEnumerator>(&X, None, Y);"), ["r process: 허용 목록 밖 호출 CoCreateInstance("]);
    // Win32 허용은 WASAPI 파일의 그 함수에서만(#154 리뷰 L-2)
    assert_eq!(hit("unsafe { cap.GetBuffer(&mut p)?; }"), ["r process: 허용 목록 밖 호출 GetBuffer("], "WASAPI 밖");
    let w = |name: &str, body: &str| rt_body_violations("engine/wasapi/stream.rs", name, &body.chars().filter(|c| !c.is_whitespace()).collect::<String>());
    assert!(w("service_capture", "cap.GetBuffer(&mut p)?; cap.ReleaseBuffer(n)?; cap.GetNextPacketSize()?;").is_empty());
    assert!(w("restart", "let _ = self.client.Stop(); self.client.Reset()?; self.client.Start()").is_empty());
    assert_eq!(w("service_render", "s.client.Start()?;"), ["engine/wasapi/stream.rs service_render: 허용 목록 밖 호출 Start("], "변이 V9 꼴");
    assert!(w("wait", "WaitForMultipleObjects(&h, false, 2)").is_empty());
    // 허용 호출은 그 파일·함수에서만(#154 리뷰 L-4)
    assert!(w("drive_loop", "match io.wait(WAIT_TIMEOUT_MS) {}").is_empty(), "허용 목록의 이벤트 대기");
    assert_eq!(w("service_render", "io.wait(WAIT_TIMEOUT_MS)"), ["engine/wasapi/stream.rs service_render: 락 .wait("]);
    assert_eq!(hit("cv.wait(&mut g);"), ["r process: 락 .wait("]);
    // 주석·문자열 안, 제외한 함수, 단위 테스트 모듈은 보지 않는다
    assert!(hit("/* Vec::new() */ let s = \"format! .lock(\"; // log::x").is_empty());
    let only = RtPick::Only(&["service", "gone"]);
    let src = "fn open() { log::info!(\"\"); }\nfn service(&self) { }\n#[cfg(test)]\nmod tests {\n fn service() { panic!(); }\n}\n";
    assert_eq!(rt_violations("w", src, &only), ["w: gone 함수를 못 찾음(이름이 바뀌었으면 RT_CODE를 고칠 것)"]);
    let calls = capitalized_calls("a.GetBuffer(1);Some(x);x.get(1);T::from_f32(v);a.Get::<A<B>>();Vec<u8>(");
    assert_eq!(calls, ["Get".to_string(), "GetBuffer".to_string(), "Some".to_string()].into_iter().collect());
    // 콜백 인자(#154 리뷰 M-1, 변이 V1 꼴): 제외 함수 안의 `run_loop(…)` 인자를 RT 본문으로 본다
    let cb = "fn run_loop(a: u8, f: impl FnMut()) {}\nfn open_all() { log::info!(\"\"); let e = run_loop(1, |b| { fill(b); log::warn!(\"\"); }); }\n";
    let mut bad = Vec::new();
    let (chosen, others) = rt_bodies("s", cb, &RtPick::AllExcept(&["open_all"]), &["run_loop"], &mut bad);
    assert!(bad.is_empty() && others.contains("open_all"));
    let v: Vec<String> = chosen.iter().flat_map(|(n, b)| rt_body_violations("s", n, b)).collect();
    assert_eq!(v, ["s run_loop 인자(콜백): 로그 log::", "s run_loop 인자(콜백): 로그 warn!("]);
    rt_bodies("s", "fn run_loop() {}", &RtPick::AllExcept(&[]), &["run_loop"], &mut bad);
    assert_eq!(bad.len(), 1, "콜백 호출을 못 찾으면 실패");
    // RT 본문이 RT로 보지 않는 함수를 부르면 실패(#154 리뷰 M-2, 변이 V5·V8 꼴)
    let rt = vec![("f.rs".to_string(), "on_error".to_string(), "matchclassify(e.code()){}x.note(1);".to_string())];
    let others = vec![("g.rs".to_string(), ["classify".to_string(), "note".to_string(), "new".to_string(), "fallback".to_string()].into_iter().collect())];
    assert_eq!(
        rt_uncovered_callees(&rt, &others),
        [
            "f.rs on_error: RT로 보지 않는 g.rs의 classify( 를 부른다(RT_CODE 목록에 넣거나 제외 근거를 다시 볼 것)",
            "f.rs on_error: RT로 보지 않는 g.rs의 note( 를 부른다(RT_CODE 목록에 넣거나 제외 근거를 다시 볼 것)"
        ]
    );
    // 이름만 같은 호출은 (파일, 함수, 꼴) 단위로만 면제(#162 리뷰 L-2): `drive_loop`의 `.enumerate().take(`는 넘기고,
    // 같은 함수의 `.rt_timing.take(`와 다른 함수의 같은 꼴은 잡는다.
    let timing = vec![("rt_timing.rs".to_string(), ["take".to_string()].into_iter().collect())];
    let take = |f: &str, body: &str| rt_uncovered_callees(&[("engine/wasapi/stream.rs".to_string(), f.to_string(), body.to_string())], &timing);
    assert!(take("drive_loop", "for(i,s)inst.iter_mut().enumerate().take(n){}").is_empty());
    assert_eq!(take("drive_loop", "for(i,s)inst.iter_mut().enumerate().take(n){}letw=counters.rt_timing.take(d);").len(), 1);
    assert_eq!(take("service", "for(i,s)inst.iter_mut().enumerate().take(n){}").len(), 1, "다른 함수");
    // RT_CODE 밖 항목(#162 리뷰 L-1): 함수는 이름, 목록 타입은 메서드(수신자), 목록 밖 타입은 실패, 상수·변형은 넘긴다
    let defs: BTreeMap<Vec<String>, String> = [
        (vec!["band_dsp", "config"], "crates/band-dsp/src/config.rs"),
        (vec!["band_dsp", "prio_slot"], "crates/band-dsp/src/prio_slot.rs"),
        (vec!["band_dsp", "jitter"], "crates/band-dsp/src/jitter/mod.rs"),
        (vec!["band_dsp", "mixer"], "crates/band-dsp/src/mixer.rs"),
    ]
    .into_iter()
    .map(|(m, f)| (m.into_iter().map(String::from).collect(), f.to_string()))
    .collect();
    let type_src: BTreeMap<String, String> = [
        (
            "crates/band-dsp/src/config.rs",
            "pub const MAX_SOURCES: usize = 8;\npub struct PCM;\n\
             impl EngineConfig { pub fn validate(&self) {} }\nimpl Default for EngineConfig { fn default() -> Self { x } }",
        ),
        ("crates/band-dsp/src/prio_slot.rs", "impl PrioSlot { pub fn load(&self) {} }"),
    ]
    .into_iter()
    .map(|(f, s)| (f.to_string(), s.to_string()))
    .collect();
    let src = "use band_dsp::config::{frame_code_from_samples, EngineConfig, MAX_SOURCES};\nuse band_dsp::jitter::JitterBuffer;\n\
               use band_dsp::mixer::{mix_into, MixControls};\n\
               fn f() { let _ = band_dsp::prio_slot::ThreadPriority::Unmanaged; let _ = band_dsp::config::frame_samples_from_code(1); }\n";
    let (names, _, forms, bad) = rt_external_items(&[("engine/rt.rs".to_string(), src.to_string())], &defs, &type_src);
    let has = |file: &str, n: &str| names.iter().any(|(f, ns)| f == file && ns.contains(n));
    assert!(has("crates/band-dsp/src/config.rs", "frame_code_from_samples") && has("crates/band-dsp/src/config.rs", "frame_samples_from_code"));
    assert!(has("crates/band-dsp/src/config.rs EngineConfig", "validate") && has("crates/band-dsp/src/config.rs EngineConfig", "default"));
    assert!(!names.iter().any(|(f, _)| f.contains("mixer")), "RT_CODE 파일(mixer.rs)의 항목은 그 파일의 RT 고르기가 본다");
    assert!(forms.contains(&("crates/band-dsp/src/prio_slot.rs PrioSlot::load".to_string(), ".audio_thread.load(".to_string())));
    let not_stale: Vec<&String> = bad.iter().filter(|b| !b.starts_with("RT_EXTERNAL_TYPES의")).collect();
    assert_eq!(not_stale, ["engine/rt.rs: RT_CODE 밖 crates/band-dsp/src/jitter/mod.rs의 타입 JitterBuffer을 쓴다(RT_EXTERNAL_TYPES에 근거와 함께 넣을 것)"]);
    assert!(bad.iter().any(|b| b.contains("PrioSlot를 RT_CODE 파일이 쓰지 않는다")), "쓰지 않는 목록 항목");
    assert!(!bad.iter().any(|b| b.contains("EngineConfig를") || b.contains("ThreadPriority를")), "쓰는 목록 항목");
    assert!(is_const_name("MAX_SOURCES") && is_const_name("I24") && !is_const_name("EngineConfig") && !is_const_name("load"));
    // #166 리뷰: 모듈 가져오기(M-1), `as` 별칭·함수 값(L-1), 대문자 약어 타입(L-2)
    let src = "use band_dsp::config;\nuse band_dsp::config::frame_code_from_samples as fcs;\nuse band_dsp::config::PCM;\n\
               fn f() { let _ = config::frame_samples_from_code(1); let _ = config::MAX_SOURCES; }\n";
    let (names, fns, _, bad) = rt_external_items(&[("engine/rt.rs".to_string(), src.to_string())], &defs, &type_src);
    let has = |n: &str| names.iter().any(|(f, ns)| f == "crates/band-dsp/src/config.rs" && ns.contains(n));
    assert!(has("frame_samples_from_code") && has("fcs") && has("frame_code_from_samples"), "{names:?}");
    assert!(!has("config") && !has("MAX_SOURCES"), "모듈 이름·상수는 함수가 아니다: {names:?}");
    assert!(bad.iter().any(|b| b.contains("의 타입 PCM을 쓴다")), "대문자 약어 타입은 상수가 아니다: {bad:?}");
    let rt = |body: &str| vec![("engine/rt.rs".to_string(), "process".to_string(), body.to_string())];
    assert_eq!(rt_fn_values(&rt("letx=Some(n).and_then(band_dsp::config::frame_samples_from_code);"), &fns).len(), 1);
    assert_eq!(rt_fn_values(&rt("letx=o.map(fcs).unwrap_or(0);g(a,fcs,b);"), &fns).len(), 1, "이름당 하나");
    assert!(rt_fn_values(&rt("letfcs_n=fcs2(1);letx=y.fcs;"), &fns).is_empty());
    assert_eq!(use_items("use a::{self, b as c, d};\nuse e::f as _;"), [
        ("a".to_string(), "a".to_string()),
        ("a::b".to_string(), "c".to_string()),
        ("a::d".to_string(), "d".to_string()),
        ("e::f".to_string(), String::new())
    ]);
    // 면제 꼴은 식별자 경계에서만 지운다(#166 리뷰 L-4)
    assert_eq!(remove_bounded("a=FailState::default();b=MyFailState::default();", "FailState::default("), "a=);b=MyFailState::default();");
    assert_eq!(remove_bounded("x.enumerate().take(n)", ".enumerate().take("), "xn)");
}
