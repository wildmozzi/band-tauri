//! 프로세스 작업 집합 읽기 — `tests/soak.rs`와 `tests/backing.rs`(10분 6스템 메모리)가 `#[path]`로 함께 쓴다.

/// 프로세스 메모리 계수: 작업 집합(RSS), 커밋(전용 메모리 — OS가 작업 집합을 덜어 내도 줄지 않는다), 누적 페이지 폴트 수.
#[allow(dead_code)]
#[derive(Clone, Copy)]
pub struct MemCounters {
    pub rss: u64,
    pub commit: u64,
    pub faults: u32,
}

/// 프로세스 작업 집합(RSS, 바이트). Windows 전용, 실패하면 None.
pub fn rss_bytes() -> Option<u64> {
    mem_counters().map(|c| c.rss)
}

/// 프로세스 메모리 계수. Windows 전용, 실패하면 None.
#[cfg(windows)]
pub fn mem_counters() -> Option<MemCounters> {
    #[repr(C)]
    #[derive(Default)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn K32GetProcessMemoryInfo(process: isize, counters: *mut ProcessMemoryCounters, cb: u32) -> i32;
    }
    let mut c = ProcessMemoryCounters { cb: std::mem::size_of::<ProcessMemoryCounters>() as u32, ..Default::default() };
    // SAFETY: -1은 현재 프로세스 의사 핸들(닫지 않는다). 출력은 크기를 맞춘 지역 구조체.
    let ok = unsafe { K32GetProcessMemoryInfo(-1, &mut c, c.cb) };
    (ok != 0).then_some(MemCounters { rss: c.working_set_size as u64, commit: c.pagefile_usage as u64, faults: c.page_fault_count })
}

#[cfg(not(windows))]
pub fn mem_counters() -> Option<MemCounters> {
    None
}

/// 이 프로세스의 누적 **하드** 페이지 폴트 수(디스크에서 읽어 온 것 — 가벼운 폴트는 들어 있지 않다). `mem_counters`의 `faults`는
/// 둘을 합친 값이라 "덜어 낸 페이지를 디스크에서 다시 읽었는가"는 이 값으로만 가른다. 프로세스 목록 전체를 읽는 호출이라
/// (약 1 ms) 1초 표본에서만 쓴다. Windows 전용, 실패하면 None.
#[allow(dead_code)]
#[cfg(windows)]
pub fn hard_faults() -> Option<u32> {
    #[link(name = "ntdll")]
    extern "system" {
        fn NtQuerySystemInformation(class: u32, buf: *mut u8, len: u32, ret: *mut u32) -> i32;
    }
    // `SYSTEM_PROCESS_INFORMATION`(x64): 0 NextEntryOffset u32 · 16 HardFaultCount u32 · 80 UniqueProcessId usize.
    const SYSTEM_PROCESS_INFORMATION: u32 = 5;
    const OFF_HARD_FAULTS: usize = 16;
    const OFF_PID: usize = 80;
    if cfg!(not(target_pointer_width = "64")) {
        return None;
    }
    let pid = std::process::id() as usize;
    let mut buf = vec![0u64; 1 << 17];
    for _ in 0..4 {
        let bytes = (buf.len() * 8) as u32;
        let mut need = 0u32;
        // SAFETY: 버퍼는 `bytes`바이트이고 8바이트 정렬이다. 출력 길이는 지역 변수.
        let st = unsafe { NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, buf.as_mut_ptr().cast(), bytes, &mut need) };
        if st < 0 {
            // STATUS_INFO_LENGTH_MISMATCH: 더 큰 버퍼로 다시
            buf = vec![0u64; (need as usize / 8 + 1).max(buf.len()) * 2];
            continue;
        }
        let raw: &[u8] = bytemuck_bytes(&buf);
        let u32_at = |o: usize| raw.get(o..o + 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()));
        let usize_at = |o: usize| raw.get(o..o + 8).map(|b| u64::from_le_bytes(b.try_into().unwrap()) as usize);
        let mut at = 0usize;
        loop {
            if usize_at(at + OFF_PID)? == pid {
                return u32_at(at + OFF_HARD_FAULTS);
            }
            let next = u32_at(at)? as usize;
            if next == 0 {
                return None;
            }
            at += next;
        }
    }
    None
}

#[cfg(windows)]
fn bytemuck_bytes(v: &[u64]) -> &[u8] {
    // SAFETY: u64 조각을 같은 길이의 바이트 조각으로 본다(정렬·길이 모두 유효).
    unsafe { std::slice::from_raw_parts(v.as_ptr().cast(), v.len() * 8) }
}

#[allow(dead_code)]
#[cfg(not(windows))]
pub fn hard_faults() -> Option<u32> {
    None
}

/// 이 프로세스의 작업 집합을 비운다(측정용 — OS가 메모리가 모자랄 때 하는 덜어 내기를 흉내 낸다). 덜어 낸 페이지는 대기 목록에
/// 남아 다시 만지면 가벼운 폴트로 돌아온다(메모리가 실제로 모자라지 않으면 디스크를 읽지 않는다). Windows 전용.
#[allow(dead_code)]
#[cfg(windows)]
pub fn trim_working_set() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn K32EmptyWorkingSet(process: isize) -> i32;
    }
    // SAFETY: -1은 현재 프로세스 의사 핸들.
    unsafe { K32EmptyWorkingSet(-1) != 0 }
}

#[allow(dead_code)]
#[cfg(not(windows))]
pub fn trim_working_set() -> bool {
    false
}
