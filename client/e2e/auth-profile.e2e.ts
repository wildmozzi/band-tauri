/**
 * 로그인·회원가입 화면과 프로필 (UI 개편 3단계 c).
 * - 모양: 미리보기(/dev/shell?screen=auth, screen=profile — 서버 없이)를 기준 이미지와 비교한다(다크·라이트 × PC·휴대폰)
 * - 배치: 휴대폰에서 화면 안에 들어오고 누르는 자리가 44px 이상, 고대비·키보드
 * - 동작: 실제 화면에서 진짜 누르기·글쇠로 — 검사·로그인·가입, 프로필 저장·취소·사진, 로그인 조각 받기 실패와 회복(chromium·webkit)
 * 칸마다 보내는 값은 단위 시험(Auth.test·Profile.test)이, 돌아갈 곳은 auth-guard가 본다.
 */
import type { Locator, Page } from '@playwright/test'
import { API_URL } from './env'
import { ALICE } from './fixtures'
import { appNotices, signInForm, siteHeader } from './screens'
import { expect, test } from './test'
import { expectTouchTargets } from './touchTargets'
import { relayout } from './relayout'

const PC = { width: 1200, height: 700 }
const PHONE = { width: 390, height: 780 }
const SIZES = { pc: PC, phone: PHONE }
const PHONES = [[390, 780], [360, 640], [320, 568]] as const
const THEMES = ['dark', 'light'] as const
const SHOT = { maxDiffPixelRatio: 0.001 } as const

const signUpForm = (page: Page) => page.getByRole('form', { name: '회원가입' })
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true })
const submitButton = (form: Locator) => form.locator('button[type="submit"]')
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

async function openPreview(page: Page, query: string, ready: Locator) {
  await page.goto(`/dev/shell?${query}`)
  await expect(siteHeader(page)).toHaveCount(1)
  await expect(ready).toBeVisible()
  await settle(page)
  await relayout(page)
}
const openAuth = (page: Page, query = '') => openPreview(page, `screen=auth${query}`, signInForm(page))
const openProfile = (page: Page, query = '') => openPreview(page, `screen=profile&user=member${query}`, page.getByRole('heading', { level: 1, name: '프로필 설정' }))

/** 누른 채 잠시 있다가 뗀다 — 누르는 사이에 배치가 움직이면 누름이 사라지거나 다른 것에 닿는다 */
async function press(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(120)
  await page.mouse.up()
}

