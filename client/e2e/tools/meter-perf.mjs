/**
 * 레벨 막대가 움직이는 합주실 화면의 메인 스레드 비용을 잰다 (UI A+ 1단계, CI 밖의 수동 도구).
 *
 *   npm run e2e:build
 *   node e2e/tools/meter-perf.mjs --dist e2e/.dist --label after [--seconds 30] [--runs 3] [--css "<끼울 CSS>"] [--out result.json] [--browser edge-gpu]
 *
 * e2e 빌드(가짜 주소)를 직접 띄워 /dev/room?view=performer&levels=move(연주자 5명 + 전체, 960×600, 다크)와 관객 PA 탭을
 * 보통 속도와 CPU 4배 느리게로 연다. 한 번에 seconds초를 trace로 기록해 렌더러 메인 스레드 시간을 종류별(스크립트 / 스타일+배치 / 그리기 / 합성 준비)로
 * 나누고, 프레임 수·늦은 프레임·50 ms 넘는 작업을 센다. runs번 재서 가운데 값을 낸다.
 * 한계: headless Chromium(소프트웨어 GPU일 수 있다)의 메인 스레드만 본다 — 래스터·GPU 스레드와 실제 WebView2는 보지 못한다.
 */
import { createServer } from 'node:http'
import { readFile, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from '@playwright/test'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}
const dist = resolve(arg('dist', 'e2e/.dist'))
const label = arg('label', 'run')
const seconds = Number(arg('seconds', '30'))
const runs = Number(arg('runs', '3'))
const css = arg('css', '')
const out = arg('out', '')

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.map': 'application/json' }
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
const base = `http://127.0.0.1:${server.address().port}`

const KIND = {
  script: ['FunctionCall', 'EvaluateScript', 'TimerFire', 'FireAnimationFrame', 'EventDispatch', 'RunMicrotasks', 'MinorGC', 'MajorGC', 'V8.GC_SCAVENGER', 'V8.GC_MARK_COMPACTOR', 'v8.compile', 'v8.run'],
  style: ['UpdateLayoutTree', 'RecalculateStyles', 'Layout', 'ParseAuthorStyleSheet', 'IntersectionObserverController::computeIntersections'],
  paint: ['PrePaint', 'Paint', 'PaintImage', 'Decode Image'],
  composite: ['Layerize', 'Commit', 'UpdateLayer', 'UpdateLayerTree', 'CompositeLayers'],
}
const kindOf = new Map(Object.entries(KIND).flatMap(([kind, names]) => names.map((n) => [n, kind])))

/** trace → 메인 스레드의 종류별 자기 시간(ms)과 50 ms 넘는 작업 수 */
function summarize(trace) {
  const events = trace.traceEvents
  const mains = events.filter((e) => e.ph === 'M' && e.name === 'thread_name' && e.args?.name === 'CrRendererMain').map((e) => `${e.pid}:${e.tid}`)
  const counts = new Map()
  for (const e of events) if (e.ph === 'X') counts.set(`${e.pid}:${e.tid}`, (counts.get(`${e.pid}:${e.tid}`) ?? 0) + 1)
  const main = mains.sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))[0]
  const xs = events.filter((e) => e.ph === 'X' && `${e.pid}:${e.tid}` === main && e.dur !== undefined).sort((a, b) => a.ts - b.ts || b.dur - a.dur)
  const total = { script: 0, style: 0, paint: 0, composite: 0, other: 0 }
  let longTasks = 0
  let busy = 0
  const stack = [] // { end, kind, child }
  const close = (until) => {
    while (stack.length && stack[stack.length - 1].end <= until) {
      const done = stack.pop()
      total[done.kind] += (done.dur - done.child) / 1000
      if (stack.length) stack[stack.length - 1].child += done.dur
    }
  }
  for (const e of xs) {
    close(e.ts)
    const parent = stack[stack.length - 1]
    if (!parent) {
      busy += e.dur / 1000
      if (e.dur > 50_000) longTasks++
    }
    stack.push({ end: e.ts + e.dur, dur: e.dur, child: 0, kind: kindOf.get(e.name) ?? parent?.kind ?? 'other' })
  }
  close(Infinity)
  return { ...total, busy, longTasks }
}

