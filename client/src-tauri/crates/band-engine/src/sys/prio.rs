//! 비RT 오디오 스레드(워커, 네트워크 수신, 자체 WASAPI 스레드)의 스케줄링 보강 (리뷰 M11, L11, P1-2).
//!
//! - Windows: MMCSS "Pro Audio" 작업으로 등록하고 작업 안 우선순위를 `AVRT_PRIORITY_HIGH`로 올린다.
//!   등록이 실패하면 `THREAD_PRIORITY_HIGHEST`로 대신한다. 가드가 drop되면(스레드 종료 직전) 등록을 해제한다.
//! - Windows: 엔진이 도는 동안 시스템 타이머 해상도를 1ms로 둔다(`timeBeginPeriod(1)`/`timeEndPeriod(1)`).
//!   프로세스 안 참조 카운트로 감싸서 엔진을 여러 번 시작·정지하거나 둘 이상 띄워도 begin/end 짝이 맞는다.
//! - x86/x86_64: FTZ/DAZ를 켜서 PLC·페이드 꼬리의 비정규 수(denormal)로 인한 CPU 스파이크를 막는다.
//! - 그 밖의 플랫폼은 no-op(`ThreadPriority::Unsupported`, 타이머 비활성).
//!
//! 이 모듈의 함수는 스레드 시작/엔진 시작 시 한 번 부른다. RT 콜백 경로에서 부르지 않는다(로그·시스템콜).
//! 결과는 `PrioSlot`(원자값)에 남겨 `EngineStats.threadPriority`로 노출한다.

use std::marker::PhantomData;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

use serde::Serialize;

use band_dsp::prio_slot::{PrioSlot, ThreadPriority};

/// 프론트로 나가는 스레드 우선순위 요약(`EngineStats.threadPriority`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadPriorityStats {
    pub worker: ThreadPriority,
    /// 네트워크 수신 스레드(네트워크 없이 시작했으면 `unmanaged`).
    pub net_recv: ThreadPriority,
    /// 오디오 I/O 스레드. 자체 WASAPI는 우리가 등록하고, cpal·ASIO·가짜 장치는 `unmanaged`(백엔드가 관리).
    pub audio: ThreadPriority,
    /// 엔진이 시스템 타이머 해상도 1ms를 쥐고 있다.
    pub timer_1ms: bool,
}

impl ThreadPriorityStats {
    pub(crate) fn stopped() -> Self {
        Self {
            worker: ThreadPriority::Unmanaged,
            net_recv: ThreadPriority::Unmanaged,
            audio: ThreadPriority::Unmanaged,
            timer_1ms: false,
        }
    }
}

// ============================================================================
// OS 호출 표(테스트에서 실패 경로를 주입한다)
// ============================================================================

/// MMCSS/우선순위 OS 호출. 핸들 0은 실패.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct ThreadApi {
    pub(crate) register: fn() -> usize,
    pub(crate) set_high: fn(usize) -> bool,
    pub(crate) revert: fn(usize),
    pub(crate) raise: fn() -> bool,
}

#[cfg(windows)]
mod os {
    use windows_sys::Win32::System::Threading::{
        AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW, AvSetMmThreadPriority, GetCurrentThread,
        SetThreadPriority, AVRT_PRIORITY_HIGH, THREAD_PRIORITY_HIGHEST,
    };

    pub(crate) fn register() -> usize {
        let name: Vec<u16> = "Pro Audio\0".encode_utf16().collect();
        let mut index = 0u32;
        // SAFETY: name은 NUL 종료 UTF-16 문자열이고 index는 유효한 출력 포인터다.
        let h = unsafe { AvSetMmThreadCharacteristicsW(name.as_ptr(), &mut index) };
        h as usize
    }
    pub(crate) fn set_high(h: usize) -> bool {
        // SAFETY: h는 register가 돌려준 유효한 MMCSS 핸들이다.
        unsafe { AvSetMmThreadPriority(h as _, AVRT_PRIORITY_HIGH) != 0 }
    }
    pub(crate) fn revert(h: usize) {
        // SAFETY: h는 register가 돌려준 유효한 핸들이고 한 번만 해제한다.
        unsafe {
            AvRevertMmThreadCharacteristics(h as _);
        }
    }
    pub(crate) fn raise() -> bool {
        // SAFETY: GetCurrentThread는 의사 핸들을 돌려주며 항상 유효하다.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST) != 0 }
    }
    pub(crate) fn time_begin(ms: u32) -> bool {
        // SAFETY: 인자 검사만 하는 단순 호출. TIMERR_NOERROR(0)이면 성공.
        unsafe { windows_sys::Win32::Media::timeBeginPeriod(ms) == 0 }
    }
    pub(crate) fn time_end(ms: u32) {
        // SAFETY: 성공한 timeBeginPeriod(ms)와 짝으로만 부른다.
        unsafe {
            windows_sys::Win32::Media::timeEndPeriod(ms);
        }
    }
}

