//! 올릴 파일 변환 하나의 수명(엔진 쪽): 작업자를 띄우고 → 원본 조각을 흘려 넣고 → 열기(머리 확인·경고) → 시작 → 결과 받기.
//! 해독·인코드는 작업자(`worker`)가 한다 — 제품은 자식 프로세스, 시험은 스레드(`ConvertWorker`). 엔진 쪽은 바이트만 나르므로
//! 해독기가 panic·abort해도 앱은 살아 있고 그 변환만 실패한다. 엔진이 꺼져 있어도 된다. 버리면(취소·새 변환) 자식을 끝낸다.
//!
//! 자식이 앱보다 오래 남지 않게(PR #306 재리뷰 M-1): 자식은 Windows Job Object(`sys::job`, 닫으면 끝남 + 메모리 상한)에 들고,
//! 변환 중 출력 프레임이 `STALL_TIMEOUT` 동안 늘지 않으면(해독기 무한 루프 등) 자식을 끝내고 그 변환을 실패로 돌린다.

use crate::error::Code;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};

use super::pipeline::cancelled;
use super::proto;
use super::worker::{self, CONVERT_WORKER_ARG};
use crate::engine::backing::types::{BackingConvertProbe, BackingConvertState, BackingConvertStatus, MAX_CONVERT_CHUNK_BYTES, MAX_SOURCE_BYTES};
use crate::sys::job::KillOnClose;

/// 머리를 여는 데 이보다 오래 걸리면 작업자를 끝낸다(다 받은 원본의 머리만 읽으므로 보통 수십 ms).
const OPEN_TIMEOUT: Duration = Duration::from_secs(30);
/// 변환 중 출력 프레임이 이만큼 늘지 않으면 멈춘 것으로 본다. 정상 변환은 합주 중에도 실시간의 수십 배라 100 ms마다 늘어난다.
pub(crate) const STALL_TIMEOUT: Duration = Duration::from_secs(20);
/// 작업자 프로세스의 커밋 메모리 상한. 정상 정점은 원본(≤ 50 MB) + 약 13 MB(설계 3.9절) — 넘으면 할당이 실패해 그 변환만 끝난다.
const WORKER_MEMORY_LIMIT: usize = 1 << 30;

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
    /// 시작한 뒤 출력이 마지막으로 늘어난 때(정지 감시).
    advanced_at: Option<Instant>,
}

/// 작업자를 끝내는 수단.
struct Killer {
    child: Option<Child>,
    /// 시험 스레드 작업자의 취소.
    cancel: Arc<AtomicBool>,
    /// 자식을 넣은 잡(닫으면 자식이 끝난다 — 앱이 어떻게 끝나든).
    job: Option<KillOnClose>,
}

struct Shared {
    inner: Mutex<Inner>,
    changed: Condvar,
    killer: Mutex<Killer>,
    stall: Duration,
}

impl Shared {
    /// 작업자를 끝낸다(자식은 죽이고 거둔다, 시험 스레드는 다음 조각에서 멈춘다). 여러 번 불러도 된다.
    fn kill(&self) {
        let mut k = self.killer.lock();
        k.cancel.store(true, Ordering::Relaxed);
        if let Some(mut child) = k.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        k.job = None;
    }

    /// 시작한 변환의 출력이 `stall` 동안 늘지 않았으면 실패로 끝내고 작업자를 죽인다.
    fn check_stall(&self) {
        let mut g = self.inner.lock();
        let stalled = g.result.is_none() && g.advanced_at.is_some_and(|t| t.elapsed() >= self.stall);
        if !stalled {
            return;
        }
        g.result = Some(Err(Code::BackingConvertCrashed.err(format!("변환기가 {}초 동안 진행하지 않아 멈췄습니다", self.stall.as_secs())).into()));
        self.changed.notify_all();
        drop(g);
        self.kill();
    }
}

fn crashed() -> String {
    Code::BackingConvertCrashed.err("파일을 해독하다 변환기가 멈췄습니다(손상된 파일일 수 있습니다)").into()
}

fn wrong_stage(what: &str) -> String {
    Code::BackingInvalid.err(format!("지금은 {what}할 수 없습니다")).into()
}

pub(crate) struct ConvertJob {
    id: u32,
    total: u64,
    sent: u64,
    opened: bool,
    started: bool,
    /// 작업자의 입력. 시작한 뒤에는 닫는다.
    input: Option<Box<dyn Write + Send>>,
    shared: Arc<Shared>,
}

/// 띄운 작업자의 양 끝.
struct Spawned {
    input: Box<dyn Write + Send>,
    output: Box<dyn Read + Send>,
    child: Option<Child>,
    job: Option<KillOnClose>,
}

/// 열기 응답을 기다리는 손잡이: 변환 슬롯의 락을 놓고 기다린다(PR #306 재리뷰 M-2 — 그동안 취소·새 변환·상태가 막히지 않게).
pub(crate) struct ProbeWait(Arc<Shared>);

impl ProbeWait {
    /// 작업자가 열 때까지(최대 `OPEN_TIMEOUT`). 그사이 변환을 버리면 작업자가 죽어 바로 깬다.
    pub(crate) fn wait(self) -> Result<BackingConvertProbe, String> {
        let deadline = Instant::now() + OPEN_TIMEOUT;
        let mut g = self.0.inner.lock();
        while g.probe.is_none() {
            if self.0.changed.wait_until(&mut g, deadline).timed_out() {
                drop(g);
                self.0.kill();
                return Err(Code::BackingConvertCrashed.err("파일을 여는 데 너무 오래 걸립니다").into());
            }
        }
        g.probe.clone().unwrap_or_else(|| Err(crashed()))
    }
}

