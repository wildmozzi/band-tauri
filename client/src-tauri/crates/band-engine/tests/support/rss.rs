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
