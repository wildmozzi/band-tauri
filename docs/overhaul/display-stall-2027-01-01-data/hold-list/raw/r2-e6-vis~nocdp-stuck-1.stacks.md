# r2-e6-vis~nocdp-stuck-1.dmp — 스레드 44개

| 스레드 | tid | 무엇 | 서 있는 곳 |
|---|---|---|---|
| 0 | 30568 | 앱 메인(이벤트 루프) | win32k: 메시지 기다림(이벤트 루프) |
| 10 | 64660 | 감시: 웹뷰 목록 락 | 락 기다림(뮤텍스) |
| 11 | 18856 | 감시: 힙 · 웹뷰 목록 락(쉬는 중) | 기다림(커널 객체) |
| 12 | 41708 | 감시: 힙 · 웹뷰 목록 락(쉬는 중) | 기다림(커널 객체) |
| 14 | 29960 | 감시: 메인 스레드에 부치기 | 기다림(커널 객체) |
| 15 | 64080 | 감시: 메인 스레드에 부치기 | 기다림(커널 객체) |
| 42 | 63152 | 믹스 탭(band-mix-tap) — 보내는 스레드 | 락 기다림(뮤텍스) |
| 43 | 2308 | 실험: 락을 쥔 스레드 | 기다림(커널 객체) |

나머지 스레드(무엇 · 서 있는 곳 → 수):
- tokio · 잠(조건 변수 · park) → 14
- 그 밖 · 기다림(커널 객체) → 6
- 엔진 · 기다림(커널 객체) → 5
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects → 2
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion → 2
- 엔진 · 잠(조건 변수 · park) → 2
- tao 대기 스레드 · win32k: 메시지 기다림(이벤트 루프) → 1
- 그 밖 · 도는 중 또는 그 밖: ntdll!NtGetContextThread → 1
- tokio · 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletionEx → 1
- 그 밖 · win32k: 메시지 기다림(이벤트 루프) → 1
- 엔진 · 도는 중 또는 그 밖: level_probe_app!opus_fft_impl → 1

## 스레드 0 (tid 30568) 앱 메인(이벤트 루프) — win32k: 메시지 기다림(이벤트 루프)
```
win32u!NtUserGetMessage
user32!GetMessageW
level_probe_app!windows::Win32::UI::WindowsAndMessaging::GetMessageW
level_probe_app!tao::platform_impl::platform::event_loop::EventLoop::run_return<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::make_event_handler::closure_env$0<enum2$<tauri::EventLoopMessage>,tauri::app::impl$16::make_run_event_loop_callback::closure_env$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,band_lib::run::closure_env$2> > >
level_probe_app!tao::platform_impl::platform::event_loop::EventLoop::run<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::make_event_handler::closure_env$0<enum2$<tauri::EventLoopMessage>,tauri::app::impl$16::make_run_event_loop_callback::closure_env$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,band_lib::run::closure_env$2> > >
level_probe_app!tao::event_loop::EventLoop::run<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::make_event_handler::closure_env$0<enum2$<tauri::EventLoopMessage>,tauri::app::impl$16::make_run_event_loop_callback::closure_env$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,band_lib::run::closure_env$2> > >
level_probe_app!tauri_runtime_wry::impl$37::run
level_probe_app!tauri::app::App::run<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,band_lib::run::closure_env$2>
level_probe_app!band_lib::run
level_probe_app!level_probe_app::main
level_probe_app!core::ops::function::FnOnce::call_once
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<void (*)(),tuple$<> >
level_probe_app!main
level_probe_app!invoke_main
level_probe_app!__scrt_common_main_seh
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 1 (tid 53548)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 2 (tid 4800)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 3 (tid 64900)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 4 (tid 38960) tao 대기 스레드 — win32k: 메시지 기다림(이벤트 루프)
```
win32u!NtUserGetMessage
user32!GetMessageW
level_probe_app!windows::Win32::UI::WindowsAndMessaging::GetMessageW
level_probe_app!tao::platform_impl::platform::event_loop::wait_thread
level_probe_app!tao::platform_impl::platform::event_loop::impl$3::new::closure$0
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<tao::platform_impl::platform::event_loop::impl$3::new::closure_env$0<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > > >,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<tao::platform_impl::platform::event_loop::impl$3::new::closure_env$0<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > > >,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 5 (tid 62148)  — 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects
```
ntdll!ZwWaitForMultipleObjects
KERNELBASE!WaitForMultipleObjectsEx
combase!CoWaitForMultipleHandles
combase!CLSIDFromString
combase!CLSIDFromString
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 6 (tid 13672)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 7 (tid 37996)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 8 (tid 43016)  — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion
```
ntdll!ZwRemoveIoCompletion
KERNELBASE!GetQueuedCompletionStatus
EmbeddedBrowserWebView!DllCanUnloadNow
EmbeddedBrowserWebView!DllCanUnloadNow
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!DllCanUnloadNow
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 9 (tid 44152)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 10 (tid 64660) 감시: 웹뷰 목록 락 — 락 기다림(뮤텍스)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::mutex::futex::Mutex::lock_contended
level_probe_app!std::sys::sync::mutex::futex::Mutex::lock
level_probe_app!std::sync::poison::mutex::Mutex::lock
level_probe_app!tauri::manager::webview::WebviewManager::webviews_lock<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!tauri::manager::AppManager::get_webview<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!tauri::Manager::get_webview_window<tauri::app::AppHandle<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!band_lib::commands::probe::setup::closure$1<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!alloc::boxed::impl$33::call
level_probe_app!level_probe_app::start_watch::closure$0
level_probe_app!level_probe_app::spawn_probe::closure$0
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<level_probe_app::spawn_probe::closure_env$0<level_probe_app::start_watch::closure_env$0>,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<level_probe_app::spawn_probe::closure_env$0<level_probe_app::start_watch::closure_env$0>,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 11 (tid 18856) 감시: 힙 · 웹뷰 목록 락(쉬는 중) — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!level_probe_app::spawn_probe::closure$0
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<level_probe_app::spawn_probe::closure_env$0<level_probe_app::start_watch::closure_env$1>,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<level_probe_app::spawn_probe::closure_env$0<level_probe_app::start_watch::closure_env$1>,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 12 (tid 41708) 감시: 힙 · 웹뷰 목록 락(쉬는 중) — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!level_probe_app::spawn_probe::closure$0
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<level_probe_app::spawn_probe::closure_env$0<level_probe_app::start_watch::closure_env$2>,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<level_probe_app::spawn_probe::closure_env$0<level_probe_app::start_watch::closure_env$2>,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 13 (tid 26412)  — 도는 중 또는 그 밖: ntdll!NtGetContextThread
```
ntdll!NtGetContextThread
ntdll!RtlVirtualUnwind2
KERNELBASE!RegQueryValueExW
```