#[cfg(windows)]
static OS_THREAD: ThreadApi = ThreadApi { register: os::register, set_high: os::set_high, revert: os::revert, raise: os::raise };
#[cfg(windows)]
static OS_TIMER: TimerApi = TimerApi { begin: os::time_begin, end: os::time_end };

// ============================================================================
// 스레드 등록
// ============================================================================

/// 엔진 스레드(워커, net 수신) 승격과 타이머 해상도를 켤지. 측정(적용 전/후 비교)용 스위치이며 기본은 켬.
static ENGINE_PROMOTION: AtomicBool = AtomicBool::new(true);

/// 측정용: 엔진 스레드의 MMCSS 등록과 1ms 타이머를 끈다/켠다. 다음에 시작하는 엔진부터 적용된다.
/// 장치 스레드(자체 WASAPI, 가짜 장치)는 실제 장치 콜백 스레드를 대신하므로 이 스위치와 무관하게 승격한다.
#[cfg(any(test, feature = "test-support"))]
pub fn set_engine_promotion(enabled: bool) {
    set_engine_promotion_parts(enabled, enabled);
}

/// 1ms 타이머를 켤지(측정용, 기본 켬). MMCSS와 따로 끌 수 있어야 각각의 기여를 분리해 잴 수 있다(리뷰 L3).
static ENGINE_TIMER: AtomicBool = AtomicBool::new(true);

/// 측정용: 엔진 스레드 MMCSS 등록과 1ms 타이머를 따로 켜고 끈다. 다음에 시작하는 엔진부터 적용된다.
#[cfg(any(test, feature = "test-support"))]
pub fn set_engine_promotion_parts(mmcss: bool, timer_1ms: bool) {
    ENGINE_PROMOTION.store(mmcss, Ordering::SeqCst);
    ENGINE_TIMER.store(timer_1ms, Ordering::SeqCst);
}

pub(crate) fn engine_promotion_enabled() -> bool {
    ENGINE_PROMOTION.load(Ordering::SeqCst)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn engine_timer_enabled() -> bool {
    ENGINE_TIMER.load(Ordering::SeqCst)
}

pub struct AudioThreadGuard {
    status: ThreadPriority,
    /// MMCSS 핸들(0이면 없음)과 해제 함수.
    mmcss: usize,
    revert: fn(usize),
    /// MMCSS 등록은 등록한 스레드에서 풀어야 하므로 가드를 다른 스레드로 옮기지 못하게 `!Send`로 둔다(리뷰 L1).
    _not_send: PhantomData<*const ()>,
}

impl AudioThreadGuard {
    fn new(status: ThreadPriority, mmcss: usize, revert: fn(usize)) -> Self {
        Self { status, mmcss, revert, _not_send: PhantomData }
    }

    #[cfg(any(test, all(windows, feature = "backend-wasapi")))]
    pub(crate) fn status(&self) -> ThreadPriority {
        self.status
    }

    /// 측정 도구용: MMCSS "Pro Audio" 등록이 됐는가(엔진 스레드와 같은 우선순위인지 — 부하 생성기가 보고한다).
    #[cfg(any(test, feature = "test-support"))]
    pub fn is_mmcss(&self) -> bool {
        self.status == ThreadPriority::Mmcss
    }
}

/// 현재 스레드를 보통보다 낮은 우선순위로 내린다(음원 변환 스레드 — 합주 중인 워커·수신·콜백을 밀지 않게, P2-38).
/// 성공했으면 true. Windows가 아니면 아무것도 하지 않는다.
pub(crate) fn lower_current_thread() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL};
        // SAFETY: GetCurrentThread는 의사 핸들을 돌려주며 항상 유효하다.
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) != 0 }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 음원 스레드(`band-backing`)를 보통보다 높은 우선순위로 올릴지(`tune_feeder_thread`). 측정(적용 전/후 비교)용 스위치이며 기본은 켬.
static FEEDER_PROMOTION: AtomicBool = AtomicBool::new(true);

/// 측정용: 음원 스레드 우선순위 올리기를 끈다/켠다. 다음에 시작하는 엔진부터 적용된다.
#[cfg(any(test, feature = "test-support"))]
pub fn set_feeder_promotion(enabled: bool) {
    FEEDER_PROMOTION.store(enabled, Ordering::SeqCst);
}

