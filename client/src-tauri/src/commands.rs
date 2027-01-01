//! Tauri 커맨드 — 얇은 어댑터 (설계 문서 4절). 로직은 `manager`/`engine`/`net`에 있다.
//!
//! 모든 커맨드는 `async`다. Tauri 2에서 동기 커맨드는 메인(UI) 스레드에서 돌기 때문이다.
//! 블로킹 작업(장치 열기/열거, STUN, 스레드 join)은 `spawn_blocking`으로 옮기고, 엔진 락은
//! 짧게만 잡는다(리뷰 H3). **엔진 슬롯 락(`with_engine`·`stats`·`set_loopback_offset`)이나 디스크를 건드리는 커맨드는 모두
//! `blocking` 안에서 부른다**(P2-24b): 슬롯 락은 다른 커맨드의 `with_engine` 클로저(피어 추가의 약 1.4MB 할당·명령 큐 대기,
//! 믹스 구독 해제의 탭 스레드 join)가 쥔 동안 기다리므로, async 런타임 스레드에서 잡으면 그동안 다른 커맨드·IPC가 밀렸다.
//! 원자값만 쓰는 커맨드(뮤트·모니터·게인·측정 취소)는 그대로 둔다. 시험 `commands::tests::lock_and_io_commands_run_on_blocking_pool`.
//!
//! `engine_subscribe_mix`는 JSON이 아닌 raw 바이트(`InvokeResponseBody::Raw`, f32 LE 인터리브)로 보낸다.
//! 음원 커맨드(P2-38) 가운데 `engine_backing_load_stem`·`engine_backing_convert_push`는 raw 요청 본문을 받고(JSON·base64 없음),
//! `engine_backing_convert_finish`는 raw 응답으로 돌려준다. 음원 커맨드는 모두 `blocking` 안에서 돈다(저장소 락·파일 색인·변환).
//!
//! **엔진에 닿는 길(L5, #309)**: 커맨드는 둘 중 하나로 엔진을 부른다. 슬롯 락 범위나 수명 논리(락 밖 마무리·join·시작/정지 경합·
//! 세대)가 있으면 `EngineManager` 메서드(`record_stop`·`stats`·`start`·`stop` 등), 실행 중인 엔진 하나에 그대로 넘기기만 하면
//! `m.with_engine(|e| e.x(..))`. 관리자에 "그냥 넘기기" 메서드를 새로 만들지 않는다(`record_start`·`record_set_track_names`가 그렇게 정리됐다).

use band_engine::error::{Code, EngineError};
use std::sync::Arc;

use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, JavaScriptChannelId, Request, Response};
use tauri::State;

use band_engine::diag::Diagnostics;
use band_dsp::config::{DriverKind, EngineConfig};
use band_engine::engine::backing::types::{
    BackingAction, BackingControl, BackingConvertProbe, BackingConvertStatus, BackingInfo, BackingPlan, BackingStemInfo, BackingTransport, MAX_CONVERT_CHUNK_BYTES, MAX_STEM_BYTES,
};
use band_engine::engine::measure::{EchoReport, LoopbackReport};
use band_engine::engine::device::select::SystemBackend;
use band_engine::engine::device::types::DeviceInfo;
use band_engine::engine::metronome::plan::{ClickSound, MetronomeConfig, MetronomePlan};
use band_engine::engine::record::sidecar::{RecordOptions, RecordStats, RecordSummary};
use band_engine::engine::levels::MixLevels;
use band_engine::engine::report::EngineStats;
use band_engine::manager::{ConvertWorker, EngineManager};
use band_engine::net::peer::LocalDescriptor;
use band_engine::net::NetOptions;
use band_engine::settings::{RecordDir, RECORD_DIR_FILE};

/// 앱 경로 측정의 끼움 자리 — **시험 전용, `level-probe` 피처 뒤**(배포 빌드·기본 빌드에는 없다. MEASURE.md 11절).
///
/// 측정용 실행 파일(`examples/level_probe_app.rs`)이 앱을 띄우기 전에 `install`로 넣는다. 넣지 않으면(= 보통의 `band.exe`)
/// 피처를 켠 빌드라도 아무것도 바뀌지 않는다. 어댑터는 엔진의 시험 표면(`testing`)을 모른다 — 가짜 장치를 만드는 것도, 시각을
/// 적는 것도 그 실행 파일 쪽 일이고, 여기는 제어 평면 타입(`EngineManager`)과 클로저만 주고받는다.
#[cfg(feature = "level-probe")]
pub mod probe {
    use std::sync::OnceLock;

    use band_engine::engine::levels::MixLevels;
    use band_engine::manager::EngineManager;

    pub type Chunks = Box<dyn FnMut(Vec<u8>) + Send>;
    pub type Levels = Box<dyn FnMut(MixLevels) + Send>;
    /// 앱 메인 스레드(이벤트 루프)에 일을 부친다. 부쳤으면 true.
    pub type RunOnMain = Box<dyn Fn(Box<dyn FnOnce() + Send>) -> bool + Send + Sync>;
    pub type WrapMix = Box<dyn Fn(Chunks, Option<Levels>) -> (Chunks, Option<Levels>) + Send + Sync>;

    pub type PageScript = Box<dyn Fn(&str) -> Option<String> + Send + Sync>;

    /// 앱이 뜬 뒤(창을 만든 뒤) 측정 쪽에 넘기는 손잡이.
    pub struct App {
        pub run_on_main: RunOnMain,
        /// Tauri의 웹뷰 목록 락을 한 번 잡았다 놓는다(`get_webview_window("main")`). 측정 쪽이 걸린 시간을 잰다 —
        /// 큰 채널 메시지(믹스 청크)의 `Channel::send`가 지나는 두 락 가운데 하나다(tauri `ipc/channel.rs` `insert_if`).
        pub touch_webview_list: Box<dyn Fn() + Send + Sync>,
        /// **부른 스레드에서** 웹뷰 목록 락을 그만큼(ms) 쥔다 — 락을 쥐는 실험(MEASURE.md 11절). Tauri 밖에서 그 락을 쥘 길은
        /// `emit_filter`의 필터뿐이다: 필터는 `emit`이 웹뷰 목록 락(과 JS 리스너 표의 락)을 쥔 채 JS 리스너마다 부른다
        /// (tauri `manager/mod.rs` `emit_filter` → `event/listener.rs` `emit_js_filter`). 그래서 페이지가 `level-probe-hold`
        /// 이벤트를 **대상을 정해** 듣고 있어야 한다(대상이 `Any`인 리스너에는 필터를 부르지 않는다). 필터가 불렸으면 true.
        pub hold_webview_list: Box<dyn Fn(u64) -> bool + Send + Sync>,
        /// 부른 스레드에서 그 이름의 이벤트를 모든 대상에 `emit`한다(페이로드 없음).
        pub emit: Box<dyn Fn(&str) + Send + Sync>,
        /// 메인 창의 HWND(없으면 0). 측정 쪽이 `PostMessageW`가 걸리는 시간을 잰다 — `Channel::send`의 마지막 걸음이 그것이다
        /// (`webview.eval` → tao `EventLoopProxy::send_event`).
        pub main_hwnd: Box<dyn Fn() -> isize + Send + Sync>,
    }

    pub struct Hooks {
        /// 기본 엔진(실제 장치) 대신 쓸 엔진. `None`이면 기본 그대로.
        pub manager: Box<dyn Fn() -> Option<EngineManager> + Send + Sync>,
        /// `engine_subscribe_mix`가 엔진에 넘기기 직전의 두 보내기(믹스 청크 · 레벨 묶음)를 감싼다.
        pub wrap_mix: WrapMix,
        /// 앱 `setup`에서 창을 만든 뒤 한 번.
        pub on_setup: Box<dyn Fn(App) + Send + Sync>,
        /// 페이지 읽기가 끝날 때마다(URL). 돌려준 스크립트를 그 페이지에서 실행한다 — 원격 디버깅 없이 기록기를 심는 길.
        pub page_script: PageScript,
    }

    static HOOKS: OnceLock<Hooks> = OnceLock::new();

    /// 앱을 띄우기 전에 한 번. 두 번째부터는 버린다.
    pub fn install(hooks: Hooks) {
        let _ = HOOKS.set(hooks);
    }

    pub(super) fn hooks() -> Option<&'static Hooks> {
        HOOKS.get()
    }

    /// `lib.rs`의 `setup`이 부른다.
    pub(crate) fn setup<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
        let Some(h) = hooks() else { return };
        use std::sync::atomic::{AtomicBool, Ordering};
        use tauri::{Emitter, Manager};
        let (a, b, c, d, e) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());
        (h.on_setup)(App {
            run_on_main: Box::new(move |f| a.run_on_main_thread(f).is_ok()),
            touch_webview_list: Box::new(move || {
                let _ = b.get_webview_window("main");
            }),
            hold_webview_list: Box::new(move |ms| {
                let held = AtomicBool::new(false);
                let _ = c.emit_filter("level-probe-hold", (), |_target| {
                    // 리스너가 여럿이어도 한 번만 잔다
                    if !held.swap(true, Ordering::Relaxed) {
                        std::thread::sleep(std::time::Duration::from_millis(ms.min(10_000)));
                    }
                    true
                });
                held.load(Ordering::Relaxed)
            }),
            emit: Box::new(move |event| {
                let _ = d.emit(event, ());
            }),
            main_hwnd: Box::new(move || {
                #[cfg(windows)]
                let hwnd = e.get_webview_window("main").and_then(|w| w.hwnd().ok()).map_or(0, |h| h.0 as isize);
                #[cfg(not(windows))]
                let hwnd = {
                    let _ = &e;
                    0
                };
                hwnd
            }),
        });
    }

    /// `lib.rs`의 `on_page_load`가 읽기가 끝났을 때 부른다(메인 스레드).
    pub(crate) fn page_loaded<R: tauri::Runtime>(webview: &tauri::Webview<R>, url: &str) {
        if let Some(js) = hooks().and_then(|h| (h.page_script)(url)) {
            let _ = webview.eval(js);
        }
    }

    /// `src/main.rs`의 첫 줄과 같은 일(올릴 파일 변환 작업자 — 엔진이 실행 파일을 그 인자로 다시 띄운다). 측정용 실행 파일도
    /// 같은 엔진을 쓰므로 `main` 첫 줄에서 부른다.
    pub fn run_convert_worker_if_asked() {
        if std::env::args_os().nth(1).is_some_and(|a| a == band_engine::manager::CONVERT_WORKER_ARG) {
            std::process::exit(band_engine::manager::convert_worker_main());
        }
    }
}

