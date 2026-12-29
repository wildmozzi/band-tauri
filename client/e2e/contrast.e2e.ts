/**
 * 색 대비 (UI 개편 5단계): 미리보기 화면(/dev/ui · /dev/shell · /dev/room)에 실제로 그려진 글자·아이콘·레벨 막대가
 * 다크·라이트 모두에서 WCAG AA에 닿는지 잰다(글자 4.5:1, 큰 글자·아이콘·막대 채움 3:1). 재는 법과 빼는 것은 contrast.ts.
 * 기준 이미지는 "지난번과 같은가"만 본다 — 바탕과 같은 색의 아이콘은 여기서 걸린다.
 * 마우스를 올린 상태는 맨 아래의 시험이 몇 화면에서 따로 본다(focus는 보지 않는다). 토큰 값끼리의 대비는 shared/ui/tokens.test.ts.
 */
import type { Page } from '@playwright/test'
import { describeFindings, measureContrast } from './contrast'
import { expect, test } from './test'

const THEMES = ['dark', 'light'] as const
type Theme = (typeof THEMES)[number]

/** 앱 틀 미리보기의 화면과 상태(주소의 쿼리). 화면마다 기본 상태와, 색이 달라지는 상태(오류·알림·고른 것·처리 중)를 본다 */
const SHELL = [
  'screen=home',
  'screen=home&user=member',
  'screen=rooms',
  'screen=rooms&user=member&list=empty',
  'screen=rooms&list=error',
  'screen=create-room',
  'screen=create-room&create=fails',
  'screen=rooms&user=member&dialog=my-rooms',
  'screen=rooms&user=member&dialog=room-edit',
  'screen=auth',
  'screen=auth&auth=error',
  'screen=auth&auth=success',
  'screen=auth&auth=info',
  'screen=auth&auth=unconfigured',
  'screen=profile&user=member',
  'screen=profile&user=member&tab=plan&plan=standard',
  'screen=profile&user=member&tab=plan&plan=pro&change=scheduled',
  'screen=profile&user=member&tab=theme',
  'screen=profile&user=member&tab=support',
  'screen=audio-settings',
  'screen=audio-settings&audio=web',
  'screen=audio-settings&audio=error',
  'screen=audio-settings&audio=device-missing',
  'screen=audio-settings&audio=testing',
  'screen=audio-settings&audio=measured',
  'screen=audio-settings&audio=unstable',
  'screen=audio-settings&audio=in-room&update=available',
  'screen=audio-settings&update=error',
  'screen=home&dialog=audio-settings',
  'screen=home&dialog=echo&echo=measured',
  'screen=home&dialog=echo&echo=error',
  'screen=home&update=ready',
  'screen=home&update=downloading',
  'screen=community',
  'screen=community&list=empty',
  'screen=community&list=error',
  'screen=post&user=author',
  'screen=post&user=author&dialog=delete-post',
  'screen=post&post=error',
  'screen=post&post=missing',
  'screen=post-create&user=member',
  'screen=post-edit&user=member&busy=uploading',
  'screen=karaoke',
  'screen=karaoke&stems=failed',
  'screen=karaoke&stems=playing&user=member&history=open',
  'screen=karaoke-virtual',
  'screen=karaoke-virtual&score=midi',
  'screen=recording',
  'screen=recording&rec=recording',
  'screen=recording&rec=preview',
  'screen=recording&rec=error',
  'screen=mix',
  'screen=pricing',
  'screen=pricing&plan=pro&user=member',
  'screen=pricing&plan=pro&user=member&change=scheduled',
  'screen=payment&user=member&change=upgrade',
  'screen=payment&user=member',
  'screen=payment&user=member&pay=processing',
  'screen=payment-success&user=member',
  'screen=payment-success&user=member&result=failed',
  'screen=payment-fail&user=member',
  'screen=home&dialog=premium',
  'screen=not-found',
]