/// 이 프로세스에서 MMCSS 등록이 실패해 `THREAD_PRIORITY_HIGHEST`로 대신한 스레드가 있었다(`promote_current_thread`). 한 번 서면
/// 내려가지 않는다 — MMCSS가 안 되는 것은 대개 PC 사정(서비스 꺼짐)이라 다음 스레드도 같다.
static MMCSS_FELL_BACK: AtomicBool = AtomicBool::new(false);

/// 음원 스레드(`band-backing`)의 우선순위를 맞춘다(P1-14d). 스레드 루프가 돌 때마다 부른다 — 원자값 둘을 읽고, 올릴 높이가
/// 바뀌었을 때만(처음, 그리고 MMCSS 실패가 뒤늦게 드러났을 때) `SetThreadPriority`를 부른다. `applied`는 그 스레드가 들고 있는 상태.
///
/// 링에 0.1초 앞서 채우는 스레드라 다른 앱의 보통 우선순위(8) 스레드가 코어를 다 쓰면 수십 ms씩 밀려 반주가 끊긴다(실측: 전 코어
/// 부하에서 늦게 깸 최대 78 ms·언더런). 높이는:
/// - **평소 `THREAD_PRIORITY_HIGHEST`(보통 클래스에서 10)**: 보통 앱보다 위, MMCSS에 든 엔진 스레드(워커·수신·자체 WASAPI — 16 이상)와
///   백엔드의 콜백 스레드(cpal 15)보다 아래.
/// - **MMCSS 등록이 실패한 PC에서는 `THREAD_PRIORITY_ABOVE_NORMAL`(9)**(#370 리뷰 M1): 그때 워커·수신은 10으로 대신하는데
///   (`promote_with`) Windows는 같은 높이끼리 선점하지 않는다 — 깨어난 워커(마감 1.5 ms)가 이 스레드의 10 ms 넘는 디코드(시작·이동
///   때 스템마다 240 ms를 한꺼번에, 양보하지 않는다)를 기다리게 된다. 한 단계 내리면 어떤 구성에서도 "콜백 > 워커·수신 > 음원 >
///   보통 앱"이다.
/// - **늘 9로 두지 않는 까닭**(실측): 9로 돌린 CI 60분(51758125836)에서 세 순간에 6엔진이 모두 100~200 ms 밀려 언더런이 났다
///   (늦게 깸 최대 208 ms, 그 분들의 xrun 증가 0 — MMCSS 스레드는 멀쩡, 디스크에서 읽은 페이지 0). 10으로 돌린 세 번
///   (51735622070·51744615572·51767576746 — 마지막은 9가 실패한 것과 같이 느린 러너)은 언더런 0·늦게 깸 최대 20~33 ms였다. 러너에는 9보다 높은 스레드(시스템 서비스, 깨며 잠깐 오르는
///   스레드)가 코어를 다 쓰는 순간이 있고, 10이면 그것들과 번갈아 돈다. 전 코어를 쓰는 보통 앱(8)만 있는 개발 PC에서는 9와 10이
///   같았다(둘 다 언더런 0·늦게 깸 최대 2~7 ms).
/// - **MMCSS에는 넣지 않는다**: 콜백 스레드(15)보다 위가 되는 스레드에 10 ms 넘는 디코드를 둘 수 없다.
/// - Windows가 아니면 아무것도 하지 않는다(보통 우선순위 그대로 — 같은 약점이 남는다. 지금 제품 범위는 Windows다).
///
/// 높이를 바꾸려 했으면 `Some(성공 여부)`, 바꿀 것이 없으면(이미 맞음·스위치 꺼짐·Windows 아님) `None`.
pub(crate) fn tune_feeder_thread(applied: &mut AboveAppsPrio) -> Option<bool> {
    if !FEEDER_PROMOTION.load(Ordering::Relaxed) {
        return None;
    }
    set_above_apps(auto_height(), applied)
}

/// 믹스 탭 스레드(`band-mix-tap`)를 어디까지 올릴지(`tune_tap_thread`) — `TapPromotion`의 값. 측정(적용 전/후 비교)용 스위치이며
/// 기본은 `Auto`.
static TAP_PROMOTION: AtomicU8 = AtomicU8::new(TapPromotion::Auto as u8);

