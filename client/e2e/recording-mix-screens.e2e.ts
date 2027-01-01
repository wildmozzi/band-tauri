/**
 * 녹음 데모·Mix Lab (UI 개편 4단계 c).
 * - 모양: 미리보기(/dev/shell?screen=recording|mix — 마이크 없이)를 기준 이미지와 비교한다(다크·라이트 × PC·휴대폰)
 * - 배치: 휴대폰(390·360·320)에서 가로로 넘치지 않고 누르는 자리가 44px 이상
 * - 동작: 실제 화면(/recording·/mix)에서 주요 버튼을 진짜로 누른다(마우스 내림·올림). 마이크는 가짜(e2e/fakeRecorder)
 * 손가락 누르기(webkit-iphone)는 mobile-layout이 본다.
 */
import type { Locator, Page } from '@playwright/test'
import { installFakeRecorder } from './fakeRecorder'
import { siteHeader } from './screens'
import { expect, test } from './test'
import { expectTouchTargets } from './touchTargets'
import { relayout } from './relayout'

const PC = { width: 1200, height: 700 }
const PHONE = { width: 390, height: 780 }
const SIZES = { pc: PC, phone: PHONE }
const PHONES = [[390, 780], [360, 640], [320, 568]] as const
const THEMES = ['dark', 'light'] as const
const SHOT = { maxDiffPixelRatio: 0.001 } as const

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })
const STUDIO = '개인 레코딩 스튜디오'
const takeBoard = (page: Page) => page.getByRole('region', { name: '테이크 보관함' })
const preset = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}`) })
const track = (page: Page, name: string) => page.getByRole('article', { name })

async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  // 재생 막대가 길이(0:00)를 다 읽은 뒤에 찍는다
  await expect.poll(() => page.evaluate(() => Array.from(document.querySelectorAll('audio')).every((a) => a.readyState >= 1))).toBe(true)
}

async function openPreview(page: Page, query: string, ready: Locator) {
  await page.goto(`/dev/shell?${query}`)
  await expect(siteHeader(page)).toHaveCount(1)
  await expect(ready).toBeVisible()
  await settle(page)
  await relayout(page)
}
const openRecording = (page: Page, query = '') => openPreview(page, `screen=recording${query}`, h1(page, STUDIO))
const openMix = (page: Page, query = '') => openPreview(page, `screen=mix${query}`, h1(page, 'Mix Lab'))

/** 본문(main — 미리보기는 머리글도 든다) 안에서 보이는 누르는 것 전부(브라우저가 그리는 재생 막대는 뺀다) */
const pressables = (page: Page) => page.getByRole('main').locator('button, a, input')

/**
 * 진짜 누르기: 마우스를 내리고 잠시 뒤 올린다 — 누르는 사이에 배치가 움직이면 누름이 사라지거나 다른 것에 닿는다.
 * 누르기 전의 자리는 Playwright가 맞춘다(상자가 멈출 때까지 기다리고, 그 점에 이 요소가 있는지 본다). 좌표를 한 번 재고
 * page.mouse로 누르면 잰 뒤 웹 글꼴이 바뀌어 배치가 움직일 때 옆 것을 누른다(Mix Lab 머리글 두 줄→한 줄, P3-flake4)
 */
async function press(target: Locator) {
  await target.click({ delay: 80 })
}

test.describe('모양 (미리보기)', () => {
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만'))

  for (const theme of THEMES) {
    for (const [size, viewport] of Object.entries(SIZES)) {
      test(`녹음: 녹음을 마친 뒤 — 미리듣기·테이크 4개 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openRecording(page, `&rec=preview&theme=${theme}`)
        await expect(page).toHaveScreenshot(`recording-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`Mix Lab (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openMix(page, `&theme=${theme}`)
        await expect(page).toHaveScreenshot(`mix-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })
    }
  }

  test('녹음의 상태: 대기(빈 보관함)·녹음 중·마이크 거절 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    for (const [rec, name] of [['idle', 'idle'], ['recording', 'rec'], ['error', 'error']] as const) {
      await openRecording(page, `&rec=${rec}`)
      await expect(page.getByRole('main')).toHaveScreenshot(`recording-${name}-dark-pc.png`, SHOT)
    }
  })

  test('Mix Lab: 프리셋을 고른 뒤 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    await openMix(page)
    await preset(page, 'Dreamy FX').click()
    await settle(page)
    await expect(page.getByRole('main')).toHaveScreenshot('mix-preset-dark-pc.png', SHOT)
  })
})

test.describe('배치 (미리보기)', () => {
  test('녹음: 휴대폰에서 가로로 넘치지 않고, 버튼·링크가 44px 이상, 녹음 면이 보관함보다 위', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openRecording(page, '&rec=preview')
    // 녹음 면: 버튼 셋 + 미리듣기의 로컬 저장·클라우드 저장, 보관함: 테이크 넷 × 다운로드·공유
    await expect(page.getByRole('region', { name: '녹음', exact: true }).locator('button, a')).toHaveCount(5)
    await expect(takeBoard(page).locator('button, a')).toHaveCount(8)
    for (const [width, height] of PHONES) {
      await page.setViewportSize({ width, height })
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      await expectTouchTargets(pressables(page), '누르는 것')
    }
    const recorder = (await page.getByRole('region', { name: '녹음', exact: true }).boundingBox())!
    const board = (await takeBoard(page).boundingBox())!
    expect(recorder.y, '녹음 면이 위').toBeLessThan(board.y)
  })

  test('Mix Lab: 휴대폰에서 가로로 넘치지 않고, 프리셋·슬라이더가 44px 이상', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openMix(page)
    await expect(page.getByRole('slider')).toHaveCount(12)
    for (const [width, height] of PHONES) {
      await page.setViewportSize({ width, height })
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      await expectTouchTargets(page.getByRole('main').getByRole('button'), '프리셋')
      // 슬라이더는 투명한 range가 잡는 자리 전체를 덮는다
      await expectTouchTargets(page.getByRole('slider'), '슬라이더')
    }
  })

  test('Mix Lab: 웹 글꼴이 늦게 와도, 프리셋을 바꿔도 휴대폰에서 프리셋 카드가 움직이지 않는다', async ({ page }) => {
    // 글꼴 파일을 붙잡아 대체 글꼴로 다 그린 뒤 풀어 준다. 전에는 390px에서 대체 글꼴이면 머리글이 두 줄이라 글꼴이 들어오는
    // 순간 카드가 56px 올라갔고(누르려던 카드가 바뀜 — P3-flake4의 원인), 375px에서는 프리셋마다 줄 수가 달랐다
    let release!: () => void
    const held = new Promise<void>((ok) => (release = ok))
    await page.route('**/*.woff2', async (route) => {
      await held
      await route.continue()
    })
    const titleWidth = () => h1(page, 'Mix Lab').evaluate((el) => el.getBoundingClientRect().width)
    const cardTop = () => preset(page, 'Dreamy FX').evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
    await page.setViewportSize(PHONE)
    await page.goto('/mix')
    await expect(preset(page, 'Dreamy FX')).toBeVisible()
    const at: Record<number, number> = {}
    for (const width of [390, 375, 360]) {
      await page.setViewportSize({ width, height: 780 })
      at[width] = await cardTop()
    }
    const fallbackTitle = await titleWidth()
    release()
    // 정말 글꼴이 바뀌었는지(안 바뀌었으면 이 시험은 아무것도 보지 않는다)
    await expect.poll(titleWidth, '웹 글꼴로 바뀜').not.toBeCloseTo(fallbackTitle, 0)
    await page.evaluate(() => document.fonts.ready)
    for (const width of [390, 375, 360]) {
      await page.setViewportSize({ width, height: 780 })
      expect(await cardTop(), `${width}px: 글꼴이 들어와도 카드 자리 그대로`).toBeCloseTo(at[width], 0)
      for (const name of ['Tight Pocket', 'Dreamy FX', 'Wide Room']) {
        await preset(page, name).click()
        await expect(preset(page, name)).toHaveAttribute('aria-pressed', 'true')
        expect(await cardTop(), `${width}px: ${name}을 골라도 카드 자리 그대로`).toBeCloseTo(at[width], 0)
      }
    }
  })

  test('Mix Lab: 대체 글꼴이 넓든 좁든(OS마다 다름) 휴대폰에서 프리셋 카드 자리는 같다', async ({ page }) => {
    // 위 시험은 이 기계의 대체 글꼴 하나만 본다 — Windows에서 통과하고 Linux CI(더 넓은 대체 글꼴)에서 부제가 두 줄이 돼 20px
    // 어긋난 적이 있다. 그래서 글자 폭을 억지로 바꿔(글꼴 종류·자간) 카드 위의 어느 것도 줄 수가 바뀌지 않는지 본다.
    // 360px 미만(웹 글꼴로도 설명이 두 줄)은 보지 않는다 — PresetPicker.module.css 주석
    const FONTS: Record<string, string> = {
      고정폭: '* { font-family: monospace !important }',
      명조: '* { font-family: serif !important }',
      넓은자간: '* { letter-spacing: 0.08em !important }',
      좁은자간: '* { letter-spacing: -0.06em !important }',
    }
    const tops = () => page.getByRole('main').locator('button[aria-pressed]').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top + window.scrollY)))
    // 카드 위 글자(머리글 전부 + 카드 이름·설명)의 폭 합 — 상자 폭은 말줄임이 있어도 같을 수 있으니 글자 범위를 잰다
    const textWidth = () =>
      page.getByRole('main').locator('header p, header h1, header strong, header span, button[aria-pressed] > span').evaluateAll((els) =>
        els.reduce((sum, el) => {
          const r = document.createRange()
          r.selectNodeContents(el)
          return sum + r.getBoundingClientRect().width
        }, 0),
      )
    await page.goto('/mix')
    await expect(preset(page, 'Dreamy FX')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    for (const width of [360, 375, 383, 390, 430, 479]) {
      await page.setViewportSize({ width, height: 780 })
      const [want, text] = [await tops(), await textWidth()]
      expect(want, `${width}px: 카드 셋`).toHaveLength(3)
      for (const [name, css] of Object.entries(FONTS)) {
        const style = await page.addStyleTag({ content: css })
        await expect.poll(async () => Math.abs((await textWidth()) - text), `${width}px ${name}: 글자 폭이 정말 바뀜`).toBeGreaterThan(2)
        expect(await tops(), `${width}px ${name}: 카드 자리 그대로`).toEqual(want)
        expect(await overflowX(page), `${width}px ${name}: 가로 넘침`).toBeLessThanOrEqual(0)
        await style.evaluate((el) => (el as Element).remove())
      }
      expect(await tops(), `${width}px: 되돌리면 그대로`).toEqual(want)
    }
  })

  test('PC: 녹음은 두 칸(녹음 | 보관함), Mix Lab 트랙은 한 줄에 넷', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openRecording(page, '&rec=preview')
    const recorder = (await page.getByRole('region', { name: '녹음', exact: true }).boundingBox())!
    const board = (await takeBoard(page).boundingBox())!
    expect(board.x, '보관함이 옆 칸').toBeGreaterThan(recorder.x + recorder.width)
    await openMix(page)
    const tops = await page.getByRole('article').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))
    expect(new Set(tops).size, '트랙 줄 수').toBe(1)
  })
})

test.describe('동작 (실제 화면, 진짜 누르기)', () => {
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '가짜 마이크는 chromium에서 본다 — 손가락은 mobile-layout'))

  test('녹음: 시작 → 정지 → 미리듣기·테이크, 다시 녹음 → 대기(테이크는 남음), 다시 녹음하면 테이크가 앞에 쌓인다', async ({ page }) => {
    await installFakeRecorder(page)
    await page.goto('/recording')
    await expect(h1(page, STUDIO)).toBeVisible()
    const start = page.getByRole('button', { name: '녹음 시작' })
    const stop = page.getByRole('button', { name: '정지' })
    const again = page.getByRole('button', { name: '다시 녹음' })
    await expect(stop).toBeDisabled()
    await expect(again).toBeDisabled()
    await expect(takeBoard(page)).toContainText('첫 테이크를 기록하면 바로 공유 목록에 추가됩니다.')

    await press(start)
    await expect(page.getByRole('heading', { name: 'REC 진행 중' })).toBeVisible()
    await expect(page.getByText('REC · 실시간 입력 중')).toBeVisible()
    await expect(start).toBeDisabled()
    await press(stop)
    await expect(page.getByRole('heading', { name: '미리듣기', exact: true })).toBeVisible()
    const preview = page.getByRole('region', { name: '녹음 미리듣기' })
    await expect(preview.getByRole('link', { name: '로컬 저장' })).toHaveAttribute('download', 'indigomuse-sketch.webm')
    await expect(takeBoard(page).getByRole('listitem')).toHaveCount(1)
    await expect(takeBoard(page).getByRole('link', { name: 'Take 01 다운로드' })).toHaveAttribute('download', 'Take 01.webm')
    await expect(takeBoard(page)).toContainText('1/4')

    // 다운로드는 실제로 파일을 준다
    const download = page.waitForEvent('download')
    await press(takeBoard(page).getByRole('link', { name: 'Take 01 다운로드' }))
    expect((await download).suggestedFilename()).toBe('Take 01.webm')

    await press(again)
    await expect(page.getByRole('heading', { name: '대기 중' })).toBeVisible()
    await expect(preview).toHaveCount(0)
    await expect(again).toBeDisabled()
    await expect(takeBoard(page).getByRole('listitem')).toHaveCount(1)

    await press(start)
    await press(stop)
    await expect(takeBoard(page).getByRole('listitem').first()).toContainText('Take 02')
  })

  test('녹음: 마이크 권한을 거절하면 알림 문구, 대기 그대로', async ({ page }) => {
    await installFakeRecorder(page, { deny: true })
    await page.goto('/recording')
    await press(page.getByRole('button', { name: '녹음 시작' }))
    await expect(page.getByRole('alert')).toHaveText('마이크 권한이 필요합니다.')
    await expect(page.getByRole('heading', { name: '대기 중' })).toBeVisible()
  })

  test('Mix Lab: 프리셋을 누르면 고른 것과 값·점수가 바뀌고, 슬라이더는 끌기·키보드로 움직인다', async ({ page }) => {
    await page.goto('/mix')
    await expect(h1(page, 'Mix Lab')).toBeVisible()
    await expect(page.getByText('Balance Score · 34')).toBeVisible()
    await expect(preset(page, 'Wide Room')).toHaveAttribute('aria-pressed', 'true')

    await press(preset(page, 'Tight Pocket'))
    await expect(preset(page, 'Tight Pocket')).toHaveAttribute('aria-pressed', 'true')
    await expect(preset(page, 'Wide Room')).toHaveAttribute('aria-pressed', 'false')
    const drums = track(page, 'Pocket Drums')
    await expect(drums.getByRole('slider', { name: 'Pocket Drums 볼륨' })).toHaveValue('76')
    await expect(drums).toContainText('+2R')
    await expect(page.getByText('Balance Score · 34')).toHaveCount(0)

    // 볼륨 슬라이더의 오른쪽 끝을 눌러 끌면 100
    const volume = drums.getByRole('slider', { name: 'Pocket Drums 볼륨' })
    const box = (await volume.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width + 20, box.y + box.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect(volume).toHaveValue('100')
    await expect(drums).toContainText('100%')

    // 팬: 키보드로 가운데까지
    const pan = drums.getByRole('slider', { name: 'Pocket Drums 팬 (-L / +R)' })
    await pan.focus()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect(pan).toHaveValue('0')
    await expect(pan).toHaveAttribute('aria-valuetext', 'C')
  })
})