/** 합주실 미리보기: 데스크톱 앱 합주실, 웹 관람 화면, 미니 플레이어, 대화상자 */
const ROOM = [
  'view=performer',
  'view=member',
  'view=viewer',
  'view=web',
  'view=web-host',
  // 프로필 사진(P2-32): 사진·이름 첫 글자가 섞인 믹서 채널과 연주자 카드
  'view=performer&photo=some',
  'view=web&photo=some',
  // 연주자별 레벨 막대(P2-32): 관람 화면의 카드 막대, 연주하지 않는 권한자의 관객 PA 채널 막대
  'view=web&levels=still',
  'view=viewer&pa=tab&levels=still',
  // 음원 함께 재생(P2-38): 곡 없음·변환 중·재생 중·맞추는 중·받지 못함
  'view=performer&backing=empty',
  'view=performer&backing=converting',
  'view=performer&backing=playing',
  'view=performer&backing=unsynced',
  'view=performer&backing=error',
  'view=mini',
  'view=mini-performer',
  'view=web&dialog=info',
  'view=web-host&dialog=settings',
  'view=web-host&dialog=recordings',
  'view=web&dialog=instrument',
  'view=web&dialog=instrument-change',
]

/** 그림 위에 놓여 바탕색을 알 수 없는 것 — 여기 적힌 것만 넘어간다(새로 생기면 실패) */
const UNKNOWN_ALLOWED: RegExp[] = []
/** 알고도 남겨 둔 대비 미달 — 이유를 적는다. 여기 없는 미달은 실패 */
const KNOWN_FAILURES: { match: RegExp; why: string }[] = []

/**
 * 페이지가 띄운 요청을 센다. networkidle은 "요청 없이 500 ms"를 기다려 화면 하나마다 0.5 s 넘게 버렸다(P2-42 ①) —
 * 대신 브라우저가 알려 주는 요청 시작·끝 사건으로 "남은 요청 0"을 본다.
 * 지금 문서의 요청만 센다: 이동으로 버려진 문서의 요청(미리 받기 modulepreload 등)은 chromium이 끝났다고 알리지 않는다.
 * 요청이 어느 문서의 것인지는 CDP의 loaderId로 가린다(문서마다 하나, 문서 요청의 requestId와 같다). 예전에는 "주 프레임의 문서 요청이
 * 보인 뒤의 요청은 새 문서의 것"으로 쳤는데, 이동을 시작한 뒤에도 옛 문서는 새 문서가 들어설 때까지 돌아 타이머가 요청을 띄운다 —
 * 부하가 걸리면 로그인 전 미리보기의 2초 뒤 로그인 화면 미리 받기(Auth·useAuthForm)가 그 틈에 시작돼 끝나지 않은 채 남았다
 * (CPU를 다 쓰는 동안 /dev/shell — PC 16번에 12번 실패). 색 대비는 chromium으로만 재므로 CDP를 쓴다
 * loaderId가 빈 요청(frameId도 없음)은 문서의 것이 아니라 세지 않는다 — 지금은 Supabase REST의 CORS preflight(OPTIONS)뿐이고,
 * CDP는 그 본 요청(문서의 loaderId)을 preflight보다 먼저 알리므로 빈틈이 없다. Worker 요청처럼 loaderId가 빈 다른 요청이 생기면 여기를 본다
 */
