//! 변환 작업자 쪽(설계 `backing-track-design.md` 3.9절 "작업자 프로세스"): 원본을 받아 열고(머리 확인·경고), 시작 신호가 오면
//! 해독 → 다운믹스 → 리샘플 → 인코드를 해서 결과를 돌려준다. 약속은 `proto`.
//!
//! **왜 따로 도는가**: 릴리스 빌드는 `panic = "abort"`라(앱 `Cargo.toml` — ringbuf RUSTSEC 판단의 근거라 바꾸지 않는다) 해독기
//! (Symphonia — 사용자가 고른, 깨졌을 수 있는 파일을 푸는 파서)가 panic하면 프로세스가 끝난다. 합주 중이면 모든 피어 연결이
//! 끊긴다. panic 전략은 크레이트마다 고를 수 없으므로(최종 바이너리에 하나) 해독을 **자식 프로세스**(앱 실행 파일을
//! `CONVERT_WORKER_ARG`로 다시 띄운 것)에서 하고, 자식이 죽으면 엔진은 그 변환만 실패로 돌린다. 시험은 같은 코드를 스레드에서
//! 돌린다(`ConvertWorker::InProcess`).

use crate::error::Code;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use band_dsp::backing::index::MAX_TRACK_FRAMES;
use parking_lot::Mutex;

use super::pipeline::{self, Control};
use super::proto;
use super::source::{self, AudioSource};
use crate::engine::backing::types::{BackingConvertProbe, MAX_SOURCE_BYTES};

/// 앱 실행 파일이 이 인자로 시작되면 창을 띄우지 않고 `convert_worker_main`만 돈다(앱 `main.rs`).
pub const CONVERT_WORKER_ARG: &str = "--band-backing-convert-worker";

/// 진행률을 보내는 간격.
const REPORT_EVERY: Duration = Duration::from_millis(100);

/// 원본을 열어 모양을 알려 준다. 길이가 머리로 이미 10분 30초를 넘으면 해독하지 않고 거부한다.
pub(crate) fn open(bytes: Vec<u8>) -> Result<(BackingConvertProbe, Box<dyn AudioSource>), String> {
    let src = source::open(bytes)?;
    let info = src.info();
    let duration_frames = info.frames.or(info.length_hint).map(|f| pipeline::out_frames(f, info.rate));
    if duration_frames.is_some_and(|f| f > MAX_TRACK_FRAMES) {
        return Err(Code::BackingTooLong.err("10분 30초를 넘습니다").into());
    }
    let probe = BackingConvertProbe {
        container: info.container.to_string(),
        codec: info.codec.to_string(),
        sample_rate: info.rate,
        channels: info.layout.len() as u32,
        duration_frames,
        warning: info.warning.map(|w| w.code().to_string()),
    };
    Ok((probe, src))
}

/// Ogg 스트림 번호(아무 값이면 된다).
fn serial() -> u32 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0x4241_434B, |d| d.subsec_nanos() ^ d.as_secs() as u32)
}

/// 작업자 한 번: `input`에서 원본을 읽고 `output`에 틀을 쓴다. `cancel`이 서면(시험 스레드 모드) 다음 조각에서 멈춘다 —
/// 자식 프로세스는 엔진이 죽인다. 엔진 쪽이 사라져 쓰기가 실패해도 멈춘다.
pub(crate) fn serve(mut input: impl Read, output: impl Write + Send, cancel: &AtomicBool) -> io::Result<()> {
    let out = Mutex::new(output);
    let send = |kind: u8, body: &[u8]| proto::write_frame(&mut *out.lock(), kind, body);
    let mut head = [0u8; 8];
    input.read_exact(&mut head)?;
    let total = u64::from_le_bytes(head);
    if total == 0 || total > MAX_SOURCE_BYTES {
        return send(proto::FAIL, Code::BackingInvalid.err(format!("원본 크기 {total}바이트")).to_string().as_bytes());
    }
    let mut bytes = Vec::with_capacity(total as usize);
    input.by_ref().take(total).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != total {
        return Ok(()); // 엔진이 다 보내기 전에 그만뒀다
    }
    let mut src = match open(bytes) {
        Ok((probe, src)) => {
            send(proto::PROBE, &serde_json::to_vec(&probe).map_err(io::Error::other)?)?;
            src
        }
        Err(e) => return send(proto::FAIL, e.as_bytes()),
    };
    let mut go = [0u8; 1];
    if input.read(&mut go)? != 1 || go[0] != proto::START {
        return Ok(()); // 시작하지 않고 버렸다(품질 경고에 "아니오" 등)
    }
    let ctl = Control::default();
    let done = AtomicBool::new(false);
    let result = std::thread::scope(|s| {
        // 진행률 보고 겸 취소 감시. 보내기가 실패하면(엔진이 사라짐) 변환도 멈춘다.
        s.spawn(|| {
            while !done.load(Ordering::Relaxed) {
                std::thread::sleep(REPORT_EVERY);
                if cancel.load(Ordering::Relaxed) || send(proto::PROGRESS, &proto::progress_body(ctl.progress(), ctl.frames())).is_err() {
                    ctl.cancel();
                }
            }
        });
        let r = pipeline::run(src.as_mut(), &ctl, serial());
        done.store(true, Ordering::Relaxed);
        r
    });
    match result {
        Ok(ogg) => send(proto::DONE, &ogg),
        Err(e) => send(proto::FAIL, e.as_bytes()),
    }
}

/// 자식 프로세스의 입구(앱 `main.rs`가 `CONVERT_WORKER_ARG`를 보면 부른다): 표준 입력·출력으로 `serve`. 돌려준 값이 종료 코드다.
pub fn convert_worker_main() -> i32 {
    crate::sys::prio::lower_current_thread();
    match serve(io::stdin().lock(), io::stdout(), &AtomicBool::new(false)) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}
