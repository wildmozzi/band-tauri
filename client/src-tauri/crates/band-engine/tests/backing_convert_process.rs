//! 올릴 파일 변환의 자식 프로세스 경로(PR #306 리뷰 M1): 제품은 앱 실행 파일을 작업자로 다시 띄운다. 여기서는 같은 `serve`를
//! 도는 시험용 실행 파일 `band-convert-worker`를 쓴다. 작업자가 죽어도(릴리스의 panic = abort) 엔진은 그 변환만 실패로 돌리고,
//! 다음 변환은 그대로 된다.

#[path = "support/convert.rs"]
mod convert;

use std::path::PathBuf;
use std::time::{Duration, Instant};

use band_engine::testing::engine::backing::types::BackingConvertState;
use band_engine::testing::engine::backing::{Backing, ConvertWorker};
use convert::{convert, decode, fixture, long_mp3, receive_and_open, wait_finished};

fn worker(args: &[&str]) -> Backing {
    let b = Backing::default();
    b.set_convert_worker(ConvertWorker::Process { exe: PathBuf::from(env!("CARGO_BIN_EXE_band-convert-worker")), args: args.iter().map(Into::into).collect() });
    b
}

const CRASHED: &str = "backing-unsupported-format: 파일을 해독하다 변환기가 멈췄습니다";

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
    let t1 = Instant::now();
    b.convert_cancel(id);
    assert!(t1.elapsed() < Duration::from_secs(2), "취소가 늦다 {:?}", t1.elapsed());
    assert!(b.convert_status(id).is_err());
    convert(&b, &fixture("tone.ogg")).unwrap();
}