async function trackRequests(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const mainFrame = ((await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } }).frameTree.frame.id
  /** 요청 id → 주소 */
  const pending = new Map<string, string>()
  /** 프레임 → 지금 문서의 loaderId */
  const documents = new Map<string, string>()
  const state = {
    started: 0,
    get inflight() {
      return pending.size
    },
    pendingUrls: () => [...pending.values()],
  }
  type Sent = { requestId: string; loaderId: string; frameId?: string; type?: string; request: { url: string } }
  cdp.on('Network.requestWillBeSent', (e: Sent) => {
    const frame = e.frameId ?? mainFrame
    if (e.type === 'Document') {
      // 새 문서: 주 프레임이면 옛 문서(와 그 안 프레임)의 요청은 버린다
      if (frame === mainFrame) {
        pending.clear()
        documents.clear()
      }
      documents.set(frame, e.loaderId)
    } else if (documents.has(frame) && documents.get(frame) !== e.loaderId) return // 떠나는 문서가 띄운 요청
    pending.set(e.requestId, e.request.url)
    state.started += 1
  })
  const done = (e: { requestId: string }) => void pending.delete(e.requestId)
  cdp.on('Network.loadingFinished', done)
  cdp.on('Network.loadingFailed', done)
  await cdp.send('Network.enable')
  return state
}
type Requests = Awaited<ReturnType<typeof trackRequests>>

/** 화면(DOM)이 이만큼 바뀌지 않으면 다 그렸다고 본다. 요청 없이 타이머로 조금 늦게 그리는 것(알림·처리 중 표시)을 기다린다 */
const DOM_QUIET_MS = 100
/** 그래도 계속 바뀌면 실패한다(끝없이 바뀌는 화면은 미리보기에서 멈춰 둔다) */
const DOM_QUIET_LIMIT_MS = 3_000

/**
 * 그릴 것이 다 왔을 때까지 기다린다: 남은 요청이 0, 글꼴이 다 읽힘, 그 뒤 DOM이 DOM_QUIET_MS 동안 바뀌지 않음, 그동안 새 요청 없음.
 * - 지연 청크 사슬(미리보기 → 화면 → 대화상자)은 앞 청크가 실행돼 그려질 때 다음 요청이 시작되므로, 새 요청이 보이면 처음부터 다시 본다
 * - 타이머로 늦게 그리는 상태(#344 리뷰 M1): DOM 변화가 멈출 때까지 기다리므로 DOM_QUIET_MS 안의 타이머는 잡힌다.
 *   그보다 늦게(예: 몇 초 뒤) 바뀌는 상태는 기다리지 않는다 — 그런 상태는 미리보기 주소로 고정해 둔다
 */