test.describe('모양 (미리보기)', () => {
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만'))

  for (const theme of THEMES) {
    for (const [size, viewport] of Object.entries(SIZES)) {
      test(`로그인·회원가입 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openAuth(page, `&theme=${theme}`)
        await expect(page).toHaveScreenshot(`signin-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await tab(page, '회원가입').click()
        await expect(signUpForm(page)).toBeVisible()
        await settle(page)
        await expect(page).toHaveScreenshot(`signup-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`회원가입: 검사에 걸림 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openAuth(page, `&theme=${theme}`)
        await tab(page, '회원가입').click()
        const form = signUpForm(page)
        await form.getByLabel('이름', { exact: true }).fill('김도윤')
        await form.getByLabel('닉네임').fill('블루스도윤')
        await form.getByLabel('이메일').fill('doyun@example.com')
        await form.getByLabel('생년월일').fill('1999-04-12')
        await form.getByLabel('비밀번호', { exact: true }).fill('bluenote42')
        await form.getByLabel('비밀번호 확인').fill('bluenote4')
        await submitButton(form).click()
        await expect(form.getByRole('alert')).toHaveText('비밀번호가 일치하지 않습니다.')
        await settle(page)
        await expect(page).toHaveScreenshot(`signup-invalid-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`프로필: 내 정보 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openProfile(page, `&theme=${theme}`)
        await expect(page).toHaveScreenshot(`profile-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await page.getByRole('button', { name: '수정하기' }).click()
        await settle(page)
        await expect(page).toHaveScreenshot(`profile-edit-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`프로필: 요금제·테마 변경·준비 중 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        // 글꼴을 다 받은 뒤 탭을 눌러서 연다 — 줄이 밀린 자리가 글꼴이 온 때에 기대지 않게
        await openProfile(page, `&plan=standard&theme=${theme}`)
        await page.getByRole('tab', { name: '요금제' }).click()
        await settle(page)
        await expect(page).toHaveScreenshot(`profile-plan-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await page.getByRole('tab', { name: '테마 변경' }).click()
        await settle(page)
        await expect(page).toHaveScreenshot(`profile-theme-${theme}-${size}.png`, SHOT)
        await page.getByRole('tab', { name: '문의하기/고객센터' }).click()
        await settle(page)
        await expect(page).toHaveScreenshot(`profile-soon-${theme}-${size}.png`, SHOT)
      })
    }
  }

  for (const theme of THEMES) {
    test(`로그인: 알림 셋·처리 중·환경변수 없음, 로그인 확인 중 (${theme}, pc)`, async ({ page }) => {
      await page.setViewportSize(PC)
      for (const state of ['error', 'success', 'info', 'loading', 'unconfigured']) {
        await openAuth(page, `&auth=${state}&theme=${theme}`)
        await expect(signInForm(page)).toHaveScreenshot(`signin-${state}-${theme}-pc.png`, SHOT)
      }
      await openPreview(page, `screen=auth&auth=checking&theme=${theme}`, page.getByText('로그인 상태를 확인하는 중...'))
      await expect(page).toHaveScreenshot(`auth-checking-${theme}-pc.png`, { ...SHOT, clip: { x: 0, y: 0, width: PC.width, height: 200 } })
    })
  }

  test('프로필: 무료·Pro 요금제, 저장 중, 사진 올리는 중 (dark, pc)', async ({ page }) => {
    // 패널이 한 화면에 다 들어오게 — 넘치면 스크롤돼 머리글이 겹쳐 찍힌다
    await page.setViewportSize({ width: PC.width, height: 1200 })
    const panel = page.getByRole('tabpanel')
    for (const plan of ['free', 'pro']) {
      await openProfile(page, `&tab=plan&plan=${plan}`)
      await expect(panel).toHaveScreenshot(`profile-plan-${plan}-dark-pc.png`, SHOT)
    }
    // 예약된 이용권(P2-43 ⑧): 구독 정보 아래의 구역과 예약 취소 버튼
    await openProfile(page, '&tab=plan&plan=pro&change=scheduled')
    await expect(panel.getByRole('button', { name: '예약 취소 (전액 환불)' })).toBeVisible()
    await expect(panel).toHaveScreenshot('profile-plan-scheduled-dark-pc.png', SHOT)
    await openProfile(page, '&busy=saving')
    await expect(panel).toHaveScreenshot('profile-saving-dark-pc.png', SHOT)
    await openProfile(page, '&busy=uploading')
    await expect(page.getByRole('region', { name: '블루스도윤' })).toHaveScreenshot('profile-uploading-dark-pc.png', SHOT)
  })
})

test.describe('배치 (미리보기)', () => {
  test('로그인·회원가입: 휴대폰에서 가로로 넘치지 않고 누르는 자리가 44px 이상', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openAuth(page, '&auth=error')
    for (const mode of ['로그인', '회원가입']) {
      await tab(page, mode).click()
      const panel = page.getByRole('tabpanel')
      for (const [width, height] of PHONES) {
        await page.setViewportSize({ width, height })
        expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
        await expectTouchTargets(page.getByRole('tab'), '탭')
        await expectTouchTargets(panel.locator('input, select'), '입력칸')
        await expectTouchTargets(panel.getByRole('button'), '버튼')
      }
    }
  })

  for (const [name, query] of [['내 정보', ''], ['요금제', '&tab=plan&plan=pro']] as const) {
    test(`프로필 ${name}: 휴대폰에서 가로로 넘치지 않고 누르는 자리가 44px 이상`, async ({ page }) => {
      await page.setViewportSize(PHONE)
      await openProfile(page, query)
      if (!query) await page.getByRole('button', { name: '수정하기' }).click()
      const panel = page.getByRole('tabpanel')
      for (const [width, height] of PHONES) {
        await page.setViewportSize({ width, height })
        expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
        await expectTouchTargets(page.getByRole('tab'), '탭')
        await expectTouchTargets(query ? panel.getByRole('link') : panel.locator('input:not([type="file"]), textarea, button'), '누르는 것')
      }
    })
  }

  test('프로필: 휴대폰에서 줄 끝의 탭을 고르면 탭이 보이는 곳으로 온다, ?tab=으로 열어도 같다', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openProfile(page)
    const last = page.getByRole('tab', { name: '문의하기/고객센터' })
    await expect(last).not.toBeInViewport({ ratio: 1 })
    await page.getByRole('tab', { name: '내 정보' }).focus()
    await page.keyboard.press('End')
    await expect(last).toBeFocused()
    await expect(last).toHaveAttribute('aria-selected', 'true')
    await expect(last).toBeInViewport({ ratio: 1 })
    await openProfile(page, '&tab=support')
    await expect(last).toBeInViewport({ ratio: 1 })
  })

  test('키보드: 로그인 화면은 고른 탭 → 이메일 → 비밀번호 → 로그인 순서, 화살표로 탭을 바꾼다', async ({ page, browserName }) => {
    await openAuth(page)
    await tab(page, '로그인').focus()
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute('name') ?? document.activeElement?.textContent)
    for (const expected of ['email', 'password', '로그인']) {
      await page.keyboard.press('Tab')
      // Safari 기본 설정(webkit)은 Tab으로 버튼에 멈추지 않는다
      if (browserName === 'webkit' && expected === '로그인') break
      expect(await focused()).toBe(expected)
    }
    await tab(page, '로그인').focus()
    await page.keyboard.press('ArrowRight')
    await expect(tab(page, '회원가입')).toBeFocused()
    await expect(signUpForm(page)).toBeVisible()
  })

  test('고대비 모드: 고른 탭과 잘못된 칸이 색 말고도 드러난다', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', '고대비 모드 흉내는 chromium만')
    await page.emulateMedia({ forcedColors: 'active' })
    await openAuth(page)
    const bg = (name: string) => tab(page, name).evaluate((el) => getComputedStyle(el).backgroundColor)
    expect(await bg('로그인')).not.toBe(await bg('회원가입'))
    await submitButton(signInForm(page)).click()
    await expect(signInForm(page).getByLabel('이메일')).toHaveAccessibleDescription('이메일을 입력하세요.')
  })

  test('비밀번호 관리자가 알아보는 속성이 있다', async ({ page }) => {
    await openAuth(page)
    const attrs = (form: Locator) =>
      form.locator('input').evaluateAll((els) => els.map((el) => `${(el as HTMLInputElement).name} ${el.getAttribute('type')} ${el.getAttribute('autocomplete')}`))
    expect(await attrs(signInForm(page))).toEqual(['email email username', 'password password current-password'])
    await tab(page, '회원가입').click()
    expect(await attrs(signUpForm(page))).toEqual([
      'name text name',
      'nickname text nickname',
      'email email username',
      'birthDate date bday',
      'phone tel tel',
      'password password new-password',
      'passwordConfirm password new-password',
    ])
  })
})

