#!/usr/bin/env node
// 화면이 연주(엔진)를 방해하는가 — 같은 PC에서 화면 조건을 번갈아 켜고 엔진 프로브를 돌려 견준다(HUMAN-CHECKS A22의 자동 대역,
// 방법·읽는 법: docs/MEASURE.md 10절).
//
// 조건(--conditions, 쉼표):
//   none   화면 없음(브라우저를 띄우지 않는다)
//   ui     합주실 미리보기 1장(/dev/room?view=performer&levels=live, 960×600) + 웹 관람 1장(view=web, 1200×700) — 레벨 막대가 실제 앱의 빠르기로 움직인다
//   heavy  합주실 --heavy-rooms장(기본 6) + 웹 관람 2장 — 화면 일이 여러 배인 PC 흉내
//   ui4x   ui와 같되 페이지마다 CPU 4배 느리게(CDP) — 느린 CPU에서 메인 스레드가 길게 붙잡히는 모양
//   move   ui와 같은 두 장을 levels=move(100ms마다)로 — old와 짝
//   old    --old-dist(A+ 이전 커밋의 e2e 빌드)의 같은 두 장을 levels=move로 — "화면이 있다"와 "A+ 화면이다"를 가른다
//   edge   ui와 같되 Edge(WebView2와 같은 엔진)로
//   tauri  실제 데스크톱 앱(--app-exe band.exe — Tauri 창 + WebView2)을 띄워 그 창에 합주실 미리보기 1장을 그린다. 로그인·서버·방 없이
//          WebView2의 원격 디버깅 포트로 창을 미리보기 주소로 보낸다(앱의 엔진은 돌지 않는다 — 재는 엔진은 따로 도는 프로브다)
// 실행 하나 = 조건 하나를 켠 채 ① 가짜 장치 풀메시 프로브(ui_load_probe, --seconds) ② 실제 장치 프로브(xrun_probe, 같은 길이 —
// --device-driver none이면 건너뛴다)를 차례로 돌린 것. 라운드마다 조건 순서를 한 칸씩 돌린다(A B C → B C A → C A B: 느린 변화·다른
// 프로세스의 부하가 한 조건에 몰리지 않게). 수치 판정은 없다 — 조건별 가운데 값과 최소~최대(= 실행 간 흔들림)를 표로 낸다.
//
// 브라우저는 **실제 창**으로 띄운다(--window headed, 기본): 가장 넓은 모니터에 서로 겹치지 않게 늘어놓고(겹치거나 최소화된 창은 그리기를
// 멈춰 부하가 줄어든다), 재는 도중 다른 창이 덮어도 그리기를 멈추지 않게 창 가림 감지를 끈다(CalculateNativeWinOcclusion). 창 없이
// 재려면 --window headless(새 headless + 하드웨어 GPU — 화면에 내보내는 단계가 없다). GPU 합성이 실제로 켜졌는지(SystemInfo.getInfo의
// featureStatus·GL 렌더러)와 프레임이 실제로 그려지는지(재고 난 직후 3초 trace의 DrawFrame 수, 재기 전·후 움직임·보임 확인)를 실행마다 결과에 남긴다.
// 이 스크립트가 띄운 프로세스만 끝낸다.
//
// 사용(먼저 `cd client && npm run e2e:build`, `cd client/src-tauri && cargo build --release -p band-engine --example ui_load_probe --example xrun_probe`):
//   node scripts/ui-audio-proof.mjs --rounds 3 --seconds 120 --conditions none,ui,heavy --out <폴더>
//   node scripts/ui-audio-proof.mjs --conditions none,old,move --old-dist <A+ 이전 e2e 빌드 폴더> --rounds 2
//   node scripts/ui-audio-proof.mjs --engines 2 --affinity-mask 0x3 --device-driver none --conditions none,room,tauri,none+awake,room+awake --app-exe <band.exe>
//       # 제품 모양(엔진 2개 + 창 하나)을 코어 2개에 묶어서. <조건>+awake = 같은 조건에 코어 깨워 두기(잠든 코어 탓인지 가른다)
//   node scripts/ui-audio-proof.mjs --engines 2 --affinity-mask 0x3 --device-driver none --conditions none,none+load,room+load,tauri+load,heavy+load --app-exe <band.exe>
//       # 다른 프로그램이 코어를 채우고 있을 때. <조건>+load = 같은 조건에 묶인 코어마다 보통 우선순위로 헛도는 프로세스 하나
//   node scripts/ui-audio-proof.mjs --engines 2 --affinity-mask 0x1 --device-driver none --conditions room+load,room+load+tapold --rounds 5
//       # 레벨 묶음을 내는 스레드의 높이 전/후. <조건>+tapold = 같은 조건에 그 스레드만 예전처럼 보통 우선순위로, +tap9 = 한 단계만(9)
//   node scripts/ui-audio-proof.mjs --dry-run            # 계획과 예상 시간만
//   node scripts/ui-audio-proof.mjs ... --out <같은 폴더> --resume   # 끝난 실행은 건너뛰고 빠진 실행만(멈췄거나 화면을 못 띄운 실행)
// 인자: --probe-dir <ui_load_probe.exe·xrun_probe.exe가 있는 폴더(기본: cargo metadata의 target/release/examples)> --dist client/e2e/.dist
//       --engines 6 --preset balanced|ultraLow --device-driver wasapi-shared|wasapi-exclusive|asio|none --cooldown-s 5 --heavy-rooms 6
//       --mesh-rate 44100(가짜 장치의 샘플레이트 — 48 kHz가 아니면 믹스 탭이 리샘플을 한다. 기본 48000)
//       --witness(프로브에 진단용 증인 스레드를 같이 돌린다 — 늦음이 우선순위 탓인지 타이머 탓인지 가른다)
//       --affinity-mask 0xF(이 스크립트와 그 자식 — 브라우저·앱·프로브 — 을 그 논리 프로세서들에만 묶는다: 코어가 모자란 PC 흉내. Windows)
//       --window headed|headless --screen x,y,너비,높이(창을 늘어놓을 영역 — 기본: 가장 넓은 모니터의 작업 영역) --app-exe <band.exe>(tauri 조건)
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ROOM = { width: 960, height: 600 }
const WEB = { width: 1200, height: 700 }
/** 제품 모양(창 하나)의 크기 — 실제 앱 창의 기본 크기와 같다 */
const APP = { width: 1280, height: 800 }
const page = (view, levels, viewport, extra = '') => ({ query: `view=${view}&theme=dark&levels=${levels}${extra}`, viewport })

