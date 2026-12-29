/**
 * 미리보기 화면을 다크·라이트로 찍어 둔다 (UI A+ 단계별 전·후 비교용, CI 밖의 수동 도구).
 *
 *   npm run e2e:build
 *   node e2e/tools/shots.mjs --dist e2e/.dist --out <폴더> --prefix after [--only room]
 *
 * 파일 이름은 <prefix>-<화면>-<테마>.png. 기준 이미지(e2e/__screenshots__)와 달리 비교하지 않고 눈으로 볼 그림만 만든다.
 */
import { createServer } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from '@playwright/test'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}
const dist = resolve(arg('dist', 'e2e/.dist'))
const out = resolve(arg('out', 'e2e/.results/shots'))
const prefix = arg('prefix', 'shot')
const only = arg('only', '')

const APP = { width: 960, height: 600 }
const PC = { width: 1200, height: 700 }
const WIDE = { width: 1280, height: 800 }
const PHONE = { width: 390, height: 780 }
/** [이름, 주소(테마 빼고), 창 크기, 페이지 전체를 찍을지, 찍기 전에 누를 단추의 이름(일부)] */
const SCREENS = [
  ['room-app', '/dev/room?view=performer', APP],
  ['room-app-photo', '/dev/room?view=performer&photo=some', APP],
  ['room-app-member', '/dev/room?view=member', APP],
  ['room-app-viewer', '/dev/room?view=viewer', APP],
  ['room-pa', '/dev/room?view=performer&pa=tab', APP],
  ['room-pa-listening', '/dev/room?view=performer&pa=listening', APP],
  ['room-pa-viewer-levels', '/dev/room?view=viewer&pa=tab&levels=still', APP],
  ['room-backing', '/dev/room?view=performer&backing=playing', APP],
  ['web-pc', '/dev/room?view=web&levels=still', PC],
  ['web-host-pc', '/dev/room?view=web-host&photo=some', PC],
  ['web-phone', '/dev/room?view=web&levels=still', PHONE],
  ['mini', '/dev/room?view=mini', PC],
  ['dialog-info', '/dev/room?view=web&dialog=info', PC],
  ['dialog-settings', '/dev/room?view=web-host&dialog=settings', PC],
  ['dialog-recordings', '/dev/room?view=web-host&dialog=recordings', PC],
  ['dialog-instrument', '/dev/room?view=web&dialog=instrument', PHONE],
  ['home', '/dev/shell?screen=home', WIDE, true],
  ['home-member', '/dev/shell?screen=home&user=member', WIDE, true],
  ['home-phone', '/dev/shell?screen=home', PHONE, true],
  ['phone-menu', '/dev/shell?screen=home', PHONE, false, '메뉴'],
  ['rooms', '/dev/shell?screen=rooms', WIDE, true],
  ['rooms-phone', '/dev/shell?screen=rooms', PHONE, true],
  ['rooms-error', '/dev/shell?screen=rooms&list=error', WIDE, true],
  ['create-room', '/dev/shell?screen=create-room', WIDE, true],
  ['create-room-fails', '/dev/shell?screen=create-room&create=fails', WIDE, true],
  ['my-rooms', '/dev/shell?screen=rooms&user=member&dialog=my-rooms', WIDE],
  ['room-edit', '/dev/shell?screen=rooms&user=member&dialog=room-edit', WIDE],
  ['auth', '/dev/shell?screen=auth&auth=error', WIDE, true],
  ['profile', '/dev/shell?screen=profile&user=member', WIDE, true],
  ['profile-plan', '/dev/shell?screen=profile&user=member&tab=plan&plan=standard', WIDE, true],
  ['profile-theme', '/dev/shell?screen=profile&user=member&tab=theme', WIDE, true],
  ['audio-settings', '/dev/shell?screen=audio-settings', APP, true],
  ['audio-settings-testing', '/dev/shell?screen=audio-settings&audio=testing', APP, true],
  ['audio-settings-measured', '/dev/shell?screen=audio-settings&audio=measured', APP, true],
  ['audio-settings-dialog', '/dev/shell?screen=home&dialog=audio-settings', APP],
  ['echo-dialog', '/dev/shell?screen=home&dialog=echo&echo=measured', APP],
  ['update-ready', '/dev/shell?screen=home&update=ready', WIDE],
  ['community', '/dev/shell?screen=community', WIDE, true],
  ['post', '/dev/shell?screen=post&user=author', WIDE, true],
  ['post-create', '/dev/shell?screen=post-create&user=member', WIDE, true],
  ['karaoke', '/dev/shell?screen=karaoke', WIDE, true],
  ['karaoke-playing', '/dev/shell?screen=karaoke&stems=playing&user=member&history=open', WIDE, true],
  ['recording', '/dev/shell?screen=recording&rec=recording', WIDE, true],
  ['mix', '/dev/shell?screen=mix', WIDE, true],
  ['pricing', '/dev/shell?screen=pricing&plan=pro&user=member', WIDE, true],
  ['payment', '/dev/shell?screen=payment&user=member', WIDE, true],
  ['payment-success', '/dev/shell?screen=payment-success&user=member', WIDE, true],
  ['premium-dialog', '/dev/shell?screen=home&dialog=premium', WIDE],
  ['not-found', '/dev/shell?screen=not-found', WIDE],
  ['ui', '/dev/ui', WIDE, true],
]

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' }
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

await mkdir(out, { recursive: true })
const browser = await chromium.launch()
for (const [name, path, viewport, fullPage, press] of SCREENS) {
  if (only && !name.includes(only)) continue
  for (const theme of ['dark', 'light']) {
    const context = await browser.newContext({ viewport, colorScheme: theme, deviceScaleFactor: 1, locale: 'ko-KR' })
    await context.route((url) => !url.href.startsWith(base), (route) => route.abort()) // 가짜 주소로 나가는 요청은 끊는다
    const page = await context.newPage()
    await page.goto(`${base}${path}${path.includes('?') ? '&' : '?'}theme=${theme}`)
    await page.waitForTimeout(1200) // 지연 조각·글꼴 선언이 온 뒤
    await page.evaluate(() => document.fonts.ready)
    if (press) await page.getByRole('button', { name: press }).first().click()
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(out, `${prefix}-${name}-${theme}.png`), fullPage: Boolean(fullPage), animations: 'disabled' })
    await context.close()
  }
  console.log(name)
}
await browser.close()
server.close()
