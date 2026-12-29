/**
 * 레벨 막대가 움직이는 합주실 화면의 비용을 잰다 (UI A+ 1단계, CI 밖의 수동 도구).
 *
 *   npm run e2e:build
 *   node e2e/tools/meter-perf.mjs --dist e2e/.dist --label after [--seconds 30] [--runs 3] [--css "<끼울 CSS>"] [--out result.json]
 *                                 [--browser edge-gpu] [--only "room 1x,web phone 4x"]
 *
 * e2e 빌드(가짜 주소)를 직접 띄워 레벨이 100 ms마다 바뀌는 미리보기(`levels=move`, 다크)를 연다:
 *   room — 앱 합주실(연주자 5명 + 전체, 960×600), pa — 그 화면의 관객 PA 탭, viewer pa — 연주하지 않는 권한자의 관객 PA 탭,
 *   web pc — 웹 관람(1200×700), web phone — 웹 관람 휴대폰(390×780). 1x는 보통 속도, 4x는 CPU 4배 느리게.
 * 한 번에 seconds초를 trace로 기록해
 *   - 렌더러 메인 스레드 시간(ms/초)을 종류별(스크립트 / 스타일+배치 / 그리기 / 합성 준비 / 그 밖)로 나누고,
 *   - 합성(Compositor)·래스터(CompositorTileWorker)·GPU(CrGpuMain, VizCompositorThread) 스레드가 일한 시간(ms/초)을 더하고,
 *   - 그려진 프레임 수(DrawFrame)와 메인 스레드 프레임 수(BeginMainThreadFrame), 50 ms 넘는 작업을 센다.
 * runs번 재서 가운데 값을 내고, 메인 스레드 합계는 최소~최대도 같이 찍는다.
 *
 * 페이지 안에서 아무것도 돌리지 않는다(프레임을 세려고 rAF를 돌리면 매 프레임 메인 스레드 프레임이 강제돼, 합성 단계에서만 도는 움직임의
 * 이득이 보이지 않는다). 그래서 화면이 가만히 있으면 프레임 수는 0에 가깝다 — "초당 프레임"은 매끄러움이 아니라 그린 횟수다.
 * 움직이는 것: 채널 스트립·관객 PA 탭의 방송 레벨 막대(paLevel)·사진 고리, 웹은 연주자 카드와 방송 카드의 레벨 막대·VU 바늘(방송 전체 레벨).
 * 시작할 때 그리는 방식(chrome://gpu의 Compositing·Rasterization·GL_RENDERER)을 찍는다 — 헤드리스는 소프트웨어로 그릴 수 있다.
 * `--browser edge-gpu`는 창을 화면에 띄워 잰다: 창이 가려지거나 내려가면 그리기가 멈춰 값이 작게 나오므로 재는 끝에 보이는 상태였는지 확인하고 아니면 멈춘다.
 * 한계: 실제 WebView2·실제 신호는 보지 못한다.
 */
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { arg, serveDist } from './serveDist.mjs'

const dist = resolve(arg('dist', 'e2e/.dist'))
const label = arg('label', 'run')
const seconds = Number(arg('seconds', '30'))
const runs = Number(arg('runs', '3'))
const css = arg('css', '')
const out = arg('out', '')
const only = arg('only', '')
const { base, close } = await serveDist(dist)

const KIND = {
  script: ['FunctionCall', 'EvaluateScript', 'TimerFire', 'FireAnimationFrame', 'EventDispatch', 'RunMicrotasks', 'MinorGC', 'MajorGC', 'V8.GC_SCAVENGER', 'V8.GC_MARK_COMPACTOR', 'v8.compile', 'v8.run'],
  style: ['UpdateLayoutTree', 'RecalculateStyles', 'Layout', 'ParseAuthorStyleSheet', 'IntersectionObserverController::computeIntersections'],
  paint: ['PrePaint', 'Paint', 'PaintImage', 'Decode Image'],
  composite: ['Layerize', 'Commit', 'UpdateLayer', 'UpdateLayerTree', 'CompositeLayers'],
}
const kindOf = new Map(Object.entries(KIND).flatMap(([kind, names]) => names.map((n) => [n, kind])))

