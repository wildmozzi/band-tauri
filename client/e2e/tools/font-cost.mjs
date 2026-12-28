/**
 * 한글 글꼴 후보의 내려받기 비용을 잰다 (UI A+ 1단계의 글꼴 결정용, CI 밖의 수동 도구).
 *
 *   npm run e2e:build && node e2e/tools/font-cost.mjs @fontsource/gothic-a1 <비교할 꾸러미…>
 *
 * 비교할 꾸러미는 먼저 설치해 둔다(`npm i --no-save <꾸러미>`). 1단계에서는 @fontsource/ibm-plex-sans-kr(전에 쓰던 글꼴)과 견줬다.
 *
 * 미리보기 화면을 열어 실제로 그려진 글자를 굵기별(보통 400 / 굵게 600)로 모으고, 각 글꼴 꾸러미의 @font-face(unicode-range)에서
 * 그 글자가 걸리는 조각 파일의 크기를 더한다 — 브라우저가 받는 양과 같은 계산이다(조각은 쓰인 글자가 있을 때만 받는다).
 */
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { chromium } from '@playwright/test'

const packages = process.argv.slice(2)
const dist = resolve('e2e/.dist')
const require = createRequire(import.meta.url)

const SCREENS = {
  '앱 합주실': '/dev/room?view=performer',
  '앱 합주실 관객 PA': '/dev/room?view=performer&pa=tab',
  '웹 관람': '/dev/room?view=web&levels=still',
  홈: '/dev/shell?screen=home',
  '합주실 목록': '/dev/shell?screen=rooms',
  '방 만들기': '/dev/shell?screen=create-room',
  '오디오 설정': '/dev/shell?screen=audio-settings',
  커뮤니티: '/dev/shell?screen=community',
  요금제: '/dev/shell?screen=pricing',
}

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  try {
    const file = extname(path) ? join(dist, path) : join(dist, 'index.html')
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  } catch {
    res.writeHead(404).end()
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1200, height: 800 } })
await context.route((url) => !url.href.startsWith(base), (route) => route.abort())
const used = {} // 화면 → { 400: Set<codepoint>, 600: Set<codepoint> }
for (const [name, path] of Object.entries(SCREENS)) {
  const page = await context.newPage()
  await page.goto(base + path)
  await page.waitForTimeout(1500)
  const chars = await page.evaluate(() => {
    const out = { 400: new Set(), 600: new Set() }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement
      if (!el || el.closest('script, style')) continue
      const bucket = Number(getComputedStyle(el).fontWeight) >= 600 ? 600 : 400
      for (const ch of node.textContent ?? '') out[bucket].add(ch.codePointAt(0))
    }
    for (const el of document.querySelectorAll('input, textarea')) for (const ch of `${el.value}${el.placeholder ?? ''}`) out[400].add(ch.codePointAt(0))
    return { 400: [...out[400]], 600: [...out[600]] }
  })
  used[name] = { 400: new Set(chars[400]), 600: new Set(chars[600]) }
  await page.close()
}
await browser.close()
server.close()

/** 꾸러미의 굵기별 CSS → [{ file, size, ranges }] */
async function faces(pkg, weight) {
  const cssPath = require.resolve(`${pkg}/${weight}.css`)
  const css = await readFile(cssPath, 'utf8')
  const list = []
  for (const block of css.split('@font-face').slice(1)) {
    const file = /url\(\.\/(files\/[^)]+\.woff2)\)/.exec(block)?.[1]
    const range = /unicode-range:\s*([^;]+);/.exec(block)?.[1]
    if (!file || !range) continue
    const ranges = range.split(',').map((r) => {
      const [a, b] = r.trim().replace('U+', '').split('-')
      return [parseInt(a, 16), parseInt(b ?? a, 16)]
    })
    list.push({ file, size: (await stat(join(dirname(cssPath), file))).size, ranges })
  }
  return list
}
// 글자마다 그 글자를 덮는 선언 중 맨 뒤의 것 하나만 받는다(뒤에 선언한 @font-face가 이긴다 — 공백을 여러 조각이 덮어도 하나만)
const needed = (list, set) => new Set([...set].map((c) => list.filter((f) => f.ranges.some(([a, b]) => c >= a && c <= b)).pop()).filter(Boolean))
const kb = (n) => `${(n / 1024).toFixed(1)} kB`

for (const pkg of packages) {
  const byWeight = { 400: await faces(pkg, 400), 600: await faces(pkg, 600) }
  console.log(`\n${pkg} — 굵기마다 조각 ${byWeight[400].length}개, 전체 ${kb(byWeight[400].reduce((s, f) => s + f.size, 0))}(400) + ${kb(byWeight[600].reduce((s, f) => s + f.size, 0))}(600)`)
  const all = { 400: new Set(), 600: new Set() }
  for (const [name, sets] of Object.entries(used)) {
    let bytes = 0
    let files = 0
    for (const w of [400, 600]) {
      for (const f of needed(byWeight[w], sets[w])) {
        bytes += f.size
        files++
        all[w].add(f)
      }
    }
    console.log(`  ${name}: 파일 ${files}개 ${kb(bytes)}`)
  }
  const union = [...all[400], ...all[600]]
  console.log(`  위 화면을 모두 본 뒤(합집합): 파일 ${union.length}개 ${kb(union.reduce((s, f) => s + f.size, 0))}`)
}
