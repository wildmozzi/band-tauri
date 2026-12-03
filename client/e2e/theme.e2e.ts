/**
 * 테마 전환 (UI 개편 5단계): 기본은 시스템 설정 따르기, 직접 고르면 이 기기에 남는다.
 * - 첫 그리기: 앱 묶음(JS)을 붙잡아 둔 채로도 <html data-theme>와 바탕색, 주소창 색(theme-color)이 이미 맞다(index.html 머리의 스크립트 — vite/themeBoot.ts).
 *   저장소가 막혔을 때, 모르는 저장값, 데스크톱 앱(가짜 Tauri)도 같다.
 * - 시스템 설정을 바꾸면 '시스템 설정'일 때만 따라간다.
 * - 프로필에서 고르면 저장되고, 새로고침 뒤에도 고른 표시가 맞고, 열려 있는 다른 탭도 따라온다.
 * 이 스펙만 색 구성을 스스로 바꾼다 — 나머지는 playwright.config.ts가 다크로 못 박는다.
 */
import type { Page } from '@playwright/test'
import { ALICE } from './fixtures'
import { installFakeTauri } from './mocks/tauri'
import { expect, test } from './test'

const BG = { dark: 'rgb(14, 15, 17)', light: 'rgb(246, 246, 250)' } as const
const INK = { dark: 'rgb(231, 232, 235)', light: 'rgb(27, 28, 34)' } as const
const THEME_COLOR = { dark: '#0e0f11', light: '#f6f6fa' } as const
type Theme = keyof typeof BG
const STORAGE_KEY = 'band.theme'

const html = (page: Page) => page.locator('html')
const save = (page: Page, value: string) => page.addInitScript(([k, v]) => localStorage.setItem(k, v), [STORAGE_KEY, value] as const)

/** <html>에 걸린 테마와 실제로 그려지는 바탕·글자색, 주소창 색 */
async function expectTheme(page: Page, theme: Theme) {
  await expect(html(page)).toHaveAttribute('data-theme', theme)
  await expect(html(page)).toHaveCSS('background-color', BG[theme])
  await expect(html(page)).toHaveCSS('color', INK[theme])
  await expect(html(page)).toHaveCSS('color-scheme', theme)
}

/** 앱 묶음(JS)을 받지 못하게 붙잡아 둔다 — 돌려받은 함수를 부르면 풀린다. 그 사이의 화면은 index.html과 CSS만으로 그려진 것이다 */
async function holdAppScripts(page: Page): Promise<() => void> {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/assets/*.js', async (route) => {
    await gate
    await route.fallback()
  })
  return release
}

/** 앱 묶음이 돌기 전(React가 아무것도 그리지 않았다)에 테마가 맞고, 앱이 뜬 뒤에도 그대로다 */
async function expectThemeBeforeApp(page: Page, theme: Theme, path = '/') {
  const release = await holdAppScripts(page)
  await page.goto(path, { waitUntil: 'commit' })
  await expectTheme(page, theme)
  // 주소창 색도 이미 그 테마의 바탕색이다(P2-42 ④ — 전에는 앱 묶음이 돌 때까지 다크 색이었다)
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', THEME_COLOR[theme])
  expect(await page.locator('#root > *').count(), '앱이 아직 그리지 않았다').toBe(0)
  release()
  await expect(page.getByTestId('app-header')).toBeVisible()
  await expectTheme(page, theme)
}

test.describe('첫 그리기 — 앱 묶음이 돌기 전에 테마가 정해져 있다', () => {
  const CASES: { name: string; saved?: string; system: Theme; expected: Theme }[] = [
    { name: '저장값 없음 + 시스템 라이트 → 라이트', system: 'light', expected: 'light' },
    { name: '저장값 없음 + 시스템 다크 → 다크', system: 'dark', expected: 'dark' },
    { name: "'system' 저장 + 시스템 라이트 → 라이트", saved: 'system', system: 'light', expected: 'light' },
    { name: '라이트를 골랐으면 시스템 다크여도 라이트', saved: 'light', system: 'dark', expected: 'light' },
    { name: '다크를 골랐으면 시스템 라이트여도 다크', saved: 'dark', system: 'light', expected: 'dark' },
    { name: '모르는 저장값은 시스템 설정을 따른다', saved: 'sepia', system: 'light', expected: 'light' },
  ]
  for (const { name, saved, system, expected } of CASES) {
    test(name, async ({ page }) => {
      await page.emulateMedia({ colorScheme: system })
      if (saved) await save(page, saved)
      await expectThemeBeforeApp(page, expected)
    })
  }

  test('저장소가 막혀 있으면(접근이 던진다) 시스템 설정을 따른다', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('The operation is insecure.', 'SecurityError')
        },
      })
    })
    await expectThemeBeforeApp(page, 'light')
  })

  test('데스크톱 앱(가짜 Tauri): 엔진 묶음을 기다리는 동안에도 고른 테마다', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', '데스크톱 앱의 WebView는 Chromium 계열')
    await installFakeTauri(page, {})
    await page.emulateMedia({ colorScheme: 'dark' })
    await save(page, 'light')
    await expectThemeBeforeApp(page, 'light')
  })

  test('주소창 색(theme-color)도 테마의 바탕색이 된다', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto('/')
    const meta = page.locator('meta[name="theme-color"]')
    await expect(meta).toHaveAttribute('content', '#f6f6fa')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(meta).toHaveAttribute('content', '#0e0f11')
  })
})