#[derive(Clone)]
pub struct EngineState(Arc<EngineManager>);

impl Default for EngineState {
    fn default() -> Self {
        // 자체 WASAPI(독점·저지연 공유) 우선, 실패 시 cpal(P1-0)
        let manager = EngineManager::new(Arc::new(SystemBackend::new()), NetOptions::default());
        // 시험 전용 끼움 자리(`level-probe` 피처 — 배포 빌드에는 없다, 아래 `probe`): 측정용 실행 파일이 넣어 둔 엔진을 쓴다.
        #[cfg(feature = "level-probe")]
        let manager = probe::hooks().and_then(|h| (h.manager)()).unwrap_or(manager);
        // 올릴 파일 변환은 자식 프로세스(이 실행 파일 + 작업자 인자, `main.rs`)에서 — 해독기 panic이 합주 중인 앱을 끝내지 않게.
        // 실행 파일 경로를 모르면(드묾) 같은 프로세스 스레드로 남긴다.
        match ConvertWorker::current_exe() {
            Ok(worker) => manager.set_convert_worker(worker),
            Err(e) => log::warn!("음원 변환 작업자 경로를 알 수 없어 같은 프로세스에서 변환합니다: {e}"),
        }
        Self(Arc::new(manager))
    }
}

impl EngineState {
    /// 실행 중인 엔진을 정지(모든 스레드 join).
    pub fn shutdown(&self) {
        self.0.stop();
    }

    pub fn manager(&self) -> Arc<EngineManager> {
        self.0.clone()
    }

    /// 웹뷰 페이지를 새로 읽기 시작했다(`lib.rs` `on_page_load`, 발굴 3차). 처음 열 때는 엔진이 없어 아무것도 하지 않는다.
    /// 다시 읽었으면(F5·Ctrl+R — 릴리스 WebView2도 브라우저 단축키가 켜져 있다, 웹뷰 프로세스 복구) 앞 페이지가 띄운 엔진은
    /// 새 페이지가 모르는 고아다: 마이크 송신·녹음 쓰기·테스트 모드 강제 모니터가 UI 없이 이어진다. 정지해(녹음은 마무리,
    /// 모니터 설정 복원) 새 페이지가 처음 상태에서 시작하게 한다. 블로킹(join)이므로 UI 스레드가 아닌 곳에서 부른다.
    ///
    /// `gen`은 다시 읽기를 시작한 순간의 세대(`reload_generation`, 메인 스레드에서 바로 뜬다). 새 페이지가 그 뒤 이미 start했으면
    /// 그 엔진은 건드리지 않고, 정지가 먼저면 새 start는 옛 엔진이 장치를 놓을 때까지 기다린다(`EngineManager::stop_if_generation`).
    /// 반환: 실행(또는 시작) 중이던 엔진을 정지했다.
    pub fn stop_orphaned(&self, gen: u64) -> bool {
        let stopped = self.0.stop_if_generation(gen);
        if stopped {
            log::warn!("페이지를 다시 읽었습니다: 앞 페이지가 띄운 오디오 엔진을 정지했습니다(녹음 중이었으면 마무리)");
        }
        stopped
    }

    /// 웹뷰 페이지를 새로 읽기 시작했다: 관객 PA 값과 "관객 소리 듣기"를 기본값으로 돌린다(P2-30). 엔진 재시작 사이에 남는 설정인데
    /// 새 페이지는 그 값을 모른다 — 듣는 중이 켜진 채 남으면 화면은 꺼짐인데 개인 믹스·메트로놈이 안 들린다. 원자값만 쓰므로(락 없음)
    /// 메인 스레드에서 바로 부른다: 새 페이지가 값을 넣기 전에 끝난다. 피어별 PA 값은 `stop_orphaned`가 정지하는 엔진과 함께 사라진다.
    pub fn reset_pa_on_reload(&self) {
        self.0.controls().reset_pa();
    }

    /// 지금 세대(`stop_orphaned`에 넘긴다). 슬롯 락만 잠깐 잡는다 — 메인 스레드에서 불러도 된다.
    pub fn reload_generation(&self) -> u64 {
        self.0.start_generation()
    }
}

/// 진단 타임라인(P2-5). 기록 스레드는 `lib.rs` setup에서 띄운다.
#[derive(Clone, Default)]
pub struct DiagState(Arc<Diagnostics>);

impl DiagState {
    /// 기록 스레드에는 엔진 스냅샷 함수와 정지한 엔진의 연결 이벤트 함수만 넘긴다(`diag`는 `manager`를 모른다, 엔진 ⑤).
    pub fn spawn_recorder(&self, engine: Arc<EngineManager>) -> std::io::Result<()> {
        let e2 = engine.clone();
        self.0.spawn_recorder(move || engine.snapshot(), move || e2.take_ended_conn()).map(|_| ())
    }

    pub fn shutdown(&self) {
        self.0.shutdown();
    }
}

/// 커맨드 경계의 오류(설계 문서 4절 "오류 코드"): IPC로 나가는 `Err`에는 **늘 코드가 있다**. 엔진 안의 `Result<_, String>`이
/// 코드 없는 문장을 내면(새로 생긴 경로·놓친 곳) 여기서 `engine-internal`로 감싸고 경고 로그를 남긴다 — 진단 로그로 찾아 제 코드를
/// 붙인다(#309 H1 리뷰 M1). 직렬화는 `"코드: 설명"` 문자열 하나(계약 그대로).
#[derive(Debug, PartialEq, Eq)]
pub struct IpcError(String);

impl From<String> for IpcError {
    fn from(e: String) -> Self {
        if Code::of(&e).is_some() {
            return IpcError(e);
        }
        if let Some(skipped) = UNCODED_WARN.admit(warn_site(&e), uncoded_now_ms()) {
            let more = if skipped > 0 { format!(" (앞 {UNCODED_WARN_EVERY_MS} ms 안에 같은 경고 {skipped}개 생략)") } else { String::new() };
            log::warn!("코드 없는 엔진 오류가 커맨드 경계에 닿음(engine-internal로 보냄): {e}{more}");
        }
        IpcError(Code::EngineInternal.err(e).into())
    }
}

/// 무코드 오류 경고의 간격(#346 Low). 화면이 같은 커맨드를 되풀이하면(통계 폴링·재시도) 같은 경고가 진단 로그를 덮는다 —
/// **오류 자리별로** 이 간격에 한 번만 쓰고 그사이 건너뛴 수를 다음 줄에 붙인다. 자리가 따로라 되풀이되는 오류 하나가
/// 드문 다른 오류를 가리지 않는다(#355 리뷰 M1). 커맨드 경계(제어 평면)라 RT 경로와 무관하다(락을 써도 된다).
const UNCODED_WARN_EVERY_MS: u64 = 10_000;
/// 따로 세는 자리 수. 넘치면 가장 오래 전에 찍은 자리를 비운다(그 자리는 다음에 곧바로 찍힌다 — 가리는 쪽이 아니다).
const UNCODED_WARN_SITES: usize = 16;
static UNCODED_WARN: WarnLimiter<UNCODED_WARN_SITES> = WarnLimiter::new(UNCODED_WARN_EVERY_MS);

fn uncoded_now_ms() -> u64 {
    static T0: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    T0.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64
}

/// 오류 자리: 첫 `:` 앞(엔진 문장은 "무엇 실패: 사유" 꼴 — 사유의 경로·숫자는 매번 다를 수 있다), 없으면 앞 48글자. 해시로 줄인다.
fn warn_site(e: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let head = e.split(':').next().unwrap_or(e);
    let head: String = head.chars().take(48).collect();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    head.hash(&mut h);
    h.finish()
}

/// 자리별 로그 속도 제한: 자리마다 `every_ms`에 한 번 통과, 통과하면 그 자리에서 그사이 막힌 수를 돌려준다.
/// 고정 크기 표(할당 없음)와 짧은 락 하나 — 커맨드 경계에서만 부른다.
struct WarnLimiter<const N: usize> {
    every_ms: u64,
    /// (자리, 마지막으로 통과한 시각, 건너뛴 수) — `None`은 빈 칸
    sites: std::sync::Mutex<[Option<(u64, u64, u64)>; N]>,
}

impl<const N: usize> WarnLimiter<N> {
    const fn new(every_ms: u64) -> Self {
        Self { every_ms, sites: std::sync::Mutex::new([None; N]) }
    }

    fn admit(&self, site: u64, now_ms: u64) -> Option<u64> {
        let mut sites = self.sites.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(slot) = sites.iter_mut().flatten().find(|s| s.0 == site) {
            if now_ms.saturating_sub(slot.1) < self.every_ms {
                slot.2 += 1;
                return None;
            }
            let skipped = std::mem::take(&mut slot.2);
            slot.1 = now_ms;
            return Some(skipped);
        }
        // 처음 보는 자리: 빈 칸, 없으면 가장 오래 전에 찍은 칸을 쓴다
        let at = sites.iter().position(Option::is_none).unwrap_or_else(|| (0..N).min_by_key(|&i| sites[i].map_or(0, |s| s.1)).unwrap_or(0));
        sites[at] = Some((site, now_ms, 0));
        Some(0)
    }
}

impl From<EngineError> for IpcError {
    fn from(e: EngineError) -> Self {
        IpcError(e.into())
    }
}

impl From<IpcError> for String {
    fn from(e: IpcError) -> String {
        e.0
    }
}

impl serde::Serialize for IpcError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.0)
    }
}

/// 커맨드 결과. 모든 `#[tauri::command]`의 오류 형은 이것이다(`commands_return_coded_errors`가 본다).
pub type Ipc<T> = Result<T, IpcError>;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Ipc<T> {
    let r = tauri::async_runtime::spawn_blocking(f).await.map_err(|e| Code::EngineInternal.err(format!("작업 실패: {e}")))?;
    Ok(r?)
}

#[tauri::command]
pub async fn engine_list_devices(state: State<'_, EngineState>) -> Ipc<Vec<DeviceInfo>> {
    let m = state.0.clone();
    blocking(move || m.backend().list_devices().map_err(|e| Code::DeviceListFailed.or(e))).await
}