test.describe('로그인·회원가입 (실제 화면)', () => {
  test('검사에 걸린 칸에 포커스가 가고, 고치면 사라진 뒤 진짜 누르기로 로그인된다', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await page.goto('/auth')
    const form = signInForm(page)
    await press(page, submitButton(form))
    await expect(form.getByLabel('이메일')).toBeFocused()
    await expect(form.getByLabel('이메일')).toHaveAccessibleDescription('이메일을 입력하세요.')
    await form.getByLabel('이메일').fill('alice')
    await expect(form.getByRole('alert')).toHaveText(/이메일 주소를 확인하세요/)
    await form.getByLabel('이메일').fill(ALICE.email)
    await expect(form.getByRole('alert')).toHaveCount(0)
    await form.getByLabel('비밀번호').fill('short')
    // 오류가 보이는 칸에 포커스를 둔 채 누른다 — 누르는 사이에 버튼이 움직이면 누름이 사라진다
    await press(page, submitButton(form))
    await expect(form.getByLabel('비밀번호')).toBeFocused()
    await expect(form.getByLabel('비밀번호')).toHaveAccessibleDescription('비밀번호는 8자 이상이어야 합니다.')
    await press(page, submitButton(form))
    await expect(form.getByRole('alert')).toHaveCount(1)
    await form.getByLabel('비밀번호').fill(ALICE.password)
    await press(page, submitButton(form))
    await expect(page).toHaveURL(/\/rooms$/)
    // 제출한 값이 주소에 실리지 않고, 뒤로 가기로 로그인 화면에 돌아오지 않는다
    expect(new URL(page.url()).search).toBe('')
    await page.goBack()
    await expect(page).not.toHaveURL(/\/auth/)
  })

  test('틀린 비밀번호의 알림이 떠 있어도 다시 누르면 로그인된다, Enter로도 제출된다', async ({ page, consoleErrors }) => {
    consoleErrors.allow(/status of 400.*\/auth\/v1\/token/)
    await page.goto('/auth')
    const form = signInForm(page)
    await form.getByLabel('이메일').fill(ALICE.email)
    await form.getByLabel('비밀번호').fill('wrong-password')
    await form.getByLabel('비밀번호').press('Enter')
    await expect(form.getByRole('alert')).toHaveText('Invalid login credentials')
    await form.getByLabel('비밀번호').fill(ALICE.password)
    await press(page, submitButton(form))
    await expect(page).toHaveURL(/\/rooms$/)
  })

  test('회원가입: 쓴 값이 그대로 가고, 가입 뒤에는 이 화면에 남아 알린다', async ({ page, mock }) => {
    await page.goto('/auth')
    await press(page, tab(page, '회원가입'))
    const form = signUpForm(page)
    await form.getByLabel('이름', { exact: true }).fill('새사람')
    await form.getByLabel('닉네임').fill('새드러머')
    await form.getByLabel('이메일').fill('new@e2e.test')
    await form.getByLabel('생년월일').fill('1999-04-12')
    await form.getByLabel('성별 (선택)').selectOption({ label: '여성' })
    await form.getByLabel('전화번호 (선택)').fill('010-1234-5678')
    await form.getByLabel('비밀번호', { exact: true }).fill('bluenote42')
    await form.getByLabel('비밀번호 확인').fill('bluenote42')
    await press(page, submitButton(form))
    await expect(form.getByRole('status')).toHaveText('회원가입이 완료되었습니다! 로그인해주세요.')
    await expect(page).toHaveURL(/\/auth$/)
    const profile = { name: '새사람', nickname: '새드러머', birth_date: '1999-04-12', gender: 'female', phone: '010-1234-5678' }
    expect(mock.supabase.signUps).toMatchObject([{ email: 'new@e2e.test', password: 'bluenote42', data: profile }])
    expect(mock.supabase.db.table('profiles').find((p) => p.email === 'new@e2e.test')).toMatchObject(profile)
  })
})

