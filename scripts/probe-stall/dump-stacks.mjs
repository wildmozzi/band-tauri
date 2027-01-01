#!/usr/bin/env node
// 미니덤프(`<실행>-stuck-N.dmp` — `level_probe_app`이 보내기가 안 돌아올 때 쓴다, MEASURE.md 11절) → 모든 스레드의 스택을 글로.
// 덤프 파일은 커서(수십 MB) 싣지 않는다 — 이 글만 싣는다.
//
//   node scripts/probe-stall/dump-stacks.mjs <a.dmp> [<b.dmp> …] [--pdb <level_probe_app.pdb가 있는 폴더>] [--out <폴더>] [--frames 40]
//
// `cdb`(Windows SDK의 Debugging Tools)가 있어야 한다. OS 모듈은 기호 서버 없이 내보낸 이름만으로 읽는다(밖으로 아무것도 묻지 않는다).
// 스레드마다: 스택(위가 가장 안쪽), 그리고 맨 위에 "무엇을 기다리나"의 한 줄 분류(`classify`).
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const CDB = ['C:/Program Files (x86)/Windows Kits/10/Debuggers/x64/cdb.exe', 'C:/Program Files/Windows Kits/10/Debuggers/x64/cdb.exe']

/** 스택(안쪽부터의 `모듈!함수` 줄들) → 이 스레드가 서 있는 곳의 한 줄 분류 */
export function classify(frames) {
  const has = (re) => frames.some((f) => re.test(f))
  const top = frames.slice(0, 6)
  const topHas = (re) => top.some((f) => re.test(f))
  if (topHas(/NtUserPostMessage|PostMessageW/)) return 'win32k: PostMessageW 안'
  if (topHas(/NtUserGetMessage|NtUserPeekMessage|NtUserMsgWaitForMultipleObjects|NtUserWaitMessage/)) return 'win32k: 메시지 기다림(이벤트 루프)'
  if (topHas(/NtUser|NtGdi|win32u!/)) return `win32k: ${top.find((f) => /NtUser|NtGdi|win32u!/.test(f))}`
  if (topHas(/NtWaitForAlertByThreadId|RtlWaitOnAddress|WaitOnAddress/)) return has(/Mutex|mutex|lock_contended/) ? '락 기다림(뮤텍스)' : has(/Condvar|condvar|park/) ? '잠(조건 변수 · park)' : '기다림(WaitOnAddress)'
  if (topHas(/RtlEnterCriticalSection|RtlpEnterCriticalSectionContended|RtlpWaitOnCriticalSection/)) return has(/RtlAllocateHeap|RtlFreeHeap|RtlReAllocateHeap|RtlpAllocateHeap/) ? '힙 락 기다림' : '크리티컬 섹션 기다림'
  if (topHas(/NtDelayExecution|SleepEx/)) return '잠(sleep)'
  if (topHas(/NtWaitForSingleObject|NtWaitForMultipleObjects|NtWaitForWorkViaWorkerFactory|NtRemoveIoCompletion|NtWaitForKeyedEvent/)) return '기다림(커널 객체)'
  if (topHas(/MiniDumpWriteDump|dbghelp|dbgcore/)) return '덤프를 쓰는 스레드'
  return `도는 중 또는 그 밖: ${frames[0] ?? '?'}`
}

