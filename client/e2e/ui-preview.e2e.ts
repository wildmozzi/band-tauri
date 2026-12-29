/**
 * 새 디자인 부품 미리보기(/dev/ui, UI 개편 1단계): 다크·라이트 시각 기준, 가로 넘침, 버튼이 부품이 정한 모양인지,
 * 실제 브라우저에서의 슬라이더(세로 포함)·팝업 동작, 자체 호스팅 글꼴. 운영 빌드에 없는지는 build-safety가 본다.
 * 시각 기준 갱신 방법은 visual.e2e.ts 머리말과 같다.
 */
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './test'

const THEMES = [
  { id: 'dark', name: '다크', bg: 'rgb(20, 22, 25)' },
  { id: 'light', name: '라이트', bg: 'rgb(218, 217, 211)' },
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
    // 앱 틀은 미리보기 대상이 아니다(머리글·바닥글이 바뀌어도 이 기준은 그대로)
    await page.addStyleTag({ content: '[data-testid="app-header"], [data-testid="app-footer"] { display: none !important; }' })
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
      // 왼쪽 끝과 오른쪽 끝(기본 정렬이면 화면을 넘는 자리) 팝업
      for (const [button, name] of [['참여 요청 1', '참여 요청'], ['끝 팝업', '끝 팝업']]) {
        await page.getByRole('button', { name: button, exact: true }).click()
        const dialog = page.getByRole('dialog', { name })
        await expect(dialog).toBeVisible()
        const { scroll, client } = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
        }))
        expect(scroll, name).toBeLessThanOrEqual(client)
        const box = (await dialog.boundingBox())!
        expect(box.x, name).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, name).toBeLessThanOrEqual(client)
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
      }
    }
  })
}

test('버튼은 부품이 정한 모양 그대로다(단추 면·hover 이동 없음·눌린 것만 1px 내려감, 모서리·글꼴)', async ({ page, browserName }) => {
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
      const down = el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-expanded') === 'true'
      return { image: c.backgroundImage, transform: c.transform, radius: c.borderTopLeftRadius, font: c.fontFamily, padTop: c.paddingTop, down }
    })
    const label = (await b.textContent()) || (await b.getAttribute('aria-label'))
    // 면은 볼록한 단추 면(--ui-key)이거나 납작하다(없음). 다른 그라디언트(브라우저·옛 전역 스타일)는 없다
    expect(['none', 'linear-gradient(rgb(44, 49, 55), rgb(34, 38, 43))'], label ?? '').toContain(s.image)
    // 올려도 움직이지 않는다. 눌린 채인 것(켜진 토글·열린 메뉴 단추)만 1px 내려가 있다
    expect(s.transform, label ?? '').toBe(s.down && s.image === 'none' ? 'matrix(1, 0, 0, 1, 0, 1)' : 'none')
    expect(s, label ?? '').toMatchObject({ radius: '5px', padTop: '0px' })
    expect(s.font).toContain('Gothic A1')
  }
  // 직접 그린 부품의 네이티브 input은 꺼져 있어도 투명이다(모양은 형제 요소가 그린다)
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
  const cap = fader.locator('~ [data-part="cap"]')

  for (const at of [0.15, 0.5, 0.85]) {
    const y = box.y + box.height * at
    await page.mouse.click(box.x + box.width / 2, y)
    const c = (await cap.boundingBox())!
    expect(Math.abs(c.y + c.height / 2 - y), `손잡이 중심 ${at}`).toBeLessThanOrEqual(3)
    // 값은 손잡이 가운데가 오갈 수 있는 구간(높이 − 손잡이 높이)에서의 자리다
    const expected = 1 - (y - box.y - c.height / 2) / (box.height - c.height)
    expect(Math.abs((await value()) - Math.min(1, Math.max(0, expected))), `값 ${at}`).toBeLessThan(0.06)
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
  const cap = (await slider.locator('~ [data-part="cap"]').boundingBox())!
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

test('팝업: side=top이면 버튼 위에 뜬다(화면 아래쪽의 버튼)', async ({ page }) => {
  await open(page)
  const trigger = page.getByRole('button', { name: '위 팝업' })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: '위 팝업' })
  await expect(dialog).toBeVisible()
  const [button, popup] = [(await trigger.boundingBox())!, (await dialog.boundingBox())!]
  expect(popup.y + popup.height).toBeLessThanOrEqual(button.y)
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
})