## 스레드 14 (tid 29960) 감시: 메인 스레드에 부치기 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!level_probe_app::start_watch::closure$3
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<level_probe_app::start_watch::closure_env$3,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<level_probe_app::start_watch::closure_env$3,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 15 (tid 64080) 감시: 메인 스레드에 부치기 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!level_probe_app::start_watch::closure$4
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<level_probe_app::start_watch::closure_env$4,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<level_probe_app::start_watch::closure_env$4,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 16 (tid 18076) 엔진 — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!parking_lot_core::parking_lot::park::closure$0
level_probe_app!parking_lot_core::parking_lot::with_thread_data
level_probe_app!parking_lot_core::parking_lot::park
level_probe_app!parking_lot::condvar::Condvar::wait_until_internal
level_probe_app!parking_lot::condvar::Condvar::wait_for
level_probe_app!band_engine::diag::impl$3::spawn_recorder::closure$0
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::diag::impl$3::spawn_recorder::closure_env$0<band_lib::commands::impl$2::spawn_recorder::closure_env$0,band_lib::commands::impl$2::spawn_recorder::closure_env$1>,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::diag::impl$3::spawn_recorder::closure_env$0<band_lib::commands::impl$2::spawn_recorder::closure_env$0,band_lib::commands::impl$2::spawn_recorder::closure_env$1>,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 17 (tid 67264) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 18 (tid 38192) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 19 (tid 19896) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 20 (tid 27316) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 21 (tid 1104) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 22 (tid 58776) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 23 (tid 57732) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 24 (tid 46172) tokio — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletionEx
```
ntdll!ZwRemoveIoCompletionEx
KERNELBASE!GetQueuedCompletionStatusEx
level_probe_app!mio::sys::windows::iocp::CompletionPort::get_many
level_probe_app!mio::sys::windows::selector::SelectorInner::select2
level_probe_app!mio::sys::windows::selector::SelectorInner::select
level_probe_app!mio::sys::windows::selector::Selector::select
level_probe_app!mio::poll::Poll::poll
level_probe_app!tokio::runtime::io::driver::Driver::turn
level_probe_app!tokio::runtime::time::Driver::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_driver
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
```

