//! 시험용 변환 작업자 실행 파일(`tests/backing_convert_process.rs`): 제품에서는 앱 실행 파일이 작업자다(앱 `main.rs`). 제품 빌드에는
//! 들어가지 않는다(`required-features = ["test-support"]`).
//!
//! 인자 없이: 제품 작업자와 같은 `serve`. `--abort-on <종류>`: 그 종류의 틀(`P` 열기 응답·`G` 진행률·`D` 결과)을 쓰려는 순간
//! `abort` — 해독기 panic(릴리스는 abort)으로 작업자가 죽는 경우를 흉내 낸다.

use std::io::{self, Write};

/// 틀의 첫 바이트(종류)만 따로 쓰인다(`proto::write_frame`) — 그 쓰기에서 멈춘다.
struct Tripwire<W> {
    inner: W,
    kind: Option<u8>,
}

impl<W: Write> Write for Tripwire<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if buf.len() == 1 && Some(buf[0]) == self.kind {
            std::process::abort();
        }
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let kind = args.iter().position(|a| a == "--abort-on").and_then(|i| args.get(i + 1)).and_then(|k| k.bytes().next());
    let out = Tripwire { inner: io::stdout(), kind };
    let ok = band_engine::testing::engine::backing::convert::serve(io::stdin().lock(), out).is_ok();
    std::process::exit(if ok { 0 } else { 1 });
}