/// 이 빌드가 지원하는 드라이버(P2-7). 기본 배포본은 `asio` 피처 없이 빌드되어 ASIO가 빠진다.
#[tauri::command]
pub fn engine_supported_drivers() -> Vec<DriverKind> {
    DriverKind::supported()
}

#[tauri::command]
pub async fn engine_start(
    state: State<'_, EngineState>,
    config: EngineConfig,
    peer_id: String,
) -> Ipc<LocalDescriptor> {
    let m = state.0.clone();
    blocking(move || m.start(config, peer_id)).await
}

#[tauri::command]
pub async fn engine_stop(state: State<'_, EngineState>) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || {
        m.stop();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn engine_test_start(state: State<'_, EngineState>, config: EngineConfig) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.start_monitor_only(config)).await
}

#[tauri::command]
pub async fn engine_test_stop(state: State<'_, EngineState>) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || {
        m.stop_monitor_only();
        Ok(())
    })
    .await
}

/// 피어 추가(설계 4절). `entry_lead_ms`(선택): 내 입장(연주 시작) → 이 호출까지(ms) — 내가 시작할 때 이미 있던 연주자에만 온다(그 밖은 None). 진단
/// 타임라인에만 남는다(GOAL 3-3 판정 근거). 옛 클라이언트는 보내지 않는다. `pa`(선택): 이 피어의 관객 PA 처음 값(P2-30) — 방송 담당이
/// 피어를 붙일 때 같이 넘겨, 붙은 직후 기본값(0 dB)으로 관객에게 나가는 순간을 없앤다.
#[tauri::command]
pub async fn engine_add_peer(
    state: State<'_, EngineState>,
    peer_id: String,
    descriptor: LocalDescriptor,
    entry_lead_ms: Option<f32>,
    pa: Option<PeerPa>,
) -> Ipc<()> {
    let m = state.0.clone();
    let pa = pa.map(|p| (p.gain, p.muted, p.pan.unwrap_or(0.0)));
    blocking(move || m.with_engine(|e| e.add_peer_with_pa(peer_id, &descriptor, entry_lead_ms, pa))).await
}

/// `engine_add_peer`의 `pa`: 이 피어의 관객 PA 처음 값(P2-30, 설계 4절). `engine_set_pa_gain`과 같은 뜻·범위.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerPa {
    pub gain: f32,
    pub muted: bool,
    #[serde(default)]
    pub pan: Option<f32>,
}

/// 릴레이 설정(설계 4절). 서버의 `relay-token { token, addr }`을 받을 때마다(최초·갱신) 부른다. `null`이면 해제.
/// 토큰은 `engine_start`가 만든 ssrc에 묶이므로 시작 인자가 아니라 별도 커맨드다.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayArgs {
    /// 릴레이 `host:port`(DNS 이름 가능, IPv4로 해석)
    pub addr: String,
    /// base64url 릴레이 토큰
    pub token: String,
    /// 토큰 남은 수명(초, 서버 발급 시각 기준 = `expiresAt - serverNow`). 엔진은 받은 시각 + 이 값으로 만료를
    /// 판단한다(클라이언트 시계 오차 무관, PR #10 M1). 없으면 로컬 시계로 계산.
    #[serde(default)]
    pub expires_in_sec: Option<u64>,
    /// 토큰별 Bind MAC 키(base64url 32B, relay-design 2.1.1). 있으면 RelayBind에 MAC을 붙인다(옛 서버는 없음).
    #[serde(default)]
    pub bind_key: Option<String>,
}

#[tauri::command]
pub async fn engine_set_relay(state: State<'_, EngineState>, relay: Option<RelayArgs>) -> Ipc<()> {
    let m = state.0.clone();
    // DNS 조회가 블로킹이므로 블로킹 스레드에서(주소 유지 규칙 M3는 `EngineManager::set_relay`)
    blocking(move || match relay {
        None => m.clear_relay(),
        Some(r) => m.set_relay(&r.addr, &r.token, r.expires_in_sec.map(std::time::Duration::from_secs), r.bind_key.as_deref()),
    })
    .await
}

#[tauri::command]
pub async fn engine_remove_peer(state: State<'_, EngineState>, peer_id: String) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.with_engine(|e| e.remove_peer(&peer_id))).await
}

#[tauri::command]
pub async fn engine_set_peer_gain(
    state: State<'_, EngineState>,
    peer_id: String,
    gain: f32,
    muted: bool,
    pan: Option<f32>,
) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.with_engine(|e| e.set_peer_gain(&peer_id, gain, muted, pan))).await
}

/// 관객 PA(관람 방송 전용 믹스, P2-30)에서 연주자 한 명의 음량·음소거·좌우(설계 4절). `peer_id`가 null이면 내 입력
/// (엔진이 꺼져 있어도 된다). 개인 믹서(`engine_set_peer_gain`)와 따로 둔 값이다.
#[tauri::command]
pub async fn engine_set_pa_gain(
    state: State<'_, EngineState>,
    peer_id: Option<String>,
    gain: f32,
    muted: bool,
    pan: Option<f32>,
) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.set_pa_gain(peer_id.as_deref(), gain, muted, pan)).await
}

/// 관객 PA 전체 음량(0..4, 기본 1, 엔진 재시작 간 유지).
#[tauri::command]
pub async fn engine_set_pa_master(state: State<'_, EngineState>, gain: f32) -> Ipc<()> {
    state.0.set_pa_master(gain);
    Ok(())
}

/// "관객 소리 듣기": 켜면 내 장치 출력이 관객 PA 믹스가 된다(개인 믹스·클릭·음원 제외, 짧은 크로스페이드).
#[tauri::command]
pub async fn engine_set_pa_monitor(state: State<'_, EngineState>, enabled: bool) -> Ipc<()> {
    state.0.set_pa_monitor(enabled);
    Ok(())
}

/// 관객 PA 값을 모두 기본값으로 하고 "관객 소리 듣기"를 끈다(연주 중단·방송 담당에서 내려올 때). 엔진이 꺼져 있어도 된다.
#[tauri::command]
pub async fn engine_reset_pa(state: State<'_, EngineState>) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || {
        m.reset_pa();
        Ok(())
    })
    .await
}

/// 피어와의 안전 번호(5자리×4). 두 연주자가 같은 숫자를 보면 시그널링 서버가 키를 바꿔치기하지 않은 것이다.
#[tauri::command]
pub async fn engine_safety_code(state: State<'_, EngineState>, peer_id: String) -> Ipc<String> {
    let m = state.0.clone();
    blocking(move || m.with_engine(|e| e.safety_code(&peer_id))).await
}

/// 지터 버퍼 '저지연(0) ↔ 안정(1)' 프로필을 실행 중에 바꾼다(P1-5). 다음 `engine_start`에는 `EngineConfig.jitterProfile`을 쓴다.
#[tauri::command]
pub async fn engine_set_jitter_profile(state: State<'_, EngineState>, profile: f32) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.with_engine(|e| e.set_jitter_profile(profile))).await
}

#[tauri::command]
pub async fn engine_set_input_muted(state: State<'_, EngineState>, muted: bool) -> Ipc<()> {
    state.0.set_input_muted(muted);
    Ok(())
}

#[tauri::command]
pub async fn engine_set_monitor(state: State<'_, EngineState>, enabled: bool, gain: f32) -> Ipc<()> {
    state.0.set_monitor(enabled, gain);
    Ok(())
}

#[tauri::command]
pub async fn engine_set_master_gain(state: State<'_, EngineState>, gain: f32) -> Ipc<()> {
    state.0.set_master_gain(gain);
    Ok(())
}

/// 공유 메트로놈 계획(P2-3). 방장은 `refPeerId` 없이(시작 시각을 비우면 지금 + 1초), 다른 연주자는
/// 방장 엔진 peerId와 방장이 알린 `startUs`로 부른다. 적용된 계획을 돌려준다(방장은 이것을 방에 알린다).
#[tauri::command]
pub async fn engine_set_metronome(state: State<'_, EngineState>, metronome: MetronomeConfig) -> Ipc<MetronomePlan> {
    let m = state.0.clone();
    blocking(move || m.with_engine(|e| e.set_metronome(metronome))).await
}

/// 메트로놈 클릭 볼륨·뮤트(로컬 전용, 엔진 재시작 간 유지).
#[tauri::command]
pub async fn engine_set_metronome_gain(state: State<'_, EngineState>, gain: f32, muted: bool) -> Ipc<()> {
    state.0.set_metronome_gain(gain, muted);
    Ok(())
}

/// 메트로놈 클릭 소리·첫 박 강조(P2-31, 로컬 전용, 엔진 재시작 간 유지).
#[tauri::command]
pub async fn engine_set_metronome_sound(state: State<'_, EngineState>, sound: ClickSound, accent: bool) -> Ipc<()> {
    state.0.set_metronome_sound(sound, accent);
    Ok(())
}

/// 메트로놈 숨은 출력 지연 보정용 루프백 보정값(PR #34 M2(a)). `offsetMs` = `engine_measure_loopback` 결과의 `offsetMs`.
/// 루프백 측정이 정상이면 엔진이 자동으로 기억하므로, 앱이 저장해 둔 값을 다시 넣거나 끌 때(null) 쓴다.
#[tauri::command]
pub async fn engine_set_loopback_offset(state: State<'_, EngineState>, offset_ms: Option<f64>) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.set_loopback_offset(offset_ms)).await
}

#[tauri::command]
pub async fn engine_stats(state: State<'_, EngineState>) -> Ipc<EngineStats> {
    let m = state.0.clone();
    blocking(move || Ok(m.stats())).await
}

/// 하드웨어 루프백 지연 측정(P1-1). 실행 중인 엔진(보통 테스트 모드)에서 출력 → 입력 케이블로 왕복을 잰다.
/// 측정 동안 장치 출력은 자극(처프)만 낸다. `runs` 기본 8(1..=20).
#[tauri::command]
pub async fn engine_measure_loopback(state: State<'_, EngineState>, runs: Option<u32>) -> Ipc<LoopbackReport> {
    let m = state.0.clone();
    blocking(move || m.measure_loopback(runs.unwrap_or(8))).await
}

/// 에코 모드 동의/해제(에코하는 쪽). 켜기는 그 피어가 에코를 요청 중일 때만 된다(양측 합의).
#[tauri::command]
pub async fn engine_set_echo_mode(state: State<'_, EngineState>, peer_id: String, enabled: bool) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.with_engine(|e| e.set_echo_mode(&peer_id, enabled))).await
}

