/**
 * 새 디자인 부품 미리보기(/dev/ui, UI 개편 1단계): 다크·라이트 시각 기준, 가로 넘침, 전역 button 규칙이 새지 않는지,
 * 실제 브라우저에서의 슬라이더(세로 포함)·팝업 동작, 자체 호스팅 글꼴. 운영 빌드에 없는지는 build-safety가 본다.
 * 시각 기준 갱신 방법은 visual.e2e.ts 머리말과 같다.
 */
import type { Page } from '@playwright/test'
import { expect, test } from './test'

const THEMES = [
  { id: 'dark', name: '다크', bg: 'rgb(14, 15, 17)' },
  { id: 'light', name: '라이트', bg: 'rgb(246, 246, 250)' },
] as const

const preview = (page: Page) => page.getByTestId('ui-preview')

async function open(page: Page, theme: (typeof THEMES)[number] = THEMES[0]) {
  await page.goto('/dev/ui')
  await expect(page.getByRole('heading', { level: 1, name: 'UI 부품 미리보기' })).toBeVisible()
  await page.getByRole('tab', { name: theme.name }).click()
  await expect(preview(page)).toHaveCSS('background-color', theme.bg)
}

for (const theme of THEMES) {
  test(`시각 기준 (${theme.id})`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만')
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page, theme)
    // 앱 셸은 미리보기 대상이 아니다(내비게이션이 바뀌어도 이 기준은 그대로)
    await page.addStyleTag({ content: 'nav, .app-footer { display: none !important; }' })
    await page.getByRole('button', { name: '참여 요청 1' }).click() // 팝업은 열린 모습으로
    await page.mouse.move(0, 0)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.waitForLoadState('networkidle')
    await page.evaluate(() => document.fonts.ready)
    await expect(preview(page)).toHaveScreenshot(`ui-preview-${theme.id}.png`, { maxDiffPixelRatio: 0.001 })
  })
}

