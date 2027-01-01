// node --test scripts/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classify, parseMarkdown, parseThreads, render, role } from './probe-stall/dump-stacks.mjs'

const CDB = `
.  0  Id: 1a2b.100c4 Suspend: 0 Teb: 000000ab\`cd000000 Unfrozen
 # Call Site
00 win32u!NtUserGetMessage
01 user32!GetMessageW
02 level_probe_app!tao::platform_impl::platform::event_loop::EventLoop::run_return<enum2$<x> >
03 level_probe_app!tauri::app::App::run<tauri_runtime_wry::Wry<x>,band_lib::run::closure_env$2>

  43  Id: 1a2b.bce8 Suspend: 0 Teb: 000000ab\`cd056000 Unfrozen
 # Call Site
00 win32u!NtUserPostMessage
01 user32!PostMessageW
02 level_probe_app!tao::platform_impl::platform::event_loop::EventLoopProxy::send_event<x>
03 level_probe_app!tauri::ipc::channel::Channel::send
04 level_probe_app!band_engine::engine::impl$2::subscribe_mix_with_levels::closure$2
quit:
`

test('cdb 출력에서 스레드와 스택을 읽는다', () => {
  // cdb의 `kc`는 줄 앞에 프레임 번호를 붙이지 않는다 — 번호가 붙은 꼴(`k`)은 읽지 않는다
  const plain = CDB.replace(/^\d\d /gm, '')
  const threads = parseThreads(plain)
  assert.deepEqual(threads.map((t) => [t.id, t.tid, t.frames.length]), [[0, 0x100c4, 4], [43, 0xbce8, 5]])
  assert.equal(threads[1].frames[0], 'win32u!NtUserPostMessage')
  assert.equal(parseThreads('아무것도 없음').length, 0)
})

test('스레드가 무엇이고 어디에 서 있는가', () => {
  const [main, tap] = parseThreads(CDB.replace(/^\d\d /gm, ''))
  assert.match(role(main.frames), /앱 메인/)
  assert.match(classify(main.frames), /메시지 기다림/)
  // 탭 스레드의 스택에도 tao 이름이 있다 — 보내는 스레드로 읽어야 한다
  assert.match(role(tap.frames), /믹스 탭/)
  assert.equal(classify(tap.frames), 'win32k: PostMessageW 안')
  const mutex = ['ntdll!ZwWaitForAlertByThreadId', 'ntdll!RtlWaitOnAddress', 'KERNELBASE!WaitOnAddress', 'app!std::sys::sync::mutex::futex::Mutex::lock_contended', 'app!tauri::manager::webview::WebviewManager::webviews_lock', 'app!band_engine::engine::impl$2::subscribe_mix_with_levels::closure$2']
  assert.equal(classify(mutex), '락 기다림(뮤텍스)')
  assert.match(role(mutex), /믹스 탭/)
  assert.equal(classify(['ntdll!NtWaitForAlertByThreadId', 'ntdll!RtlWaitOnAddress', 'app!std::thread::park']), '잠(조건 변수 · park)')
  assert.equal(classify(['ntdll!RtlpWaitOnCriticalSection', 'ntdll!RtlpEnterCriticalSectionContended', 'ntdll!RtlEnterCriticalSection', 'ntdll!RtlpAllocateHeap', 'ntdll!RtlAllocateHeap']), '힙 락 기다림')
  assert.equal(classify(['ntdll!NtDelayExecution', 'KERNELBASE!SleepEx']), '잠(sleep)')
  assert.match(role(['ntdll!NtWaitForSingleObject', 'app!std::thread::functions::sleep', 'app!tauri::Emitter::emit_filter', 'app!level_probe_app::start_hold::closure$1']), /락을 쥔/)
  assert.match(role(['win32u!NtUserPostMessage', 'app!level_probe_app::sys::post_null', 'app!level_probe_app::spawn_probe::closure$0']), /PostMessageW/)
  assert.equal(role(['ntdll!NtWaitForSingleObject']), '')
})

test('글로 쓰기: 보내는 스레드와 메인 스레드가 표에 나온다', () => {
  const md = render('x.dmp', parseThreads(CDB.replace(/^\d\d /gm, '')), 40)
  assert.match(md, /# x\.dmp — 스레드 2개/)
  assert.match(md, /\| 43 \| 48360 \| 믹스 탭\(band-mix-tap\) — 보내는 스레드 \| win32k: PostMessageW 안 \|/)
  assert.match(md, /## 스레드 0 \(tid 65732\) 앱 메인/)
})

test('감시 스레드: 무엇을 해 보는 중인지 스택에 보일 때만 이름을 붙인다', () => {
  const asleep = ['ntdll!NtWaitForSingleObject', 'KERNELBASE!WaitForSingleObjectEx', 'app!std::thread::functions::sleep', 'app!level_probe_app::spawn_probe::closure$0']
  assert.match(role(asleep), /셋 중 하나\(자는 중/)
  assert.equal(role(['ntdll!ZwWaitForAlertByThreadId', 'app!tauri::manager::webview::WebviewManager::webviews_lock<x>', 'app!tauri::Manager::get_webview_window<x>', 'app!level_probe_app::start_watch::closure$0', 'app!level_probe_app::spawn_probe::closure$0']), '감시: 웹뷰 목록 락')
  // `start_watch` 안에서 띄운 두 스레드(맨 앞 창 · 메인에 부치기)도 자는 중이면 가를 수 없다
  assert.match(role(['ntdll!NtWaitForSingleObject', 'app!std::thread::functions::sleep', 'app!level_probe_app::start_watch::closure$3']), /맨 앞 창 또는 메인 스레드에 부치기\(자는 중/)
  assert.equal(role(['win32u!NtUserGetClassName', 'user32!GetClassNameW', 'app!level_probe_app::sys::foreground', 'app!level_probe_app::start_watch::closure$3']), '감시: 맨 앞 창')
})

test('쓴 글을 다시 읽어 줄여 쓴다: 표는 그대로, 스택은 볼 스레드만', () => {
  const threads = parseThreads(CDB.replace(/^\d\d /gm, ''))
  threads.push({ id: 7, tid: 700, frames: ['ntdll!NtWaitForSingleObject', 'app!tokio::runtime::park'] })
  const full = render('x.dmp', threads, 40)
  const again = parseMarkdown(full)
  assert.deepEqual(again, threads)
  const brief = render('x.dmp', again, 40, { brief: true, total: 3 })
  assert.match(brief, /# x\.dmp — 스레드 3개/)
  assert.match(brief, /- tokio · 기다림\(커널 객체\) → 1/)
  assert.match(brief, /## 스레드 43 /)
  assert.doesNotMatch(brief, /## 스레드 7 /)
  assert.equal(parseMarkdown(brief).length, 2)
})
