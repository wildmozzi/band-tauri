//! 시험용 변환 작업자 실행 파일(`tests/backing_convert_process.rs`): 제품에서는 앱 실행 파일이 작업자다(앱 `main.rs`). 제품 빌드에는
//! 들어가지 않는다(`required-features = ["test-support"]`).
//!
//! 인자 없이: 제품 작업자와 같은 `serve`. 고장 흉내(틀의 종류: `P` 열기 응답·`G` 진행률·`D` 결과):
//! - `--abort-on <종류>`: 그 틀을 쓰려는 순간 `abort`(해독기 panic — 릴리스는 abort).
//! - `--hang-on <종류>`: 그 틀을 쓰려는 순간 영원히 멈춘다(출력이 끊긴 채 살아 있음).
//! - `--freeze-progress`: 진행률 틀을 늘 0으로 바꿔 보낸다(해독기는 멈췄는데 진행률 스레드는 살아 있는 경우).
//! - `--hog`: 원본 크기를 읽은 뒤 2 GiB를 잡는다(메모리 폭주 — Job Object 상한이 막으면 죽고, 없으면 그대로 변환한다).

use std::io::{self, Read, Write};

/// 틀의 첫 바이트(종류)만 따로 쓰인다(`proto::write_frame`: 종류 1바이트 → 길이 4바이트 → 내용).
struct Tripwire<W> {
    inner: W,
    abort_on: Option<u8>,
    hang_on: Option<u8>,
    freeze_progress: bool,
    /// 지금 쓰는 틀의 종류와, 길이 다음에 올 내용인지.
    current: Option<u8>,
    body_next: bool,
}

impl<W: Write> Write for Tripwire<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.current.is_none() && buf.len() == 1 {
            let kind = buf[0];
            if Some(kind) == self.abort_on {
                std::process::abort();
            }
            if Some(kind) == self.hang_on {
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(60));
                }
            }
            self.current = Some(kind);
            return self.inner.write(buf);
        }
        if !self.body_next {
            self.body_next = true; // 길이
            return self.inner.write(buf);
        }
        let kind = self.current.take();
        self.body_next = false;
        if self.freeze_progress && kind == Some(b'G') && buf.len() == 16 {
            self.inner.write_all(&[0u8; 16])?;
            return Ok(buf.len());
        }
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

fn kind_after(args: &[String], flag: &str) -> Option<u8> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).and_then(|k| k.bytes().next())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let out = Tripwire {
        inner: io::stdout(),
        abort_on: kind_after(&args, "--abort-on"),
        hang_on: kind_after(&args, "--hang-on"),
        freeze_progress: args.iter().any(|a| a == "--freeze-progress"),
        current: None,
        body_next: false,
    };
    let mut stdin = io::stdin().lock();
    let mut head = [0u8; 8];
    if stdin.read_exact(&mut head).is_err() {
        std::process::exit(1);
    }
    let hog = args.iter().any(|a| a == "--hog").then(|| {
        let v = vec![1u8; 2 << 30];
        std::hint::black_box(v)
    });
    let ok = band_engine::testing::engine::backing::convert::serve(io::Cursor::new(head).chain(stdin), out).is_ok();
    drop(hog);
    std::process::exit(if ok { 0 } else { 1 });
}
