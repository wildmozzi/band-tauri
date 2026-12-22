//! 올릴 파일 변환 하나의 수명(엔진 쪽): 작업자를 띄우고 → 원본 조각을 흘려 넣고 → 열기(머리 확인·경고) → 시작 → 결과 받기.
//! 해독·인코드는 작업자(`worker`)가 한다 — 제품은 자식 프로세스, 시험은 스레드(`ConvertWorker`). 엔진 쪽은 바이트만 나르므로
//! 해독기가 panic·abort해도 앱은 살아 있고 그 변환만 실패한다. 엔진이 꺼져 있어도 된다. 버리면(취소·새 변환) 자식을 끝낸다.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};

use super::proto;
use super::worker::{self, CONVERT_WORKER_ARG};
use crate::engine::backing::types::{BackingConvertProbe, BackingConvertState, BackingConvertStatus, MAX_CONVERT_CHUNK_BYTES, MAX_SOURCE_BYTES};

/// 머리를 여는 데 이보다 오래 걸리면 작업자를 끝낸다(다 받은 원본의 머리만 읽으므로 보통 수십 ms).
const OPEN_TIMEOUT: Duration = Duration::from_secs(30);

/// 작업자를 어디서 돌리나.
#[derive(Debug, Clone, Default)]
pub enum ConvertWorker {
    /// 같은 프로세스의 스레드(시험·측정용 — 해독기 panic이 앱을 지키지 못한다).
    #[default]
    InProcess,
    /// 자식 프로세스 `exe args…`(제품: 앱 실행 파일 + `CONVERT_WORKER_ARG`).
    Process { exe: PathBuf, args: Vec<OsString> },
}

impl ConvertWorker {
    /// 지금 실행 파일을 작업자로 다시 띄운다. 그 실행 파일의 `main`이 `CONVERT_WORKER_ARG`를 받아 `convert_worker_main`을 불러야 한다.
    pub fn current_exe() -> std::io::Result<Self> {
        Ok(Self::Process { exe: std::env::current_exe()?, args: vec![CONVERT_WORKER_ARG.into()] })
    }
}

/// 작업자가 알려 온 것(입출력 스레드가 쓰고 제어 평면이 읽는다).
#[derive(Default)]
struct Inner {
    probe: Option<Result<BackingConvertProbe, String>>,
    result: Option<Result<Vec<u8>, String>>,
    progress: f64,
    frames: u64,
}

#[derive(Default)]
struct Shared {
    inner: Mutex<Inner>,
    changed: Condvar,
}

fn crashed() -> String {
    "backing-unsupported-format: 파일을 해독하다 변환기가 멈췄습니다(깨진 파일일 수 있습니다)".into()
}

fn wrong_stage(what: &str) -> String {
    format!("backing-invalid: 지금은 {what}할 수 없습니다")
}

pub(crate) struct ConvertJob {
    id: u32,
    total: u64,
    sent: u64,
    opened: bool,
    started: bool,
    /// 작업자의 입력. 시작한 뒤에는 닫는다.
    input: Option<Box<dyn Write + Send>>,
    child: Option<Child>,
    /// 시험 스레드 작업자의 취소.
    cancel: Arc<AtomicBool>,
    shared: Arc<Shared>,
}

