//! OS 호출(Windows 구현과 다른 OS의 빈 구현).

// 두 구현은 같은 이름을 낸다. 부르는 쪽은 `os::이름`으로 쓴다.
pub(super) use imp::*;

#[cfg(windows)]
mod imp {
    use crate::sys::placement::topology::CpuSetEntry;
    use windows_sys::Win32::System::Kernel::PROCESSOR_NUMBER;
    use windows_sys::Win32::System::SystemInformation::{CpuSetInformation, GetSystemCpuSetInformation, SYSTEM_CPU_SET_INFORMATION};
    use windows_sys::Win32::System::Threading::GetCurrentProcessorNumberEx;

    /// 시스템의 CPU set 목록(실패하면 빈 목록). 할당 있음 — 엔진 시작 때만.
    pub(crate) fn cpu_sets() -> Vec<CpuSetEntry> {
        let mut len = 0u32;
        // SAFETY: 길이만 묻는 호출(버퍼 null, 길이 0). 실패(버퍼 부족)가 정상이고 `len`에 필요한 바이트가 온다.
        unsafe { GetSystemCpuSetInformation(std::ptr::null_mut(), 0, &mut len, std::ptr::null_mut(), 0) };
        if len == 0 {
            return Vec::new();
        }
        // 항목은 가변 길이(`Size`)라 바이트 버퍼로 받는다. u64 정렬을 위해 u64 벡터로 잡는다.
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        // SAFETY: `buf`는 `len` 바이트 이상이다.
        let ok = unsafe { GetSystemCpuSetInformation(buf.as_mut_ptr().cast(), len, &mut len, std::ptr::null_mut(), 0) };
        if ok == 0 {
            return Vec::new();
        }
        let bytes = len as usize;
        let base = buf.as_ptr().cast::<u8>();
        let mut out = Vec::new();
        let mut off = 0usize;
        while off + std::mem::size_of::<u32>() * 2 <= bytes {
            // SAFETY: `off`는 OS가 채운 `bytes` 안의 항목 시작이다. 머리(Size·Type)를 먼저 읽고, 전체 구조체가 들어갈 때만 본문을 읽는다.
            let p = unsafe { base.add(off) }.cast::<SYSTEM_CPU_SET_INFORMATION>();
            let size = unsafe { std::ptr::addr_of!((*p).Size).read_unaligned() } as usize;
            if size == 0 {
                break;
            }
            if off + std::mem::size_of::<SYSTEM_CPU_SET_INFORMATION>() <= bytes {
                // SAFETY: 위에서 크기를 확인했다. `Type == CpuSetInformation`이면 공용체의 `CpuSet`이 유효하다.
                let info = unsafe { p.read_unaligned() };
                if info.Type == CpuSetInformation {
                    let c = unsafe { info.Anonymous.CpuSet };
                    // SAFETY: 플래그 공용체는 어느 쪽으로 읽어도 유효한 u8이다. 비트 1 = Allocated, 비트 2 = AllocatedToTargetProcess.
                    let flags = unsafe { c.Anonymous1.AllFlags };
                    out.push(CpuSetEntry {
                        id: c.Id,
                        group: c.Group,
                        number: c.LogicalProcessorIndex,
                        efficiency_class: c.EfficiencyClass,
                        llc: c.LastLevelCacheIndex,
                        core: c.CoreIndex,
                        allocated_elsewhere: flags & 0b10 != 0 && flags & 0b100 == 0,
                    });
                }
            }
            off += size;
        }
        out
    }