async function settle(page: Page, requests: Requests) {
  await page.mouse.move(0, 0)
  for (;;) {
    await expect.poll(() => requests.inflight, { message: '끝나지 않은 요청', intervals: [5, 10, 20] }).toBe(0).catch((error: Error) => {
      throw new Error(`${error.message}\n끝나지 않은 요청: ${requests.pendingUrls().join(', ')}`)
    })
    const started = requests.started
    const quiet = await page.evaluate(
      async ({ quietMs, limitMs }) => {
        await document.fonts.ready
        return new Promise<string | null>((resolve) => {
          let last = ''
          let timer = setTimeout(() => finish(null), quietMs)
          const giveUp = setTimeout(() => finish(`${limitMs} ms 동안 계속 바뀜: ${last}`), limitMs)
          const observer = new MutationObserver((records) => {
            const target = records[records.length - 1].target
            const el = target instanceof Element ? target : target.parentElement
            last = el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} ${(el.textContent ?? '').trim().slice(0, 30)}` : '?'
            clearTimeout(timer)
            timer = setTimeout(() => finish(null), quietMs)
          })
          function finish(result: string | null) {
            observer.disconnect()
            clearTimeout(timer)
            clearTimeout(giveUp)
            resolve(result)
          }
          observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true })
        })
      },
      { quietMs: DOM_QUIET_MS, limitMs: DOM_QUIET_LIMIT_MS },
    )
    if (quiet) throw new Error(`화면이 멈추지 않음 — ${quiet}`)
    if (requests.started === started && requests.inflight === 0) break
  }
  // 열리는 움직임(대화상자·알림)이 끝난 뒤의 색을 잰다. 끝없이 도는 것(찾는 중 고리, 깜박이는 REC 점)은 멈추고 제 색으로 잰다
  await page.evaluate(async () => {
    const endless = (a: Animation) => a.effect?.getComputedTiming().iterations === Infinity
    for (const a of document.getAnimations().filter(endless)) a.cancel()
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)))
  })
}

/** 화면 하나를 재고, 미달·알 수 없는 것을 "주소: 내용"으로 모은다 */
async function audit(page: Page, requests: Requests, url: string, scope: string, problems: string[], totals: { checked: number; disabled: number }) {
  await page.goto(url)
  await expect(page.getByTestId(scope)).toBeVisible()
  await settle(page, requests)
  const report = await measureContrast(page.getByTestId(scope))
  totals.checked += report.checked.text + report.checked.icon + report.checked.fill
  totals.disabled += report.disabled
  expect(report.checked.text, `${url}: 잰 글자가 있어야 한다`).toBeGreaterThan(0)
  const failures = describeFindings(report.failures).filter((line) => !KNOWN_FAILURES.some(({ match }) => match.test(line)))
  const unknown = report.unknown.filter((what) => !UNKNOWN_ALLOWED.some((re) => re.test(what)))
  problems.push(...failures.map((line) => `${url}: ${line}`), ...unknown.map((what) => `${url}: 바탕을 알 수 없음 — ${what}`))
}

/**
 * 화면 목록을 parts개의 시험으로 나눠 잰다. 화면 하나에 1초쯤 걸려(이동 + 지연 조각 + 다 그릴 때까지) 60여 개를 한 시험에 두면
 * 60초 안팎 — 느려진 시험의 한도(90초)에 가깝고 CI가 바쁘면 넘었다(리뷰 #377 L6). 나누면 시험마다 30초 안팎이고 워커가 나눠 돈다
 */
function auditAll(name: string, urls: (theme: Theme) => string[], scope: string, viewport: { width: number; height: number }, parts = 1) {
  for (const theme of THEMES) {
    const all = urls(theme)
    const size = Math.ceil(all.length / parts)
    for (let part = 0; part < parts; part++) {
      test(`${name} (${theme}${parts > 1 ? `, ${part + 1}/${parts}` : ''})`, async ({ page }, testInfo) => {
        test.slow()
        await page.setViewportSize(viewport)
        const requests = await trackRequests(page)
        const problems: string[] = []
        const totals = { checked: 0, disabled: 0 }
        for (const url of all.slice(part * size, (part + 1) * size)) await audit(page, requests, url, scope, problems, totals)
        testInfo.annotations.push({ type: 'contrast', description: `${totals.checked}개를 쟀고 꺼진 것 ${totals.disabled}개는 뺐다` })
        expect(problems, '색 대비 미달(WCAG AA)').toEqual([])
      })
    }
  }
}

test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '색은 엔진과 무관 — chromium으로만 잰다'))

auditAll('앱 틀과 화면 /dev/shell — PC', (theme) => SHELL.map((q) => `/dev/shell?${q}&theme=${theme}`), 'shell-preview', { width: 1280, height: 800 }, 2)
auditAll('앱 틀과 화면 /dev/shell — 휴대폰', (theme) => SHELL.map((q) => `/dev/shell?${q}&theme=${theme}`), 'shell-preview', { width: 390, height: 780 }, 2)
auditAll('합주실 /dev/room — 앱 창', (theme) => ROOM.map((q) => `/dev/room?${q}&theme=${theme}`), 'room-preview', { width: 960, height: 600 })
auditAll('합주실 /dev/room — 휴대폰', (theme) => ROOM.map((q) => `/dev/room?${q}&theme=${theme}`), 'room-preview', { width: 390, height: 780 })

for (const theme of THEMES) {
  test(`부품 /dev/ui (${theme})`, async ({ page }) => {
    const requests = await trackRequests(page)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/dev/ui')
    await page.getByRole('tab', { name: theme === 'dark' ? '다크' : '라이트' }).click()
    await expect(page.getByTestId('ui-preview')).toHaveAttribute('data-theme', theme)
    await page.getByRole('button', { name: '참여 요청 1' }).click() // 팝업은 열린 모습으로
    await settle(page, requests)
    const report = await measureContrast(page.getByTestId('ui-preview'))
    expect(report.checked.text).toBeGreaterThan(50)
    expect(report.checked.icon).toBeGreaterThan(10)
    expect(report.checked.fill).toBeGreaterThan(3)
    expect([...describeFindings(report.failures), ...report.unknown.map((what) => `바탕을 알 수 없음 — ${what}`)], '색 대비 미달(WCAG AA)').toEqual([])
  })
}

/**
 * 실제 화면의 라이트 모드(P2-42 ②): 나머지 e2e는 다크로 고정되고 미리보기는 안쪽 상자에만 테마를 입히므로,
 * 시스템 설정을 라이트로 두고 실제 경로 몇 개를 그대로 잰다(사이트 머리글·바닥글 포함). 데이터는 가짜 백엔드(e2e/mocks)의 기본값
 */
const LIGHT_ROUTES = ['/', '/rooms', '/community', '/pricing', '/auth', '/settings/audio']

test('실제 화면 라이트 모드: 홈·합주실 목록·커뮤니티·요금제·로그인·오디오 설정', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  const requests = await trackRequests(page)
  const problems: string[] = []
  for (const path of LIGHT_ROUTES) {
    await page.goto(path)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.getByTestId('app-header')).toBeVisible()
    await expect(page.locator('main')).toBeVisible()
    await settle(page, requests)
    const report = await measureContrast(page.locator('body'))
    expect(report.checked.text, `${path}: 잰 글자가 있어야 한다`).toBeGreaterThan(10)
    problems.push(...describeFindings(report.failures).map((line) => `${path}: ${line}`), ...report.unknown.map((what) => `${path}: 바탕을 알 수 없음 — ${what}`))
  }
  expect(problems, '색 대비 미달(WCAG AA)').toEqual([])
})

const FIXTURE = [
  '<div style="background:#ffffff;color:#767676">통과 4.54</div>',
  '<div style="background:#ffffff;color:#777777">미달 4.48</div>',
  '<div style="background:#ffffff;color:#949494;font-size:24px">큰 글자 통과</div>',
  '<div style="background:#000000"><div style="background:rgba(255,255,255,0.5);color:#808080">반투명 면 위 미달</div></div>',
  '<div style="background:#ffffff"><div style="opacity:0.5;color:#000000">흐려진 글자 미달</div></div>',
  '<div style="background:#ffffff"><button disabled style="color:#eeeeee;background:#ffffff">꺼진 버튼</button></div>',
  '<div style="background-image:linear-gradient(#000,#fff);color:#888888">그라디언트 위 미달</div>',
  '<div style="background-image:linear-gradient(#ffffff,#eeeeee);color:#595959">그라디언트 위 통과</div>',
  '<div style="background:#000000"><div style="background-image:linear-gradient(rgba(255,255,255,0.5),transparent);color:#808080">반투명 그라디언트 위 미달</div></div>',
  '<div style="background-image:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=);color:#888888">그림 위</div>',
  // 읽지 못하는 색 표기가 멈춤에 있으면 그 멈춤만 빼고 재지 않는다(나머지 멈춤 흰색으로는 통과였을 것) — 알 수 없음으로 실패
  '<div style="background-image:linear-gradient(oklch(0.2 0 0),#ffffff 60%);color:#000000">읽지 못하는 색 위</div>',
  '<div style="background-image:linear-gradient(to right,#ffffff,50%,#eeeeee 80%);color:#000000">방향·자리 표시가 있는 그라디언트</div>',
  '<div style="background-image:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)"><div style="background:#ffffff;color:#000000">그림을 덮은 면 위</div></div>',
  '<div style="background:#ffffff;color:#ffffff"><svg width="20" height="20" stroke="currentColor" fill="none" aria-label="안 보이는 아이콘"><path d="M2 2h16"/></svg></div>',
  '<div style="background:#eeeeee"><span data-part="bar" style="display:block;width:40px;height:8px;background:#dddddd"><span data-part="fill" aria-label="옅은 막대" style="display:block;width:20px;height:8px;background:#cccccc"></span></span></div>',
]

test('재는 법 자체: 미달·통과·겹친 반투명·흐림·꺼진 것·그림 위를 가려낸다', async ({ page }) => {
  await page.goto('/dev/ui')
  await page.evaluate((html) => {
    const box = document.createElement('div')
    box.dataset.testid = 'contrast-fixture'
    box.innerHTML = html
    document.body.append(box)
  }, FIXTURE.join(''))
  const report = await measureContrast(page.getByTestId('contrast-fixture'))
  expect(report.failures.map((f) => `${f.kind} ${f.what} ${f.ratio}`)).toEqual([
    'text 미달 4.48 4.48',
    'text 반투명 면 위 미달 1.01',
    'text 흐려진 글자 미달 3.98',
    'text 그라디언트 위 미달 3.54', // 색 멈춤 가운데 가장 낮은 쪽(흰색)으로 판정한다
    'text 반투명 그라디언트 위 미달 1.01',
    'fill 채움 옅은 막대 1.18',
    'icon 아이콘 안 보이는 아이콘 1',
  ])
  expect(report.disabled).toBe(1)
  // 그라디언트가 아닌 그림(url) 위와, 읽지 못하는 색이 섞인 그라디언트 위는 알 수 없다(실패). 불투명한 면이 덮으면 잰다
  expect(report.unknown).toEqual(['text 그림 위', 'text 읽지 못하는 색 위'])
  expect(report.checked).toEqual({ text: 10, icon: 1, fill: 1 })
})

/**
 * 올린 면 위의 글자(리뷰 #377 L1): 마우스를 올리면 면이 밝아지는(어두워지는) 줄·단추에서 그 안의 글자가 여전히 4.5:1인지 잰다.
 * 위의 화면별 검사는 마우스를 화면 밖에 두고 재므로 이 상태를 보지 못한다. 토큰 값끼리의 계산은 shared/ui/tokens.test.ts
 */
const HOVERS: { url: string; scope: string; target: (page: Page) => ReturnType<Page['locator']> }[] = [
  { url: '/dev/shell?screen=rooms', scope: 'shell-preview', target: (page) => page.getByTestId('shell-preview').locator('li[class*="row"]').first() },
  { url: '/dev/shell?screen=community', scope: 'shell-preview', target: (page) => page.getByTestId('shell-preview').locator('li[class*="row"]').first() },
  { url: '/dev/shell?screen=profile&user=member&tab=theme', scope: 'shell-preview', target: (page) => page.getByTestId('shell-preview').getByRole('radio').first() },
  { url: '/dev/room?view=performer', scope: 'room-preview', target: (page) => page.getByTestId('room-preview').getByRole('button', { name: '음소거' }).first() },
  { url: '/dev/room?view=web', scope: 'room-preview', target: (page) => page.getByTestId('room-preview').getByRole('button').first() },
]

for (const theme of THEMES) {
  test(`마우스를 올린 줄·단추 안의 글자 (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const requests = await trackRequests(page)
    const problems: string[] = []
    for (const { url, scope, target } of HOVERS) {
      await page.goto(`${url}&theme=${theme}`)
      await expect(page.getByTestId(scope)).toBeVisible()
      await settle(page, requests)
      const el = target(page)
      await el.hover()
      // 올린 색으로 다 바뀐 뒤에 잰다
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
      const report = await measureContrast(el)
      expect(report.checked.text + report.checked.icon, `${url}: 올린 것 안에 잰 것이 있어야 한다`).toBeGreaterThan(0)
      problems.push(...describeFindings(report.failures).map((line) => `${url}: ${line}`), ...report.unknown.map((what) => `${url}: 바탕을 알 수 없음 — ${what}`))
    }
    expect(problems, '색 대비 미달(WCAG AA)').toEqual([])
  })
}