test.describe('로그인 조각 (실제 화면)', () => {
  const AUTH_CHUNK = /\/assets\/Auth-[^/]+\.js$/

  test('로그인 화면으로 바로 들어오면 첫 그리기를 기다리지 않고 조각을 받는다', async ({ page }) => {
    // 앱이 그려지기 전에 조각 요청이 나간다
    let drawn: boolean | undefined
    await page.route(AUTH_CHUNK, async (route) => {
      drawn ??= await page.evaluate(() => document.getElementById('root')!.childElementCount > 0)
      await route.continue()
    })
    await page.addInitScript(() => {
      // 첫 그리기를 늦춘다: React가 그리기를 예약하는 길(MessageChannel)을 조금 뒤로 미룬다
      const post = MessagePort.prototype.postMessage
      MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
        setTimeout(() => (post as (...a: unknown[]) => void).apply(this, args), 300)
      } as typeof post
    })
    await page.goto('/auth')
    await expect(signInForm(page)).toBeVisible()
    expect(drawn).toBe(false)
  })

  test('이미 로그인한 사용자는 조각을 받지 못해도 돌아갈 곳으로 간다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource|dynamically imported module|Importing a module script failed|\[preloadable\] |The above error occurred|Unable to preload https?:\/\/|^(TypeError|ModuleLoadError): (Load failed|Failed to fetch)( @ |$)/)
    await mock.loginAs(ALICE)
    await page.route(AUTH_CHUNK, (route) => route.abort())
    await page.goto('/auth')
    await expect(page).toHaveURL(/\/rooms$/)
  })

  test('로그인 전이면 첫 화면이 뜬 뒤 미리 받아 두고, 그 뒤에는 끊겨도 열린다', async ({ page, browserName }) => {
    // Chromium 밖에서는 받아 보기(fetch)와 모듈 받기가 따로 요청된다(vite/lazyChunks) — 모듈까지 다 받은 뒤에 끊는다
    let responses = 0
    page.on('response', (r) => void (AUTH_CHUNK.test(r.url()) && r.ok() && responses++))
    await page.goto('/')
    await expect.poll(() => responses, { timeout: 10_000 }).toBe(browserName === 'chromium' ? 1 : 2)
    await page.route(AUTH_CHUNK, (route) => route.abort())
    await siteHeader(page).getByRole('link', { name: '로그인' }).click()
    await expect(signInForm(page)).toBeVisible()
  })
})

