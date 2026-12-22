//! 자식 프로세스 묶음(Windows Job Object): 넣은 프로세스는 이 값이 사라지면(정상 종료든 앱이 죽어 핸들이 닫히든) 같이 끝나고
//! (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), 커밋 메모리가 상한을 넘으면 할당이 실패한다(`JOB_OBJECT_LIMIT_PROCESS_MEMORY`).
//! 올릴 파일 변환 작업자(`engine::backing::convert`)가 앱보다 오래 남거나 메모리를 폭주하지 않게 쓴다. 다른 OS에서는 아무것도
//! 하지 않는다(`assign`이 `Unsupported`).

use std::io;
use std::process::Child;

pub(crate) struct KillOnClose {
    #[cfg(windows)]
    handle: windows_sys::Win32::Foundation::HANDLE,
}

// SAFETY: 잡 핸들은 프로세스 전역 커널 객체 핸들이라 어느 스레드에서 쓰고 닫아도 된다.
#[cfg(windows)]
unsafe impl Send for KillOnClose {}

impl KillOnClose {
    /// 새 잡. `memory_limit` = 프로세스 하나의 커밋 메모리 상한(바이트).
    #[cfg(windows)]
    pub(crate) fn new(memory_limit: usize) -> io::Result<Self> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOB_OBJECT_LIMIT_PROCESS_MEMORY,
        };
        // SAFETY: 이름 없는 잡, 보안 속성 없음(null). 실패는 null 핸들.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self { handle };
        // SAFETY: 0으로 채운 구조체는 "제한 없음"이다. 쓰는 필드만 채운다.
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        info.ProcessMemoryLimit = memory_limit;
        // SAFETY: 유효한 잡 핸들, 정보 클래스에 맞는 구조체와 크기.
        let ok = unsafe {
            SetInformationJobObject(job.handle, JobObjectExtendedLimitInformation, (&raw const info).cast(), std::mem::size_of_val(&info) as u32)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }

    #[cfg(not(windows))]
    pub(crate) fn new(_memory_limit: usize) -> io::Result<Self> {
        Ok(Self {})
    }

    /// 자식을 잡에 넣는다(띄운 직후 — 그 전에 자식이 한 일은 묶이지 않는다).
    #[cfg(windows)]
    pub(crate) fn assign(&self, child: &Child) -> io::Result<()> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        // SAFETY: 두 핸들 모두 살아 있다(`child`는 아직 거두지 않았다).
        if unsafe { AssignProcessToJobObject(self.handle, child.as_raw_handle()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    #[cfg(not(windows))]
    pub(crate) fn assign(&self, _child: &Child) -> io::Result<()> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "Job Object는 Windows 전용"))
    }
}

#[cfg(windows)]
impl Drop for KillOnClose {
    fn drop(&mut self) {
        // SAFETY: `new`가 만든 핸들을 한 번만 닫는다. 마지막 핸들이 닫히면 잡 안의 프로세스가 모두 끝난다.
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.handle) };
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    fn sleeper() -> Child {
        // 60초 동안 도는 자식(ping은 콘솔 입력이 필요 없다)
        Command::new("cmd").args(["/c", "ping -n 60 127.0.0.1 >nul"]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap()
    }

    fn exits_within(child: &mut Child, limit: Duration) -> bool {
        let t0 = Instant::now();
        while t0.elapsed() < limit {
            if child.try_wait().unwrap().is_some() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    #[test]
    fn closing_the_job_kills_the_child() {
        let job = KillOnClose::new(256 << 20).unwrap();
        let mut child = sleeper();
        job.assign(&child).unwrap();
        assert!(!exits_within(&mut child, Duration::from_millis(200)), "잡을 닫기 전에는 산다");
        drop(job);
        assert!(exits_within(&mut child, Duration::from_secs(5)), "잡을 닫으면 끝난다");
    }
}