/** cdb의 `~*kc` 출력 → [{ id, tid, frames }] */
export function parseThreads(text) {
  const threads = []
  let cur = null
  for (const line of text.split(/\r?\n/)) {
    const head = /^[ .#]*(\d+)\s+Id:\s+[0-9a-f]+\.([0-9a-f]+)\s+Suspend/i.exec(line)
    if (head) {
      cur = { id: Number(head[1]), tid: parseInt(head[2], 16), frames: [] }
      threads.push(cur)
    } else if (cur && /^[\w.+-]+!/.test(line.trim())) cur.frames.push(line.trim())
    else if (cur && /^quit:/.test(line)) cur = null
  }
  return threads
}

/** 스레드가 무엇인가(스택에 보이는 이름으로 — 먼저 맞는 것) */
export function role(frames) {
  const has = (re) => frames.some((f) => re.test(f))
  if (has(/subscribe_mix_with_levels::closure/)) return '믹스 탭(band-mix-tap) — 보내는 스레드'
  if (has(/level_probe_app::start_dump_watch/)) return '감시: 덤프'
  if (has(/level_probe_app::spawn_probe/)) return `감시: ${has(/post_null/) ? 'PostMessageW' : has(/get_webview_window|touch_webview_list|probe::setup/) ? '웹뷰 목록 락' : '힙 · 웹뷰 목록 락(쉬는 중)'}`
  if (has(/level_probe_app::start_hold|hold_webview_list|hold_heap/)) return '실험: 락을 쥔 스레드'
  if (has(/level_probe_app::start_watch/)) return has(/sys::foreground/) ? '감시: 맨 앞 창' : '감시: 메인 스레드에 부치기'
  if (has(/tauri::app::App::run|EventLoop::run_return/)) return '앱 메인(이벤트 루프)'
  if (has(/event_loop::wait_thread/)) return 'tao 대기 스레드'
  if (has(/tokio::/)) return 'tokio'
  if (has(/band_engine::|band_dsp::/)) return '엔진'
  return ''
}

export function render(name, threads, frames) {
  const lines = [`# ${name} — 스레드 ${threads.length}개`, '']
  const interesting = (t) => /탭|앱 메인|감시|실험/.test(role(t.frames))
  lines.push('| 스레드 | tid | 무엇 | 서 있는 곳 |', '|---|---|---|---|')
  for (const t of threads.filter(interesting)) lines.push(`| ${t.id} | ${t.tid} | ${role(t.frames)} | ${classify(t.frames)} |`)
  const rest = new Map()
  for (const t of threads.filter((t) => !interesting(t))) {
    const k = `${role(t.frames) || '그 밖'} · ${classify(t.frames)}`
    rest.set(k, (rest.get(k) ?? 0) + 1)
  }
  lines.push('', '나머지 스레드(무엇 · 서 있는 곳 → 수):', ...[...rest].sort((a, b) => b[1] - a[1]).map(([k, n]) => `- ${k} → ${n}`), '')
  for (const t of threads) lines.push(`## 스레드 ${t.id} (tid ${t.tid}) ${role(t.frames)} — ${classify(t.frames)}`, '```', ...t.frames.slice(0, frames), '```', '')
  return lines.join('\n')
}

function main(argv) {
  const dumps = []
  let pdb = null
  let out = null
  let frames = 40
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--pdb') pdb = resolve(argv[++i])
    else if (argv[i] === '--out') out = resolve(argv[++i])
    else if (argv[i] === '--frames') frames = Number(argv[++i])
    else dumps.push(resolve(argv[i]))
  }
  if (!dumps.length) throw new Error('덤프 파일을 하나 이상 준다')
  const cdb = CDB.find(existsSync)
  if (!cdb) throw new Error('cdb.exe가 없다(Windows SDK의 Debugging Tools)')
  for (const dmp of dumps) {
    const r = spawnSync(cdb, ['-z', dmp, ...(pdb ? ['-y', pdb] : []), '-c', `~*kc ${frames}; q`], { encoding: 'utf8', maxBuffer: 256 << 20, windowsHide: true })
    const threads = parseThreads(r.stdout ?? '')
    if (!threads.length) throw new Error(`${dmp}: 스레드를 읽지 못했다\n${(r.stdout ?? '').slice(-2000)}`)
    const dir = out ?? dirname(dmp)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${basename(dmp, '.dmp')}.stacks.md`)
    writeFileSync(file, render(basename(dmp), threads, frames))
    console.log(`${file}: 스레드 ${threads.length}개`)
    for (const t of threads.filter((t) => /탭|앱 메인|실험/.test(role(t.frames)))) console.log(`  ${role(t.frames)} → ${classify(t.frames)}`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2))
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}