/** 메인 스레드 밖에서 화면을 만드는 스레드(이름의 앞부분) → 묶음 */
const OFF_MAIN = [
  ['Compositor', 'compositor'], // 렌더러의 합성 스레드(CompositorTileWorker보다 뒤에서 걸러지지 않게 아래에서 정확히 견준다)
  ['CompositorTileWorker', 'raster'],
  ['CrGpuMain', 'gpu'],
  ['VizCompositorThread', 'gpu'],
]

/** trace → 메인 스레드의 종류별 자기 시간(ms), 다른 스레드가 일한 시간(ms), 프레임 수, 50 ms 넘는 작업 수 */
function summarize(trace) {
  const events = trace.traceEvents
  const threadName = new Map(events.filter((e) => e.ph === 'M' && e.name === 'thread_name').map((e) => [`${e.pid}:${e.tid}`, e.args?.name ?? '']))
  const key = (e) => `${e.pid}:${e.tid}`
  const counts = new Map()
  for (const e of events) if (e.ph === 'X') counts.set(key(e), (counts.get(key(e)) ?? 0) + 1)
  // 렌더러가 여럿이면(확장·빈 탭) 일이 가장 많은 메인 스레드가 이 페이지다
  const main = [...threadName].filter(([, name]) => name === 'CrRendererMain').map(([k]) => k).sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))[0]
  const mainPid = main.split(':')[0]

  const xs = events.filter((e) => e.ph === 'X' && key(e) === main && e.dur !== undefined).sort((a, b) => a.ts - b.ts || b.dur - a.dur)
  const total = { script: 0, style: 0, paint: 0, composite: 0, other: 0 }
  let longTasks = 0
  let busy = 0
  const stack = [] // { end, dur, kind, child }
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

  // 다른 스레드: 겹치지 않는 맨 위 작업의 길이만 더한다. 렌더러의 합성·래스터는 이 페이지의 프로세스 것만, GPU는 프로세스가 하나다
  const offMain = { compositor: 0, raster: 0, gpu: 0 }
  const groupOf = (name) => (name === 'Compositor' ? 'compositor' : OFF_MAIN.find(([prefix]) => prefix !== 'Compositor' && name.startsWith(prefix))?.[1])
  const byThread = new Map()
  for (const e of events) {
    if (e.ph !== 'X' || e.dur === undefined) continue
    const group = groupOf(threadName.get(key(e)) ?? '')
    if (!group || (group !== 'gpu' && String(e.pid) !== mainPid)) continue
    if (!byThread.has(key(e))) byThread.set(key(e), { group, list: [] })
    byThread.get(key(e)).list.push(e)
  }
  for (const { group, list } of byThread.values()) {
    let end = -Infinity
    for (const e of list.sort((a, b) => a.ts - b.ts || b.dur - a.dur)) {
      if (e.ts < end) continue // 안쪽 작업
      offMain[group] += e.dur / 1000
      end = e.ts + e.dur
    }
  }

  const count = (name) => events.filter((e) => e.name === name && String(e.pid) === mainPid).length
  return { ...total, busy, longTasks, offMain, drawFrames: count('DrawFrame'), mainFrames: count('BeginMainThreadFrame') }
}