## 스레드 25 (tid 29476) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 26 (tid 3416) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 27 (tid 47256) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 28 (tid 12596) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 29 (tid 59096) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 30 (tid 25812) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait
level_probe_app!std::sync::poison::condvar::Condvar::wait
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park_condvar
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Inner::park
level_probe_app!tokio::runtime::scheduler::multi_thread::park::Parker::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park_internal
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::park
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::Context::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0::closure$0
level_probe_app!tokio::runtime::context::scoped::Scoped::set
level_probe_app!tokio::runtime::context::set_scheduler::closure$0
level_probe_app!std::thread::local::LocalKey::try_with
level_probe_app!std::thread::local::LocalKey::with
level_probe_app!tokio::runtime::context::set_scheduler
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run::closure$0
level_probe_app!tokio::runtime::context::runtime::enter_runtime
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::run
level_probe_app!tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure$0
level_probe_app!tokio::runtime::blocking::task::impl$2::poll
level_probe_app!tokio::runtime::task::core::impl$6::poll::closure$0
level_probe_app!tokio::loom::std::unsafe_cell::UnsafeCell::with_mut
level_probe_app!tokio::runtime::task::core::Core::poll
level_probe_app!tokio::runtime::task::harness::poll_future::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tokio::runtime::task::harness::poll_future
level_probe_app!tokio::runtime::task::harness::Harness::poll_inner
level_probe_app!tokio::runtime::task::harness::Harness::poll
level_probe_app!tokio::runtime::task::raw::poll<tokio::runtime::blocking::task::BlockingTask<tokio::runtime::scheduler::multi_thread::worker::impl$0::launch::closure_env$0>,tokio::runtime::blocking::schedule::BlockingSchedule>
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
```

## 스레드 31 (tid 13972)  — win32k: 메시지 기다림(이벤트 루프)
```
win32u!NtUserMsgWaitForMultipleObjectsEx
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!GetHandleVerifier
EmbeddedBrowserWebView!DllCanUnloadNow
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 32 (tid 55528) tokio — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_optional_timeout
level_probe_app!std::sys::sync::condvar::futex::Condvar::wait_timeout
level_probe_app!tokio::runtime::blocking::pool::InnerImpl::run_worker
level_probe_app!tokio::runtime::blocking::pool::Inner::run
level_probe_app!tokio::runtime::blocking::pool::impl$7::spawn_thread::closure$0
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<tokio::runtime::blocking::pool::impl$7::spawn_thread::closure_env$0,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<tokio::runtime::blocking::pool::impl$7::spawn_thread::closure_env$0,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 33 (tid 67368)  — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion
```
ntdll!ZwRemoveIoCompletion
mswsock!Tcpip6_WSHGetSockaddrType
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 34 (tid 68072) 엔진 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!band_engine::engine::startup::open_audio::closure$0
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::engine::startup::open_audio::closure_env$0,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::engine::startup::open_audio::closure_env$0,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 35 (tid 58344) 엔진 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!band_engine::engine::device::fake::clocked_loop
level_probe_app!band_engine::engine::device::fake::impl$3::open::closure$1
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::engine::device::fake::impl$3::open::closure_env$1,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::engine::device::fake::impl$3::open::closure_env$1,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 36 (tid 13952) 엔진 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!band_engine::engine::device::fake::clocked_loop
level_probe_app!band_engine::engine::device::fake::impl$3::open::closure$3
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::engine::device::fake::impl$3::open::closure_env$3,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::engine::device::fake::impl$3::open::closure_env$3,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 37 (tid 45668) 엔진 — 잠(조건 변수 · park)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::thread_parking::futex::Parker::park_timeout
level_probe_app!std::thread::thread::Thread::park_timeout
level_probe_app!std::thread::functions::park_timeout
level_probe_app!band_engine::engine::backing::feeder::impl$0::spawn::closure$0
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::engine::backing::feeder::impl$0::spawn::closure_env$0,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::engine::backing::feeder::impl$0::spawn::closure_env$0,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 38 (tid 35000) 엔진 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
mswsock!Tcpip6_WSHSetSocketInformation
ws2_32!recvfrom
level_probe_app!std::sys::net::connection::socket::windows::Socket::recv_from_with_flags
level_probe_app!std::sys::net::connection::socket::windows::Socket::recv_from
level_probe_app!std::sys::net::connection::socket::UdpSocket::recv_from
level_probe_app!std::net::udp::UdpSocket::recv_from
level_probe_app!band_engine::net::recv_loop::recv_loop
level_probe_app!band_engine::net::impl$3::start_with_policy::closure$5
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::net::impl$3::start_with_policy::closure_env$5,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::net::impl$3::start_with_policy::closure_env$5,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 39 (tid 18592) 엔진 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!band_engine::net::control_loop::control_loop
level_probe_app!band_engine::net::impl$3::start_with_policy::closure$7
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::net::impl$3::start_with_policy::closure_env$7,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::net::impl$3::start_with_policy::closure_env$7,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 40 (tid 25328) 엔진 — 도는 중 또는 그 밖: level_probe_app!opus_fft_impl
```
level_probe_app!opus_fft_impl
level_probe_app!opus_fft_impl
level_probe_app!clt_mdct_backward_c
level_probe_app!validate_celt_decoder
level_probe_app!celt_decode_with_ec
level_probe_app!opus_decode_native
level_probe_app!opus_decode_native
level_probe_app!opus_decode_float
level_probe_app!opus::Decoder::decode_float
level_probe_app!band_dsp::codec::Decoder::decode
level_probe_app!band_dsp::jitter::conceal::Concealer::decode_packet
level_probe_app!band_dsp::jitter::JitterBuffer::produce_packet
level_probe_app!band_dsp::jitter::JitterBuffer::pop
level_probe_app!band_engine::engine::worker::peer_feed::PeerFeed::service
level_probe_app!band_engine::engine::worker::peer_sources::PeerSources::service
level_probe_app!band_engine::engine::worker::Worker::iterate
level_probe_app!band_engine::engine::worker::impl$2::iterate_counted::closure$0
level_probe_app!band_engine::sys::alloc::counted
level_probe_app!band_engine::engine::worker::Worker::iterate_counted
level_probe_app!band_engine::engine::worker::Worker::run
level_probe_app!band_engine::engine::startup::spawn_worker::closure$1
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::engine::startup::spawn_worker::closure_env$1,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::engine::startup::spawn_worker::closure_env$1,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 41 (tid 39020)  — 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects
```
ntdll!ZwWaitForMultipleObjects
KERNELBASE!WaitForMultipleObjectsEx
crypt32!I_CryptWalkAllLruCacheEntries
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 42 (tid 63152) 믹스 탭(band-mix-tap) — 보내는 스레드 — 락 기다림(뮤텍스)
```
ntdll!ZwWaitForAlertByThreadId
ntdll!RtlWaitOnAddress
KERNELBASE!WaitOnAddress
level_probe_app!std::sys::sync::futex::windows::wait_on_address
level_probe_app!std::sys::sync::futex::windows::futex_wait
level_probe_app!std::sys::sync::mutex::futex::Mutex::lock_contended
level_probe_app!std::sys::sync::mutex::futex::Mutex::lock
level_probe_app!std::sync::poison::mutex::Mutex::lock
level_probe_app!tauri::manager::webview::WebviewManager::webviews_lock<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!tauri::manager::AppManager::get_webview<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!tauri::webview::Webview::is_registered<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!tauri::ipc::channel::impl$5::channel_on::closure$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,enum2$<tauri::ipc::InvokeResponseBody> >
level_probe_app!alloc::boxed::impl$33::call
level_probe_app!tauri::ipc::channel::Channel::send
level_probe_app!band_lib::commands::engine_subscribe_mix::async_fn$0::closure$1::closure$0::closure$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!alloc::boxed::impl$32::call_mut
level_probe_app!level_probe_app::time_chunks::closure$0::closure$0
level_probe_app!level_probe_app::SendLog::timed
level_probe_app!level_probe_app::time_chunks::closure$0
level_probe_app!alloc::boxed::impl$32::call_mut
level_probe_app!band_engine::engine::impl$2::subscribe_mix_with_levels::closure$2
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<band_engine::engine::impl$2::subscribe_mix_with_levels::closure_env$2,ringbuf::wrap::caching::Caching<alloc::sync::Arc<ringbuf::rb::shared::SharedRb<ringbuf::storage::Heap<f32> >,alloc::alloc::Global>,false,true> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<band_engine::engine::impl$2::subscribe_mix_with_levels::closure_env$2,ringbuf::wrap::caching::Caching<alloc::sync::Arc<ringbuf::rb::shared::SharedRb<ringbuf::storage::Heap<f32> >,alloc::alloc::Global>,false,true> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 43 (tid 2308) 실험: 락을 쥔 스레드 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
level_probe_app!tauri::Emitter::emit_filter<tauri::app::AppHandle<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,tuple$<>,band_lib::commands::probe::setup::closure$2::closure_env$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > > >
level_probe_app!band_lib::commands::probe::setup::closure$2<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!alloc::boxed::impl$33::call
level_probe_app!level_probe_app::start_hold::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<level_probe_app::start_hold::closure_env$1,tuple$<> >
level_probe_app!std::sys::backtrace::__rust_begin_short_backtrace<level_probe_app::start_hold::closure_env$1,tuple$<> >
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!std::thread::lifecycle::spawn_unchecked::closure$1
level_probe_app!core::ops::function::FnOnce::call_once<std::thread::lifecycle::spawn_unchecked::closure_env$1<level_probe_app::start_hold::closure_env$1,tuple$<> >,tuple$<> >
level_probe_app!std::sys::thread::windows::impl$0::new::thread_start
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```
