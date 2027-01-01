# r1-e6-vis~nocdp-stuck-1.dmp — 스레드 39개

| 스레드 | tid | 무엇 | 서 있는 곳 |
|---|---|---|---|
| 0 | 45188 | 앱 메인(이벤트 루프) | win32k: 메시지 기다림(이벤트 루프) |
| 7 | 29328 | 감시: 보내기가 지나는 것 셋 중 하나(자는 중 — 스택으로는 어느 것인지 모른다) | 기다림(커널 객체) |
| 8 | 17328 | 감시: PostMessageW | win32k: PostMessageW 안 |
| 9 | 55208 | 감시: 보내기가 지나는 것 셋 중 하나(자는 중 — 스택으로는 어느 것인지 모른다) | 기다림(커널 객체) |
| 11 | 31104 | 감시: 맨 앞 창 | win32k: win32u!NtUserGetClassName |
| 12 | 45248 | 감시: 메인 스레드에 부치기 | win32k: PostMessageW 안 |
| 38 | 63356 | 믹스 탭(band-mix-tap) — 보내는 스레드 | win32k: PostMessageW 안 |

나머지 스레드(무엇 · 서 있는 곳 → 수):
- tokio · 잠(조건 변수 · park) → 14
- 엔진 · 기다림(커널 객체) → 5
- 그 밖 · 기다림(커널 객체) → 3
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletion → 2
- 엔진 · 잠(조건 변수 · park) → 2
- tao 대기 스레드 · win32k: 메시지 기다림(이벤트 루프) → 1
- 그 밖 · 도는 중 또는 그 밖: ntdll!ZwWaitForMultipleObjects → 1
- 그 밖 · 도는 중 또는 그 밖: ntdll!NtGetContextThread → 1
- tokio · 도는 중 또는 그 밖: ntdll!ZwRemoveIoCompletionEx → 1
- 그 밖 · win32k: 메시지 기다림(이벤트 루프) → 1
- 엔진 · 도는 중 또는 그 밖: level_probe_app!run_analysis → 1

스택은 위 표의 스레드와 win32k 안에 서 있는 스레드만 실었다.

## 스레드 0 (tid 45188) 앱 메인(이벤트 루프) — win32k: 메시지 기다림(이벤트 루프)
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

## 스레드 1 (tid 3036) tao 대기 스레드 — win32k: 메시지 기다림(이벤트 루프)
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

## 스레드 7 (tid 29328) 감시: 보내기가 지나는 것 셋 중 하나(자는 중 — 스택으로는 어느 것인지 모른다) — 기다림(커널 객체)
```
ntdll!NtWaitForSingleObject
KERNELBASE!WaitForSingleObjectEx
level_probe_app!std::sys::thread::windows::sleep::high_precision_sleep
level_probe_app!std::sys::thread::windows::sleep
level_probe_app!std::thread::functions::sleep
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

## 스레드 8 (tid 17328) 감시: PostMessageW — win32k: PostMessageW 안
```
win32u!NtUserPostMessage
user32!PostMessageW
level_probe_app!level_probe_app::sys::post_null
level_probe_app!level_probe_app::start_watch::closure$1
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

## 스레드 9 (tid 55208) 감시: 보내기가 지나는 것 셋 중 하나(자는 중 — 스택으로는 어느 것인지 모른다) — 기다림(커널 객체)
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

## 스레드 11 (tid 31104) 감시: 맨 앞 창 — win32k: win32u!NtUserGetClassName
```
win32u!NtUserGetClassName
user32!GetClassNameW
level_probe_app!level_probe_app::sys::foreground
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

## 스레드 12 (tid 45248) 감시: 메인 스레드에 부치기 — win32k: PostMessageW 안
```
win32u!NtUserPostMessage
user32!PostMessageW
level_probe_app!windows::Win32::UI::WindowsAndMessaging::PostMessageW
level_probe_app!tao::platform_impl::platform::event_loop::EventLoopProxy::send_event<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > > >
level_probe_app!tao::event_loop::EventLoopProxy::send_event
level_probe_app!tauri_runtime_wry::Context::send_user_message<enum2$<tauri::EventLoopMessage> >
level_probe_app!tauri_runtime_wry::impl$35::run_on_main_thread<enum2$<tauri::EventLoopMessage>,alloc::boxed::Box<dyn$<core::ops::function::FnOnce<tuple$<>,assoc$<Output,tuple$<> > >,core::marker::Send>,alloc::alloc::Global> >
level_probe_app!tauri::app::AppHandle::run_on_main_thread
level_probe_app!band_lib::commands::probe::setup::closure$0<tauri_runtime_wry::Wry<enum2$<tauri::EventLoopMessage> > >
level_probe_app!alloc::boxed::impl$33::call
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

## 스레드 28 (tid 9560)  — win32k: 메시지 기다림(이벤트 루프)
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

## 스레드 38 (tid 63356) 믹스 탭(band-mix-tap) — 보내는 스레드 — win32k: PostMessageW 안
```
win32u!NtUserPostMessage
user32!PostMessageW
level_probe_app!windows::Win32::UI::WindowsAndMessaging::PostMessageW
level_probe_app!tao::platform_impl::platform::event_loop::EventLoopProxy::send_event<enum2$<tauri_runtime_wry::Message<enum2$<tauri::EventLoopMessage> > > >
level_probe_app!tao::event_loop::EventLoopProxy::send_event
level_probe_app!tauri_runtime_wry::Context::send_user_message<enum2$<tauri::EventLoopMessage> >
level_probe_app!tauri_runtime_wry::impl$23::eval_script<enum2$<tauri::EventLoopMessage>,alloc::string::String>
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
