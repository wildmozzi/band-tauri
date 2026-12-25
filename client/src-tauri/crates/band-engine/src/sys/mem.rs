//! 플랫폼 메모리 계측(계층 0): 프로세스 페이지 폴트 수. Windows에서만 값을 낸다.

/// 현재 프로세스의 누적 페이지 폴트 수(가벼운 것 + 디스크에서 읽은 것, 32비트로 돈다). 음원 스레드가 한 번 도는 앞뒤로 읽는다
/// (`engine::backing::stall`) — RT 콜백 경로에서 부르지 않는다(시스템콜). 못 읽으면 None.
#[cfg(windows)]
pub(crate) fn process_page_faults() -> Option<u32> {
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: 모든 필드가 정수인 C 구조체라 0으로 채운 값이 유효하다.
    let mut c: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
    c.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    // SAFETY: GetCurrentProcess는 닫을 필요 없는 의사 핸들이다. 출력은 크기를 맞춘 지역 구조체.
    let ok = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, c.cb) };
    (ok != 0).then_some(c.PageFaultCount)
}

#[cfg(not(windows))]
pub(crate) fn process_page_faults() -> Option<u32> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn page_faults_grow_when_fresh_pages_are_touched() {
        let before = process_page_faults().expect("페이지 폴트 수");
        let v = vec![1u8; 8 << 20];
        std::hint::black_box(&v);
        let after = process_page_faults().expect("페이지 폴트 수");
        assert!(after.wrapping_sub(before) >= 1000, "8MB를 처음 만졌는데 폴트 {}", after.wrapping_sub(before));
    }
}