for (const ancestor of ['포커스되는 조상 안', '조상 없음'] as const) {
  test(`팝업: 여는 버튼을 다시 누르면 닫히고 버튼으로 돌아온다 (${ancestor}, #267 M-1)`, async ({ page }) => {
    await open(page)
    if (ancestor === '조상 없음') await page.getByTestId('popover-area').evaluate((el) => el.removeAttribute('tabindex'))
    const trigger = page.getByRole('button', { name: '참여 요청 1' })
    const dialog = page.getByRole('dialog', { name: '참여 요청' })
    for (let i = 0; i < 2; i++) {
      await trigger.click()
      await expect(dialog).toBeVisible()
      await expect(dialog).toBeFocused()
      await trigger.click()
      await expect(dialog).toBeHidden()
      await expect(trigger).toBeFocused()
    }
  })
}

for (const button of ['누르면 꺼짐', '누르면 사라짐']) {
  test(`팝업: 안의 버튼이 "${button}"이어도 Esc로 닫히고 버튼으로 돌아온다 (#267 M-2)`, async ({ page }) => {
    await open(page)
    const trigger = page.getByRole('button', { name: '끝 팝업' })
    const dialog = page.getByRole('dialog', { name: '끝 팝업' })
    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeFocused()
    await dialog.getByRole('button', { name: button }).focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('BODY')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  })
}

test('꺼진 부품은 마우스·키보드로 조작되지 않는다', async ({ page }) => {
  await open(page)
  const slider = page.getByRole('slider', { name: '꺼진 슬라이더' })
  const fader = page.getByRole('slider', { name: '꺼진 페이더' })
  const box = page.getByRole('checkbox', { name: '켜진 채 꺼짐' })
  const number = page.getByRole('spinbutton', { name: '꺼진 숫자' })
  const input = page.getByRole('textbox', { name: '꺼진 입력' })
  for (const control of [slider, fader, box, number, input]) {
    await expect(control).toBeDisabled()
    await control.scrollIntoViewIfNeeded()
    const before = await control.inputValue()
    const rect = (await control.boundingBox())!
    await page.mouse.click(rect.x + rect.width / 2, rect.y + 3)
    await page.keyboard.press('ArrowUp')
    expect(await control.inputValue()).toBe(before)
    await expect(control).not.toBeFocused()
  }
  await expect(box).toBeChecked()
})

test('고대비(forced-colors): 체크·탭·토글·막대·상태 점이 구분된다 (#267 M-4)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'forced-colors 흉내는 chromium만')
  await open(page)
  await page.emulateMedia({ forcedColors: 'active' })
  const css = (target: Locator, prop: string) => target.first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop)
  const bg = (target: Locator) => css(target, 'background-color')
  const ui = preview(page)

  await expect(page.getByRole('checkbox', { name: '카운트인' }).locator('~ span svg')).toHaveCSS('visibility', 'visible')
  await expect(page.getByRole('checkbox', { name: '녹음 중에도 클릭' }).locator('~ span svg')).toHaveCSS('visibility', 'hidden')
  expect(await bg(ui.getByRole('tab', { selected: true }))).not.toBe(await bg(ui.getByRole('tab', { selected: false })))
  expect(await bg(ui.getByRole('button', { pressed: true }))).not.toBe(await bg(ui.getByRole('button', { pressed: false })))
  const meter = ui.getByRole('meter', { name: '방송 소리' })
  expect(await bg(meter.locator('[data-part="fill"]'))).not.toBe(await bg(meter.locator('[data-part="bar"]')))
  expect(await css(meter.locator('[data-part="bar"]'), 'border-top-style')).toBe('solid')
  const track = ui.getByRole('slider', { name: '방송 음량' }).locator('~ [data-part="track"]')
  expect(await bg(track.locator('[data-part="fill"]'))).not.toBe(await bg(track))
  const shapes = await Promise.all(
    ['ok', 'warn', 'bad'].map(async (status) => {
      const dot = ui.locator(`[data-status="${status}"]`)
      return [await bg(dot), await css(dot, 'border-top-left-radius')].join(' ')
    }),
  )
  expect(new Set(shapes).size).toBe(3)
  const surface = await bg(ui.locator('section'))
  expect(shapes[0].startsWith(surface)).toBe(false)
})

