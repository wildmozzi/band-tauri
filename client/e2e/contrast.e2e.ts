/**
 * 색 대비 (UI 개편 5단계): 미리보기 화면(/dev/ui · /dev/shell · /dev/room)에 실제로 그려진 글자·아이콘·레벨 막대가
 * 다크·라이트 모두에서 WCAG AA에 닿는지 잰다(글자 4.5:1, 큰 글자·아이콘·막대 채움 3:1). 재는 법과 빼는 것은 contrast.ts.
 * 기준 이미지는 "지난번과 같은가"만 본다 — 바탕과 같은 색의 아이콘은 여기서 걸린다.
 * 눌러야 나오는 상태(hover·focus)는 보지 않는다. 토큰 값끼리의 대비는 shared/ui/tokens.test.ts.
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

async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  // 열리는 움직임(대화상자·알림)이 끝난 뒤의 색을 잰다. 끝없이 도는 것(찾는 중 고리, 깜박이는 REC 점)은 멈추고 제 색으로 잰다
  await page.evaluate(async () => {
    const endless = (a: Animation) => a.effect?.getComputedTiming().iterations === Infinity
    for (const a of document.getAnimations().filter(endless)) a.cancel()
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)))
  })
}

/** 화면 하나를 재고, 미달·알 수 없는 것을 "주소: 내용"으로 모은다 */
async function audit(page: Page, url: string, scope: string, problems: string[], totals: { checked: number; disabled: number }) {
  await page.goto(url)
  await expect(page.getByTestId(scope)).toBeVisible()
  await settle(page)
  const report = await measureContrast(page.getByTestId(scope))
  totals.checked += report.checked.text + report.checked.icon + report.checked.fill
  totals.disabled += report.disabled
  expect(report.checked.text, `${url}: 잰 글자가 있어야 한다`).toBeGreaterThan(0)
  const failures = describeFindings(report.failures).filter((line) => !KNOWN_FAILURES.some(({ match }) => match.test(line)))
  const unknown = report.unknown.filter((what) => !UNKNOWN_ALLOWED.some((re) => re.test(what)))
  problems.push(...failures.map((line) => `${url}: ${line}`), ...unknown.map((what) => `${url}: 바탕을 알 수 없음 — ${what}`))
}

function auditAll(name: string, urls: (theme: Theme) => string[], scope: string, viewport: { width: number; height: number }) {
  for (const theme of THEMES) {
    test(`${name} (${theme})`, async ({ page }, testInfo) => {
      test.slow()
      await page.setViewportSize(viewport)
      const problems: string[] = []
      const totals = { checked: 0, disabled: 0 }
      for (const url of urls(theme)) await audit(page, url, scope, problems, totals)
      testInfo.annotations.push({ type: 'contrast', description: `${totals.checked}개를 쟀고 꺼진 것 ${totals.disabled}개는 뺐다` })
      expect(problems, '색 대비 미달(WCAG AA)').toEqual([])
    })
  }
}

test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '색은 엔진과 무관 — chromium으로만 잰다'))

auditAll('앱 틀과 화면 /dev/shell — PC', (theme) => SHELL.map((q) => `/dev/shell?${q}&theme=${theme}`), 'shell-preview', { width: 1280, height: 800 })
auditAll('앱 틀과 화면 /dev/shell — 휴대폰', (theme) => SHELL.map((q) => `/dev/shell?${q}&theme=${theme}`), 'shell-preview', { width: 390, height: 780 })
auditAll('합주실 /dev/room — 앱 창', (theme) => ROOM.map((q) => `/dev/room?${q}&theme=${theme}`), 'room-preview', { width: 960, height: 600 })
auditAll('합주실 /dev/room — 휴대폰', (theme) => ROOM.map((q) => `/dev/room?${q}&theme=${theme}`), 'room-preview', { width: 390, height: 780 })

for (const theme of THEMES) {
  test(`부품 /dev/ui (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/dev/ui')
    await page.getByRole('tab', { name: theme === 'dark' ? '다크' : '라이트' }).click()
    await expect(page.getByTestId('ui-preview')).toHaveAttribute('data-theme', theme)
    await page.getByRole('button', { name: '참여 요청 1' }).click() // 팝업은 열린 모습으로
    await settle(page)
    const report = await measureContrast(page.getByTestId('ui-preview'))
    expect(report.checked.text).toBeGreaterThan(50)
    expect(report.checked.icon).toBeGreaterThan(10)
    expect(report.checked.fill).toBeGreaterThan(3)
    expect([...describeFindings(report.failures), ...report.unknown.map((what) => `바탕을 알 수 없음 — ${what}`)], '색 대비 미달(WCAG AA)').toEqual([])
  })
}

const FIXTURE = [
  '<div style="background:#ffffff;color:#767676">통과 4.54</div>',
  '<div style="background:#ffffff;color:#777777">미달 4.48</div>',
  '<div style="background:#ffffff;color:#949494;font-size:24px">큰 글자 통과</div>',
  '<div style="background:#000000"><div style="background:rgba(255,255,255,0.5);color:#808080">반투명 면 위 미달</div></div>',
  '<div style="background:#ffffff"><div style="opacity:0.5;color:#000000">흐려진 글자 미달</div></div>',
  '<div style="background:#ffffff"><button disabled style="color:#eeeeee;background:#ffffff">꺼진 버튼</button></div>',
  '<div style="background-image:linear-gradient(#000,#fff);color:#888888">그림 위</div>',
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
    'fill 채움 옅은 막대 1.18',
    'icon 아이콘 안 보이는 아이콘 1',
  ])
  expect(report.disabled).toBe(1)
  expect(report.unknown).toEqual(['text 그림 위'])
  expect(report.checked).toEqual({ text: 5, icon: 1, fill: 1 })
})