for (const width of [360, 390, 960, 1280]) {
  test(`가로 넘침 없음 (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    for (const theme of THEMES) {
      await open(page, theme)
      await page.getByRole('button', { name: '참여 요청 1' }).click()
      await expect(page.getByRole('dialog', { name: '참여 요청' })).toBeVisible()
      const { scroll, client } = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }))
      expect(scroll).toBeLessThanOrEqual(client)
    }
  })
}

test('html은 항상 다크(단계적 적용 스위치 꺼짐) — 저장값·시스템 라이트여도', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => localStorage.setItem('band.theme', 'light'))
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('전역 button 규칙(그라디언트·hover 이동·모서리·글꼴)이 새 부품에 새지 않는다', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'CSS 우선순위는 엔진과 무관 — 버튼마다 hover라 webkit에서는 오래 걸린다')
  await open(page)
  const buttons = preview(page).locator('button')
  const count = await buttons.count()
  expect(count).toBeGreaterThan(20)
  for (let i = 0; i < count; i++) {
    const b = buttons.nth(i)
    if (await b.isEnabled()) await b.hover()
    const s = await b.evaluate((el) => {
      const c = getComputedStyle(el)
      return { image: c.backgroundImage, transform: c.transform, radius: c.borderTopLeftRadius, font: c.fontFamily, padTop: c.paddingTop }
    })
    const label = (await b.textContent()) || (await b.getAttribute('aria-label'))
    expect(s, label ?? '').toMatchObject({ image: 'none', transform: 'none', radius: '4px', padTop: '0px' })
    expect(s.font).toContain('IBM Plex Sans KR')
  }
  // 꺼진 입력에 전역 input:disabled(opacity .5)가 새지 않는다 — 슬라이더·체크박스 input은 투명이어야 한다
  await expect(page.getByRole('slider', { name: '꺼진 슬라이더' })).toHaveCSS('opacity', '0')
  await expect(page.getByRole('checkbox', { name: '켜진 채 꺼짐' })).toHaveCSS('opacity', '0')
})

test('세로 페이더: 위쪽을 누르면 크게, 손잡이 그림이 네이티브 값과 같은 자리에 온다, 화살표 위·아래', async ({ page }) => {
  await open(page)
  const fader = page.getByRole('slider', { name: '서연 음량' })
  await fader.scrollIntoViewIfNeeded()
  const value = async () => Number(await fader.inputValue())
  const box = (await fader.boundingBox())!
  expect(box.height).toBeGreaterThan(box.width * 2)
  const cap = fader.locator('xpath=following-sibling::span[contains(@class,"ui-slider__cap")]')

  for (const at of [0.15, 0.5, 0.85]) {
    const y = box.y + box.height * at
    await page.mouse.click(box.x + box.width / 2, y)
    const c = (await cap.boundingBox())!
    expect(Math.abs(c.y + c.height / 2 - y), `손잡이 중심 ${at}`).toBeLessThanOrEqual(3)
    expect(Math.abs((await value()) - (1 - at)), `값 ${at}`).toBeLessThan(0.06)
  }

  // 끌기
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + 2, { steps: 5 })
  await page.mouse.up()
  expect(await value()).toBeGreaterThan(0.95)

  await fader.press('ArrowDown')
  const down = await value()
  expect(down).toBeLessThan(1)
  await fader.press('ArrowUp')
  expect(await value()).toBeGreaterThan(down)
})

test('가로 슬라이더: 누른 자리에 손잡이가 온다, 값 글자가 따라온다', async ({ page }) => {
  await open(page)
  const slider = page.getByRole('slider', { name: '방송 음량' })
  await slider.scrollIntoViewIfNeeded()
  const box = (await slider.boundingBox())!
  const x = box.x + box.width * 0.25
  await page.mouse.click(x, box.y + box.height / 2)
  const cap = (await slider.locator('xpath=following-sibling::span[contains(@class,"ui-slider__cap")]').boundingBox())!
  expect(Math.abs(cap.x + cap.width / 2 - x)).toBeLessThanOrEqual(3)
  await expect(page.getByTestId('volume')).toHaveText(`${Math.round(Number(await slider.inputValue()) * 100)}%`)
})

test('팝업: 키보드로 열고 Esc로 닫으면 버튼으로, 빈 곳을 눌러도 닫히고 버튼으로 돌아온다', async ({ page }) => {
  await open(page)
  const trigger = page.getByRole('button', { name: '참여 요청 1' })
  const dialog = page.getByRole('dialog', { name: '참여 요청' })
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()

  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await page.getByRole('heading', { name: '팝업' }).click()
  await expect(dialog).toBeHidden()
  await expect(trigger).toBeFocused()
})

test('사용자 강조색: data-accent=custom과 --ui-accent만 주면 선택 배경·글자가 따라온다', async ({ page }) => {
  await open(page)
  const selected = page.getByRole('tab', { name: '내 모니터' })
  await expect(selected).toHaveCSS('background-color', 'rgb(43, 36, 22)') // 기본은 정한 값 그대로
  await preview(page).evaluate((el) => {
    el.setAttribute('data-accent', 'custom')
    el.style.setProperty('--ui-accent', '#00c8ff')
  })
  await expect(selected).not.toHaveCSS('background-color', 'rgb(43, 36, 22)')
  await expect(selected).not.toHaveCSS('color', 'rgb(242, 196, 126)')
})

test('글꼴: 자체 호스팅 woff2만, 화면에 쓰인 조각만 받는다. 새 부품을 안 쓰는 화면은 받지 않는다', async ({ page }) => {
  const fonts: string[] = []
  page.on('request', (r) => {
    if (r.resourceType() === 'font') fonts.push(r.url())
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(fonts).toEqual([])
  expect(await page.evaluate(() => Array.from(document.styleSheets).some((s) => s.href?.includes('uiFontFaces')))).toBe(false)

  await page.goto('/dev/ui')
  await expect.poll(() => fonts.length).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const origin = new URL(page.url()).origin
  for (const url of fonts) expect(url.startsWith(`${origin}/assets/`) && url.endsWith('.woff2'), url).toBe(true)
  test.info().annotations.push({ type: 'ui-preview-font-files', description: String(fonts.length) })
  expect(fonts.length).toBeLessThan(150) // 전체 282개
  expect(await page.evaluate(() => document.fonts.check("500 13px 'IBM Plex Sans KR'", '메트로놈'))).toBe(true)
})