/** 조건 → 무엇을 띄우나. `pages`가 없으면 화면 없음. */
export function conditionSpec(name, { heavyRooms = 6 } = {}) {
  const live = [page('performer', 'live', ROOM), page('web', 'live', WEB)]
  const move = [page('performer', 'move', ROOM), page('web', 'move', WEB)]
  // `<조건>+awake`: 같은 조건에 "코어 깨워 두기"를 더한다(묶인 코어마다 가장 낮은 우선순위로 헛도는 프로세스 하나 —
  // 엔진·화면의 CPU를 뺏지 않고 코어가 잠들지만 않게 한다). 화면 없음이 화면 있음보다 늦는 까닭이 잠든 코어인지 가른다
  if (name.endsWith('+awake')) return { ...conditionSpec(name.slice(0, -'+awake'.length), { heavyRooms }), name, keepAwake: true }
  // `<조건>+load`: 같은 조건에 **보통 우선순위**로 헛도는 프로세스를 묶인 코어마다 하나(그 코어에만 묶는다) — 다른 프로그램이
  // 코어를 다 쓰고 있는 PC. 화면·엔진의 보통 우선순위 스레드와 CPU를 다툰다(+awake와 달리 CPU를 뺏는다)
  if (name.endsWith('+load')) return { ...conditionSpec(name.slice(0, -'+load'.length), { heavyRooms }), name, bgLoad: true }
  // `<조건>+tapold`: 같은 조건에서 프로브의 믹스 탭 스레드(`band-mix-tap` — 레벨 묶음을 낸다)를 예전처럼 보통 우선순위로 둔다
  // (올리기 전과 견주는 짝 — 화면·부하는 그대로다)
  if (name.endsWith('+tapold')) return { ...conditionSpec(name.slice(0, -'+tapold'.length), { heavyRooms }), name, tapOld: true }
  // `<조건>+tap9`: 같은 조건에서 그 스레드를 한 단계만(9) 올린다 — MMCSS 등록이 실패한 PC의 높이이자, 제품 높이(10)가 소리에
  // 영향을 주는지 볼 때의 가운데 단계
  if (name.endsWith('+tap9')) return { ...conditionSpec(name.slice(0, -'+tap9'.length), { heavyRooms }), name, tap9: true }
  switch (name) {
    case 'none':
      return { name, pages: null }
    case 'ui':
      return { name, pages: live, browser: 'chromium', dist: 'new', throttle: 1 }
    case 'heavy':
      return { name, pages: [...Array.from({ length: heavyRooms }, () => live[0]), live[1], live[1]], browser: 'chromium', dist: 'new', throttle: 1 }
    case 'ui4x':
      return { name, pages: live, browser: 'chromium', dist: 'new', throttle: 4 }
    case 'move':
      return { name, pages: move, browser: 'chromium', dist: 'new', throttle: 1 }
    case 'old':
      return { name, pages: move, browser: 'chromium', dist: 'old', throttle: 1 }
    case 'edge':
      return { name, pages: live, browser: 'msedge', dist: 'new', throttle: 1 }
    case 'tauri':
      return { name, pages: [live[0]], browser: 'tauri', dist: 'new', throttle: 1 }
    // 제품 모양: 합주실 창 하나(1280×800). 뒤에 붙는 말로 한 가지씩만 바꾼다
    case 'room':
      return { name, pages: [page('performer', 'live', APP)], browser: 'chromium', dist: 'new', throttle: 1 }
    case 'roomold': // A+ 이전 빌드의 같은 화면·같은 레벨 공급·같은 크기(--old-dist는 레벨 공급을 맞춘 빌드여야 한다 — MEASURE.md 10절)
      return { name, pages: [page('performer', 'live', APP)], browser: 'chromium', dist: 'old', throttle: 1 }
    case 'roomrm': // 움직임 줄이기(prefers-reduced-motion): 막대가 계단으로 가고 다른 움직임도 꺼진다 — 3단계 자동 낮춤(계단)을 켠 것보다 조금 더 덜 그린다
      return { name, pages: [page('performer', 'live', APP)], browser: 'chromium', dist: 'new', throttle: 1, reducedMotion: true }
    case 'roomstep': // 3단계 자동 낮춤(계단) 그 자체: 미리보기 스위치(?motion=step)로 레벨 막대만 계단으로 — 다른 움직임은 그대로다(roomrm과 다른 점)
      return { name, pages: [page('performer', 'live', APP, '&motion=step')], browser: 'chromium', dist: 'new', throttle: 1 }
    case 'roommin': // 창을 최소화
      return { name, pages: [page('performer', 'live', APP)], browser: 'chromium', dist: 'new', throttle: 1, minimized: true }
    case 'roomlow': // 브라우저 프로세스 전부를 "보통보다 낮음" 우선순위로
      return { name, pages: [page('performer', 'live', APP)], browser: 'chromium', dist: 'new', throttle: 1, lowPriority: true }
    case 'taurilow':
      return { name, pages: [live[0]], browser: 'tauri', dist: 'new', throttle: 1, lowPriority: true }
    default:
      throw new Error(`모르는 조건: ${name} (가능: none,ui,heavy,ui4x,move,old,edge,tauri,room,roomold,roomrm,roomstep,roommin,roomlow,taurilow — 뒤에 +awake·+load·+tapold·+tap9를 붙일 수 있다)`)
  }
}

/** 라운드 r(0부터)의 조건 순서: 한 칸씩 돌린다. */
export function roundOrder(names, r) {
  const k = r % names.length
  return [...names.slice(k), ...names.slice(0, k)]
}

