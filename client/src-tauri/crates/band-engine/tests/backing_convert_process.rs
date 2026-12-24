//! 올릴 파일 변환의 자식 프로세스 경로(PR #306 리뷰 M1): 제품은 앱 실행 파일을 작업자로 다시 띄운다. 여기서는 같은 `serve`를
//! 도는 시험용 실행 파일 `band-convert-worker`를 쓴다. 작업자가 죽어도(릴리스의 panic = abort) 엔진은 그 변환만 실패로 돌리고,
//! 다음 변환은 그대로 된다.

#[path = "support/convert.rs"]
mod convert;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use band_engine::testing::engine::backing::types::BackingConvertState;
use band_engine::testing::engine::backing::{Backing, ConvertWorker};
use convert::{convert, decode, fixture, long_mp3, receive_and_open, wait_finished};

fn worker(args: &[&str]) -> Backing {
    let b = Backing::default();
    b.set_convert_worker(ConvertWorker::Process { exe: PathBuf::from(env!("CARGO_BIN_EXE_band-convert-worker")), args: args.iter().map(Into::into).collect() });
    b
}

const CRASHED: &str = "backing-convert-crashed: 파일을 해독하다 변환기가 멈췄습니다";

#[test]
fn child_process_converts_like_in_process() {
    let b = worker(&[]);
    let (probe, ogg) = convert(&b, &fixture("tone.flac")).unwrap();
    assert_eq!((probe.sample_rate, probe.channels), (44_100, 2));
    let frames = decode(ogg).len() / 2;
    assert!((frames as i64 - 72_000).abs() <= 1, "{frames}");
    // 형식 거부는 작업자가 알린 문구 그대로
    let e = receive_and_open(&b, b"not an audio file at all").unwrap_err();
    assert!(e.starts_with("backing-unsupported-format: 형식을 알 수 없음"), "{e}");
}

#[test]
fn worker_dying_while_opening_fails_only_that_conversion() {
    let b = worker(&["--abort-on", "P"]);
    let e = receive_and_open(&b, &fixture("tone.mp3")).unwrap_err();
    assert!(e.starts_with(CRASHED), "{e}");
    // 이 프로세스는 살아 있고, 정상 작업자로 바꾸면 바로 된다
    b.set_convert_worker(ConvertWorker::Process { exe: PathBuf::from(env!("CARGO_BIN_EXE_band-convert-worker")), args: vec![] });
    convert(&b, &fixture("tone.mp3")).unwrap();
}

#[test]
fn worker_dying_while_converting_reports_failure() {
    let b = worker(&["--abort-on", "G"]);
    let (id, _) = receive_and_open(&b, &long_mp3(30.0)).unwrap();
    b.convert_start(id).unwrap();
    wait_finished(&b, id);
    assert!(b.convert_finish(id).unwrap_err().starts_with(CRASHED));
}

/// 취소·상태가 "막히지 않았다"를 가르는 상한. 막히면 기다리는 것(열기 상한 30초, 변환 끝 수십 초)보다 한참 짧고, 다른 빌드가
/// CPU를 다 쓰는 기계에서도 넘지 않을 만큼 길다.
const CANCEL_BOUND: Duration = Duration::from_secs(10);