async function measure(browser, { query, throttle }) {
  const context = await browser.newContext({ viewport: { width: 960, height: 600 }, colorScheme: 'dark', deviceScaleFactor: 1 })
  await context.route((url) => !url.href.startsWith(base), (route) => route.abort()) // 가짜 주소로 나가는 요청은 끊는다
  const page = await context.newPage()
  await page.goto(`${base}/dev/room?${query}`)
  await page.getByRole('meter').first().waitFor()
  if (css) await page.addStyleTag({ content: css })
  const cdp = await context.newCDPSession(page)
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle })
  await page.waitForTimeout(2000) // 글꼴·지연 조각이 다 온 뒤부터
  await page.evaluate(() => {
    const w = window
    w.__frames = []
    w.__long = 0
    new PerformanceObserver((list) => (w.__long += list.getEntries().length)).observe({ entryTypes: ['longtask'] })
    const tick = (t) => {
      w.__frames.push(t)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await browser.startTracing(page, { categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'blink.user_timing'] })
  await page.waitForTimeout(seconds * 1000)
  const trace = JSON.parse((await browser.stopTracing()).toString())
  const { frames, long } = await page.evaluate(() => ({ frames: window.__frames, long: window.__long }))
  await context.close()
  const gaps = frames.slice(1).map((t, i) => t - frames[i])
  const span = (frames[frames.length - 1] - frames[0]) / 1000
  const s = summarize(trace)
  const perSec = (ms) => Math.round((ms / seconds) * 100) / 100
  return {
    scriptMsPerS: perSec(s.script),
    styleLayoutMsPerS: perSec(s.style),
    paintMsPerS: perSec(s.paint),
    compositeMsPerS: perSec(s.composite),
    otherMsPerS: perSec(s.other),
    mainBusyMsPerS: perSec(s.busy),
    fps: Math.round((gaps.length / span) * 10) / 10,
    lateFrames: gaps.filter((g) => g > 25).length, // 60 Hz에서 한 프레임 넘게 늦은 것
    longTasksTrace: s.longTasks,
    longTasksObserver: long,
  }
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const CASES = [
  { name: 'room 1x', query: 'view=performer&theme=dark&levels=move', throttle: 1 },
  { name: 'room 4x', query: 'view=performer&theme=dark&levels=move', throttle: 4 },
  { name: 'pa 1x', query: 'view=performer&theme=dark&levels=move&pa=tab', throttle: 1 },
  { name: 'pa 4x', query: 'view=performer&theme=dark&levels=move&pa=tab', throttle: 4 },
]
// --browser edge-gpu: 실제 창(headed) Edge + 하드웨어 GPU로 잰다 — WebView2와 같은 엔진이고, 합성 단계에서 도는 움직임(transform transition)이
// 메인 스레드를 쓰지 않는지는 이쪽에서만 보인다(headless는 움직임을 모두 메인 스레드에서 돌린다)
const browser = arg('browser', 'headless') === 'edge-gpu'
  ? await chromium.launch({ channel: 'msedge', headless: false, args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization'] })
  : await chromium.launch()
const result = {}
for (const c of CASES) {
  const samples = []
  for (let i = 0; i < runs; i++) samples.push(await measure(browser, c))
  result[c.name] = Object.fromEntries(Object.keys(samples[0]).map((k) => [k, median(samples.map((s) => s[k]))]))
  console.log(label, c.name, JSON.stringify(result[c.name]))
}
await browser.close()
server.close()
if (out) await writeFile(out, JSON.stringify({ label, seconds, runs, css, result }, null, 2))