export function parseArgs(argv) {
  const o = { rounds: 3, seconds: 120, conditions: ['none', 'ui', 'heavy'], engines: 6, preset: 'balanced', deviceDriver: 'wasapi-shared', cooldownS: 5, heavyRooms: 6, dist: join(ROOT, 'client/e2e/.dist'), oldDist: null, probeDir: null, out: null, dryRun: false, window: 'headed', screen: null, appExe: null, resume: false, affinityMask: null, witness: false, meshRate: null }
  const num = (k, v) => {
    const n = Number(v)
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${k}: 0보다 큰 숫자여야 한다 — ${v}`)
    return n
  }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k === '--dry-run' || k === '--resume' || k === '--witness') {
      o[{ '--resume': 'resume', '--dry-run': 'dryRun', '--witness': 'witness' }[k]] = true
      continue
    }
    const v = argv[++i]
    if (v === undefined) throw new Error(`${k}: 값이 없다`)
    if (k === '--rounds') o.rounds = Math.floor(num(k, v))
    else if (k === '--seconds') o.seconds = num(k, v)
    else if (k === '--engines') o.engines = Math.floor(num(k, v))
    else if (k === '--heavy-rooms') o.heavyRooms = Math.floor(num(k, v))
    else if (k === '--cooldown-s') o.cooldownS = Number(v) >= 0 ? Number(v) : num(k, v)
    else if (k === '--conditions') o.conditions = v.split(',').map((s) => s.trim()).filter(Boolean)
    else if (k === '--preset') o.preset = v
    else if (k === '--mesh-rate') o.meshRate = Math.floor(num(k, v))
    else if (k === '--device-driver') o.deviceDriver = v
    else if (k === '--dist') o.dist = resolve(v)
    else if (k === '--old-dist') o.oldDist = resolve(v)
    else if (k === '--probe-dir') o.probeDir = resolve(v)
    else if (k === '--out') o.out = resolve(v)
    else if (k === '--window') o.window = v
    else if (k === '--affinity-mask') {
      o.affinityMask = Number(v)
      if (!Number.isInteger(o.affinityMask) || o.affinityMask <= 0) throw new Error(`--affinity-mask: 0보다 큰 정수(0xF = 논리 프로세서 0~3) — ${v}`)
    }
    else if (k === '--app-exe') o.appExe = resolve(v)
    else if (k === '--screen') {
      const [left, top, width, height] = v.split(',').map(Number)
      if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) throw new Error(`--screen: x,y,너비,높이 — ${v}`)
      o.screen = { left, top, width, height }
    }
    else throw new Error(`모르는 인자: ${k}`)
  }
  if (!o.conditions.length) throw new Error('--conditions: 비어 있다')
  if (new Set(o.conditions).size !== o.conditions.length) throw new Error('--conditions: 같은 조건이 두 번 있다')
  o.conditions.forEach((c) => conditionSpec(c))
  if (o.conditions.includes('old') && !o.oldDist) throw new Error('old 조건에는 --old-dist가 필요하다')
  if (o.conditions.includes('tauri') && !o.appExe) throw new Error('tauri 조건에는 --app-exe(band.exe)가 필요하다')
  if (!['headed', 'headless'].includes(o.window)) throw new Error(`--window: headed | headless — ${o.window}`)
  if (!['wasapi-shared', 'wasapi-exclusive', 'asio', 'none'].includes(o.deviceDriver)) throw new Error(`--device-driver: wasapi-shared | wasapi-exclusive | asio | none — ${o.deviceDriver}`)
  if (!['balanced', 'ultraLow'].includes(o.preset)) throw new Error(`--preset: balanced | ultraLow — ${o.preset}`)
  return o
}

/** 마스크에 든 논리 프로세서 번호. */
export function maskCpus(mask) {
  const out = []
  for (let i = 0; i < 53; i++) if (Math.floor(mask / 2 ** i) % 2 === 1) out.push(i)
  return out
}

/** --resume으로 이어 붙여도 되는가: 옛 실행과 지금 인자의 재는 조건이 같아야 한다(다르면 한 표에 섞이면 안 된다). 다른 항목 이름을 돌려준다. */
export function resumeMismatch(saved, now) {
  return ['seconds', 'engines', 'preset', 'deviceDriver', 'window', 'affinityMask', 'heavyRooms', 'witness'].filter((k) => (saved?.[k] ?? null) !== (now[k] ?? null))
}

/** 실행 하나의 예상 시간(초): 프로브 예열 8초·5초 + 브라우저 준비 약 10초 + 쉬는 시간. */
export function runSeconds(o) {
  return o.seconds + 8 + (o.deviceDriver === 'none' ? 0 : o.seconds + 5) + 10 + o.cooldownS
}

/** 창 테두리·탭·주소 줄 몫(창 바깥 크기 = 화면 크기 + 이것). 실제 그려진 크기는 실행마다 결과에 남는다. */
export const CHROME = { width: 16, height: 90 }

/**
 * 창을 겹치지 않게 늘어놓는다: 제 크기(뷰포트 + 창 틀)로 왼쪽 위부터 줄을 바꿔 가며 놓고, 영역을 넘치면 같은 크기 칸의 격자로 줄인다
 * (칸이 가장 덜 줄어드는 열 수를 고른다). 돌려주는 값은 창 바깥 좌표.
 */
export function layout(viewports, screen) {
  const outer = viewports.map((v) => ({ width: v.width + CHROME.width, height: v.height + CHROME.height }))
  const placed = []
  let x = 0
  let y = 0
  let rowH = 0
  let fits = true
  for (const o of outer) {
    if (x > 0 && x + o.width > screen.width) {
      x = 0
      y += rowH
      rowH = 0
    }
    if (x + o.width > screen.width || y + o.height > screen.height) fits = false
    placed.push({ left: screen.left + x, top: screen.top + y, width: o.width, height: o.height })
    x += o.width
    rowH = Math.max(rowH, o.height)
  }
  if (fits) return placed
  const n = outer.length
  const w0 = Math.max(...outer.map((o) => o.width))
  const h0 = Math.max(...outer.map((o) => o.height))
  let best = { cols: 1, scale: 0 }
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols)
    const scale = Math.min(screen.width / cols / w0, screen.height / rows / h0)
    if (scale > best.scale) best = { cols, scale }
  }
  const rows = Math.ceil(n / best.cols)
  const cw = Math.floor(screen.width / best.cols)
  const ch = Math.floor(screen.height / rows)
  return outer.map((_, i) => ({ left: screen.left + (i % best.cols) * cw, top: screen.top + Math.floor(i / best.cols) * ch, width: cw, height: ch }))
}

export const median = (v) => {
  const s = [...v].sort((a, b) => a - b)
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null
}

/** 표에 싣는 값: [키, 표 머리, 소수 자리]. 키는 `flatten`이 만든 칸. */
export const METRICS = [
  ['meshXruns', 'xrun', 0],
  ['lateP50Us', '콜백 늦음 p50 µs', 0],
  ['lateP99Us', '콜백 늦음 p99 µs', 0],
  ['lateMaxUs', '콜백 늦음 최대 µs', 0],
  ['lateOver1ms', '1ms 넘게 늦은 콜백', 0],
  ['lateOverPeriod', '한 주기 넘게 늦은 콜백', 0],
  ['intervalDevP99Us', '콜백 간격 편차 p99 µs', 0],
  ['intervalDevMaxUs', '콜백 간격 편차 최대 µs', 0],
  ['concealPct', '은닉률 %', 4],
  ['concealWinMaxPct', '은닉 5초 창 최대 %', 2],
  ['bufferP50Ms', '버퍼 지연 p50 ms', 2],
  ['bufferP99Ms', '버퍼 지연 p99 ms', 2],
  ['workerPct', '워커 CPU %(코어 1개=100)', 2],
  ['processPctPerEngine', '엔진 1개 몫 프로세스 CPU %', 2],
  ['wakeP99Us', '워커 늦게 깸 p99 µs', 0],
  ['wakeMaxUs', '워커 늦게 깸 최대 µs', 0],
  ['levelGapP99Ms', '레벨 묶음 간격 p99 ms', 1],
  ['levelGapMaxMs', '레벨 묶음 간격 최대 ms', 1],
  ['levelSeqBreaks', '레벨 seq 건너뜀', 0],
  ['stallIncidents', '멈춤 사건(0.1초 넘게, 감시 스레드만 밀린 것 제외)', 0],
  ['stallMaxMs', '가장 긴 멈춤 ms', 0],
  ['devXruns', '[실제 장치] xrun', 0],
  ['devCallbackP99Us', '[실제 장치] 콜백 실행 p99 µs', 0],
  ['devCallbackMaxUs', '[실제 장치] 콜백 실행 최대 µs', 0],
  ['devCallbackRateMinPct', '[실제 장치] 콜백 수 ÷ 기대 최소 %', 1],
  ['devWakeMaxUs', '[실제 장치] 워커 늦게 깸 최대 µs', 0],
  ['browserCpuPct', '브라우저 CPU %(코어 1개=100)', 1],
  ['gpuProcCpuPct', '그중 GPU 프로세스 %', 1],
  ['mainMsPerS', '페이지 메인 스레드 ms/초(합)', 1],
  ['drawnFps', '그린 프레임/초(첫 장, 재고 난 직후 3초 trace)', 1],
  ['systemCpuPct', 'PC 전체 CPU %(전 코어=100)', 1],
  ['cpuBeforePct', '재기 직전 PC 전체 CPU %', 1],
]

/** 프로브 JSON의 멈춤 사건 가운데 소리에 닿는 것(감시 스레드만 밀린 것 제외). `stall` 절이 없는 옛 JSON은 null. */
export const stallIncidents = (mesh) => (mesh?.stall ? mesh.stall.incidents.filter((i) => i.cause !== 'watchOnly') : null)

const maxOf = (rows, key) => (rows?.length ? Math.max(...rows.map((r) => r[key] ?? 0)) : null)

/** 실행 기록(프로브 JSON 둘 + 부하 측정) → 표 칸. 없는 값은 null. */
export function flatten(run) {
  const m = run.mesh
  const d = run.device
  const load = run.load
  const minRate = d?.perMinute?.map((x) => x.callbackRateMinPct).filter((x) => x !== null && x !== undefined)
  return {
    meshXruns: m?.xruns ?? null,
    lateP50Us: m?.callback.latenessUs.p50 ?? null,
    lateP99Us: m?.callback.latenessUs.p99 ?? null,
    lateMaxUs: m?.callback.latenessUs.max ?? null,
    lateOver1ms: m?.callback.lateOver1ms ?? null,
    lateOverPeriod: m?.callback.lateOverPeriod ?? null,
    intervalDevP99Us: m?.callback.intervalDevUs.p99 ?? null,
    intervalDevMaxUs: m?.callback.intervalDevUs.max ?? null,
    concealPct: m?.conceal.allPct ?? null,
    concealWinMaxPct: m?.conceal.winMaxPct ?? null,
    bufferP50Ms: m?.bufferMs.p50 ?? null,
    bufferP99Ms: m?.bufferMs.p99 ?? null,
    workerPct: m?.cpu.workerPctMean ?? null,
    processPctPerEngine: m?.cpu.processPctPerEngine ?? null,
    wakeP99Us: m?.workerWake.p99UsMean ?? null,
    wakeMaxUs: m?.workerWake.maxUs ?? null,
    levelGapP99Ms: m?.levels.gapMsP99 ?? null,
    levelGapMaxMs: m?.levels.gapMsMax ?? null,
    levelSeqBreaks: m?.levels.seqBreaks ?? null,
    stallIncidents: stallIncidents(m)?.length ?? null,
    stallMaxMs: stallIncidents(m)?.length ? Math.max(...stallIncidents(m).map((i) => i.maxLenMs)) : null,
    devXruns: d?.xruns ?? null,
    devCallbackP99Us: maxOf(d?.perMinute, 'callbackP99Us'),
    devCallbackMaxUs: maxOf(d?.perMinute, 'callbackMaxUs'),
    devCallbackRateMinPct: minRate?.length ? Math.min(...minRate) : null,
    devWakeMaxUs: maxOf(d?.perMinute, 'workerWakeMaxUs'),
    browserCpuPct: load?.browserCpuPct ?? (run.condition === 'none' ? 0 : null),
    gpuProcCpuPct: load?.gpuProcCpuPct ?? (run.condition === 'none' ? 0 : null),
    mainMsPerS: load?.mainMsPerS ?? (run.condition === 'none' ? 0 : null),
    drawnFps: load?.drawnFps ?? (run.condition === 'none' ? 0 : null),
    systemCpuPct: run.systemCpuPct ?? null,
    cpuBeforePct: run.cpuBeforePct ?? null,
  }
}

/** 조건별·값별 { n, median, min, max }. */
export function summarize(runs, conditions) {
  const out = {}
  for (const c of conditions) {
    const flat = runs.filter((r) => r.condition === c).map(flatten)
    out[c] = Object.fromEntries(
      METRICS.map(([key]) => {
        const v = flat.map((f) => f[key]).filter((x) => x !== null && x !== undefined && Number.isFinite(x))
        return [key, v.length ? { n: v.length, median: median(v), min: Math.min(...v), max: Math.max(...v) } : { n: 0, median: null, min: null, max: null }]
      }),
    )
  }
  return out
}

const fmt = (x, digits) => (x === null || x === undefined ? '—' : x.toFixed(digits))

/** 조건별 요약 표(가운데 값 [최소~최대])와 실행별 표. */
export function renderMarkdown({ opts, runs, summary, env }) {
  const conds = opts.conditions
  const lines = [
    `# 화면 부하 × 엔진 프로브 (${env.startedAt})`,
    '',
    `- PC: ${env.cpu} · 논리 ${env.logicalCpus}개 · ${env.os} · 전원: ${env.powerPlan}`,
    `- 엔진: 가짜 장치 ${opts.engines}개 풀메시${opts.meshRate ? ` ${opts.meshRate} Hz` : ''} · ${opts.preset} · 실행마다 ${opts.seconds}초(예열 8초 제외)${opts.deviceDriver === 'none' ? '' : ` + 실제 장치 ${opts.deviceDriver} ${opts.seconds}초(예열 5초 제외)`}`,
    ...(env.skipped ? [`- **건너뛴 실행 ${env.skipped}번**(화면을 띄우지 못함 — skipped.jsonl)`] : []),
    ...(env.affinityCpus ? [`- **코어 제한**: 스크립트·브라우저·앱·프로브를 논리 프로세서 ${env.affinityCpus.join(',')}(${env.affinityCpus.length}개)에만 묶음`] : []),
    `- 라운드 ${opts.rounds} · 조건 ${conds.join(', ')} · 라운드마다 순서를 한 칸씩 돌림`,
    ...Object.entries(env.browsers ?? {}).map(([name, b]) => `- 화면 ${name}: ${b.version} · ${b.mode} · GPU 합성 ${b.gpuCompositing} · 래스터 ${b.rasterization} · ${b.glRenderer}`),
    '',
    '## 조건별 — 가운데 값 [최소~최대]',
    '',
    `| 값 | ${conds.map((c) => `${c} (n=${summary[c].meshXruns.n || summary[c].systemCpuPct.n})`).join(' | ')} |`,
    `|---|${conds.map(() => '---').join('|')}|`,
    ...METRICS.filter(([key]) => conds.some((c) => summary[c][key].n > 0)).map(([key, title, digits]) => `| ${title} | ${conds.map((c) => { const s = summary[c][key]; return s.n ? `${fmt(s.median, digits)} [${fmt(s.min, digits)}~${fmt(s.max, digits)}]` : '—' }).join(' | ')} |`),
    '',
    '## 실행별',
    '',
    `| # | 라운드 | 조건 | ${METRICS.map(([, title]) => title).join(' | ')} | 재기 전·후 움직임·보임(장) | 그려진 크기 |`,
    `|---|---|---|${METRICS.map(() => '---').join('|')}|---|---|`,
    ...runs.map((r, i) => {
      const f = flatten(r)
      const moving = r.load ? `${r.load.pages.filter((p) => p.moving && p.visible).length}/${r.load.pages.length}` : '—'
      const sizes = r.load ? [...new Set(r.load.pages.map((p) => `${p.width}×${p.height}@${p.dpr}`))].join(' ') : '—'
      return `| ${i + 1} | ${r.round + 1} | ${r.condition} | ${METRICS.map(([key, , digits]) => fmt(f[key], digits)).join(' | ')} | ${moving} | ${sizes} |`
    }),
    '',
  ]
  return lines.join('\n')
}

