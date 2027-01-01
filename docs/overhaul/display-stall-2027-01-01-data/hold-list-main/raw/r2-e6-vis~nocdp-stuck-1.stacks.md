# r2-e6-vis~nocdp-stuck-1.dmp — 스레드 43개

| 스레드 | tid | 무엇 | 서 있는 곳 |
|---|---|---|---|
| 0 | 67084 | 실험: 락을 쥔 스레드 | 기다림(커널 객체) |
| 10 | 65816 | 감시: 웹뷰 목록 락 | 락 기다림(뮤텍스) |
| 11 | 43284 | 감시: 힙 · 웹뷰 목록 락(쉬는 중) | 기다림(커널 객체) |
| 12 | 49136 | 감시: 힙 · 웹뷰 목록 락(쉬는 중) | 기다림(커널 객체) |
| 14 | 49156 | 감시: 메인 스레드에 부치기 | 기다림(커널 객체) |
| 15 | 41664 | 감시: 메인 스레드에 부치기 | 기다림(커널 객체) |
| 42 | 47404 | 믹스 탭(band-mix-tap) — 보내는 스레드 | 락 기다림(뮤텍스) |

나머지 스레드(무엇 · 서 있는 곳 → 수):
- tokio · 잠(조건 변수 · park) → 14
- 그 밖 · 기다림(커널 객체) → 6
- 엔진 · 기다림(커널 객체) → 6
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects → 2
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion → 2
- 엔진 · 잠(조건 변수 · park) → 2
- tao 대기 스레드 · win32k: 메시지 기다림(이벤트 루프) → 1
- 그 밖 · 도는 중 또는 그 밖: ntdll!NtGetContextThread → 1
- tokio · 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletionEx → 1
- 그 밖 · win32k: 메시지 기다림(이벤트 루프) → 1

## 스레드 0 (tid 67084) 실험: 락을 쥔 스레드 — 기다림(커널 객체)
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
level_probe_app!alloc::boxed::impl$31::call_once
level_probe_app!core::ops::function::FnOnce::call_once<alloc::boxed::Box<dyn$<core::ops::function::FnOnce<tuple$<>,assoc$<Output,tuple$<> > >,core::marker::Send>,alloc::alloc::Global>,tuple$<> >
level_probe_app!alloc::boxed::impl$31::call_once
level_probe_app!tauri_runtime_wry::handle_user_message<enum2$<tauri::EventLoopMessage> >
level_probe_app!tauri_runtime_wry::handle_event_loop
level_probe_app!tauri_runtime_wry::make_event_handler::closure$0
level_probe_app!tao::platform_impl::platform::event_loop::impl$3::run_return::closure$0<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::make_event_handler::closure_env$0<enum2$<tauri::EventLoopMessage>,tauri::app::impl$16::make_run_event_loop_callback::closure_env$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,band_lib::run::closure_env$2> > >
level_probe_app!alloc::boxed::impl$32::call_mut
level_probe_app!tao::platform_impl::platform::event_loop::runner::impl$3::call_event_handler::closure$0
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tao::platform_impl::platform::event_loop::runner::EventLoopRunner::catch_unwind<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > >,tuple$<>,tao::platform_impl::platform::event_loop::runner::impl$3::call_event_handler::closure_env$0<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > > > >
level_probe_app!tao::platform_impl::platform::event_loop::runner::EventLoopRunner::call_event_handler
level_probe_app!tao::platform_impl::platform::event_loop::runner::EventLoopRunner::send_event<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > > >
level_probe_app!tao::platform_impl::platform::event_loop::thread_event_target_callback::closure$0
level_probe_app!core::ops::function::FnOnce::call_once
level_probe_app!core::panic::unwind_safe::impl$25::call_once
level_probe_app!std::panicking::catch_unwind::do_call
level_probe_app!std::panicking::catch_unwind
level_probe_app!std::panic::catch_unwind
level_probe_app!tao::platform_impl::platform::event_loop::runner::EventLoopRunner::catch_unwind
level_probe_app!tao::platform_impl::platform::event_loop::thread_event_target_callback<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > > >
user32!CallWindowProcW
user32!IsWindowUnicode
level_probe_app!windows::Win32::UI::WindowsAndMessaging::DispatchMessageW
level_probe_app!tao::platform_impl::platform::event_loop::EventLoop::run_return<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::make_event_handler::closure_env$0<enum2$<tauri::EventLoopMessage>,tauri::app::impl$16::make_run_event_loop_callback::closure_env$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,band_lib::run::closure_env$2> > >
level_probe_app!tao::platform_impl::platform::event_loop::EventLoop::run<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::make_event_handler::closure_env$0<enum2$<tauri::EventLoopMessage>,tauri::app::impl$16::make_run_event_loop_callback::closure_env$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,band_lib::run::closure_env$2> > >
level_probe_app!tao::event_loop::EventLoop::run<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > >,tauri_runtime_wry::make_event_handler::closure_env$0<enum2$<tauri::EventLoopMessage>,tauri::app::impl$16::make_run_event_loop_callback::closure_env$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> >,band_lib::run::closure_env$2> > >
```

## 스레드 1 (tid 43516)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 2 (tid 11252)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 3 (tid 64548)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 4 (tid 24952) tao 대기 스레드 — win32k: 메시지 기다림(이벤트 루프)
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

## 스레드 5 (tid 50616)  — 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects
```
ntdll!ZwWaitForMultipleObjects
KERNELBASE!WaitForMultipleObjectsEx
combase!CoWaitForMultipleHandles
combase!CLSIDFromString
combase!CLSIDFromString
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 6 (tid 31000)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 7 (tid 47768)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 8 (tid 59216)  — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion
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