/// 에코 피어 측정(측정하는 쪽). 그 피어에게 에코를 요청하고 동의를 `waitMs`(기본 30000)까지 기다린 뒤
/// 클릭 `runs`개(기본 8)로 네트워크 포함 왕복을 잰다.
#[tauri::command]
pub async fn engine_measure_echo_peer(
    state: State<'_, EngineState>,
    peer_id: String,
    runs: Option<u32>,
    wait_ms: Option<u64>,
) -> Ipc<EchoReport> {
    let m = state.0.clone();
    let wait = std::time::Duration::from_millis(wait_ms.unwrap_or(30_000).min(120_000));
    blocking(move || m.measure_echo(&peer_id, runs.unwrap_or(8), wait)).await
}

/// 진행 중인 측정 취소.
#[tauri::command]
pub async fn engine_cancel_measure(state: State<'_, EngineState>) -> Ipc<()> {
    state.0.cancel_measure();
    Ok(())
}

// ── 음원 함께 재생(P2-38, 설계 문서 1.6절·4절) ──

/// 요청 본문의 바이트. `max`바이트를 넘으면 **복사·디코드하기 전에** 거부한다(#300 리뷰 L2 — 본문은 IPC가 든 것과
/// 여기서 만드는 사본으로 잠깐 두 벌이다).
///
/// 보통은 raw 본문이다. 웹뷰의 `ipc:` 요청이 한 번이라도 실패하면 Tauri는 그 페이지가 끝날 때까지 postMessage로만 보내고, 거기서는
/// raw 본문이 숫자 배열 JSON이 된다(#300 리뷰 L6). 그때 앱(`backingEngine.ts`)은 `{ base64 }`를 보낸다. 숫자 배열은 받지 않고
/// `backing-raw-required`로 거부한다 — 앱이 이 code를 보고 base64로 바꾼다.
fn body_bytes(body: &InvokeBody, max: usize) -> Result<Vec<u8>, String> {
    use base64::Engine as _;
    let too_large = |len: usize| Code::BackingTooLarge.err(format!("본문 {len}바이트({max}바이트까지)")).into();
    match body {
        InvokeBody::Raw(bytes) if bytes.len() > max => Err(too_large(bytes.len())),
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(json) => {
            let Some(text) = json.get("base64").and_then(|v| v.as_str()) else {
                return Err(Code::BackingRawRequired.err("raw 본문이나 base64가 필요합니다").into());
            };
            // 채움 문자(=)를 뺀 글자 4개가 3바이트
            let len = text.trim_end_matches('=').len() * 3 / 4;
            if len > max {
                return Err(too_large(len));
            }
            base64::engine::general_purpose::STANDARD.decode(text).map_err(|e| Code::BackingInvalid.err(format!("base64 본문({e})")).into())
        }
    }
}

/// 요청 머리글 값(ASCII).
fn header(request: &Request<'_>, name: &str) -> Result<String, String> {
    request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string).ok_or_else(|| Code::BackingInvalid.err(format!("머리글 {name}이 없습니다")).into())
}

/// 적재 시작(이전 곡·진행 중 적재는 버린다). 엔진이 꺼져 있어도 된다.
#[tauri::command]
pub async fn engine_backing_begin(state: State<'_, EngineState>, track_id: String, stems: Vec<BackingStemInfo>, duration_frames: u64) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.backing_begin(&track_id, stems, duration_frames)).await
}

/// 스템 하나: raw 본문(파일 바이트), 머리글 `trackId`·`stem`.
#[tauri::command]
pub async fn engine_backing_load_stem(state: State<'_, EngineState>, request: Request<'_>) -> Ipc<()> {
    let (track_id, stem, bytes) = (header(&request, "trackId")?, header(&request, "stem")?, body_bytes(request.body(), MAX_STEM_BYTES as usize)?);
    let m = state.0.clone();
    blocking(move || m.backing_load_stem(&track_id, &stem, bytes)).await
}

/// 색인·검증. 실패하면 적재분을 버리고 에러.
#[tauri::command]
pub async fn engine_backing_commit(state: State<'_, EngineState>, track_id: String) -> Ipc<BackingInfo> {
    let m = state.0.clone();
    blocking(move || m.backing_commit(&track_id)).await
}

/// 재생을 멈추고 메모리를 돌려준다.
#[tauri::command]
pub async fn engine_backing_unload(state: State<'_, EngineState>) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || {
        m.backing_unload();
        Ok(())
    })
    .await
}

/// 계획 적용(재생·정지·이동). 실행 중인 엔진에서만.
#[tauri::command]
pub async fn engine_set_backing_transport(state: State<'_, EngineState>, track_id: String, transport: BackingTransport) -> Ipc<BackingPlan> {
    let m = state.0.clone();
    blocking(move || m.set_backing_transport(&track_id, &transport)).await
}

/// 조작 값 계산(서버에 보낼 위치·시작 시각). 아무것도 바꾸지 않는다. 실행 중인 엔진에서만.
#[tauri::command]
pub async fn engine_plan_backing_transport(
    state: State<'_, EngineState>,
    track_id: String,
    action: BackingAction,
    pos_frames: Option<u64>,
) -> Ipc<BackingControl> {
    let m = state.0.clone();
    blocking(move || m.plan_backing_transport(&track_id, action, pos_frames)).await
}

/// 트랙 켜기/끄기(방 공통 값).
#[tauri::command]
pub async fn engine_set_backing_stems(state: State<'_, EngineState>, track_id: String, on: std::collections::HashMap<String, bool>) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.set_backing_stems(&track_id, &on)).await
}

/// 음원 전체 음량·뮤트·트랙별 음량(로컬 전용, 엔진 재시작 간 유지).
#[tauri::command]
pub async fn engine_set_backing_gain(
    state: State<'_, EngineState>,
    gain: f32,
    muted: bool,
    stems: Option<std::collections::HashMap<String, f32>>,
) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.set_backing_gain(gain, muted, stems.as_ref())).await
}

/// 올릴 파일 변환 시작: 원본 크기(50 MB까지). 변환 번호를 돌려준다 — 아래 커맨드는 모두 그 번호를 받는다(옛 변환이 새 변환을
/// 건드리지 못하게). 엔진이 꺼져 있어도 된다.
#[tauri::command]
pub async fn engine_backing_convert_begin(state: State<'_, EngineState>, source_bytes: u64) -> Ipc<u32> {
    let m = state.0.clone();
    blocking(move || m.backing_convert_begin(source_bytes)).await
}

/// 원본 조각: raw 본문(4 MiB까지), 머리글 `convertId`. 받은 바이트 수. 빈 본문은 머리글 없이 `{ received: 0 }`(raw 확인).
#[tauri::command]
pub async fn engine_backing_convert_push(state: State<'_, EngineState>, request: Request<'_>) -> Ipc<serde_json::Value> {
    let body = body_bytes(request.body(), MAX_CONVERT_CHUNK_BYTES)?;
    let id = if body.is_empty() { 0 } else { convert_id(&request)? };
    let m = state.0.clone();
    blocking(move || m.backing_convert_push(id, &body).map(|received| serde_json::json!({ "received": received }))).await
}

fn convert_id(request: &Request<'_>) -> Result<u32, String> {
    header(request, "convertId")?.parse().map_err(|_| Code::BackingInvalid.err("머리글 convertId가 숫자가 아닙니다").into())
}

/// 다 받은 원본을 열어 모양·품질 경고를 알린다.
#[tauri::command]
pub async fn engine_backing_convert_open(state: State<'_, EngineState>, convert_id: u32) -> Ipc<BackingConvertProbe> {
    let m = state.0.clone();
    blocking(move || m.backing_convert_open(convert_id)).await
}

/// 변환 시작.
#[tauri::command]
pub async fn engine_backing_convert_start(state: State<'_, EngineState>, convert_id: u32) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.backing_convert_start(convert_id)).await
}

/// 진행 상태.
#[tauri::command]
pub async fn engine_backing_convert_status(state: State<'_, EngineState>, convert_id: u32) -> Ipc<BackingConvertStatus> {
    let m = state.0.clone();
    blocking(move || m.backing_convert_status(convert_id)).await
}

/// 변환 결과: raw 응답(Ogg Opus 파일 바이트).
#[tauri::command]
pub async fn engine_backing_convert_finish(state: State<'_, EngineState>, convert_id: u32) -> Ipc<Response> {
    let m = state.0.clone();
    blocking(move || m.backing_convert_finish(convert_id).map(Response::new)).await
}

/// 변환 취소(그 번호가 지금 변환이 아니면 아무것도 하지 않는다).
#[tauri::command]
pub async fn engine_backing_convert_cancel(state: State<'_, EngineState>, convert_id: u32) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || {
        m.backing_convert_cancel(convert_id);
        Ok(())
    })
    .await
}