async function measure(browser, { query, throttle, viewport }) {
  const context = await browser.newContext({ viewport, colorScheme: 'dark', deviceScaleFactor: 1 })
  await context.route((url) => !url.href.startsWith(base), (route) => route.abort()) // 가짜 주소로 나가는 요청은 끊는다
  const page = await context.newPage()
  if (headed) await page.bringToFront()
  await page.goto(`${base}/dev/room?${query}`)
  await page.locator('[data-part="fill"]').first().waitFor({ state: 'attached' })
  if (css) await page.addStyleTag({ content: css })
  const cdp = await context.newCDPSession(page)
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle })
  // 글꼴·지연 조각이 다 온 뒤부터. 느리게 한 경우는 "느린 기기면 계단으로" 판단(약 2초)이 끝난 뒤부터 잰다
  await page.waitForTimeout(throttle > 1 ? 5000 : 2000)
  // 재려는 것이 실제로 움직이는가(리뷰 #378 M3: 웹 미리보기가 방송 전체 레벨을 움직이지 않아 VU 바늘이 측정에서 빠져 있었다).
  // 바늘이 있는 화면(웹 PC)에서 0.6초 사이에 바늘 각도가 그대로면 잰 값이 뜻이 없으므로 멈춘다. 재는 동안에는 페이지 안에서 아무것도 돌리지 않는다
  const needleAngle = () => page.evaluate(() => document.querySelector('[data-part="needle"]')?.style.transform ?? null)
  const needleBefore = await needleAngle()
  await page.waitForTimeout(600)
  const needles = needleBefore === null ? 0 : 1
  if (needles && needleBefore === (await needleAngle())) throw new Error(`${query}: VU 바늘이 움직이지 않는다 — levels=move가 방송 전체 레벨을 바꾸는지 볼 것`)
  // 합성 레이어 수(리뷰 #377 M3): 레이어 트리를 한 번 받아 세고 바로 끈다(켜 둔 채로는 바뀔 때마다 알림이 와 측정을 흐린다)
  const layers = await new Promise((done) => {
    const timer = setTimeout(() => done(null), 3000)
    cdp.once('LayerTree.layerTreeDidChange', (e) => {
      clearTimeout(timer)
      done(e.layers ? e.layers.length : null)
    })
    cdp.send('LayerTree.enable').catch(() => done(null))
  })
  await cdp.send('LayerTree.disable').catch(() => undefined)
  await page.evaluate(() => {
    window.__long = 0
    new PerformanceObserver((list) => (window.__long += list.getEntries().length)).observe({ entryTypes: ['longtask'] })
  })
  await browser.startTracing(page, { categories: ['toplevel', 'devtools.timeline', 'devtools.timeline.frame', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'blink.user_timing'] })
  await page.waitForTimeout(seconds * 1000)
  const trace = JSON.parse((await browser.stopTracing()).toString())
  const long = await page.evaluate(() => window.__long)
  // 내려오는 움직임이 꺼져 있는가(느린 기기로 판단해 계단으로 바꿨다 — UI A+ 3단계, kit levelPaint)
  const steps = await page.evaluate(() => document.documentElement.hasAttribute('data-level-motion'))
  // 창을 띄워 잴 때: 창이 가려지거나 내려가면 브라우저가 그리기를 멈춰 값이 작게 나온다 — 재는 끝에도 보이는 상태였는지 확인한다
  if (headed && (await page.evaluate(() => document.visibilityState)) !== 'visible') throw new Error(`${query}: 재는 동안 창이 가려졌다(visibilityState ≠ visible) — 창을 가리지 말고 다시 잴 것`)
  await context.close()
  const s = summarize(trace)
  const perSec = (value) => Math.round((value / seconds) * 100) / 100
  return {
    mainBusyMsPerS: perSec(s.busy),
    scriptMsPerS: perSec(s.script),
    styleLayoutMsPerS: perSec(s.style),
    paintMsPerS: perSec(s.paint),
    compositeMsPerS: perSec(s.composite),
    otherMsPerS: perSec(s.other),
    compositorThreadMsPerS: perSec(s.offMain.compositor),
    rasterThreadsMsPerS: perSec(s.offMain.raster),
    gpuThreadsMsPerS: perSec(s.offMain.gpu),
    drawnFramesPerS: perSec(s.drawFrames),
    mainFramesPerS: perSec(s.mainFrames),
    longTasksTrace: s.longTasks,
    longTasksObserver: long,
    layers,
    needles, // 움직이는 VU 바늘 수(웹 PC 1, 낮은 휴대폰·앱 0)
    steps: steps ? 1 : 0, // 1이면 재는 끝에 계단(움직임 없음)이었다
  }
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
const APP = { width: 960, height: 600 }
const PC = { width: 1200, height: 700 }
const PHONE = { width: 390, height: 780 }
const CASES = [
  { name: 'room 1x', query: 'view=performer&theme=dark&levels=move', throttle: 1, viewport: APP },
  { name: 'room 4x', query: 'view=performer&theme=dark&levels=move', throttle: 4, viewport: APP },
  { name: 'pa 1x', query: 'view=performer&theme=dark&levels=move&pa=tab', throttle: 1, viewport: APP },
  { name: 'pa 4x', query: 'view=performer&theme=dark&levels=move&pa=tab', throttle: 4, viewport: APP },
  { name: 'viewer pa 1x', query: 'view=viewer&theme=dark&levels=move&pa=tab', throttle: 1, viewport: APP },
  { name: 'web pc 1x', query: 'view=web&theme=dark&levels=move', throttle: 1, viewport: PC },
  { name: 'web phone 1x', query: 'view=web&theme=dark&levels=move', throttle: 1, viewport: PHONE },
  { name: 'web phone 4x', query: 'view=web&theme=dark&levels=move', throttle: 4, viewport: PHONE },
  // 실제 앱이 값을 받는 빠르기(levels=live, UI A+ 3단계부터): 앱 합주실은 엔진 통계 500 ms, 웹은 전체 레벨 66 ms + 연주자별 레벨 100 ms가 따로
  { name: 'room live 1x', query: 'view=performer&theme=dark&levels=live', throttle: 1, viewport: APP },
  { name: 'room live 4x', query: 'view=performer&theme=dark&levels=live', throttle: 4, viewport: APP },
  // 실제 통계에 더 가깝게(stats=jitter): 500 ms마다 레벨과 함께 연주자별 RTT·지터·버퍼·재생 지연도 조금씩 바뀐다 — 지연 글자가 틱마다 다시 그려진다
  { name: 'room stats 1x', query: 'view=performer&theme=dark&levels=live&stats=jitter', throttle: 1, viewport: APP },
  { name: 'room stats 4x', query: 'view=performer&theme=dark&levels=live&stats=jitter', throttle: 4, viewport: APP },
  { name: 'web pc live 1x', query: 'view=web&theme=dark&levels=live', throttle: 1, viewport: PC },
].filter((c) => !only || only.split(',').map((n) => n.trim()).includes(c.name))