## 스레드 9 (tid 44008)  — 기다림(커널 객체)
```
ntdll!NtWaitForWorkViaWorkerFactory
ntdll!TpCallbackMayRunLong
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 10 (tid 65816) 감시: 웹뷰 목록 락 — 락 기다림(뮤텍스)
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

## 스레드 11 (tid 43284) 감시: 힙 · 웹뷰 목록 락(쉬는 중) — 기다림(커널 객체)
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

## 스레드 12 (tid 49136) 감시: 힙 · 웹뷰 목록 락(쉬는 중) — 기다림(커널 객체)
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

## 스레드 13 (tid 58616)  — 도는 중 또는 그 밖: ntdll!NtGetContextThread
```
ntdll!NtGetContextThread
ntdll!RtlVirtualUnwind2
KERNELBASE!RegQueryValueExW
```

## 스레드 14 (tid 49156) 감시: 메인 스레드에 부치기 — 기다림(커널 객체)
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

## 스레드 15 (tid 41664) 감시: 메인 스레드에 부치기 — 기다림(커널 객체)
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

## 스레드 16 (tid 67140) 엔진 — 잠(조건 변수 · park)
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

## 스레드 17 (tid 66888) tokio — 잠(조건 변수 · park)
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

## 스레드 18 (tid 37536) tokio — 잠(조건 변수 · park)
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

## 스레드 19 (tid 10048) tokio — 잠(조건 변수 · park)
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

## 스레드 20 (tid 62380) tokio — 잠(조건 변수 · park)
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

## 스레드 21 (tid 43192) tokio — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletionEx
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

## 스레드 22 (tid 63892) tokio — 잠(조건 변수 · park)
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

## 스레드 23 (tid 45828) tokio — 잠(조건 변수 · park)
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

## 스레드 24 (tid 53572) tokio — 잠(조건 변수 · park)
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

## 스레드 25 (tid 65724) tokio — 잠(조건 변수 · park)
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

## 스레드 26 (tid 32828) tokio — 잠(조건 변수 · park)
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

## 스레드 27 (tid 34492) tokio — 잠(조건 변수 · park)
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

## 스레드 28 (tid 10672) tokio — 잠(조건 변수 · park)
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

## 스레드 29 (tid 3368) tokio — 잠(조건 변수 · park)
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

## 스레드 30 (tid 36084) tokio — 잠(조건 변수 · park)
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

## 스레드 31 (tid 44708)  — win32k: 메시지 기다림(이벤트 루프)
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

## 스레드 32 (tid 50796) tokio — 잠(조건 변수 · park)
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

## 스레드 33 (tid 18496)  — 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion
```
ntdll!ZwRemoveIoCompletion
mswsock!Tcpip6_WSHGetSockaddrType
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 34 (tid 58684) 엔진 — 기다림(커널 객체)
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

## 스레드 35 (tid 51928) 엔진 — 기다림(커널 객체)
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

## 스레드 36 (tid 39088) 엔진 — 기다림(커널 객체)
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

## 스레드 37 (tid 59484) 엔진 — 잠(조건 변수 · park)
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

## 스레드 38 (tid 23300) 엔진 — 기다림(커널 객체)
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

## 스레드 39 (tid 57296) 엔진 — 기다림(커널 객체)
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

## 스레드 40 (tid 59072) 엔진 — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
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

## 스레드 41 (tid 41096)  — 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects
```
ntdll!ZwWaitForMultipleObjects
KERNELBASE!WaitForMultipleObjectsEx
crypt32!I_CryptWalkAllLruCacheEntries
kernel32!BaseThreadInitThunk
ntdll!RtlUserThreadStart
```

## 스레드 42 (tid 47404) 믹스 탭(band-mix-tap) — 보내는 스레드 — 락 기다림(뮤텍스)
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