    /// 지금 스레드의 실행 속도 전원 조절(EcoQoS)을 끈다. 성공하면 true.
    pub(crate) fn disable_power_throttling() -> bool {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadInformation, ThreadPowerThrottling, THREAD_POWER_THROTTLING_CURRENT_VERSION, THREAD_POWER_THROTTLING_EXECUTION_SPEED, THREAD_POWER_THROTTLING_STATE};
        // ControlMask에 실행 속도 비트를 켜고 StateMask에서 끈다 = "이 스레드는 전원 조절하지 않음"(HighQoS).
        let st = THREAD_POWER_THROTTLING_STATE { Version: THREAD_POWER_THROTTLING_CURRENT_VERSION, ControlMask: THREAD_POWER_THROTTLING_EXECUTION_SPEED, StateMask: 0 };
        // SAFETY: 현재 스레드 의사 핸들과 크기가 맞는 입력 구조체.
        unsafe { SetThreadInformation(GetCurrentThread(), ThreadPowerThrottling, std::ptr::addr_of!(st).cast(), std::mem::size_of::<THREAD_POWER_THROTTLING_STATE>() as u32) != 0 }
    }

    /// 지금 스레드가 고른 CPU set을 `ids`로 정한다. 스레드는 그 집합 안에 머문다(affinity 마스크와 API만 다르다). 성공하면 true.
    pub(crate) fn select_cpu_sets(ids: &[u32]) -> bool {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadSelectedCpuSets};
        // SAFETY: 현재 스레드 의사 핸들과 `ids.len()`개의 유효한 u32 배열.
        unsafe { SetThreadSelectedCpuSets(GetCurrentThread(), ids.as_ptr(), ids.len() as u32) != 0 }
    }

    /// 지금 스레드가 고른 CPU set을 지운다(프로세스 기본값 — 이 앱은 걸지 않으므로 "제한 없음" — 으로 돌아간다). 문서:
    /// "If this is NULL, the API clears out any assignment, reverting to process default assignment if one is set." 성공하면 true.
    pub(crate) fn clear_cpu_sets() -> bool {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadSelectedCpuSets};
        // SAFETY: 현재 스레드 의사 핸들, 목록 NULL·개수 0(문서가 정한 "지우기" 인자).
        unsafe { SetThreadSelectedCpuSets(GetCurrentThread(), std::ptr::null(), 0) != 0 }
    }

    /// 지금 스레드의 선호 프로세서(ideal processor)를 정한다. 문서: "provides a hint to the scheduler about the preferred
    /// processor for a thread. The scheduler runs the thread on the thread's ideal processor when possible." — 힌트이고 보장이 아니다.
    /// 스레드의 주 그룹도 그 프로세서의 그룹이 된다. 성공하면 true.
    pub(crate) fn set_ideal_processor(group: u16, number: u8) -> bool {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadIdealProcessorEx};
        let n = PROCESSOR_NUMBER { Group: group, Number: number, Reserved: 0 };
        // SAFETY: 현재 스레드 의사 핸들과 유효한 입력 구조체. 이전 값은 받지 않는다(NULL 허용).
        unsafe { SetThreadIdealProcessorEx(GetCurrentThread(), &n, std::ptr::null_mut()) != 0 }
    }

    /// 프로세서 그룹 `group`의 논리 프로세서 수(= 유휴 사이클 배열 길이). 못 읽으면 0.
    pub(crate) fn idle_cycles_len(group: u16) -> usize {
        use windows_sys::Win32::System::WindowsProgramming::QueryIdleProcessorCycleTimeEx;
        let mut bytes = 0u32;
        // SAFETY: 길이만 묻는 호출(버퍼 NULL, 길이 0) — 필요한 바이트 수가 `bytes`에 온다.
        unsafe { QueryIdleProcessorCycleTimeEx(group, &mut bytes, std::ptr::null_mut()) };
        bytes as usize / std::mem::size_of::<u64>()
    }

    /// 그룹의 프로세서별 유휴 스레드 누적 사이클을 `out`에 채운다(길이 = `idle_cycles_len`). 할당 없음. 성공하면 true.
    pub(crate) fn idle_cycles(group: u16, out: &mut [u64]) -> bool {
        use windows_sys::Win32::System::WindowsProgramming::QueryIdleProcessorCycleTimeEx;
        let mut bytes = std::mem::size_of_val(out) as u32;
        // SAFETY: `out`은 `bytes` 바이트의 쓸 수 있는 u64 배열이다.
        unsafe { QueryIdleProcessorCycleTimeEx(group, &mut bytes, out.as_mut_ptr()) != 0 }
    }

    /// 프로세스 친화성 마스크(측정 도구용 코어 고정).
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn set_process_affinity(mask: u64) -> Result<(), String> {
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, SetProcessAffinityMask};
        // SAFETY: 현재 프로세스 의사 핸들과 마스크 값 하나.
        if unsafe { SetProcessAffinityMask(GetCurrentProcess(), mask as usize) } != 0 {
            Ok(())
        } else {
            Err(format!("SetProcessAffinityMask(0x{mask:X}) 실패: {}", std::io::Error::last_os_error()))
        }
    }

    /// 지금 스레드가 도는 논리 프로세서(그룹, 번호). 사용자 모드 읽기(시스템콜·할당 없음).
    #[inline]
    pub(crate) fn current_processor() -> Option<(u16, u8)> {
        let mut n = PROCESSOR_NUMBER { Group: 0, Number: 0, Reserved: 0 };
        // SAFETY: 출력 구조체 하나를 채우는 호출.
        unsafe { GetCurrentProcessorNumberEx(&mut n) };
        Some((n.Group, n.Number))
    }
}

#[cfg(not(windows))]
mod imp {
    use crate::sys::placement::topology::CpuSetEntry;

    pub(crate) fn cpu_sets() -> Vec<CpuSetEntry> {
        Vec::new()
    }

    pub(crate) fn disable_power_throttling() -> bool {
        false
    }

    pub(crate) fn select_cpu_sets(_ids: &[u32]) -> bool {
        false
    }

    pub(crate) fn clear_cpu_sets() -> bool {
        false
    }

    pub(crate) fn set_ideal_processor(_group: u16, _number: u8) -> bool {
        false
    }

    pub(crate) fn idle_cycles_len(_group: u16) -> usize {
        0
    }

    pub(crate) fn idle_cycles(_group: u16, _out: &mut [u64]) -> bool {
        false
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn set_process_affinity(_mask: u64) -> Result<(), String> {
        Err("코어 고정은 Windows만 지원한다(taskset 등을 쓸 것)".into())
    }

    #[inline]
    pub(crate) fn current_processor() -> Option<(u16, u8)> {
        None
    }
}
