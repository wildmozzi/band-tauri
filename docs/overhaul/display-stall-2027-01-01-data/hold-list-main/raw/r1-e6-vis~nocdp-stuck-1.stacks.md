# r1-e6-vis~nocdp-stuck-1.dmp — 스레드 43개

| 스레드 | tid | 무엇 | 서 있는 곳 |
|---|---|---|---|
| 0 | 21664 | 실험: 락을 쥔 스레드 | 기다림(커널 객체) |
| 10 | 53840 | 감시: 웹뷰 목록 락 | 락 기다림(뮤텍스) |
| 11 | 67248 | 감시: 보내기가 지나는 것 셋 중 하나(자는 중 — 스택으로는 어느 것인지 모른다) | 기다림(커널 객체) |
| 12 | 31388 | 감시: 보내기가 지나는 것 셋 중 하나(자는 중 — 스택으로는 어느 것인지 모른다) | 기다림(커널 객체) |
| 14 | 43768 | 감시: 맨 앞 창 또는 메인 스레드에 부치기(자는 중 — 스택으로는 어느 것인지 모른다) | 기다림(커널 객체) |
| 15 | 32380 | 감시: 맨 앞 창 또는 메인 스레드에 부치기(자는 중 — 스택으로는 어느 것인지 모른다) | 기다림(커널 객체) |
| 42 | 67776 | 믹스 탭(band-mix-tap) — 보내는 스레드 | 락 기다림(뮤텍스) |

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

스택은 위 표의 스레드와 win32k 안에 서 있는 스레드만 실었다.

## 스레드 0 (tid 21664) 실험: 락을 쥔 스레드 — 기다림(커널 객체)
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

## 스레드 4 (tid 8008) tao 대기 스레드 — win32k: 메시지 기다림(이벤트 루프)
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

## 스레드 10 (tid 53840) 감시: 웹뷰 목록 락 — 락 기다림(뮤텍스)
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

## 스레드 11 (tid 67248) 감시: 보내기가 지나는 것 셋 중 하나(자는 중 — 스택으로는 어느 것인지 모른다) — 기다림(커널 객체)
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

## 스레드 12 (tid 31388) 감시: 보내기가 지나는 것 셋 중 하나(자는 중 — 스택으로는 어느 것인지 모른다) — 기다림(커널 객체)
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

## 스레드 14 (tid 43768) 감시: 맨 앞 창 또는 메인 스레드에 부치기(자는 중 — 스택으로는 어느 것인지 모른다) — 기다림(커널 객체)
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

## 스레드 15 (tid 32380) 감시: 맨 앞 창 또는 메인 스레드에 부치기(자는 중 — 스택으로는 어느 것인지 모른다) — 기다림(커널 객체)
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

## 스레드 31 (tid 67220)  — win32k: 메시지 기다림(이벤트 루프)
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

## 스레드 42 (tid 67776) 믹스 탭(band-mix-tap) — 보내는 스레드 — 락 기다림(뮤텍스)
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