/// 믹스 탭 스레드를 올리는 방식(측정·시험용 스위치 `set_tap_promotion`의 값). 제품은 늘 `Auto`다.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum TapPromotion {
    /// 올리지 않는다(보통 우선순위 — 올리기 전의 동작).
    Off = 0,
    /// 제품 동작: 평소 `THREAD_PRIORITY_HIGHEST`(10), MMCSS 등록이 실패한 PC에서는 `THREAD_PRIORITY_ABOVE_NORMAL`(9).
    Auto = 1,
    /// 늘 `THREAD_PRIORITY_ABOVE_NORMAL`(9) — MMCSS 등록이 실패한 PC의 높이를 그렇지 않은 PC에서 재 보는 용도.
    AboveNormal = 2,
}

/// 측정용: 믹스 탭 스레드를 올리는 방식을 바꾼다. 다음에 구독하는 믹스 탭부터 적용된다(돌고 있는 탭도 다음 반복에서 따라간다 —
/// 단, 한 번 올린 스레드를 `Off`로 되내리지는 않는다).
#[cfg(any(test, feature = "test-support"))]
pub fn set_tap_promotion(mode: TapPromotion) {
    TAP_PROMOTION.store(mode as u8, Ordering::SeqCst);
}

/// 믹스 탭 스레드(`band-mix-tap` — 관람 방송의 믹스 20 ms 청크와 연주자별 레벨 묶음 100 ms를 낸다)의 우선순위를 맞춘다. 스레드
/// 루프가 돌 때마다 부른다(`tune_feeder_thread`와 같은 규칙 — 높이가 바뀔 때만 OS를 부른다).
///
/// 5 ms마다 자고 깨는 스레드인데 보통 우선순위(8)면 **깨어날 차례를 못 받는다**: 같은 코어에서 다른 프로그램(브라우저·웹뷰의 그리기
/// 스레드 — 앞 창이라 한 번 잡으면 길게 돈다)이 돌고 있으면 잠 5 ms가 한참 뒤에야 돌아온다. 실측(코어 1개에 엔진 2개 + 화면 8장,
/// 탭 스레드 반복마다 시각을 적음): 긴 묶음 간격마다 잠 한 번이 105~182 ms 걸렸고 그 반복이 한 일은 0.1 ms
/// 미만이었다. 같은 실행의 MMCSS 스레드(콜백·워커)는 가장 늦은 것이 2~3 ms였다 — 타이머가 아니라 우선순위다. 묶음은 청크 5개가 차야
/// 나가므로 간격은 "밀린 시간 + 최대 약 100 ms"이고, 이 추적이 설명하는 간격은 약 290 ms까지다. 올리기 전에는 그보다 긴 간격(짝 측정에서
/// 504~910 ms, 앞 측정에서 487~722 ms)도 나왔고 올린 뒤에는 500 ms를 넘은 실행이 없었지만, 그 긴 간격을 반복별 추적으로 본 것은
/// 아니다(자료·소리 쪽 값·한계는 `docs/overhaul/ui-audio-contention-2026-12-30.md` 결과 8). 그래서 음원 스레드와 같은 높이(평소 10, MMCSS 등록이 실패한 PC에서는
/// 9 — 까닭은 `tune_feeder_thread`)로 올린다: 보통 앱보다 위, 엔진의 RT 스레드(콜백·워커·수신)보다 아래. 하는 일은 반복마다 링
/// 비우기 + 20 ms 청크 복사(장치가 48 kHz가 아니면 sinc 리샘플) + 100 ms마다 원자값 읽기다. RT 스레드보다 낮아 그 CPU를 뺏을
/// 높이가 아니다.
/// MMCSS에는 넣지 않는다: 청크 콜백(Tauri 채널 전송 — 할당·직렬화)이 콜백 스레드보다 위에서 돌면 안 된다.
///
/// 높이를 바꾸려 했으면 `Some(성공 여부)`, 바꿀 것이 없으면 `None`. 실패하면 스레드는 **그 전 높이에 남는다**(처음이면 보통, 10에서
/// 9로 내리다 실패했으면 10) — 다시 시도하지 않는다.
pub(crate) fn tune_tap_thread(applied: &mut AboveAppsPrio) -> Option<bool> {
    let want = match TAP_PROMOTION.load(Ordering::Relaxed) {
        m if m == TapPromotion::Off as u8 => return None,
        m if m == TapPromotion::AboveNormal as u8 => AboveAppsPrio::BelowFallback,
        _ => auto_height(),
    };
    set_above_apps(want, applied)
}

/// 제품의 높이: 평소 10, MMCSS 등록이 실패한 PC에서는 9.
fn auto_height() -> AboveAppsPrio {
    if MMCSS_FELL_BACK.load(Ordering::Relaxed) {
        AboveAppsPrio::BelowFallback
    } else {
        AboveAppsPrio::Raised
    }
}