/// 믹스 구독(설계 4절). `on_levels`(P2-32, 선택)가 있으면 연주자별 레벨 묶음 `MixLevels`(JSON)도 100 ms마다 보낸다.
///
/// `subscription_id`: 부르는 쪽이 정한 이 구독의 번호(0이 아닌 정수 — 0은 인자 오류). `engine_unsubscribe_mix`가 같은 번호로
/// 이 구독만 끝내고, `EngineStats.mixTap.subscriptionId`가 지금 구독의 번호를 보인다.
///
/// `on_levels`의 형: Tauri의 `Channel<T>`는 `Deserialize`가 아니라 커맨드 인자로 `Option<Channel<T>>`를 받을 수 없다
/// (`CommandArg`는 `Channel<T>` 자신과 `Deserialize` 타입에만 구현돼 있다 — tauri 2.12 `ipc/channel.rs`). 그래서 `Deserialize`인
/// 채널 ID(`JavaScriptChannelId`)를 선택 인자로 받아 부른 웹뷰에 붙인다(`channel_on`). 프론트에서 보면 같은 `Channel`이다.
#[tauri::command]
pub async fn engine_subscribe_mix<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    state: State<'_, EngineState>,
    subscription_id: std::num::NonZeroU64,
    on_chunk: Channel<InvokeResponseBody>,
    on_levels: Option<JavaScriptChannelId>,
) -> Ipc<()> {
    let m = state.0.clone();
    let on_levels: Option<Channel<MixLevels>> = on_levels.map(|id| id.channel_on(webview));
    blocking(move || {
        // 엔진 락 안에서는 구독을 **바꾸기만** 한다(`Engine::swap_mix_as`): 새 구독이 선 뒤에야 앞의 구독이 끝나므로, 새 구독이
        // 실패하면(리샘플러 · 스레드 생성) 앞의 구독이 그대로 남는다. 앞의 탭 스레드가 끝나기는 락 **밖에서** 기다린다(보내기에
        // 붙잡혀 있으면 250 ms — 그동안 다른 엔진 커맨드가 서지 않게).
        let old = m.with_engine(|e| {
            let chunks: Box<dyn FnMut(Vec<u8>) + Send> = Box::new(move |bytes| {
                if let Err(err) = on_chunk.send(InvokeResponseBody::Raw(bytes)) {
                    log::warn!("믹스 청크 전송 실패: {err}");
                }
            });
            let levels = on_levels.map(|ch| -> Box<dyn FnMut(MixLevels) + Send> {
                Box::new(move |l| {
                    if let Err(err) = ch.send(l) {
                        log::warn!("레벨 묶음 전송 실패: {err}");
                    }
                })
            });
            // 시험 전용(`probe`): 측정 쪽이 두 보내기를 감싼다(보내는 내용·길은 그대로)
            #[cfg(feature = "level-probe")]
            let (chunks, levels) = match probe::hooks() {
                Some(h) => (h.wrap_mix)(chunks, levels),
                None => (chunks, levels),
            };
            e.swap_mix_as(subscription_id.get(), chunks, levels)
        })?;
        if let Some(old) = old {
            old.wait();
        }
        Ok(())
    })
    .await
}

/// 믹스 구독 해제(설계 4절): 지금 구독의 번호가 `subscription_id`일 때만 끝낸다. 아니면(이미 끝났거나 다른 구독으로 바뀌었다)
/// 아무것도 하지 않고 성공으로 답한다 — 늦게 닿은 해제가 새 구독을 끊지 않는다.
#[tauri::command]
pub async fn engine_unsubscribe_mix(state: State<'_, EngineState>, subscription_id: u64) -> Ipc<()> {
    // 탭 스레드가 끝나기를 기다리므로(상한 있음 — `TapEnding::wait`) 블로킹 스레드에서. 기다리기는 엔진 락 밖에서 한다
    let m = state.0.clone();
    blocking(move || {
        if let Some(ended) = m.with_engine(|e| Ok(e.end_mix_if(subscription_id)))? {
            ended.wait();
        }
        Ok(())
    })
    .await
}

/// 테마 고르기를 알린다(P2-42 ⑥, `crate::theme`). 부른 창의 바탕색을 웹뷰가 지금 그리는 테마(`resolved`)로 바로 바꾸고(크기 바꿀 때
/// 비는 곳), 다음 시작 때 창을 처음부터 그 색으로 만들도록 고른 값(`preference`)을 앱 설정 폴더에 남긴다(부른 순서대로, #361 리뷰 L-3).
/// 저장 실패는 경고 로그만 — 이번 실행은 웹뷰가 이미 그 테마로 그리고 있다.
#[tauri::command]
pub async fn app_set_theme(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    saves: State<'_, crate::theme::ThemeSaves>,
    preference: crate::theme::ThemePreference,
    resolved: crate::theme::ResolvedTheme,
) -> Ipc<()> {
    let ticket = saves.ticket();
    if let Err(e) = window.set_background_color(Some(resolved.color())) {
        log::warn!("창 바탕색을 바꾸지 못함: {e}");
    }
    let Some(path) = crate::theme::file_path(&app) else { return Ok(()) };
    let saved = tauri::async_runtime::spawn_blocking(move || {
        use tauri::Manager;
        app.state::<crate::theme::ThemeSaves>().save_in_order(ticket, &path, preference)
    })
    .await;
    match saved {
        Ok(Ok(_)) => {}
        Ok(Err(e)) => log::warn!("테마 설정을 남기지 못함: {e}"),
        Err(e) => log::warn!("테마 설정 저장 작업 실패: {e}"),
    }
    Ok(())
}