test('사용자 강조색: data-accent=custom과 --ui-accent만 주면 선택 배경·글자가 따라온다', async ({ page }) => {
  await open(page)
  // UI A+ 2단계: 고른 탭은 올라온 단추 면이라 선택 배경을 칠하지 않는다 — 선택 배경(--ui-sel-bg)을 실제로 칠하는 accent 단추의
  // **그려진** 배경색과 글자색, 그리고 눌린 토글의 글자색(--ui-sel-ink)을 본다
  const selected = preview(page).getByRole('button', { name: 'accent md', exact: true })
  const pressed = preview(page).locator('button[aria-pressed="true"]:enabled').first()
  await expect(selected).toHaveCSS('background-color', 'rgb(37, 58, 59)') // 기본은 정한 값 그대로
  await expect(selected).toHaveCSS('color', 'rgb(143, 240, 224)')
  await expect(pressed).toHaveCSS('color', 'rgb(143, 240, 224)')
  await preview(page).evaluate((el) => {
    el.setAttribute('data-accent', 'custom')
    el.style.setProperty('--ui-accent', '#00c8ff')
  })
  await expect(selected).not.toHaveCSS('background-color', 'rgb(37, 58, 59)')
  await expect(selected).not.toHaveCSS('color', 'rgb(143, 240, 224)')
  await expect(pressed).not.toHaveCSS('color', 'rgb(143, 240, 224)')
})

test('글꼴: 자체 호스팅 woff2만, 화면에 쓰인 조각만 받는다. 글꼴 선언은 첫 화면 CSS와 따로 받는다', async ({ page }) => {
  const fonts: string[] = []
  page.on('request', (r) => {
    if (r.resourceType() === 'font') fonts.push(r.url())
  })
  // 어느 화면이든 사이트 머리글·바닥글이 새 부품 글꼴을 쓴다(UI 개편 3단계 a부터) — 글꼴 선언은 첫 그리기 뒤에 따로 붙는 CSS다
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
  await expect.poll(() => fonts.length).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const sheets = await page.evaluate(() => Array.from(document.styleSheets).map((s) => s.href ?? ''))
  expect(sheets.filter((href) => href.includes('uiFontFaces'))).toHaveLength(1)
  expect(sheets.findIndex((href) => href.includes('uiFontFaces')), '글꼴 선언은 첫 화면 CSS 뒤에 붙는다').toBeGreaterThan(sheets.findIndex((href) => /\/assets\/index-/.test(href)))
  const home = fonts.length
  test.info().annotations.push({ type: 'home-font-files', description: String(home) })

  await page.goto('/dev/ui')
  await expect.poll(() => fonts.length).toBeGreaterThan(home)
  await page.waitForLoadState('networkidle')
  const origin = new URL(page.url()).origin
  for (const url of fonts) expect(url.startsWith(`${origin}/assets/`) && url.endsWith('.woff2'), url).toBe(true)
  test.info().annotations.push({ type: 'ui-preview-font-files', description: String(fonts.length) })
  // 홈은 부품 미리보기보다 적은 글자를 쓴다 — 쓰인 글자의 조각만 받는다
  expect(home).toBeLessThan(fonts.length)
  expect(fonts.length).toBeLessThan(150) // 전체 282개
  expect(await page.evaluate(() => document.fonts.check("400 13px 'Gothic A1'", '메트로놈'))).toBe(true)
})