// ── 아래는 실제 실행(브라우저·프로브) ────────────────────────────────────────────────────────────────────

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.map': 'application/json' }

async function serve(dist) {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    const file = extname(path) ? join(dist, path) : join(dist, 'index.html') // 화면 주소는 모두 index.html
    try {
      const body = await readFile(file)
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { server, base: `http://127.0.0.1:${server.address().port}` }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
/** UI_AUDIO_DEBUG=1이면 단계마다 한 줄(어디서 멈췄는지 볼 때). */
const debug = (...a) => process.env.UI_AUDIO_DEBUG && console.error(new Date().toISOString().slice(11, 23), ...a)
/** 답이 오지 않는 CDP 호출이 측정 전체를 세우지 않게 한다. */
const within = (ms, what, promise) => Promise.race([promise, sleep(ms).then(() => Promise.reject(new Error(`${what}: ${ms / 1000}초 안에 끝나지 않았다`)))])

export function cpuTimes() {
  let idle = 0
  let total = 0
  for (const c of os.cpus()) {
    idle += c.times.idle
    total += c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle
  }
  return { idle, total }
}

/** trace의 DrawFrame → 초당 그린 프레임. 창(레이어 트리)마다·프로세스마다 따로 찍히므로 가장 많이 그린 하나의 것을 센다. */
export function drawnPerSecond(events, seconds) {
  return Math.max(0, ...drawnPerLayer(events, seconds))
}

/** 창(프로세스·레이어 트리)마다의 초당 그린 프레임, 큰 것부터 — 여러 장을 띄웠을 때 몇 장이 실제로 그려졌는지 본다. */
export function drawnPerLayer(events, seconds) {
  const by = new Map()
  for (const e of events) {
    if (e.name !== 'DrawFrame') continue
    const key = `${e.pid}:${e.args?.layerTreeId ?? ''}`
    by.set(key, (by.get(key) ?? 0) + 1)
  }
  return [...by.values()].map((n) => Math.round((n / seconds) * 10) / 10).sort((a, b) => b - a)
}

/** 가장 넓은 모니터의 작업 영역(Windows — 다른 OS나 실패하면 null: 창을 옮기지 않고 브라우저가 놓는 대로 둔다). */
function widestScreen() {
  if (process.platform !== 'win32') return null
  const ps = "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { $w = $_.WorkingArea; \"$($w.X),$($w.Y),$($w.Width),$($w.Height)\" }"
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) return null
  const screens = r.stdout.split(/\r?\n/).map((l) => l.trim().split(',').map(Number)).filter((v) => v.length === 4 && v.every(Number.isFinite)).map(([left, top, width, height]) => ({ left, top, width, height }))
  return screens.sort((x, y) => y.width * y.height - x.width * x.height)[0] ?? null
}

const freePort = () => new Promise((done, fail) => {
  const s = createServer()
  s.on('error', fail)
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => done(port))
  })
})