/**
 * 로그인 조각을 받지 못했을 때의 회복 — chromium·webkit. 로그인 화면은 라우트 화면의 경계(app/routeScreen)로 그린다:
 * 못 받으면 앱 틀 안에 안내, 다시 시도로 열리고, 거듭 실패하면 새로고침을 준다. 조각 자신의 JS, 그 CSS, 안쪽 묶음(useAuthForm)을 각각 막아 본다
 */
test.describe('로그인 조각 받기 실패와 회복 (실제 화면)', () => {
  const ROUTE_FAILED = '이 화면을 불러오지 못했습니다.'
  const PARTS = [
    ['JS', /\/assets\/Auth-[^/]+\.js$/],
    ['CSS', /\/assets\/useAuthForm-[^/]+\.css$/],
    ['안쪽 묶음(useAuthForm)', /\/assets\/useAuthForm-[^/]+\.js$/],
  ] as const
  const failed = (page: Page) => page.getByRole('alert').filter({ hasText: ROUTE_FAILED })

  /** 그 주소의 요청을 막았다 풀 수 있게 한다 */
  async function blockable(page: Page, url: RegExp) {
    const state = { on: true, blocked: 0 }
    await page.route(url, (route) => {
      if (!state.on) return route.continue()
      state.blocked++
      return route.abort()
    })
    return state
  }
  /** 로그인 화면이 제 모양으로 그려졌다(CSS를 못 받은 채 그리지 않았다) */
  async function expectStyledLogin(page: Page) {
    await expect(signInForm(page)).toBeVisible()
    expect(await signInForm(page).evaluate((el) => [getComputedStyle(el).display, getComputedStyle(el).rowGap])).toEqual(['flex', '16px'])
    await expect(failed(page)).toHaveCount(0)
  }

  test.beforeEach(({ consoleErrors }) => {
    // 막은 요청과 경계가 잡은 실패만(lazy-recovery와 같은 목록)
    consoleErrors.allow(
      /Failed to load resource|Importing a module script failed|dynamically imported module|\[preloadable\] |The above error occurred|Unable to preload CSS for |Unable to preload https?:\/\/|^(TypeError|ModuleLoadError): (Load failed|Failed to fetch)( @ |$)/,
    )
  })

  for (const [what, url] of PARTS) {
    test(`${what}: 조용한 미리 받기(2초 뒤)가 실패한 뒤 풀리면 로그인을 처음 누를 때 열린다`, async ({ page }) => {
      const net = await blockable(page, url)
      await page.goto('/')
      await expect.poll(() => net.blocked, { message: '미리 받기를 막았다', timeout: 10_000 }).toBeGreaterThan(0)
      await page.waitForTimeout(500)
      await expect(page.getByRole('alert')).toHaveCount(0)
      net.on = false
      await siteHeader(page).getByRole('link', { name: '로그인' }).click()
      await expectStyledLogin(page)
    })

    test(`${what}: 로그인 화면으로 바로 와서 못 받으면 앱 틀 안에 안내가 뜨고, 다시 시도하면 열린다`, async ({ page }) => {
      const net = await blockable(page, url)
      await page.goto('/auth')
      await expect(failed(page)).toBeVisible()
      await expect(siteHeader(page)).toBeVisible()
      net.on = false
      await failed(page).getByRole('button', { name: '다시 시도' }).click()
      await expectStyledLogin(page)
    })
  }

  test('로그인이 필요한 화면에서 로그인으로 보내졌는데 못 받으면, 다시 시도해 로그인하고 그 화면으로 돌아간다', async ({ page }) => {
    const net = await blockable(page, /\/assets\/Auth-[^/]+\.js$/)
    await page.goto('/profile')
    await expect(page).toHaveURL(/\/auth$/)
    await expect(failed(page)).toBeVisible()
    net.on = false
    await failed(page).getByRole('button', { name: '다시 시도' }).click()
    await expectStyledLogin(page)
    await signInForm(page).getByLabel('이메일').fill(ALICE.email)
    await signInForm(page).getByLabel('비밀번호').fill(ALICE.password)
    await submitButton(signInForm(page)).click()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(page.getByRole('heading', { level: 1, name: '프로필 설정' })).toBeVisible()
  })

  test('미리 받기와 다시 시도가 모두 실패하면 새로고침을 주고, 새로고침하면 열린다', async ({ page }) => {
    const net = await blockable(page, /\/assets\/Auth-[^/]+\.js$/)
    await page.goto('/auth')
    await expect(failed(page)).toBeVisible()
    await failed(page).getByRole('button', { name: '다시 시도' }).click()
    const reload = failed(page).getByRole('button', { name: '새로고침' })
    await expect(reload).toBeVisible()
    net.on = false
    await Promise.all([page.waitForEvent('load'), reload.click()])
    await expectStyledLogin(page)
  })
})