#[test]
fn cancel_kills_the_child_and_a_new_conversion_follows() {
    let b = worker(&[]);
    let (id, _) = receive_and_open(&b, &long_mp3(240.0)).unwrap();
    b.convert_start(id).unwrap();
    let t0 = Instant::now();
    while b.convert_status(id).unwrap().progress == 0.0 {
        assert!(t0.elapsed() < Duration::from_secs(30), "진행이 없다");
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(b.convert_status(id).unwrap().state, BackingConvertState::Running);
    // 상한은 "자식을 죽이지 않고 변환이 끝나기를 기다림"과 가르면 된다: 240초 곡 변환은 부하 없는 디버그 빌드에서도 수십 초
    // (600초 곡이 부하 중 131초)라 10초면 충분히 떨어져 있다. 2초였을 때 다른 빌드와 같이 돌면 넘었다(#346 리뷰 L6).
    let t1 = Instant::now();
    b.convert_cancel(id);
    assert!(t1.elapsed() < CANCEL_BOUND, "취소가 늦다 {:?}", t1.elapsed());
    assert!(b.convert_status(id).is_err());
    convert(&b, &fixture("tone.ogg")).unwrap();
}

/// 변환 중 출력이 늘지 않으면(해독기 무한 루프) 정지 감시가 작업자를 끝내고 실패로 돌린다(PR #306 재리뷰 M-1).
/// 두 모양: 출력이 아예 끊김(`--hang-on G`), 진행률 스레드는 살아 같은 값을 계속 보냄(`--freeze-progress`).
#[test]
fn stalled_worker_is_killed_and_reported() {
    for args in [&["--hang-on", "G"][..], &["--freeze-progress"][..]] {
        let b = worker(args);
        b.set_convert_stall_timeout(Duration::from_secs(1));
        let (id, _) = receive_and_open(&b, &long_mp3(60.0)).unwrap();
        b.convert_start(id).unwrap();
        let t0 = Instant::now();
        wait_finished(&b, id);
        assert!(t0.elapsed() < Duration::from_secs(10), "{args:?}: 정지 감시가 늦다 {:?}", t0.elapsed());
        let e = b.convert_finish(id).unwrap_err();
        assert!(e.starts_with("backing-convert-crashed") && e.contains("진행하지 않아"), "{args:?}: {e}");
        // 같은 Backing으로 다음 변환은 된다
        b.set_convert_worker(ConvertWorker::Process { exe: PathBuf::from(env!("CARGO_BIN_EXE_band-convert-worker")), args: vec![] });
        convert(&b, &fixture("tone.flac")).unwrap();
    }
}

/// 열기를 기다리는 동안(작업자가 응답하지 않음) 상태·취소·새 변환이 막히지 않고, 취소하면 기다리던 열기가 바로 끝난다(재리뷰 M-2).
#[test]
fn waiting_for_open_does_not_block_other_commands() {
    let b = Arc::new(worker(&["--hang-on", "P"]));
    let src = fixture("tone.mp3");
    let id = b.convert_begin(src.len() as u64).unwrap();
    b.convert_push(id, &src).unwrap();
    let opener = {
        let b = b.clone();
        std::thread::spawn(move || {
            let t0 = Instant::now();
            (b.convert_open(id), t0.elapsed())
        })
    };
    std::thread::sleep(Duration::from_millis(300));
    let t = Instant::now();
    assert_eq!(b.convert_status(id).unwrap().state, BackingConvertState::Receiving);
    b.convert_cancel(id);
    // 막혔다면 열기 상한(30초)까지 기다린다 — 그보다 한참 짧은 상한이면 부하에 흔들리지 않고 막힘을 잡는다(#346 리뷰 L6: 1초는 1.15초로 넘었다)
    assert!(t.elapsed() < CANCEL_BOUND, "상태·취소가 열기에 막혔다 {:?}", t.elapsed());
    let (r, waited) = opener.join().unwrap();
    assert!(r.unwrap_err().starts_with("backing-cancelled"));
    assert!(waited < Duration::from_millis(300) + CANCEL_BOUND, "취소 뒤에도 열기가 기다렸다 {waited:?}");
}

/// 작업자는 메모리 상한이 있는 Job Object 안에서 돈다: 2 GiB를 잡으려는 작업자는 그 변환만 실패한다.
#[cfg(windows)]
#[test]
fn worker_memory_is_capped_by_the_job_object() {
    let b = worker(&["--hog"]);
    let e = receive_and_open(&b, &fixture("tone.flac")).unwrap_err();
    assert!(e.starts_with(CRASHED), "{e}");
}