/// 지금 스레드를 "보통 앱보다 위, 엔진 RT 스레드보다 아래"의 `want` 높이로 맞춘다(`tune_feeder_thread`·`tune_tap_thread`의 몸통).
fn set_above_apps(want: AboveAppsPrio, applied: &mut AboveAppsPrio) -> Option<bool> {
    if *applied == want {
        return None;
    }
    *applied = want;
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL, THREAD_PRIORITY_HIGHEST};
        let level = if want == AboveAppsPrio::BelowFallback { THREAD_PRIORITY_ABOVE_NORMAL } else { THREAD_PRIORITY_HIGHEST };
        // SAFETY: GetCurrentThread는 의사 핸들을 돌려주며 항상 유효하다.
        Some(unsafe { SetThreadPriority(GetCurrentThread(), level) != 0 })
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// 보통 앱보다 위로 올리는 스레드(음원 `tune_feeder_thread`, 믹스 탭 `tune_tap_thread`)에 지금 걸어 둔 높이.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum AboveAppsPrio {
    /// 아직 손대지 않음(보통).
    #[default]
    Normal,
    /// `THREAD_PRIORITY_HIGHEST`.
    Raised,
    /// `THREAD_PRIORITY_ABOVE_NORMAL` — MMCSS 실패로 10에 있는 워커·수신보다 한 단계 아래.
    BelowFallback,
}

/// 현재 스레드를 오디오 처리용으로 설정한다(FTZ/DAZ + Windows MMCSS). 결과를 로그에 남긴다.
pub fn promote_current_thread() -> AudioThreadGuard {
    enable_flush_denormals();
    #[cfg(windows)]
    let g = promote_with(&OS_THREAD);
    #[cfg(not(windows))]
    let g = AudioThreadGuard::new(ThreadPriority::Unsupported, 0, |_| {});
    let name = std::thread::current().name().unwrap_or("?").to_string();
    match g.status {
        ThreadPriority::Mmcss => log::info!("스레드 {name}: MMCSS \"Pro Audio\" 등록"),
        ThreadPriority::Elevated => {
            // 음원 스레드가 이 스레드와 같은 높이(10)에 있지 않게 한 단계 내린다(`tune_feeder_thread`)
            MMCSS_FELL_BACK.store(true, Ordering::Relaxed);
            log::warn!("스레드 {name}: MMCSS 등록 실패 → THREAD_PRIORITY_HIGHEST");
        }
        ThreadPriority::Failed => log::warn!("스레드 {name}: MMCSS·우선순위 상향 모두 실패(기본 우선순위)"),
        _ => {}
    }
    g
}