/// 진단 내보내기(P2-5). 저장 대화상자(zip)를 열고, 고른 경로에 진단 zip을 쓴다. 취소하면 `null`.
/// 경로는 Rust 쪽 대화상자에서만 정한다(프론트가 임의 경로를 넘길 수 없다). 내용·마스킹은 `diag::export`.
#[tauri::command]
pub async fn diag_export(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    engine: State<'_, EngineState>,
    diag: State<'_, DiagState>,
) -> Ipc<Option<String>> {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;
    let m = engine.0.clone();
    let d = diag.0.clone();
    blocking(move || {
        // 설정·믹서 헤더 두 곳에서 동시에 눌러도 대화상자는 하나만
        let Some(_busy) = d.begin_export() else {
            return Err(Code::EngineDiagBusy.err("이미 진단을 내보내는 중입니다").into());
        };
        let now = band_engine::sys::time::unix_ms();
        let Some(picked) = app
            .dialog()
            .file()
            // 부모 창에 모달로 붙인다(없으면 Windows에서 앱 뒤나 작업 표시줄에 따로 뜰 수 있다)
            .set_parent(&window)
            .set_title("진단 내보내기")
            .set_file_name(band_engine::diag::export::default_file_name(now))
            .add_filter("zip", &["zip"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = band_engine::diag::export::target_path(picked.into_path().map_err(|e| Code::EngineDiagFailed.err(format!("저장 경로 오류: {e}")))?);
        let info = app.package_info();
        let app_info = band_engine::diag::export::AppInfo { name: info.name.clone(), version: info.version.to_string() };
        let log_dir = app.path().app_log_dir().ok();
        // 장치 열거 → 스냅샷 순서는 ⑤ 이전 `build` 안의 순서 그대로
        let devices = m.backend().list_devices();
        let bytes = band_engine::diag::export::build(m.snapshot(), devices, &d, app_info, log_dir.as_deref(), now).map_err(|e| Code::EngineDiagFailed.err(e))?;
        band_engine::diag::export::write_atomic(&path, &bytes).map_err(|e| Code::EngineDiagFailed.err(format!("진단 파일 저장 실패: {e}")))?;
        log::info!("진단 내보내기 완료");
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
}

/// 녹음 저장 폴더(P2-4). 사용자가 고른 폴더는 앱 설정 폴더의 `recording.json`에 남는다(형식·우선순위는 `settings::RecordDir`).
/// 경로는 Rust 쪽 폴더 대화상자에서만 정한다(프론트가 임의 경로를 넘길 수 없다, `diag_export`와 같은 원칙).
#[derive(Clone)]
pub struct RecordDirState(Arc<RecordDir>);

impl RecordDirState {
    /// 설정 파일 경로(앱 설정 폴더/`recording.json`)를 Tauri에서 찾아 만든다. `lib.rs` setup에서 부른다.
    pub fn new(app: &tauri::AppHandle) -> Self {
        use tauri::Manager;
        Self(Arc::new(RecordDir::new(app.path().app_config_dir().ok().map(|d| d.join(RECORD_DIR_FILE)))))
    }
}

/// 현재 녹음 폴더: 고른 폴더 → 저장된 폴더 → 기본(음악 폴더/Band Recordings).
fn current_record_dir(app: &tauri::AppHandle, dirs: &RecordDirState) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    dirs.0.current(|| {
        let base = app.path().audio_dir().or_else(|_| app.path().document_dir()).map_err(|e| Code::EngineRecordFolderFailed.err(format!("기본 녹음 폴더를 찾을 수 없습니다: {e}")))?;
        Ok(base.join("Band Recordings"))
    })
}

/// 현재 녹음 저장 폴더(고르지 않았으면 기본 폴더).
#[tauri::command]
pub async fn engine_record_folder(app: tauri::AppHandle, dirs: State<'_, RecordDirState>) -> Ipc<String> {
    // 처음 부를 때 설정 파일을 읽는다(디스크 I/O)
    let dirs = dirs.inner().clone();
    blocking(move || current_record_dir(&app, &dirs).map(|p| p.to_string_lossy().into_owned())).await
}

/// `engine_record_pick_folder` 결과. `save_error`: 고른 폴더를 앱 설정에 남기지 못했다(이번 실행 동안은 그 폴더를 쓰지만 다음
/// 실행에는 이전 폴더·기본으로 돌아간다 — 프론트가 안내한다, #212).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordFolderPick {
    pub folder: String,
    pub save_error: Option<String>,
}

/// 녹음 저장 폴더 고르기(폴더 대화상자). 취소하면 `null`.
#[tauri::command]
pub async fn engine_record_pick_folder(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    dirs: State<'_, RecordDirState>,
) -> Ipc<Option<RecordFolderPick>> {
    use tauri_plugin_dialog::DialogExt;
    let dirs = dirs.inner().clone();
    blocking(move || {
        let cur = current_record_dir(&app, &dirs).ok();
        let mut dlg = app.dialog().file().set_parent(&window).set_title("녹음 저장 폴더");
        if let Some(c) = cur.as_ref().filter(|c| c.is_dir()) {
            dlg = dlg.set_directory(c);
        }
        let Some(picked) = dlg.blocking_pick_folder() else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|e| Code::EngineRecordFolderFailed.err(format!("폴더 경로 오류: {e}")))?;
        let save_error = dirs.0.set(path.clone()).err().map(|e| {
            log::warn!("녹음 폴더 설정 저장 실패: {e}");
            e.to_string()
        });
        Ok(Some(RecordFolderPick { folder: path.to_string_lossy().into_owned(), save_error }))
    })
    .await
}

/// 녹음 시작(P2-4). 현재 녹음 폴더 아래 세션 폴더에 트랙별 WAV(내 입력, 피어별, 선택: 믹스)를 쓴다.
#[tauri::command]
pub async fn engine_record_start(
    app: tauri::AppHandle,
    state: State<'_, EngineState>,
    dirs: State<'_, RecordDirState>,
    options: Option<RecordOptions>,
) -> Ipc<RecordStats> {
    let m = state.0.clone();
    let dirs = dirs.inner().clone();
    blocking(move || {
        let dir = current_record_dir(&app, &dirs)?;
        m.with_engine(|e| e.record_start(options.unwrap_or_default(), &dir))
    })
    .await
}

/// 녹음 중 피어 트랙 이름 추가(peerId → 표시 이름). 녹음 중에 들어온 연주자 트랙도 닉네임으로 저장된다.
#[tauri::command]
pub async fn engine_record_set_track_names(
    state: State<'_, EngineState>,
    track_names: std::collections::HashMap<String, String>,
) -> Ipc<()> {
    let m = state.0.clone();
    blocking(move || m.with_engine(|e| e.record_set_track_names(track_names))).await
}

/// 녹음 정지. 파일을 마무리하고 요약(세션 폴더의 `session.json`과 같은 내용)을 돌려준다.
#[tauri::command]
pub async fn engine_record_stop(state: State<'_, EngineState>) -> Ipc<RecordSummary> {
    let m = state.0.clone();
    blocking(move || m.record_stop()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use band_engine::testing::engine::device::fake::{FakeBackend, SourceFn};
    use std::sync::atomic::Ordering;

    /// 발굴 3차: 페이지를 다시 읽으면 앞 페이지가 띄운 엔진(여기서는 테스트 모드 + 녹음)을 정지한다. 녹음은 마무리되고
    /// (session.json), 테스트 모드가 강제로 켠 모니터는 원래 값으로 돌아간다. 엔진이 없으면(처음 열 때) 아무것도 하지 않는다.
    #[test]
    fn page_reload_stops_orphaned_engine_and_finishes_recording() {
        let src: Arc<SourceFn> = Arc::new(|_: u64, _: usize, b: &mut [f32]| b.fill(0.1));
        let state = EngineState(Arc::new(EngineManager::new(Arc::new(FakeBackend::new(48_000, src)), NetOptions::default())));
        let m = state.manager();
        assert!(!state.stop_orphaned(state.reload_generation()), "엔진이 없으면 아무것도 하지 않는다");
        // 관객 PA(P2-30): 앞 페이지가 남긴 듣는 중·PA 값은 다시 읽을 때 기본값으로(엔진이 없어도). 개인 믹서는 그대로.
        m.set_pa_monitor(true);
        m.set_pa_master(2.0);
        m.set_pa_gain(None, 0.5, true, None).unwrap();
        m.set_master_gain(0.5);
        assert!(m.stats().pa_monitor);
        state.reset_pa_on_reload();
        let c = m.controls();
        assert!(!m.stats().pa_monitor && c.pa_master.load() == 1.0 && c.pa_local_lr_gains() == (1.0, 1.0), "PA 설정이 남았다");
        assert_eq!(c.master_gain.load(), 0.5);
        m.set_master_gain(1.0);
        m.set_monitor(false, 1.0);
        m.start_monitor_only(EngineConfig { buffer_size: 128, ..Default::default() }).unwrap();
        assert!(m.controls().monitor_enabled.load(Ordering::Relaxed), "테스트 모드는 모니터를 켠다");
        let dir = std::env::temp_dir().join(format!("band-app-reload-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        let st = m.with_engine(|e| e.record_start(RecordOptions::default(), &dir)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));

        assert!(state.stop_orphaned(state.reload_generation()), "실행 중이던 엔진을 정지했다");
        assert!(m.with_engine(|_| Ok(())).is_err() && !m.is_starting(), "엔진이 남았다");
        assert!(!m.controls().monitor_enabled.load(Ordering::Relaxed), "모니터 설정이 복원되지 않았다");
        assert!(std::path::Path::new(&st.folder).join("session.json").exists(), "녹음이 마무리되지 않았다");
        assert!(!state.stop_orphaned(state.reload_generation()), "두 번째는 할 일이 없다");
        std::fs::remove_dir_all(&dir).ok();
    }

    // 이 시험 실행 파일은 tauri `test` 피처 때문에 comctl32 v6(`TaskDialogIndirect`)를 부른다. 앱 실행 파일은 tauri-build가 매니페스트를
    // 넣지만 시험 실행 파일에는 없어 시작하지 못한다(STATUS_ENTRYPOINT_NOT_FOUND) — 시험 빌드에만 링커 지시로 의존을 적는다.
    #[cfg(all(windows, target_env = "msvc"))]
    std::arch::global_asm!(
        ".section .drectve,\"yn\"",
        ".ascii \" /MANIFESTDEPENDENCY:\\\"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'\\\"\"",
        ".text",
    );

    /// 웹뷰가 부르는 모양 그대로(IPC 요청 → 커맨드 → 응답) 변환 커맨드를 돈다: raw 본문, 빈 본문(앱의 확인용), postMessage 대체
    /// 경로의 숫자 배열 거부, `{ base64 }`. 웹뷰 쪽 `ipc:` 프로토콜과 JS 직렬화는 여기서 돌지 않는다(`backingEngine.test.ts`가 본다).
    #[test]
    fn backing_bodies_round_trip_through_ipc() {
        use base64::Engine as _;
        use tauri::ipc::{CallbackFn, InvokeResponseBody};
        use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};

        let src: Arc<SourceFn> = Arc::new(|_: u64, _: usize, b: &mut [f32]| b.fill(0.0));
        let app = mock_builder()
            .manage(EngineState(Arc::new(EngineManager::new(Arc::new(FakeBackend::new(48_000, src)), NetOptions::default()))))
            .invoke_handler(tauri::generate_handler![
                engine_backing_begin,
                engine_backing_load_stem,
                engine_backing_commit,
                engine_backing_convert_begin,
                engine_backing_convert_push,
                engine_backing_convert_open,
                engine_backing_convert_start,
                engine_backing_convert_status,
                engine_backing_convert_finish
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let call = |cmd: &str, body: InvokeBody, headers: &[(&'static str, &str)]| -> Result<InvokeResponseBody, String> {
            let request = tauri::webview::InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
                body,
                headers: headers.iter().map(|(k, v)| (k.parse::<tauri::http::HeaderName>().unwrap(), v.parse().unwrap())).collect(),
                invoke_key: INVOKE_KEY.to_string(),
            };
            get_ipc_response(&window, request).map_err(|e| e.as_str().unwrap_or_default().to_string())
        };
        let json = |v: serde_json::Value| InvokeBody::Json(v);

        // 확인용 빈 본문: 변환 중이 아니어도 raw가 통했음을 안다
        let idle = call("engine_backing_convert_push", InvokeBody::Raw(vec![]), &[]);
        assert!(!matches!(&idle, Err(e) if e.starts_with("backing-raw-required")), "{idle:?}");

        // 원본: 0.2초 48 kHz 스테레오 16비트 WAV, 앞 절반은 raw·뒤 절반은 base64로
        let frames = 9_600usize;
        let pcm: Vec<u8> = (0..frames * 2).flat_map(|i| (((i as f32 * 0.01).sin() * 6000.0) as i16).to_le_bytes()).collect();
        let mut wav = Vec::new();
        for part in [&b"RIFF"[..], &(36 + pcm.len() as u32).to_le_bytes(), b"WAVEfmt ", &16u32.to_le_bytes(), &1u16.to_le_bytes(), &2u16.to_le_bytes()] {
            wav.extend_from_slice(part);
        }
        for part in [&48_000u32.to_le_bytes()[..], &(48_000u32 * 4).to_le_bytes(), &4u16.to_le_bytes(), &16u16.to_le_bytes(), b"data", &(pcm.len() as u32).to_le_bytes(), &pcm] {
            wav.extend_from_slice(part);
        }
        let (a, b) = wav.split_at(wav.len() / 2);
        let InvokeResponseBody::Json(id) = call("engine_backing_convert_begin", json(serde_json::json!({ "sourceBytes": wav.len() })), &[]).unwrap() else {
            panic!("JSON 응답이 아니다");
        };
        let cid = [("convertId", id.as_str())];
        let with_id = || json(serde_json::json!({ "convertId": id.parse::<u32>().unwrap() }));
        let missing = call("engine_backing_convert_push", InvokeBody::Raw(a.to_vec()), &[]).unwrap_err();
        assert!(missing.starts_with("backing-invalid"), "{missing}");
        let stale = call("engine_backing_convert_push", InvokeBody::Raw(a.to_vec()), &[("convertId", "999")]).unwrap_err();
        assert!(stale.starts_with("backing-stale-convert"), "{stale}");
        call("engine_backing_convert_push", InvokeBody::Raw(a.to_vec()), &cid).unwrap();
        // 받는 중의 확인용 빈 본문은 아무것도 바꾸지 않는다
        call("engine_backing_convert_push", InvokeBody::Raw(vec![]), &[]).unwrap();
        let numbers = call("engine_backing_convert_push", json(serde_json::json!(b)), &cid).unwrap_err();
        assert!(numbers.starts_with("backing-raw-required"), "{numbers}");
        let b64 = |bytes: &[u8]| json(serde_json::json!({ "base64": base64::engine::general_purpose::STANDARD.encode(bytes) }));
        call("engine_backing_convert_push", b64(b), &cid).unwrap();
        let big = call("engine_backing_convert_push", b64(&vec![0u8; MAX_CONVERT_CHUNK_BYTES + 8]), &cid).unwrap_err();
        assert!(big.starts_with("backing-too-large"), "{big}");
        let InvokeResponseBody::Json(probe) = call("engine_backing_convert_open", with_id(), &[]).unwrap() else {
            panic!("JSON 응답이 아니다");
        };
        assert!(probe.contains("\"channels\":2") && probe.contains("\"warning\":null"), "{probe}");
        call("engine_backing_convert_start", with_id(), &[]).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            let InvokeResponseBody::Json(st) = call("engine_backing_convert_status", with_id(), &[]).unwrap() else {
                panic!("JSON 응답이 아니다");
            };
            if st.contains("\"state\":\"finished\"") {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "변환이 끝나지 않는다: {st}");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let InvokeResponseBody::Raw(ogg) = call("engine_backing_convert_finish", with_id(), &[]).unwrap() else {
            panic!("raw 응답이 아니다");
        };
        assert_eq!(&ogg[..4], b"OggS");

        // 만든 파일을 머리글과 함께 다시 싣는다: raw 한 번, base64 한 번(같은 스템은 바꿔 넣는다)
        let begin = serde_json::json!({ "trackId": "t1", "stems": [{ "name": "mix", "bytes": ogg.len() }], "durationFrames": frames });
        call("engine_backing_begin", json(begin), &[]).unwrap();
        let headers = [("trackId", "t1"), ("stem", "mix")];
        call("engine_backing_load_stem", InvokeBody::Raw(ogg.clone()), &headers).unwrap();
        call("engine_backing_load_stem", b64(&ogg), &headers).unwrap();
        let InvokeResponseBody::Json(info) = call("engine_backing_commit", json(serde_json::json!({ "trackId": "t1" })), &[]).unwrap() else {
            panic!("JSON 응답이 아니다");
        };
        assert!(info.contains(&format!("\"durationFrames\":{frames}")), "{info}");
    }

    /// `body[open]`이 `(`일 때 짝 `)`의 위치(괄호 깊이만 센다 — 이 파일의 문자열에는 짝 없는 괄호가 없다).
    fn close_paren(body: &str, open: usize) -> usize {
        let mut depth = 0i32;
        for (i, c) in body[open..].char_indices() {
            match c {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        return open + i;
                    }
                }
                _ => {}
            }
        }
        body.len()
    }

    /// 이름이 `fn `/`async fn ` 뒤에 오는 함수들의 (이름, 본문) — 시그니처는 빼고 `{` 뒤부터 다음 `\n}\n`(또는 들여쓴 `\n    }\n`)까지.
    fn functions(src: &str, marker: &str, indent_end: &str) -> Vec<(String, String)> {
        src.split(marker)
            .skip(1)
            .map(|chunk| {
                let name = chunk.split(['(', '<']).next().unwrap_or("").trim().to_string();
                let body = chunk.split(indent_end).next().unwrap_or(chunk);
                let body = body.split_once('{').map_or(body, |(_, b)| b);
                (name, body.to_string())
            })
            .collect()
    }

    /// P2-24b: async 커맨드 본문에서 엔진 슬롯 락·디스크를 건드리는 호출은 `blocking(..)` 호출의 **괄호 안**에만 온다(소스 검사 —
    /// 새 커맨드가 `state.0.with_engine(..)`을 async 스레드에서 바로 부르면 실패한다). #214 리뷰 L2: 첫 `blocking(` 위치만 보면
    /// `blocking(..).await?; state.0.with_engine(..)`이 통과했다 — 괄호 깊이로 범위를 잰다. 그런 호출을 하는 동기 헬퍼(`fn`)도
    /// 검사 대상 이름에 더한다(한 단계: 헬퍼를 async 스레드에서 부르면 실패).
    #[test]
    fn lock_and_io_commands_run_on_blocking_pool() {
        let src = include_str!("commands.rs").lines().collect::<Vec<_>>().join("\n");
        let body_end = src.find("#[cfg(test)]").unwrap_or(src.len());
        let src = &src[..body_end];
        let mut guarded: Vec<String> =
            ["with_engine(", ".stats()", "set_loopback_offset(", "record_start(", "list_devices(", "dirs.0.current(", "backing_", "set_backing_", "plan_backing_"].iter().map(|s| s.to_string()).collect();
        // `dirs.0.current(`는 녹음 폴더 설정 파일 읽기(디스크). 동기 헬퍼: 최상위 `fn`과 impl 안 `pub fn`(들여쓰기 4칸), `blocking` 자신은 뺀다.
        let helpers: Vec<(String, String)> =
            functions(src, "\nfn ", "\n}\n").into_iter().chain(functions(src, "\n    pub fn ", "\n    }\n")).filter(|(n, _)| n != "blocking").collect();
        for (name, body) in &helpers {
            if guarded.iter().any(|g| body.contains(g.as_str())) {
                guarded.push(format!("{name}("));
            }
        }
        assert!(guarded.iter().any(|g| g == "current_record_dir("), "동기 헬퍼 감지가 깨졌다: {guarded:?}");
        let mut bad = Vec::new();
        let mut checked = 0;
        for (name, body) in functions(src, "pub async fn ", "\n}\n") {
            let ranges: Vec<(usize, usize)> = body
                .match_indices("blocking(")
                .map(|(at, m)| {
                    let open = at + m.len() - 1;
                    (open, close_paren(&body, open))
                })
                .collect();
            for g in &guarded {
                for (at, _) in body.match_indices(g.as_str()) {
                    checked += 1;
                    if !ranges.iter().any(|&(s, e)| s < at && at < e) {
                        bad.push(format!("{name}: {g}"));
                    }
                }
            }
        }
        assert!(checked >= 15, "검사 대상이 너무 적다({checked}) — 소스 형태가 바뀌었으면 시험을 고칠 것");
        assert!(bad.is_empty(), "async 런타임 스레드에서 엔진 락·디스크를 잡는 커맨드: {bad:?}");
    }

    /// 위 소스 검사가 실제로 잡는지: blocking 뒤에 락을 잡는 형태·동기 헬퍼 경유를 넣은 가짜 소스로 같은 판정을 돌린다.
    #[test]
    fn source_check_catches_lock_after_blocking() {
        let body = "\n    let m = state.0.clone();\n    blocking(move || m.stop()).await?;\n    state.0.with_engine(|e| e.x())\n";
        let open = body.find("blocking(").unwrap() + "blocking".len();
        let close = close_paren(body, open);
        let at = body.find("with_engine(").unwrap();
        assert!(at > close, "blocking 괄호 밖의 락 호출을 안으로 보았다");
        let inside = "\n    blocking(move || m.with_engine(|e| e.add((1, 2)))).await\n";
        let open = inside.find("blocking(").unwrap() + "blocking".len();
        let at = inside.find("with_engine(").unwrap();
        assert!(open < at && at < close_paren(inside, open), "괄호 안의 호출을 밖으로 보았다");
    }

    /// 소스에서 `#[tauri::command]`·`#[tauri::command(..)]`(속성 인자 있음, #346 Low) 다음 시그니처를 (이름, 돌려주는 형)으로 모은다.
    fn command_signatures(src: &str) -> Vec<(String, String)> {
        let mut out = Vec::new();
        for (at, m) in src.match_indices("\n#[tauri::command") {
            // `#[tauri::commands]` 같은 다른 이름은 아니다: 바로 뒤가 `]`(인자 없음)이나 `(`(인자 있음)
            if !matches!(src[at + m.len()..].chars().next(), Some(']' | '(')) {
                continue;
            }
            let sig = &src[at..at + src[at..].find('{').expect("시그니처 끝")];
            let name = sig.split("fn ").nth(1).and_then(|t| t.split(['(', '<']).next()).unwrap_or("?").trim().to_string();
            let ret = sig.split_once("->").map_or("", |(_, r)| r.trim());
            out.push((name, ret.to_string()));
        }
        out
    }

    /// #309 H1 리뷰 M1: 모든 커맨드의 오류 형은 `Ipc`(늘 코드가 있다). 새 커맨드가 `Result<_, String>`을 돌려주면 코드 없는 문장이
    /// IPC로 나갈 수 있다 — 소스에서 `#[tauri::command]` 다음 시그니처를 모두 본다. 놓친 형태가 없게 `lib.rs`의
    /// `generate_handler!`에 등록된 커맨드가 모두 여기서 잡혔는지도 본다(#346 Low: 속성 인자가 있으면 못 보던 구멍).
    #[test]
    fn commands_return_coded_errors() {
        let src = include_str!("commands.rs").lines().collect::<Vec<_>>().join("\n");
        let body_end = src.find("#[cfg(test)]").unwrap_or(src.len());
        let sigs = command_signatures(&src[..body_end]);
        // 돌려주는 형: 없음, `Ipc<..>`, 또는 실패하지 않는 값의 허용 목록. 목록을 뒤집어(허용만 통과) `Result` 형 별칭·`Option`·
        // 맨 `String`도 잡는다(#355 리뷰 L2). 실패하지 않는 새 커맨드를 더하면 여기에 그 형을 적는다.
        const INFALLIBLE: &[&str] = &["Vec<DriverKind>"];
        let bad: Vec<_> = sigs.iter().filter(|(_, ret)| !(ret.is_empty() || ret.starts_with("Ipc<") || INFALLIBLE.contains(&ret.as_str()))).map(|(n, r)| format!("{n} -> {r}")).collect();
        assert!(sigs.len() >= 40, "커맨드가 너무 적게 잡혔다({}) — 소스 형태가 바뀌었으면 시험을 고칠 것", sigs.len());
        assert!(bad.is_empty(), "오류 형이 `Ipc`가 아닌 커맨드: {bad:?}");
        let lib = include_str!("lib.rs");
        let handler = &lib[lib.find("generate_handler![").expect("generate_handler!")..];
        let handler = &handler[..handler.find(']').expect("generate_handler! 끝")];
        // 등록 항목은 모두 `commands::` — 다른 모듈의 커맨드는 이 검사가 보지 못하므로 막는다(#355 리뷰 L3)
        let entries: Vec<&str> = handler["generate_handler![".len()..].split(',').map(str::trim).filter(|t| !t.is_empty()).collect();
        let foreign: Vec<_> = entries.iter().filter(|t| !t.starts_with("commands::")).collect();
        assert!(foreign.is_empty(), "commands.rs 밖의 커맨드가 등록됐다(이 검사가 못 본다): {foreign:?}");
        let registered: Vec<&str> = entries.iter().map(|t| t.trim_start_matches("commands::")).collect();
        let missed: Vec<_> = registered.iter().filter(|r| !sigs.iter().any(|(n, _)| n == *r)).collect();
        assert!(registered.len() >= 40 && missed.is_empty(), "등록된 커맨드 중 시그니처 검사가 못 본 것: {missed:?} (등록 {}개)", registered.len());
    }

    /// 위 검사가 속성 인자 있는 커맨드도 본다: 가짜 소스로 같은 판정을 돌린다.
    #[test]
    fn command_signature_scan_sees_attribute_arguments() {
        let src = "\n#[tauri::command]\npub async fn a(x: u32) -> Ipc<()> {\n}\n#[tauri::command(rename_all = \"snake_case\")]\npub async fn b(\n    y: u32,\n) -> Result<(), String> {\n}\n#[tauri::commands]\npub fn not_one() {\n}\n";
        let sigs = command_signatures(src);
        assert_eq!(sigs, vec![("a".to_string(), "Ipc<()>".to_string()), ("b".to_string(), "Result<(), String>".to_string())]);
    }

    /// #346 Low·#355 M1: 무코드 경고는 자리별로 간격에 한 번, 건너뛴 수는 다음 통과 때 넘긴다. 되풀이되는 오류가 다른 오류를
    /// 가리지 않고, 표가 넘쳐도 새 자리는 곧바로 찍힌다.
    #[test]
    fn uncoded_warning_is_rate_limited_per_site() {
        let l = WarnLimiter::<2>::new(1_000);
        let (a, b, c) = (warn_site("소켓 설정 실패: 10048"), warn_site("소켓 설정 실패: 10013"), warn_site("녹음 파일 실패: C:\\x"));
        assert_eq!(a, b, "사유만 다르면 같은 자리");
        assert_ne!(a, c);
        assert_eq!(l.admit(a, 0), Some(0), "첫 경고는 곧바로");
        assert_eq!(l.admit(a, 10), None);
        assert_eq!(l.admit(c, 20), Some(0), "되풀이되는 다른 오류가 창을 차지해도 새 오류는 찍힌다");
        assert_eq!(l.admit(a, 999), None);
        assert_eq!(l.admit(c, 500), None);
        assert_eq!(l.admit(a, 1_000), Some(2), "간격이 지나면 다시, 그 자리에서 건너뛴 수와 함께");
        let d = warn_site("세 번째 자리");
        assert_eq!(l.admit(d, 1_100), Some(0), "표가 차도 새 자리는 곧바로(가장 오래된 c 칸을 씀)");
        assert_eq!(l.admit(a, 1_200), None, "a는 그대로 제한");
        assert_eq!(l.admit(c, 1_300), Some(0), "밀려난 자리는 다시 처음처럼");
        assert_eq!(warn_site(&"가".repeat(100)), warn_site(&format!("{}나", "가".repeat(60))), "콜론 없으면 앞 48글자");
    }

    /// P2-32 계약(설계 4절 `engine_subscribe_mix`): `onLevels`는 선택 인자다. 웹뷰가 부르는 모양 그대로(IPC 요청 → 커맨드) 본다 —
    /// 없이 불러도(지금까지의 앱), `null`이어도, 채널을 줘도 인자 해석을 지나 엔진에 닿고, 채널이 아닌 값은 인자 오류로 거절된다.
    /// 레벨 값 자체는 엔진 시험(`engine::levels::tests`, `tests/loopback.rs`)이 본다.
    #[test]
    fn subscribe_mix_takes_optional_levels_channel() {
        use tauri::ipc::CallbackFn;
        use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};

        let src: Arc<SourceFn> = Arc::new(|_: u64, _: usize, b: &mut [f32]| b.fill(0.1));
        let manager = Arc::new(EngineManager::new(Arc::new(FakeBackend::new(48_000, src)), NetOptions::default()));
        let app = mock_builder()
            .manage(EngineState(manager.clone()))
            .invoke_handler(tauri::generate_handler![engine_subscribe_mix, engine_unsubscribe_mix])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let call = |cmd: &str, args: serde_json::Value| -> Result<(), String> {
            let request = tauri::webview::InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
                body: InvokeBody::Json(args),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            };
            get_ipc_response(&window, request).map(|_| ()).map_err(|e| e.as_str().unwrap_or_default().to_string())
        };
        let shapes = [
            serde_json::json!({ "subscriptionId": 11, "onChunk": "__CHANNEL__:1" }),
            serde_json::json!({ "subscriptionId": 12, "onChunk": "__CHANNEL__:1", "onLevels": null }),
            serde_json::json!({ "subscriptionId": 13, "onChunk": "__CHANNEL__:1", "onLevels": "__CHANNEL__:2" }),
        ];
        // 엔진이 꺼져 있으면: 세 모양 모두 인자 해석을 지나 엔진 오류로 끝난다
        for args in &shapes {
            let e = call("engine_subscribe_mix", args.clone()).unwrap_err();
            assert!(e.starts_with("engine-not-running"), "{args}: {e}");
        }
        // 채널이 아닌 값은 인자 오류(엔진 오류가 아니다)
        for bad in [serde_json::json!(5), serde_json::json!("levels"), serde_json::json!({})] {
            let e = call("engine_subscribe_mix", serde_json::json!({ "subscriptionId": 1, "onChunk": "__CHANNEL__:1", "onLevels": bad })).unwrap_err();
            assert!(!e.starts_with("engine-not-running") && e.contains("onLevels"), "{bad}: {e}");
        }
        // 구독 번호가 없거나 0이면 인자 오류(0은 "구독 없음"이다)
        for bad in [serde_json::json!({ "onChunk": "__CHANNEL__:1" }), serde_json::json!({ "subscriptionId": 0, "onChunk": "__CHANNEL__:1" })] {
            let e = call("engine_subscribe_mix", bad.clone()).unwrap_err();
            assert!(!e.starts_with("engine-not-running") && e.contains("subscriptionId"), "{bad}: {e}");
        }
        let e = call("engine_unsubscribe_mix", serde_json::json!({})).unwrap_err();
        assert!(e.contains("subscriptionId"), "{e}");
        // 엔진이 돌면: 세 모양 모두 구독되고(다시 구독은 교체), 끊을 수 있다
        manager.start_monitor_only(EngineConfig { buffer_size: 128, ..Default::default() }).unwrap();
        for args in &shapes {
            call("engine_subscribe_mix", args.clone()).unwrap_or_else(|e| panic!("{args}: {e}"));
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
        let current = || manager.snapshot().and_then(|s| s.stats.mix_tap).map(|m| m.subscription_id);
        assert_eq!(current(), Some(13), "마지막 구독이 지금 구독이다");
        // 옛 번호 · 모르는 번호의 해제는 성공으로 답하고 아무것도 끝내지 않는다(늦게 닿은 해제가 새 구독을 끊지 않는다)
        for stale in [11, 12, 99] {
            call("engine_unsubscribe_mix", serde_json::json!({ "subscriptionId": stale })).unwrap();
            assert_eq!(current(), Some(13), "{stale}번 해제가 13번 구독을 끝냈다");
        }
        call("engine_unsubscribe_mix", serde_json::json!({ "subscriptionId": 13 })).unwrap();
        assert_eq!(current(), Some(0));
        manager.stop();
    }

    /// P3-22b ⑯(설계 4절 "믹스 구독 번호"): 커맨드는 새 구독이 **선 뒤에야** 앞의 구독을 끝낸다. 새 구독이 실패하면(여기서는 탭
    /// 스레드 생성 실패) 앞의 구독이 그 번호 그대로 남아 계속 보낸다 — 전에는 커맨드가 앞의 구독을 먼저 끝내 구독이 없는 채로 남았다.
    #[test]
    fn failed_subscribe_mix_keeps_the_previous_subscription() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tauri::ipc::CallbackFn;
        use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};

        let src: Arc<SourceFn> = Arc::new(|_: u64, _: usize, b: &mut [f32]| b.fill(0.1));
        let manager = Arc::new(EngineManager::new(Arc::new(FakeBackend::new(48_000, src)), NetOptions::default()));
        let app = mock_builder()
            .manage(EngineState(manager.clone()))
            .invoke_handler(tauri::generate_handler![engine_subscribe_mix])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
        let subscribe = |id: u64| -> Result<(), String> {
            let request = tauri::webview::InvokeRequest {
                cmd: "engine_subscribe_mix".into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }.parse().unwrap(),
                body: InvokeBody::Json(serde_json::json!({ "subscriptionId": id, "onChunk": "__CHANNEL__:1" })),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            };
            get_ipc_response(&window, request).map(|_| ()).map_err(|e| e.as_str().unwrap_or_default().to_string())
        };
        manager.start_monitor_only(EngineConfig { buffer_size: 128, ..Default::default() }).unwrap();
        // 앞의 구독(21)은 엔진 API로 건다: 커맨드의 채널은 시험 웹뷰에서 세어 볼 수 없어 콜백으로 청크를 센다
        let chunks = Arc::new(AtomicUsize::new(0));
        let c = chunks.clone();
        let count: Box<dyn FnMut(Vec<u8>) + Send> = Box::new(move |_| {
            c.fetch_add(1, Ordering::Relaxed);
        });
        manager.with_engine(|e| e.subscribe_mix_as(21, count, None)).unwrap();
        let tap = || manager.snapshot().and_then(|s| s.stats.mix_tap).unwrap();
        let more_chunks = |n: usize| {
            let (seen, t0) = (chunks.load(Ordering::Relaxed), std::time::Instant::now());
            while chunks.load(Ordering::Relaxed) < seen + n && t0.elapsed() < std::time::Duration::from_secs(10) {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            chunks.load(Ordering::Relaxed) >= seen + n
        };
        assert!(more_chunks(5), "21번 구독의 청크가 오지 않는다");

        manager
            .with_engine(|e| {
                e.fail_next_mix_tap_spawn();
                Ok(())
            })
            .unwrap();
        let e = subscribe(22).unwrap_err();
        assert!(e.starts_with("engine-thread-failed"), "{e}");
        assert_eq!((tap().subscription_id, tap().subscribed), (21, true), "실패한 구독이 앞의 구독을 끝냈다");
        assert!(more_chunks(25), "구독 실패 뒤 21번 구독의 청크가 끊겼다");

        // 다음 구독은 평소처럼 바꾼다: 21번으로는 더 보내지 않는다
        subscribe(23).unwrap();
        assert_eq!(tap().subscription_id, 23);
        let total = chunks.load(Ordering::Relaxed);
        std::thread::sleep(std::time::Duration::from_millis(150));
        assert_eq!(chunks.load(Ordering::Relaxed), total, "바뀐 구독(21)으로 더 보냈다");
        assert_eq!(tap().detached, 0);
        manager.stop();
    }

    /// 경계 형 자체: 코드 있는 오류는 그대로, 코드 없는 문장은 `engine-internal`로 감싸고, IPC에는 문자열 하나로 나간다.
    #[test]
    fn ipc_error_always_carries_a_code() {
        let coded = IpcError::from(String::from(Code::MeasureBusy.err("m")));
        assert_eq!(String::from(coded), "measure-busy: m");
        let plain = IpcError::from("소켓 설정 실패: x".to_string());
        assert_eq!(serde_json::to_value(&plain).unwrap(), serde_json::json!("engine-internal: 소켓 설정 실패: x"));
        let joined = tauri::async_runtime::block_on(blocking(|| Err::<(), String>("잘못된 프레임 크기".into()))).unwrap_err();
        assert_eq!(Code::of(&String::from(joined)), Some(Code::EngineInternal));
        let listed = Code::DeviceListFailed.or("호스트 실패".into());
        assert_eq!(Code::of(&listed), Some(Code::DeviceListFailed));
    }
}