test.describe('프로필 (실제 화면)', () => {
  test.beforeEach(async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONE)
    await page.goto('/profile')
    await expect(page.getByRole('heading', { level: 2, name: ALICE.nickname })).toBeVisible()
  })

  test('고쳐서 저장하면 쓴 값이 가고 고치기가 끝난다, 취소는 되돌린다', async ({ page, mock }) => {
    const bio = page.getByLabel('자기소개')
    await press(page, page.getByRole('button', { name: '수정하기' }))
    await bio.fill('버릴 소개')
    await press(page, page.getByRole('button', { name: '취소' }))
    await expect(page.getByText(ALICE.bio!, { exact: true })).toBeVisible()
    await expect(bio).toHaveCount(0)
    expect(mock.supabase.userUpdates).toEqual([])

    await press(page, page.getByRole('button', { name: '수정하기' }))
    await page.getByRole('textbox', { name: '닉네임' }).fill('앨리스베이스')
    await bio.fill('새 소개')
    await page.getByLabel('YouTube').fill('https://youtube.com/@alice')
    await press(page, page.getByRole('button', { name: '저장' }))
    await expect(page.getByRole('button', { name: '수정하기' })).toBeVisible()
    await expect(appNotices(page, 'calm')).toHaveText('프로필이 업데이트되었습니다.')
    expect(mock.supabase.userUpdates).toEqual([
      { nickname: '앨리스베이스', bio: '새 소개', instagram: ALICE.instagram, youtube: 'https://youtube.com/@alice', twitter: '' },
    ])
    expect(mock.supabase.db.table('profiles').find((p) => p.id === ALICE.id)).toMatchObject({ nickname: '앨리스베이스' })
    await expect(page.getByRole('heading', { level: 2, name: '앨리스베이스' })).toBeVisible()
  })

  test('고치기 전에는 사진 변경 다음의 Tab이 수정하기이고, 값은 골라 복사할 수 있다', async ({ page, browserName }) => {
    const value = page.getByText(ALICE.bio!, { exact: true })
    await value.click({ clickCount: 3 })
    expect((await page.evaluate(() => getSelection()?.toString().trim()))).toBe(ALICE.bio)
    test.skip(browserName === 'webkit', 'Safari 기본 설정은 Tab으로 버튼에 멈추지 않는다')
    await page.getByRole('button', { name: '사진 변경' }).focus()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: '수정하기' })).toBeFocused()
  })

  test('사진 변경을 누르면 파일을 고르는 창이 열리고, 맞지 않는 형식은 사진 옆에 알린다(알림 줄이 아니다)', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser')
    await press(page, page.getByRole('button', { name: '사진 변경' }))
    await (await chooser).setFiles({ name: 'a.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') })
    await expect(page.getByRole('main').getByRole('alert')).toContainText('jpg, png, webp')
    await expect(page.getByTestId('app-notices').getByText('jpg, png, webp')).toHaveCount(0)
  })

  test('큰 사진을 고르면 256×256 webp로 줄여 올리고, 올린 사진이 보인다 (P2-32 P1)', async ({ page, browserName }, testInfo) => {
    // 실제 브라우저에서 만든 1600×1000 png (잡음이라 수백 kB 이상)
    const picked = Buffer.from(await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 1600
      canvas.height = 1000
      const ctx = canvas.getContext('2d')!
      const pixels = ctx.createImageData(1600, 1000)
      for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i % 4 === 3 ? 255 : (i * 2654435761) >>> 24
      ctx.putImageData(pixels, 0, 0)
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'))
      return Array.from(new Uint8Array(await blob.arrayBuffer()))
    }))
    expect(picked.length).toBeGreaterThan(200_000)

    // 서버 흉내: 서명 URL 발급 → PUT 받은 바이트를 조회 주소로 돌려준다 (page.route가 mock.api보다 먼저 잡는다)
    const key = `${ALICE.id}/1700000000000-e2e.webp`
    let issued: { contentType: string; size: number } | null = null
    let stored: { body: Buffer; contentType: string } | null = null
    const sent: { put: Buffer | null } = { put: null }
    const cors = { 'Access-Control-Allow-Origin': '*' }
    await page.route(`${API_URL}/api/storage/avatars/**`, async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (req.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET,POST,PUT', 'Access-Control-Allow-Headers': req.headers()['access-control-request-headers'] ?? '*' } })
      }
      const json = (body: unknown) => route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (req.method() === 'POST' && path.endsWith('/upload-url')) {
        issued = req.postDataJSON()
        return json({ success: true, key, upload: { url: `${API_URL}/api/storage/avatars/put/${key}`, method: 'PUT', headers: { 'Content-Type': issued!.contentType } } })
      }
      if (req.method() === 'PUT') {
        // WebKit은 파일 본문을 시험에 넘겨주지 않는다 — 그때는 고른 원본으로 대신 보여 주고 바이트 검사는 건너뛴다
        sent.put = req.postDataBuffer()
        stored = { body: sent.put ?? picked, contentType: sent.put ? req.headers()['content-type'] : 'image/png' }
        return route.fulfill({ status: 200, headers: cors })
      }
      if (req.method() === 'POST' && path.endsWith('/complete')) return json({ success: true, url: `/api/storage/avatars/${key}` })
      if (req.method() === 'GET' && stored) return route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': stored.contentType }, body: stored.body })
      return route.fulfill({ status: 404, headers: cors })
    })

    const chooser = page.waitForEvent('filechooser')
    await press(page, page.getByRole('button', { name: '사진 변경' }))
    await (await chooser).setFiles({ name: 'big.png', mimeType: 'image/png', buffer: picked })

    const photo = page.getByRole('button', { name: '사진 변경' }).locator('img')
    await expect(photo).toHaveAttribute('src', `${API_URL}/api/storage/avatars/${key}`)
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
    await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0)
    await testInfo.attach('profile-after-upload', { body: await page.screenshot(), contentType: 'image/png' })

    expect(stored).not.toBeNull()
    if (sent.put) expect(sent.put.length).toBe(issued!.size)
    if (browserName === 'chromium') {
      // 데스크톱 앱(WebView2)·Chrome: 줄인 webp가 간다
      expect(issued!.contentType).toBe('image/webp')
      expect(stored!.body.subarray(0, 4).toString('latin1')).toBe('RIFF')
      expect(stored!.body.subarray(8, 12).toString('latin1')).toBe('WEBP')
      expect(stored!.body.length).toBeLessThan(100_000)
      expect(await photo.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual([256, 256])
    } else if (issued!.contentType !== 'image/webp') {
      // webp로 못 만드는 브라우저는 원본을 그대로 올린다
      expect(issued).toEqual({ contentType: 'image/png', size: picked.length })
    }
    testInfo.annotations.push({ type: 'avatar-upload', description: `${browserName}: ${picked.length} B png → ${issued!.size} B ${issued!.contentType}` })
  })

  test('요금제 탭의 링크는 요금제 화면으로 간다, 쓰던 값은 탭을 옮겨도 남는다', async ({ page }) => {
    await press(page, page.getByRole('button', { name: '수정하기' }))
    await page.getByRole('textbox', { name: '닉네임' }).fill('쓰던 닉네임')
    await press(page, page.getByRole('tab', { name: '요금제' }))
    await expect(page.getByRole('textbox', { name: '닉네임' })).toHaveCount(0)
    await press(page, page.getByRole('tab', { name: '내 정보' }))
    await expect(page.getByRole('textbox', { name: '닉네임' })).toHaveValue('쓰던 닉네임')
    await press(page, page.getByRole('tab', { name: '요금제' }))
    await press(page, page.getByRole('link', { name: '요금제 업그레이드' }))
    await expect(page).toHaveURL(/\/pricing$/)
  })
})