impl ConvertJob {
    /// `source_bytes` = 고른 파일 크기(50 MB까지). 작업자를 띄우고 크기를 알린다.
    pub(crate) fn begin(id: u32, source_bytes: u64, how: &ConvertWorker) -> Result<Self, String> {
        if source_bytes == 0 {
            return Err("backing-invalid: 빈 파일".into());
        }
        if source_bytes > MAX_SOURCE_BYTES {
            return Err(format!("backing-file-too-large: {source_bytes}바이트({MAX_SOURCE_BYTES}바이트까지)"));
        }
        let spawn_err = |e: std::io::Error| format!("음원 변환기를 띄우지 못했습니다: {e}");
        let cancel = Arc::new(AtomicBool::new(false));
        let (input, output, child): (Box<dyn Write + Send>, Box<dyn Read + Send>, Option<Child>) = match how {
            ConvertWorker::Process { exe, args } => {
                let mut cmd = Command::new(exe);
                // 표준 오류는 버린다: 아무도 읽지 않는 파이프가 차면 죽어 가는 자식(panic 문구)이 막혀 출력을 닫지 못한다
                cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    // 콘솔 창 없이, 보통보다 낮은 우선순위 클래스로(합주 중 CPU, 설계 1.5절 비용 ②)
                    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
                    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
                }
                let mut child = cmd.spawn().map_err(spawn_err)?;
                let (Some(i), Some(o)) = (child.stdin.take(), child.stdout.take()) else {
                    let _ = child.kill();
                    return Err("음원 변환기 입출력을 열지 못했습니다".into());
                };
                (Box::new(i), Box::new(o), Some(child))
            }
            ConvertWorker::InProcess => {
                let (in_r, in_w) = std::io::pipe().map_err(spawn_err)?;
                let (out_r, out_w) = std::io::pipe().map_err(spawn_err)?;
                let c = cancel.clone();
                std::thread::Builder::new()
                    .name("band-backing-convert".into())
                    .spawn(move || {
                        crate::sys::prio::lower_current_thread();
                        let _ = worker::serve(in_r, out_w, &c);
                    })
                    .map_err(spawn_err)?;
                (Box::new(in_w), Box::new(out_r), None)
            }
        };
        let shared = Arc::<Shared>::default();
        let reader = shared.clone();
        std::thread::Builder::new().name("band-backing-convert-io".into()).spawn(move || read_worker(output, &reader)).map_err(spawn_err)?;
        let mut job = Self { id, total: source_bytes, sent: 0, opened: false, started: false, input: Some(input), child, cancel, shared };
        job.write(&source_bytes.to_le_bytes())?;
        Ok(job)
    }

    pub(crate) fn id(&self) -> u32 {
        self.id
    }

    fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
        let input = self.input.as_mut().ok_or_else(|| wrong_stage("원본을 받을"))?;
        input.write_all(bytes).and_then(|()| input.flush()).map_err(|_| self.failure())
    }

    /// 작업자가 이미 알린 실패가 있으면 그것, 없으면 "멈춤".
    fn failure(&self) -> String {
        let g = self.shared.inner.lock();
        match (&g.probe, &g.result) {
            (_, Some(Err(e))) | (Some(Err(e)), _) => e.clone(),
            _ => crashed(),
        }
    }

    /// 원본 조각을 작업자에게 넘기고 받은 바이트 수를 돌려준다.
    pub(crate) fn push(&mut self, body: &[u8]) -> Result<u64, String> {
        check_chunk(body)?;
        if self.opened {
            return Err(wrong_stage("원본을 받을"));
        }
        if self.sent + body.len() as u64 > self.total {
            return Err(format!("backing-invalid: 알린 크기({}바이트)보다 많이 받았습니다", self.total));
        }
        self.write(body)?;
        self.sent += body.len() as u64;
        Ok(self.sent)
    }

    /// 다 받은 원본의 모양. 작업자가 열 때까지 기다린다.
    pub(crate) fn open(&mut self) -> Result<BackingConvertProbe, String> {
        if self.opened {
            return Err(wrong_stage("열"));
        }
        if self.sent != self.total {
            return Err(format!("backing-invalid: 원본을 {}/{}바이트만 받았습니다", self.sent, self.total));
        }
        let deadline = Instant::now() + OPEN_TIMEOUT;
        let mut g = self.shared.inner.lock();
        while g.probe.is_none() {
            if self.shared.changed.wait_until(&mut g, deadline).timed_out() {
                drop(g);
                self.stop();
                return Err("backing-unsupported-format: 파일을 여는 데 너무 오래 걸립니다".into());
            }
        }
        let probe = g.probe.clone().unwrap_or_else(|| Err(crashed()));
        drop(g);
        self.opened = probe.is_ok();
        probe
    }

    /// 변환을 시작한다(`open` 뒤).
    pub(crate) fn start(&mut self) -> Result<(), String> {
        if !self.opened || self.started {
            return Err(wrong_stage("변환을 시작"));
        }
        self.write(&[proto::START])?;
        self.input = None; // 더 보낼 것이 없다
        self.started = true;
        Ok(())
    }

    pub(crate) fn status(&self) -> BackingConvertStatus {
        let g = self.shared.inner.lock();
        let (state, progress, frames) = if !self.opened {
            (BackingConvertState::Receiving, self.sent as f64 / self.total as f64, 0)
        } else if !self.started {
            (BackingConvertState::Ready, 0.0, 0)
        } else if g.result.is_some() {
            (BackingConvertState::Finished, g.progress, g.frames)
        } else {
            (BackingConvertState::Running, g.progress, g.frames)
        };
        BackingConvertStatus { state, progress, frames }
    }

    /// 끝난 변환의 결과(실패면 그 에러). 아직 도는 중이거나 시작 전이면 job을 그대로 돌려준다.
    pub(crate) fn take_result(self) -> Result<Result<Vec<u8>, String>, Self> {
        let result = if self.started { self.shared.inner.lock().result.take() } else { None };
        result.ok_or(self)
    }

    /// 작업자를 끝낸다(자식은 죽이고 거둔다, 시험 스레드는 다음 조각에서 멈춘다).
    fn stop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        self.input = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for ConvertJob {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 작업자 출력 읽기(`band-backing-convert-io` 스레드). 마지막 틀 없이 끝나면 작업자가 죽은 것이다.
fn read_worker(mut output: Box<dyn Read + Send>, shared: &Shared) {
    let mut ended_cleanly = false;
    while let Ok(Some((kind, body))) = proto::read_frame(&mut output) {
        let mut g = shared.inner.lock();
        match kind {
            proto::PROBE => g.probe = Some(serde_json::from_slice(&body).map_err(|e| format!("음원 변환기 응답을 읽지 못했습니다: {e}"))),
            proto::PROGRESS => {
                if let Some((p, f)) = proto::parse_progress(&body) {
                    (g.progress, g.frames) = (p, f);
                }
            }
            proto::DONE => {
                g.progress = 1.0;
                g.result = Some(Ok(body));
                ended_cleanly = true;
            }
            proto::FAIL => {
                let e = String::from_utf8_lossy(&body).into_owned();
                if g.probe.is_none() {
                    g.probe = Some(Err(e));
                } else {
                    g.result = Some(Err(e));
                }
                ended_cleanly = true;
            }
            _ => {}
        }
        shared.changed.notify_all();
        if ended_cleanly {
            return;
        }
    }
    // 출력이 닫혔다: 시작 전 "아니오"로 버린 것이거나, 작업자가 죽었다
    let mut g = shared.inner.lock();
    if g.probe.is_none() {
        g.probe = Some(Err(crashed()));
    } else if g.result.is_none() {
        g.result = Some(Err(crashed()));
    }
    shared.changed.notify_all();
}

/// 원본 조각 크기 검사(복사하기 전).
pub(crate) fn check_chunk(body: &[u8]) -> Result<(), String> {
    if body.len() > MAX_CONVERT_CHUNK_BYTES {
        return Err(format!("backing-too-large: 원본 조각 {}바이트(조각당 {MAX_CONVERT_CHUNK_BYTES}바이트까지)", body.len()));
    }
    Ok(())
}