test.describe('시스템 설정 따르기', () => {
  test("'시스템 설정'이면 시스템이 바뀌는 대로 바로 따라간다", async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto('/')
    await expectTheme(page, 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expectTheme(page, 'light')
    // 앱 틀도 같이 바뀐다(토큰을 쓰는 화면)
    await expect(page.getByTestId('app-header')).toHaveCSS('color', INK.light)
    await page.emulateMedia({ colorScheme: 'dark' })
    await expectTheme(page, 'dark')
  })

  for (const chosen of ['dark', 'light'] as const) {
    test(`직접 고른 테마(${chosen})는 시스템이 바뀌어도 그대로다`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: chosen })
      await save(page, chosen)
      await page.goto('/')
      await expectTheme(page, chosen)
      await page.emulateMedia({ colorScheme: chosen === 'dark' ? 'light' : 'dark' })
      // 바뀌지 않는다는 것은 기다려서는 알 수 없다 — 같은 틀에서 시스템 값이 바뀐 것을 확인한 뒤에 본다
      await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: light)').matches)).toBe(chosen === 'dark')
      await page.evaluate(() => new Promise(requestAnimationFrame))
      await expectTheme(page, chosen)
    })
  }
})

test.describe('프로필에서 고르기', () => {
  const choice = (page: Page, name: string) => page.getByRole('radiogroup', { name: '화면 테마' }).getByRole('radio', { name, exact: true })
  async function openThemeTab(page: Page) {
    await page.goto('/profile?tab=theme')
    await expect(page.getByRole('heading', { level: 2, name: '테마 변경' })).toBeVisible()
  }
  const expectChosen = async (page: Page, name: string) => {
    for (const each of ['시스템 설정', '다크', '라이트']) await expect(choice(page, each)).toHaveAttribute('aria-checked', String(each === name))
  }

  test('고르면 바로 바뀌고, 새로고침해도 남고, 고른 표시가 맞다. 시스템 설정으로 되돌릴 수 있다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.emulateMedia({ colorScheme: 'dark' })
    await openThemeTab(page)
    await expectChosen(page, '시스템 설정')
    await expectTheme(page, 'dark')

    await choice(page, '라이트').click()
    await expectTheme(page, 'light')
    await expectChosen(page, '라이트')
    expect(await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).toBe('light')

    await page.reload()
    await expect(page.getByRole('heading', { level: 2, name: '테마 변경' })).toBeVisible()
    await expectTheme(page, 'light')
    await expectChosen(page, '라이트')

    await choice(page, '시스템 설정').click()
    await expectTheme(page, 'dark')
    await expectChosen(page, '시스템 설정')
    await page.emulateMedia({ colorScheme: 'light' })
    await expectTheme(page, 'light')
  })

  test('열려 있는 다른 탭도 따라온다(화면과 고른 표시 둘 다)', async ({ page, context, mock }) => {
    await mock.loginAs(ALICE)
    await page.emulateMedia({ colorScheme: 'dark' })
    await openThemeTab(page)
    const other = await context.newPage()
    await other.emulateMedia({ colorScheme: 'dark' })
    await openThemeTab(other)

    await choice(page, '라이트').click()
    await expectTheme(other, 'light')
    await expectChosen(other, '라이트')

    await choice(other, '다크').click()
    await expectTheme(page, 'dark')
    await expectChosen(page, '다크')
    await other.close()
  })

  test('휴대폰 폭(320)에서도 세 버튼이 화면 안에 있고 누르는 자리가 44px 이상이다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize({ width: 320, height: 568 })
    await openThemeTab(page)
    for (const name of ['시스템 설정', '다크', '라이트']) {
      const box = (await choice(page, name).boundingBox())!
      expect(box.height, name).toBeGreaterThanOrEqual(44)
      expect(box.x, name).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width, name).toBeLessThanOrEqual(320)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  })
})