// --browser edge-gpu: 실제 창(headed) Edge + 하드웨어 GPU로 잰다 — WebView2와 같은 엔진이다
const headed = arg('browser', 'headless') === 'edge-gpu'
const browser = headed
  ? await chromium.launch({ channel: 'msedge', headless: false, args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization'] })
  : await chromium.launch()

/**
 * 그리는 방식 확인: chrome://gpu의 기능 상태(합성·래스터가 하드웨어인지)와 WebGL이 알려 주는 GPU 이름.
 * 헤드리스에서는 chrome://gpu가 열리지 않아 GPU 이름만 남는다(SwiftShader면 소프트웨어로 그린다).
 */
async function gpuStatus() {
  const page = await browser.newPage()
  const status = { compositing: null, rasterization: null, renderer: null }
  try {
    await page.goto(base)
    status.renderer = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl')
      const ext = gl?.getExtension('WEBGL_debug_renderer_info')
      return gl && ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null
    })
    // 웹 주소에서 브라우저 내부 주소로는 옮겨 갈 수 없다 — 새 탭에서 연다
    const info = await browser.newPage()
    await info.goto(headed ? 'edge://gpu' : 'chrome://gpu')
    await info.waitForTimeout(2500)
    const text = await info.evaluate(() => {
      const all = (root) => [root.textContent ?? '', ...[...root.querySelectorAll('*')].filter((e) => e.shadowRoot).map((e) => all(e.shadowRoot))].join('\n')
      return all(document.body)
    })
    const feature = (name) => text.match(new RegExp(`(?:^|\\*)\\s*${name}: ([^*\\n]+)`, 'm'))?.[1].trim() ?? null
    status.compositing = feature('Compositing')
    status.rasterization = feature('Rasterization')
  } catch (e) {
    if (headed) console.warn('GPU 상태를 읽지 못했다:', e.message) // 헤드리스는 chrome://gpu를 열 수 없다
  } finally {
    await Promise.all(browser.contexts().flatMap((c) => c.pages()).map((p) => p.close()))
  }
  return status
}
const gpu = await gpuStatus()
console.log(label, 'mode', headed ? 'headed Edge (창을 띄움)' : 'headless Chromium', JSON.stringify(gpu))
const result = {}
for (const c of CASES) {
  const samples = []
  for (let i = 0; i < runs; i++) samples.push(await measure(browser, c))
  const busy = samples.map((s) => s.mainBusyMsPerS)
  result[c.name] = {
    ...Object.fromEntries(Object.keys(samples[0]).map((k) => [k, median(samples.map((s) => s[k]))])),
    mainBusyMin: Math.min(...busy),
    mainBusyMax: Math.max(...busy),
  }
  console.log(label, c.name, JSON.stringify(result[c.name]))
}
await browser.close()
close()
if (out) await writeFile(out, JSON.stringify({ label, mode: headed ? 'headed-edge-gpu' : 'headless', gpu, seconds, runs, css, result }, null, 2))