impl ConvertJob {
    /// `source_bytes` = 고른 파일 크기(50 MB까지). 작업자를 띄우고 크기를 알린다. `stall` = 정지 감시 시간(제품 `STALL_TIMEOUT`).
    pub(crate) fn begin(id: u32, source_bytes: u64, how: &ConvertWorker, stall: Duration) -> Result<Self, String> {
        if source_bytes == 0 {
            return Err(Code::BackingInvalid.err("빈 파일").into());
        }
        if source_bytes > MAX_SOURCE_BYTES {
            return Err(Code::BackingFileTooLarge.err(format!("{source_bytes}바이트({MAX_SOURCE_BYTES}바이트까지)")).into());
        }
        let spawn_err = |e: std::io::Error| String::from(Code::BackingConvertCrashed.err(format!("음원 변환기를 띄우지 못했습니다: {e}")));
        let cancel = Arc::new(AtomicBool::new(false));
        let Spawned { input, output, child, job } = match how {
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
                // 원본 크기를 보내기 전에 잡에 넣는다 — 작업자는 크기를 읽기 전에는 아무것도 하지 않는다
                let job = match KillOnClose::new(WORKER_MEMORY_LIMIT).and_then(|j| j.assign(&child).map(|()| j)) {
                    Ok(j) => Some(j),
                    Err(e) => {
                        if cfg!(windows) {
                            log::warn!("음원 변환기를 Job Object에 넣지 못했습니다(앱이 비정상 종료하면 남을 수 있음): {e}");
                        }
                        None
                    }
                };
                let (Some(i), Some(o)) = (child.stdin.take(), child.stdout.take()) else {
                    let _ = child.kill();
                    return Err(Code::BackingConvertCrashed.err("음원 변환기 입출력을 열지 못했습니다").into());
                };
                Spawned { input: Box::new(i), output: Box::new(o), child: Some(child), job }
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
                Spawned { input: Box::new(in_w), output: Box::new(out_r), child: None, job: None }
            }
        };
        let shared = Arc::new(Shared { inner: Mutex::default(), changed: Condvar::new(), killer: Mutex::new(Killer { child, cancel, job }), stall });
        let reader = shared.clone();
        let mut job = Self { id, total: source_bytes, sent: 0, opened: false, started: false, input: Some(input), shared };
        std::thread::Builder::new().name("band-backing-convert-io".into()).spawn(move || read_worker(output, &reader)).map_err(spawn_err)?;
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
            return Err(Code::BackingInvalid.err(format!("알린 크기({}바이트)보다 많이 받았습니다", self.total)).into());
        }
        self.write(body)?;
        self.sent += body.len() as u64;
        Ok(self.sent)
    }

    /// 열기 준비: 다 받았는지 보고 기다릴 손잡이를 준다. 기다림은 락 밖에서(`ProbeWait::wait`), 결과는 `opened`로 알린다.
    pub(crate) fn open(&mut self) -> Result<ProbeWait, String> {
        if self.opened {
            return Err(wrong_stage("열"));
        }
        if self.sent != self.total {
            return Err(Code::BackingInvalid.err(format!("원본을 {}/{}바이트만 받았습니다", self.sent, self.total)).into());
        }
        Ok(ProbeWait(self.shared.clone()))
    }

    /// 열기 결과를 받았다.
    pub(crate) fn opened(&mut self, probe: &Result<BackingConvertProbe, String>) {
        self.opened = probe.is_ok();
    }

    /// 변환을 시작한다(`open` 뒤).
    pub(crate) fn start(&mut self) -> Result<(), String> {
        if !self.opened || self.started {
            return Err(wrong_stage("변환을 시작"));
        }
        self.shared.inner.lock().advanced_at = Some(Instant::now());
        self.write(&[proto::START])?;
        self.input = None; // 더 보낼 것이 없다
        self.started = true;
        Ok(())
    }

    pub(crate) fn status(&self) -> BackingConvertStatus {
        if self.started {
            self.shared.check_stall();
        }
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
        if self.started {
            self.shared.check_stall();
        }
        let result = if self.started { self.shared.inner.lock().result.take() } else { None };
        result.ok_or(self)
    }
}

impl Drop for ConvertJob {
    fn drop(&mut self) {
        self.input = None;
        self.shared.kill();
    }
}

/// 열기를 기다리는 사이 변환이 버려졌다(취소·새 변환).
pub(crate) fn open_abandoned() -> String {
    cancelled()
}

/// 작업자 출력 읽기(`band-backing-convert-io` 스레드). 마지막 틀 없이 끝나면 작업자가 죽은 것이다.
fn read_worker(mut output: Box<dyn Read + Send>, shared: &Shared) {
    let mut ended_cleanly = false;
    while let Ok(Some((kind, body))) = proto::read_frame(&mut output) {
        let mut g = shared.inner.lock();
        match kind {
            proto::PROBE => g.probe = Some(serde_json::from_slice(&body).map_err(|e| Code::BackingConvertCrashed.err(format!("음원 변환기 응답을 읽지 못했습니다: {e}")).into())),
            proto::PROGRESS => {
                if let Some((p, f)) = proto::parse_progress(&body) {
                    if f > g.frames || p > g.progress {
                        g.advanced_at = g.advanced_at.map(|_| Instant::now());
                    }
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
        drop(g);
        if ended_cleanly {
            return;
        }
        // 해독기가 멈춰도 작업자의 진행률 스레드는 같은 값을 계속 보낸다 — 여기서도 정지를 본다(앱이 상태를 묻지 않아도)
        if kind == proto::PROGRESS {
            shared.check_stall();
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
        return Err(Code::BackingTooLarge.err(format!("원본 조각 {}바이트(조각당 {MAX_CONVERT_CHUNK_BYTES}바이트까지)", body.len())).into());
    }
    Ok(())
}