/// 엔진 스레드(워커, net 수신)용: 측정 스위치가 꺼져 있으면 FTZ/DAZ만 켜고 `Disabled`. 결과를 `slot`에 적는다.
pub fn promote_engine_thread(slot: &PrioSlot) -> AudioThreadGuard {
    let g = if engine_promotion_enabled() {
        promote_current_thread()
    } else {
        enable_flush_denormals();
        AudioThreadGuard::new(ThreadPriority::Disabled, 0, |_| {})
    };
    slot.store(g.status);
    g
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn promote_with(api: &ThreadApi) -> AudioThreadGuard {
    let h = (api.register)();
    if h != 0 {
        // 작업 안 상대 우선순위. 실패해도 등록 자체는 유효하다(기본 NORMAL).
        let _ = (api.set_high)(h);
        AudioThreadGuard::new(ThreadPriority::Mmcss, h, api.revert)
    } else {
        let status = if (api.raise)() { ThreadPriority::Elevated } else { ThreadPriority::Failed };
        AudioThreadGuard::new(status, 0, api.revert)
    }
}

impl Drop for AudioThreadGuard {
    fn drop(&mut self) {
        if self.mmcss != 0 {
            (self.revert)(self.mmcss);
            self.mmcss = 0;
        }
    }
}

// ============================================================================
// 타이머 해상도
// ============================================================================

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct TimerApi {
    pub(crate) begin: fn(u32) -> bool,
    pub(crate) end: fn(u32),
}

/// 프로세스 안 1ms 타이머 참조 카운트. 0→1에서 begin, 1→0에서 end를 부른다.
pub(crate) struct TimerRefs(std::sync::Mutex<u32>);

impl TimerRefs {
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) const fn new() -> Self {
        Self(std::sync::Mutex::new(0))
    }
    fn lock(&self) -> std::sync::MutexGuard<'_, u32> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[cfg(windows)]
static TIMER_REFS: TimerRefs = TimerRefs::new();

const TIMER_MS: u32 = 1;

/// 엔진 수명 동안 쥐는 1ms 타이머 해상도. drop하면 놓는다(한 번만).
pub(crate) struct TimerResolution {
    held: Option<(&'static TimerRefs, &'static TimerApi)>,
}

impl TimerResolution {
    /// 타이머 측정 스위치가 켜져 있고 Windows면 1ms 해상도를 요청한다. 실패해도 엔진은 돈다(`active()`가 false).
    pub(crate) fn acquire() -> Self {
        #[cfg(windows)]
        if engine_timer_enabled() {
            let t = Self::acquire_with(&TIMER_REFS, &OS_TIMER);
            if !t.active() {
                log::warn!("timeBeginPeriod(1) 실패: 기본 타이머 해상도로 동작");
            }
            return t;
        }
        Self { held: None }
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) fn acquire_with(refs: &'static TimerRefs, api: &'static TimerApi) -> Self {
        let mut n = refs.lock();
        if *n == 0 && !(api.begin)(TIMER_MS) {
            return Self { held: None };
        }
        *n += 1;
        Self { held: Some((refs, api)) }
    }

    pub(crate) fn active(&self) -> bool {
        self.held.is_some()
    }
}

impl Drop for TimerResolution {
    fn drop(&mut self) {
        if let Some((refs, api)) = self.held.take() {
            let mut n = refs.lock();
            *n = n.saturating_sub(1);
            if *n == 0 {
                (api.end)(TIMER_MS);
            }
        }
    }
}

/// MXCSR의 FTZ(bit 15)와 DAZ(bit 6)를 켠다(현재 스레드에만 적용).
#[allow(deprecated)]
pub(crate) fn enable_flush_denormals() {
    #[cfg(target_arch = "x86_64")]
    // SAFETY: MXCSR 읽기/쓰기는 x86_64에서 항상 사용 가능하며 FTZ/DAZ 비트만 바꾼다.
    unsafe {
        use std::arch::x86_64::{_mm_getcsr, _mm_setcsr};
        _mm_setcsr(_mm_getcsr() | 0x8040);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    /// 음원 스레드: 평소 `HIGHEST`, MMCSS 등록이 실패한 스레드가 있었으면 한 단계 아래(`ABOVE_NORMAL`)로 — 뒤늦게 드러나도 따라간다.
    /// 높이가 그대로면 OS를 부르지 않는다. (깃발은 프로세스 전역이라 이 시험이 도는 동안 다른 시험의 음원 스레드도 9로 돈다 — 해 없음.)
    #[cfg(windows)]
    #[test]
    fn feeder_is_highest_and_one_below_when_mmcss_fell_back() {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, GetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL, THREAD_PRIORITY_HIGHEST};
        std::thread::spawn(|| {
            // SAFETY: GetCurrentThread는 의사 핸들을 돌려주며 항상 유효하다.
            let level = || unsafe { GetThreadPriority(GetCurrentThread()) };
            let was = MMCSS_FELL_BACK.swap(false, Ordering::Relaxed);
            let mut applied = AboveAppsPrio::default();
            assert_eq!((tune_feeder_thread(&mut applied), applied, level()), (Some(true), AboveAppsPrio::Raised, THREAD_PRIORITY_HIGHEST));
            assert_eq!((tune_feeder_thread(&mut applied), level()), (None, THREAD_PRIORITY_HIGHEST), "그대로면 손대지 않는다");
            MMCSS_FELL_BACK.store(true, Ordering::Relaxed);
            assert_eq!((tune_feeder_thread(&mut applied), applied, level()), (Some(true), AboveAppsPrio::BelowFallback, THREAD_PRIORITY_ABOVE_NORMAL));
            assert_eq!(tune_feeder_thread(&mut applied), None);
            MMCSS_FELL_BACK.store(was, Ordering::Relaxed);
        })
        .join()
        .unwrap();
    }

    /// 믹스 탭 스레드도 같은 높이를 쓴다(평소 `HIGHEST`). 스위치를 끄면 손대지 않는다(보통 그대로).
    #[cfg(windows)]
    #[test]
    fn tap_thread_is_raised_above_apps_unless_switched_off() {
        use windows_sys::Win32::System::Threading::{GetCurrentThread, GetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL, THREAD_PRIORITY_HIGHEST, THREAD_PRIORITY_NORMAL};
        std::thread::spawn(|| {
            // SAFETY: GetCurrentThread는 의사 핸들을 돌려주며 항상 유효하다.
            let level = || unsafe { GetThreadPriority(GetCurrentThread()) };
            let mut applied = AboveAppsPrio::default();
            set_tap_promotion(TapPromotion::Off);
            assert_eq!((tune_tap_thread(&mut applied), applied, level()), (None, AboveAppsPrio::Normal, THREAD_PRIORITY_NORMAL));
            set_tap_promotion(TapPromotion::Auto);
            assert_eq!(tune_tap_thread(&mut applied), Some(true));
            // 다른 시험이 MMCSS 실패 깃발을 잠깐 세울 수 있다 — 그때는 한 단계 아래
            assert!(matches!((applied, level()), (AboveAppsPrio::Raised, THREAD_PRIORITY_HIGHEST) | (AboveAppsPrio::BelowFallback, THREAD_PRIORITY_ABOVE_NORMAL)), "{applied:?} {}", level());
            assert_eq!(tune_tap_thread(&mut applied), None, "높이가 그대로면 OS를 다시 부르지 않는다");
            // MMCSS 등록이 실패한 PC의 높이(9)를 강제한 경우
            set_tap_promotion(TapPromotion::AboveNormal);
            let changed = tune_tap_thread(&mut applied);
            assert!(matches!(changed, Some(true) | None), "{changed:?}");
            assert_eq!((applied, level()), (AboveAppsPrio::BelowFallback, THREAD_PRIORITY_ABOVE_NORMAL));
            set_tap_promotion(TapPromotion::Auto);
        })
        .join()
        .unwrap();
    }

    #[test]
    fn promote_and_flush() {
        let g = promote_current_thread();
        #[cfg(windows)]
        assert!(
            matches!(g.status(), ThreadPriority::Mmcss | ThreadPriority::Elevated | ThreadPriority::Failed),
            "Windows에서는 등록을 시도해야 함: {:?}",
            g.status()
        );
        #[cfg(not(windows))]
        assert_eq!(g.status(), ThreadPriority::Unsupported);
        #[cfg(target_arch = "x86_64")]
        {
            // 비정규 수 연산 결과가 0으로 flush되는지 확인
            let tiny = std::hint::black_box(f32::MIN_POSITIVE);
            let r = std::hint::black_box(tiny * 0.5);
            assert_eq!(r, 0.0, "FTZ가 켜져 있어야 함");
        }
        drop(g);
    }

    #[test]
    fn stats_serialize_camel_case() {
        let st = serde_json::to_value(ThreadPriorityStats::stopped()).unwrap();
        assert_eq!(st["netRecv"], "unmanaged");
        assert_eq!(st["timer1ms"], false);
    }

    // 가짜 OS 호출: 테스트는 병렬로 돌므로 호출 기록은 스레드 로컬에 둔다.
    thread_local! {
        static REG: Cell<u32> = const { Cell::new(0) };
        static HIGH: Cell<u32> = const { Cell::new(0) };
        static REVERT: Cell<u32> = const { Cell::new(0) };
        static RAISE: Cell<u32> = const { Cell::new(0) };
    }
    fn bump(c: &'static std::thread::LocalKey<Cell<u32>>) {
        c.with(|c| c.set(c.get() + 1));
    }
    fn get(c: &'static std::thread::LocalKey<Cell<u32>>) -> u32 {
        c.with(|c| c.get())
    }

    #[test]
    fn mmcss_success_sets_priority_and_reverts_once() {
        static API: ThreadApi = ThreadApi {
            register: || {
                bump(&REG);
                0x1234
            },
            set_high: |h| {
                assert_eq!(h, 0x1234);
                bump(&HIGH);
                true
            },
            revert: |h| {
                assert_eq!(h, 0x1234);
                bump(&REVERT);
            },
            raise: || {
                bump(&RAISE);
                true
            },
        };
        let g = promote_with(&API);
        assert_eq!(g.status(), ThreadPriority::Mmcss);
        assert_eq!((get(&REG), get(&HIGH), get(&RAISE), get(&REVERT)), (1, 1, 0, 0));
        drop(g);
        assert_eq!(get(&REVERT), 1, "drop에서 정확히 한 번 해제");
    }

    #[test]
    fn mmcss_priority_failure_keeps_registration() {
        static API: ThreadApi = ThreadApi {
            register: || 7,
            set_high: |_| false,
            revert: |_| bump(&REVERT),
            raise: || panic!("등록에 성공했으면 대체 경로를 타지 않는다"),
        };
        let g = promote_with(&API);
        assert_eq!(g.status(), ThreadPriority::Mmcss);
        drop(g);
        assert_eq!(get(&REVERT), 1);
    }

    #[test]
    fn mmcss_failure_falls_back_without_revert() {
        static API: ThreadApi = ThreadApi {
            register: || 0,
            set_high: |_| panic!("핸들 없이 우선순위를 설정하면 안 됨"),
            revert: |_| bump(&REVERT),
            raise: || {
                bump(&RAISE);
                true
            },
        };
        let g = promote_with(&API);
        assert_eq!(g.status(), ThreadPriority::Elevated);
        drop(g);
        assert_eq!((get(&RAISE), get(&REVERT)), (1, 0), "등록 실패 시 해제를 부르지 않음");
    }

    #[test]
    fn mmcss_and_fallback_failure_reports_failed() {
        static API: ThreadApi = ThreadApi { register: || 0, set_high: |_| false, revert: |_| bump(&REVERT), raise: || false };
        let g = promote_with(&API);
        assert_eq!(g.status(), ThreadPriority::Failed);
        drop(g);
        assert_eq!(get(&REVERT), 0);
    }

    #[test]
    fn engine_promotion_switch_disables_and_records() {
        // 전역 스위치를 건드리므로 이 테스트 안에서 원래대로 돌려놓는다. 다른 단위 테스트는 스위치를 읽지 않는다.
        let slot = PrioSlot::default();
        set_engine_promotion(false);
        let g = promote_engine_thread(&slot);
        set_engine_promotion(true);
        assert_eq!(g.status(), ThreadPriority::Disabled);
        assert_eq!(slot.load(), ThreadPriority::Disabled);
        drop(g);
        let g = promote_engine_thread(&slot);
        assert_eq!(slot.load(), g.status());
        assert_ne!(g.status(), ThreadPriority::Disabled);
    }

    // 타이머: 테스트마다 고유한 정적 카운터/호출 기록을 쓴다(병렬 실행 격리).
    macro_rules! timer_fixture {
        ($refs:ident, $begins:ident, $ends:ident, $api:ident, $ok:expr) => {
            static $refs: TimerRefs = TimerRefs::new();
            static $begins: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            static $ends: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            static $api: TimerApi = TimerApi {
                begin: |ms| {
                    assert_eq!(ms, 1);
                    $begins.fetch_add(1, Ordering::SeqCst);
                    $ok
                },
                end: |ms| {
                    assert_eq!(ms, 1);
                    $ends.fetch_add(1, Ordering::SeqCst);
                },
            };
        };
    }

    #[test]
    fn timer_begin_end_pairs_across_repeated_and_overlapping_engines() {
        timer_fixture!(REFS, BEGINS, ENDS, API, true);
        let counts = || (BEGINS.load(Ordering::SeqCst), ENDS.load(Ordering::SeqCst));
        // 시작·정지 반복
        for i in 1..=3 {
            let t = TimerResolution::acquire_with(&REFS, &API);
            assert!(t.active());
            assert_eq!(counts(), (i, i - 1));
            drop(t);
            assert_eq!(counts(), (i, i));
        }
        // 겹치는 두 엔진: 첫 시작에서만 begin, 마지막 정지에서만 end
        let a = TimerResolution::acquire_with(&REFS, &API);
        let b = TimerResolution::acquire_with(&REFS, &API);
        assert_eq!(counts(), (4, 3));
        drop(a);
        assert_eq!(counts(), (4, 3), "다른 엔진이 아직 쥐고 있음");
        drop(b);
        assert_eq!(counts(), (4, 4));
        assert_eq!(*REFS.lock(), 0);
    }

    #[test]
    fn timer_begin_failure_never_calls_end() {
        timer_fixture!(REFS, BEGINS, ENDS, API, false);
        let t = TimerResolution::acquire_with(&REFS, &API);
        assert!(!t.active());
        let u = TimerResolution::acquire_with(&REFS, &API);
        assert!(!u.active());
        drop(t);
        drop(u);
        assert_eq!(BEGINS.load(Ordering::SeqCst), 2, "실패하면 다음 엔진이 다시 시도");
        assert_eq!(ENDS.load(Ordering::SeqCst), 0, "성공하지 않은 begin에는 end를 부르지 않음");
        assert_eq!(*REFS.lock(), 0);
    }

    #[cfg(windows)]
    #[test]
    fn real_timer_resolution_pairs() {
        // 실제 winmm: 성공해야 하고 drop으로 놓는다(짝이 깨지면 다음 acquire 카운트가 어긋난다).
        let t = TimerResolution::acquire_with(&TIMER_REFS, &OS_TIMER);
        assert!(t.active());
        drop(t);
    }
}
