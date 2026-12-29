/**
 * 합주실 화면이 엔진 통계 틱마다 React를 얼마나 다시 그리는지 센다 (CI 밖의 수동 도구, 창을 띄우지 않는다).
 *
 *   npx vite build --config e2e/vite.config.ts --logLevel warn --minify false --outDir e2e/.dist-names   # 컴포넌트 이름이 남는 빌드
 *   node e2e/tools/render-count.mjs --dist e2e/.dist-names --label after [--seconds 10] [--only "room move"] [--out result.json]
 *
 * 미리보기(/dev/room)를 열고 React가 DevTools에 알리는 자리(`__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot`)에 세는 함수를 건다 —
 * 운영 빌드에서도 불린다. 커밋마다 fiber 트리를 내려가며 이번에 실제로 그려진 컴포넌트(함수·memo·forwardRef — `PerformedWork` 표시,
 * DevTools의 "이 커밋에서 그려짐"과 같은 기준)를 이름별로 센다. 부모가 건너뛴 가지(자식 참조가 그대로)는 내려가지 않는다.
 *
 * 경우:
 *   room move       — 레벨만 100 ms마다 바뀐다(meter-perf의 기준 조건)
 *   room live       — 레벨만 500 ms마다(실제 엔진 통계 주기)
 *   room live stats — 500 ms마다 레벨과 함께 RTT·지터·버퍼·재생 지연도 조금씩 바뀐다(실제 통계에 가깝다 — `stats=jitter`)
 *   room still      — 아무것도 바뀌지 않는다(0이어야 한다)
 * 결과: 틱마다 커밋 수·그려진 컴포넌트 수, 많이 그려진 이름.
 * 이름은 `--minify false` 빌드에서만 읽을 수 있다(보통 빌드는 한두 글자).
 */
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { arg, serveDist } from './serveDist.mjs'

const dist = resolve(arg('dist', 'e2e/.dist'))
const label = arg('label', 'run')
const seconds = Number(arg('seconds', '10'))
const out = arg('out', '')
const only = arg('only', '')
const { base, close } = await serveDist(dist)

/** 페이지가 뜨기 전에 건다: 커밋 수와 이름별 그린 횟수를 window.__renders에 모은다 */
function installCounter() {
  const FUNCTION = 0
  const FORWARD_REF = 11
  const MEMO = 14
  const SIMPLE_MEMO = 15
  const PERFORMED_WORK = 1
  const stat = { on: false, commits: 0, rendered: 0, byName: {} }
  window.__renders = stat
  const nameOf = (fiber) => {
    const t = fiber.type
    const inner = t?.render ?? t?.type ?? t
    return t?.displayName ?? inner?.displayName ?? inner?.name ?? '(이름 없음)'
  }
  const walk = (fiber) => {
    for (let f = fiber; f; f = f.sibling) {
      const component = f.tag === FUNCTION || f.tag === FORWARD_REF || f.tag === MEMO || f.tag === SIMPLE_MEMO
      if (component && (f.flags & PERFORMED_WORK) === PERFORMED_WORK) {
        stat.rendered++
        const name = nameOf(f)
        stat.byName[name] = (stat.byName[name] ?? 0) + 1
      }
      // 이 fiber가 건너뛰어 자식을 그대로 넘겼으면(자식 참조가 앞 커밋과 같다) 그 아래는 이번에 그려지지 않았다
      if (f.child && !(f.alternate && f.alternate.child === f.child)) walk(f.child)
    }
  }
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onScheduleFiberRoot: () => {},
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    onCommitFiberRoot: (_id, root) => {
      if (!stat.on) return
      stat.commits++
      walk(root.current)
    },
  }
}

const CASES = [
  { name: 'room move', query: 'view=performer&theme=dark&levels=move', tickMs: 100 },
  { name: 'room live', query: 'view=performer&theme=dark&levels=live', tickMs: 500 },
  { name: 'room live stats', query: 'view=performer&theme=dark&levels=live&stats=jitter', tickMs: 500 },
  { name: 'room still', query: 'view=performer&theme=dark', tickMs: 500 },
  { name: 'pa live stats', query: 'view=performer&theme=dark&levels=live&stats=jitter&pa=tab', tickMs: 500 },
].filter((c) => !only || only.split(',').map((n) => n.trim()).includes(c.name))

const browser = await chromium.launch()
const result = {}
for (const c of CASES) {
  const context = await browser.newContext({ viewport: { width: 960, height: 600 }, colorScheme: 'dark', deviceScaleFactor: 1 })
  await context.route((url) => !url.href.startsWith(base), (route) => route.abort())
  const page = await context.newPage()
  const problems = []
  page.on('console', (m) => m.type() === 'error' && m.text().startsWith('미리보기 주소') && problems.push(m.text())) // 모르는 주소 이름·값(usePreviewQuery)
  await page.addInitScript(installCounter)
  await page.goto(`${base}/dev/room?${c.query}`)
  await page.locator('[data-part="fill"]').first().waitFor({ state: 'attached' })
  await page.waitForTimeout(2500) // 글꼴·지연 조각이 다 온 뒤부터
  await page.evaluate(() => (window.__renders.on = true))
  await page.waitForTimeout(seconds * 1000)
  const stat = await page.evaluate(() => window.__renders)
  await context.close()
  if (problems.length) throw new Error(`${c.name}: ${problems[0]}`)
  const ticks = (seconds * 1000) / c.tickMs
  const round = (v) => Math.round(v * 100) / 100
  result[c.name] = {
    commitsPerTick: round(stat.commits / ticks),
    componentsPerTick: round(stat.rendered / ticks),
    commits: stat.commits,
    components: stat.rendered,
    top: Object.entries(stat.byName).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([name, n]) => `${name} ${round(n / ticks)}`).join(', '),
  }
  console.log(label, c.name, JSON.stringify(result[c.name]))
}
await browser.close()
close()
if (out) await writeFile(out, JSON.stringify({ label, seconds, result }, null, 2))