const GPU_ARGS = ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=d3d11']

/** 실제 앱(band.exe)을 띄우고 그 WebView2에 CDP로 붙는다. 프로필은 `dataDir`(사용자의 실제 앱 데이터와 섞이지 않게). */
async function launchApp(appExe, dataDir, chromium) {
  const port = await freePort()
  mkdirSync(dataDir, { recursive: true })
  const child = spawn(appExe, [], {
    stdio: 'ignore',
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: dataDir, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --disable-features=CalculateNativeWinOcclusion` },
  })
  const kill = async () => {
    if (child.exitCode === null) child.kill()
  }
  try {
    let browser = null
    for (let i = 0; i < 60 && !browser; i++) {
      await sleep(500)
      if (child.exitCode !== null) throw new Error(`앱이 바로 끝났다(끝 코드 ${child.exitCode}) — 이미 떠 있는 Band 앱이 있으면 닫는다`)
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null)
    }
    if (!browser) throw new Error('앱의 WebView2에 붙지 못했다(30초)')
    return { browser, pid: child.pid, close: async () => { await browser.close().catch(() => undefined); await kill() } }
  } catch (e) {
    await kill()
    throw e
  }
}

/** 조건의 화면을 띄운다. 돌려주는 `sample()`은 그때까지의 누적 값, `finish()`는 재고 난 뒤의 확인, `close()`는 이 브라우저(앱)만 닫는다. */
async function startLoad(spec, { chromium, bases, opts, out }) {
  const base = bases[spec.dist]
  const isApp = spec.browser === 'tauri'
  const headed = isApp || opts.window === 'headed'
  let browser
  let close
  let pid = null
  if (isApp) {
    const app = await launchApp(opts.appExe, join(out, 'webview2-profile'), chromium)
    ;({ browser, close, pid } = app)
  } else {
    // headed: 실제 창 + 하드웨어 GPU, 다른 창이 덮어도 그리기를 멈추지 않는다. headless: 새 headless(channel 'chromium'은 headless 전용
    // 셸(소프트웨어 그리기)이 아니라 온전한 브라우저를 쓴다)
    browser = await chromium.launch({ channel: spec.browser, headless: !headed, args: headed ? [...GPU_ARGS, '--disable-features=CalculateNativeWinOcclusion'] : GPU_ARGS })
    close = () => browser.close()
  }
  try {
    const admin = await browser.newBrowserCDPSession()
    const info = await admin.send('SystemInfo.getInfo')
    const gpu = {
      mode: isApp ? '실제 앱 창(Tauri + WebView2)' : headed ? '실제 창(headed)' : 'headless(창 없음)',
      version: browser.version(),
      gpuCompositing: info.gpu?.featureStatus?.gpu_compositing ?? '?',
      rasterization: info.gpu?.featureStatus?.rasterization ?? '?',
      glRenderer: info.gpu?.auxAttributes?.glRenderer ?? info.gpu?.devices?.[0]?.deviceString ?? '?',
    }
    const screen = headed && !isApp ? (opts.screen ?? widestScreen()) : null
    const bounds = screen ? layout(spec.pages.map((p) => p.viewport), screen) : []
    const pages = []
    for (const [i, p] of spec.pages.entries()) {
      let context
      let pg
      if (isApp) {
        context = browser.contexts()[0]
        pg = context.pages()[0] ?? (await context.waitForEvent('page'))
      } else {
        // headed는 창 크기가 곧 화면 크기(화면 배율도 그 모니터의 것), headless는 뷰포트를 정해 준다
        context = await browser.newContext({ ...(headed ? { viewport: null } : { viewport: p.viewport, deviceScaleFactor: 1 }), colorScheme: 'dark', reducedMotion: spec.reducedMotion ? 'reduce' : 'no-preference' })
        await context.route((url) => !url.href.startsWith(base), (route) => route.abort()) // 가짜 주소로 나가는 요청은 끊는다
        pg = await context.newPage()
      }
      const cdp = await context.newCDPSession(pg)
      if (bounds[i]) {
        const { windowId } = await cdp.send('Browser.getWindowForTarget')
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } })
        // 두 번: 배율이 다른 모니터로 옮겨지면 OS가 창 크기를 배율만큼 바꾼다 — 옮긴 뒤 다시 맞춘다
        for (let k = 0; k < 2; k++) {
          await cdp.send('Browser.setWindowBounds', { windowId, bounds: bounds[i] })
          await sleep(300)
        }
      }
      debug('page', i, p.query)
      // 앱 창은 제 첫 화면을 여는 중일 수 있다 — 그 이동이 끝난 뒤 보내고, 밀려났으면 다시 보낸다
      if (isApp) await pg.waitForLoadState('load').catch(() => undefined)
      for (let attempt = 0; ; attempt++) {
        await pg.goto(`${base}/dev/room?${p.query}`).catch(() => undefined)
        const shown = await pg.getByTestId('room-preview').waitFor({ state: 'attached', timeout: 10_000 }).then(() => true, () => false)
        if (shown) break
        if (attempt >= 3) throw new Error(`미리보기 화면이 뜨지 않았다: ${p.query}`)
      }
      await cdp.send('Performance.enable')
      if (spec.throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: spec.throttle })
      pages.push({ query: p.query, pg, cdp, minimize: spec.minimized && bounds[i] ? async () => cdp.send('Browser.setWindowBounds', { windowId: (await cdp.send('Browser.getWindowForTarget')).windowId, bounds: { windowState: 'minimized' } }) : null })
    }
    await sleep(spec.throttle > 1 ? 5000 : 2500) // 글꼴·지연 조각, 느린 기기 판단이 끝난 뒤부터
    // 움직이는가: 화면의 인라인 style 전체가 0.7초 사이에 달라지는지(레벨 막대는 style로 값을 받는다). 보이는가: visibilityState
    const look = (pg) => pg.evaluate(() => ({ style: [...document.querySelectorAll('[style]')].map((e) => e.getAttribute('style')).join('|'), visible: document.visibilityState === 'visible', width: innerWidth, height: innerHeight, dpr: devicePixelRatio, stepped: document.documentElement.hasAttribute('data-level-motion') }))
    const check = async () => {
      const before = await Promise.all(pages.map((p) => look(p.pg)))
      await sleep(700)
      const after = await Promise.all(pages.map((p) => look(p.pg)))
      return pages.map((_, i) => ({ moving: before[i].style !== after[i].style, visible: after[i].visible, width: after[i].width, height: after[i].height, dpr: after[i].dpr, stepped: after[i].stepped }))
    }
    // 프레임이 실제로 그려지는가: 재고 난 직후 첫 장을 3초 trace해 DrawFrame을 센다(재는 동안에는 켜지 않는다 — trace도 부하다)
    let state = null
    const fps = async () => {
      debug('trace start')
      await within(30_000, 'trace 시작', browser.startTracing(pages[0].pg, { categories: ['devtools.timeline.frame', 'disabled-by-default-devtools.timeline.frame'] }))
      await sleep(3000)
      const trace = JSON.parse((await within(60_000, 'trace 끝', browser.stopTracing())).toString())
      debug('trace done', trace.traceEvents.length)
      if (process.env.UI_AUDIO_DEBUG) writeFileSync(join(out, 'last-trace.json'), JSON.stringify(trace.traceEvents.filter((e) => e.name === 'DrawFrame').slice(0, 400)))
      state.fpsLayers = drawnPerLayer(trace.traceEvents, 3)
      return drawnPerSecond(trace.traceEvents, 3)
    }
    debug('pages up')
    state = { gpu, pid, pages, fpsLayers: null, checkStart: await check(), checkEnd: null, fpsEnd: null, priority: null }
    // 처음 확인(움직이고 보이는가)을 한 뒤에 최소화·우선순위를 바꾼다 — 재는 동안의 상태는 checkEnd가 말한다
    for (const p of pages) await p.minimize?.()
    const pids = (await admin.send('SystemInfo.getProcessInfo')).processInfo.map((p) => p.id)
    state.priority = processPriority(pids, spec.lowPriority ? 'BelowNormal' : null)
    if (spec.minimized || spec.lowPriority) await sleep(1500)
    debug('ready')
    state.sample = async () => {
      const procs = (await admin.send('SystemInfo.getProcessInfo')).processInfo
      const task = await Promise.all(pages.map(async (p) => (await p.cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0))
      return { at: performance.now(), cpu: procs.reduce((sum, p) => sum + p.cpuTime, 0), gpuCpu: procs.filter((p) => p.type === 'GPU').reduce((sum, p) => sum + p.cpuTime, 0), task }
    }
    state.finish = async () => {
      debug('finish')
      state.checkEnd = await within(30_000, '재고 난 뒤 확인', check())
      state.fpsEnd = await fps()
    }
    state.close = close
    return state
  } catch (e) {
    await close().catch(() => undefined)
    throw e
  }
}

/** 프로세스들의 우선순위 등급을 읽는다(`set`이면 먼저 그 등급으로 바꾼다 — 이 스크립트가 띄운 브라우저의 PID만 넘긴다). {등급: 프로세스 수} */
function processPriority(pids, set) {
  if (process.platform !== 'win32' || !pids.length) return null
  const ps = `$p = Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue; ${set ? `$p | ForEach-Object { try { $_.PriorityClass = '${set}' } catch {} }; ` : ''}$p | ForEach-Object { $_.Refresh(); [string]$_.PriorityClass } | Group-Object | ForEach-Object { "$($_.Name)=$($_.Count)" }`
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true })
  return Object.fromEntries(r.stdout.split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.split('=')[0], Number(l.split('=')[1])]))
}

/**
 * 코어마다의 누적 OS 카운터(원값): DPC·인터럽트·커널·바쁜 시간과 코어 파킹 상태. 재기 전·후에 한 번씩 읽어 그 사이의 평균을 낸다
 * (재는 동안에는 아무것도 돌리지 않는다). 이름이 OS 언어와 무관한 WMI 원값 클래스를 쓴다.
 */
/** 헛도는 프로세스의 코드: 부모가 사라지거나 정한 시간이 지나면 스스로 끝난다(스크립트가 강제로 죽어도 남아 돌지 않게). */
export const SPINNER_CODE = `const end = Date.now() + Number(process.argv[1]) * 1000
for (;;) {
  for (let i = 0; i < 2e7; i++);
  if (Date.now() > end) process.exit(0)
  try { process.kill(process.ppid, 0) } catch { process.exit(0) }
}`

/**
 * 헛도는 프로세스를 코어마다 하나씩 띄워 **그 코어에만** 묶는다.
 * low = true: 가장 낮은 우선순위(Idle) — 코어 깨워 두기(+awake). false: 보통 우선순위 — 다른 프로그램의 부하(+load).
 */
export function startSpinners(cpus, { low, seconds }) {
  const kids = cpus.map(() => spawn(process.execPath, ['-e', SPINNER_CODE, String(seconds)], { stdio: 'ignore', windowsHide: true }))
  const fail = (why) => {
    kids.forEach((x) => x.kill())
    throw new Error(`헛도는 프로세스: ${why}`)
  }
  if (low) {
    try {
      kids.forEach((k) => os.setPriority(k.pid, os.constants.priority.PRIORITY_LOW))
    } catch {
      // 우선순위를 못 낮추면 엔진의 CPU를 뺏는다 — 돌리지 않는다
      fail('우선순위를 낮추지 못했다')
    }
  }
  if (process.platform === 'win32') {
    const cmd = kids.map((k, i) => `(Get-Process -Id ${k.pid}).ProcessorAffinity = [IntPtr]${2 ** cpus[i]}`).join('; ')
    const r = spawnSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', windowsHide: true })
    if (r.status !== 0) fail(`코어에 묶지 못했다 — ${r.stderr}`)
  }
  return { pids: kids.map((k) => k.pid), stop: () => kids.forEach((k) => k.kill()) }
}

function osCounters() {
  if (process.platform !== 'win32') return null
  const ps = "Get-CimInstance Win32_PerfRawData_Counters_ProcessorInformation | Where-Object { $_.Name -notmatch '_Total' } | ForEach-Object { \"$($_.Name)|$($_.PercentDPCTime)|$($_.PercentInterruptTime)|$($_.PercentPrivilegedTime)|$($_.PercentProcessorTime)|$($_.ParkingStatus)|$($_.Timestamp_Sys100NS)\" }"
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true })
  const rows = r.stdout.split(/\r?\n/).filter((l) => l.includes('|')).map((l) => l.split('|'))
  return rows.length ? Object.fromEntries(rows.map(([name, dpc, irq, priv, idle, parked, ts]) => [Number(name.split(',')[1]), { dpc: Number(dpc), irq: Number(irq), priv: Number(priv), idle: Number(idle), parked: Number(parked), ts: Number(ts) }])) : null
}

/** 두 `osCounters()` 사이의 코어별 평균 %(DPC·인터럽트·커널·바쁨)와 파킹 상태(앞·뒤 순간값). `cpus`가 있으면 그 코어만. */
export function osCounterDelta(a, b, cpus) {
  if (!a || !b) return null
  const out = {}
  for (const cpu of Object.keys(b).map(Number).filter((c) => a[c] && (!cpus || cpus.includes(c)))) {
    const dt = b[cpu].ts - a[cpu].ts
    if (dt <= 0) continue
    const pct = (k) => Math.round(((b[cpu][k] - a[cpu][k]) / dt) * 1000) / 10
    out[cpu] = { dpcPct: pct('dpc'), irqPct: pct('irq'), kernelPct: pct('priv'), busyPct: Math.round((1 - (b[cpu].idle - a[cpu].idle) / dt) * 1000) / 10, parked: [a[cpu].parked, b[cpu].parked] }
  }
  return out
}

/** 두 표본 사이의 부하. `finish()` 뒤에 부르면 재기 전·후 확인이 함께 실린다. */
function loadBetween(a, b, load) {
  const wall = (b.at - a.at) / 1000
  const end = load.checkEnd ?? load.checkStart
  return {
    browserCpuPct: ((b.cpu - a.cpu) / wall) * 100,
    gpuProcCpuPct: ((b.gpuCpu - a.gpuCpu) / wall) * 100,
    mainMsPerS: (b.task.reduce((sum, t, i) => sum + (t - a.task[i]), 0) / wall) * 1000,
    drawnFps: load.fpsEnd,
    drawnFpsPerLayer: load.fpsLayers,
    checkError: load.checkError ?? null,
    priority: load.priority,
    pages: load.pages.map((p, i) => ({
      query: p.query,
      moving: load.checkStart[i].moving && end[i].moving,
      visible: load.checkStart[i].visible && end[i].visible,
      width: end[i].width,
      height: end[i].height,
      dpr: end[i].dpr,
      stepped: end[i].stepped,
      mainMsPerS: ((b.task[i] - a.task[i]) / wall) * 1000,
    })),
  }
}

/** 이 스크립트가 띄운 프로브 하나를 끝까지 기다린다. */
function runProbe(exe, args) {
  return new Promise((done) => {
    const child = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let err = ''
    child.stdout.on('data', () => undefined)
    child.stderr.on('data', (d) => (err += d))
    child.on('error', (e) => done({ code: -1, err: String(e) }))
    child.on('close', (code) => done({ code, err: err.slice(-2000) }))
  })
}

const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null)

function defaultProbeDir() {
  const r = spawnSync('cargo', ['metadata', '--format-version', '1', '--no-deps'], { cwd: join(ROOT, 'client/src-tauri'), encoding: 'utf8', maxBuffer: 64 << 20 })
  if (r.status !== 0) throw new Error(`cargo metadata 실패 — --probe-dir로 프로브 폴더를 준다\n${r.stderr}`)
  return join(JSON.parse(r.stdout).target_directory, 'release', 'examples')
}

/** 전원 구성표: 이름은 OS 언어·코드페이지를 타므로 GUID로 읽어 기본 세 가지만 이름을 붙인다. */
export function powerPlanName(text) {
  const guid = text.match(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i)?.[0]?.toLowerCase()
  const known = { '381b4222-f694-41f0-9685-ff5bb260df2e': '균형 조정', '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c': '고성능', 'a1841308-3541-4fab-bc81-f71556f20b4a': '절전' }
  return guid ? `${known[guid] ?? '사용자 지정'} (${guid})` : '?'
}

function powerPlan() {
  const r = spawnSync('powercfg', ['/getactivescheme'], { encoding: 'latin1', windowsHide: true })
  return r.status === 0 ? powerPlanName(r.stdout) : '?'
}

async function main(o) {
  const specs = Object.fromEntries(o.conditions.map((c) => [c, conditionSpec(c, o)]))
  const total = runSeconds(o) * o.rounds * o.conditions.length
  console.log(`계획: 라운드 ${o.rounds} × 조건 ${o.conditions.join(',')} — 실행 ${o.rounds * o.conditions.length}번, 약 ${(total / 60).toFixed(0)}분`)
  for (let r = 0; r < o.rounds; r++) console.log(`  라운드 ${r + 1}: ${roundOrder(o.conditions, r).join(' → ')}`)
  if (o.dryRun) return

  const exe = process.platform === 'win32' ? '.exe' : ''
  const probeDir = o.probeDir ?? defaultProbeDir()
  const meshExe = join(probeDir, `ui_load_probe${exe}`)
  const devExe = join(probeDir, `xrun_probe${exe}`)
  for (const p of [meshExe, ...(o.deviceDriver === 'none' ? [] : [devExe])]) if (!existsSync(p)) throw new Error(`프로브가 없다: ${p} — cargo build --release -p band-engine --example ui_load_probe --example xrun_probe`)
  const needsUi = Object.values(specs).some((s) => s.pages)
  if (needsUi && !existsSync(join(o.dist, 'index.html'))) throw new Error(`e2e 빌드가 없다: ${o.dist} — cd client && npm run e2e:build`)

  if (o.affinityMask) {
    // 이 프로세스를 묶으면 뒤에 띄우는 자식(브라우저·앱·프로브와 그 자식)이 물려받는다
    const r = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${process.pid}).ProcessorAffinity = [IntPtr]${o.affinityMask}`], { encoding: 'utf8', windowsHide: true })
    if (r.status !== 0) throw new Error(`--affinity-mask를 걸지 못했다: ${r.stderr}`)
    console.log(`논리 프로세서 ${maskCpus(o.affinityMask).join(',')}에만 묶음(${maskCpus(o.affinityMask).length}개)`)
  }
  const out = o.out ?? resolve(`ui-audio-proof-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  mkdirSync(out, { recursive: true })
  const servers = []
  const bases = {}
  let chromium = null
  if (needsUi) {
    // playwright는 client의 의존이다
    ;({ chromium } = createRequire(pathToFileURL(join(ROOT, 'client/package.json')))('@playwright/test'))
    for (const [key, dist] of [['new', o.dist], ['old', o.oldDist]]) {
      if (!dist) continue
      const s = await serve(dist)
      servers.push(s.server)
      bases[key] = s.base
    }
  }
  const env = { startedAt: new Date().toISOString(), cpu: os.cpus()[0]?.model ?? '?', logicalCpus: os.cpus().length, os: `${os.type()} ${os.release()}`, powerPlan: powerPlan(), affinityCpus: o.affinityMask ? maskCpus(o.affinityMask) : null, browsers: {} }
  // --resume: 같은 결과 폴더의 끝난 실행(runs.jsonl)은 다시 돌리지 않는다
  if (o.resume && existsSync(join(out, 'results.json'))) {
    const diff = resumeMismatch(JSON.parse(readFileSync(join(out, 'results.json'), 'utf8')).opts, o)
    if (diff.length) throw new Error(`--resume: 이 폴더의 옛 실행과 재는 조건이 다르다(${diff.join(', ')}) — 같은 인자로 돌리거나 다른 --out을 쓴다`)
  }
  // 프로브가 실패한 실행은 끝난 것으로 치지 않는다(다시 돈다)
  const runs = o.resume && existsSync(join(out, 'runs.jsonl')) ? readFileSync(join(out, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.mesh && !r.meshError) : []
  const done = new Set(runs.map((r) => `r${r.round + 1}-${r.condition}`))
  runs.forEach((r) => r.gpu && (env.browsers[conditionSpec(r.condition).browser] = r.gpu))
  const save = () => {
    runs.sort((a, b) => a.round - b.round || a.startedAt.localeCompare(b.startedAt))
    const summary = summarize(runs, o.conditions)
    writeFileSync(join(out, 'results.json'), JSON.stringify({ opts: o, env, summary, runs }, null, 2))
    writeFileSync(join(out, 'results.md'), renderMarkdown({ opts: o, runs, summary, env }))
  }
  let active = null
  let spinners = null
  const stop = async () => {
    spinners?.stop()
    await active?.close().catch(() => undefined)
    servers.forEach((s) => s.close())
  }
  process.on('SIGINT', () => stop().finally(() => process.exit(130)))

  try {
    for (let r = 0; r < o.rounds; r++) {
      for (const cond of roundOrder(o.conditions, r)) {
        const spec = specs[cond]
        const tag = `r${r + 1}-${cond}`
        const run = { round: r, condition: cond, startedAt: new Date().toISOString() }
        if (done.has(tag)) continue
        try {
          active = spec.pages ? await startLoad(spec, { chromium, bases, opts: o, out }) : null
        } catch (e) {
          // 화면을 띄우지 못한 실행은 재지 않고 넘어간다(다른 조건을 화면 없이 잰 값으로 채우지 않는다) — --resume으로 다시 돌린다
          console.log(`${tag}: 화면을 띄우지 못해 건너뜀 — ${String(e.message ?? e).split('\n')[0]}`)
          appendFileSync(join(out, 'skipped.jsonl'), `${JSON.stringify({ tag, error: String(e.message ?? e) })}\n`)
          env.skipped = (env.skipped ?? 0) + 1
          continue
        }
        if (active) env.browsers[spec.browser] = active.gpu
        // 재기 직전 3초의 PC 전체 CPU(화면은 떠 있고 프로브는 아직 — 다른 프로그램이 PC를 쓰고 있는지 본다)
        const pre0 = cpuTimes()
        await sleep(3000)
        const pre1 = cpuTimes()
        run.cpuBeforePct = (1 - (pre1.idle - pre0.idle) / (pre1.total - pre0.total)) * 100
        spinners = spec.keepAwake || spec.bgLoad ? startSpinners(o.affinityMask ? maskCpus(o.affinityMask) : os.cpus().map((_, i) => i), { low: !spec.bgLoad, seconds: runSeconds(o) + 60 }) : null
        if (spinners) run[spec.bgLoad ? 'bgLoad' : 'keepAwake'] = spinners.pids.length
        const os0 = osCounters()
        const sys0 = cpuTimes()
        const l0 = await active?.sample()
        const meshOut = join(out, `${tag}-mesh.json`)
        const mesh = await runProbe(meshExe, ['--engines', String(o.engines), '--preset', o.preset, '--seconds', String(o.seconds), '--label', tag, '--out', meshOut, ...(o.witness ? ['--witness'] : []), ...(o.meshRate ? ['--rate', String(o.meshRate)] : []), ...(spec.tapOld ? ['--tap-priority', 'normal'] : spec.tap9 ? ['--tap-priority', 'above'] : [])])
        run.osCounters = osCounterDelta(os0, osCounters(), o.affinityMask ? maskCpus(o.affinityMask) : null)
        spinners?.stop()
        spinners = null
        const l1 = await active?.sample()
        run.mesh = readJson(meshOut)
        if (mesh.code !== 0 || !run.mesh) run.meshError = `끝 코드 ${mesh.code}: ${mesh.err}`
        if (o.deviceDriver !== 'none') {
          const devOut = join(out, `${tag}-device.json`)
          const dev = await runProbe(devExe, ['--driver', o.deviceDriver, '--preset', o.preset, '--minutes', String(o.seconds / 60), '--out', devOut])
          run.device = readJson(devOut)
          // 끝 코드 0 = 통과·판정 불가(재기는 했다), 1 = 실패(xrun 등 — 값은 파일에 있다), 그 밖 = 재지 못함
          if (![0, 1].includes(dev.code) || !run.device) run.deviceError = `끝 코드 ${dev.code}: ${dev.err}`
        }
        const l2 = await active?.sample()
        const sys1 = cpuTimes()
        run.systemCpuPct = (1 - (sys1.idle - sys0.idle) / (sys1.total - sys0.total)) * 100
        if (active) {
          // 재고 난 뒤의 확인이 실패해도 잰 값은 남긴다(확인 못 함으로 적는다)
          await active.finish().catch((e) => (active.checkError = String(e.message ?? e)))
          run.load = loadBetween(l0, l2, active)
          run.loadDuringMesh = loadBetween(l0, l1, active)
          run.gpu = active.gpu
        }
        await active?.close()
        active = null
        runs.push(run)
        appendFileSync(join(out, 'runs.jsonl'), `${JSON.stringify(run)}\n`)
        save()
        const f = flatten(run)
        console.log(`${tag}: xrun ${f.meshXruns} · 늦음 p99 ${f.lateP99Us}µs 최대 ${f.lateMaxUs}µs · 은닉 ${fmt(f.concealPct, 4)}% · 버퍼 p50 ${fmt(f.bufferP50Ms, 2)}ms · 레벨 간격 최대 ${fmt(f.levelGapMaxMs, 0)}ms · 장치 xrun ${f.devXruns ?? '—'} · 브라우저 CPU ${fmt(f.browserCpuPct, 1)}% · PC ${fmt(f.systemCpuPct, 1)}%${f.stallIncidents ? ` · **멈춤 ${f.stallIncidents}번 최대 ${fmt(f.stallMaxMs, 0)}ms [${stallIncidents(run.mesh).map((i) => `${i.cause}/${i.side}`).join(' ')}]**` : ''}${run.meshError ? ` · 풀메시 오류: ${run.meshError}` : ''}${run.deviceError ? ` · 장치 오류: ${run.deviceError}` : ''}`)
        await sleep(o.cooldownS * 1000)
      }
    }
  } finally {
    await stop()
  }
  console.log(`\n${readFileSync(join(out, 'results.md'), 'utf8').split('## 실행별')[0]}\n결과: ${out}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  main(opts).catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
