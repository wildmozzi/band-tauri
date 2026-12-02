/**
 * 노래방(데모): 음악재생 방(음원 분리·분리 기록·스템 플레이어)과 가상음악(악보·MIDI) (UI 개편 4단계 b).
 * - 모양: 미리보기(/dev/shell?screen=karaoke|karaoke-virtual — 서버·소리 없이)를 기준 이미지와 비교한다(다크·라이트 × PC·휴대폰)
 * - 배치: 휴대폰(390·360·320)에서 가로로 넘치지 않고 누르는 자리가 44px 이상, 띄어쓰기 없는 긴 파일 이름이 넘치지 않는다
 * - 누르기: 주요 조작을 진짜 마우스 누름(내림·올림)으로 — 손가락은 mobile-layout(webkit-iphone)이 본다
 * 서버와 주고받는 동작(분리 기록·불러오기·재생)은 실제 화면에서 payment-stems·client-errors가 본다.
 */
import type { Locator, Page } from '@playwright/test'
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
/** 미리보기의 띄어쓰기 없는 50자 파일 이름(dev/KaraokePreview의 LONG_FILE_NAME) */
const LONG_FILE_NAME = '2026_겨울정기공연_합주녹음_최종본_마스터링전_리허설테이크3_v2.mp3'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const h1 = (page: Page) => page.getByRole('heading', { level: 1, name: '노래방 (데모)' })
const section = (page: Page, name: string) => page.getByRole('region', { name })
const scoreContainer = (page: Page) => page.getByTestId('score-container')
const pager = (page: Page) => page.getByRole('group', { name: '악보 페이지' })

async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

async function openPreview(page: Page, query: string, ready: Locator = h1(page)) {
  await page.goto(`/dev/shell?${query}`)
  await expect(siteHeader(page)).toHaveCount(1)
  await expect(ready).toBeVisible()
  await settle(page)
  await relayout(page)
}
const openRoom = (page: Page, query = '', ready?: Locator) => openPreview(page, `screen=karaoke&user=member${query}`, ready)
const openVirtual = (page: Page, query = '', ready?: Locator) => openPreview(page, `screen=karaoke-virtual${query}`, ready)
/** 악보를 진짜로 그린 가상음악 — 페이지가 나뉠 때까지(그린 뒤 0.5초 뒤에 잰다) 기다린다 */
async function openSheet(page: Page, query = '') {
  await openVirtual(page, `&score=sheet${query}`)
  await expect(scoreContainer(page).locator('svg')).toBeVisible()
  await expect(pager(page)).toBeVisible()
}

/** 진짜 누르기: 지금 자리에서 마우스를 내렸다 올린다 */
async function press(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.up()
}

/** 본문(main) 안에서 보이는 누르는 것 전부 — 숨긴 파일 입력과 투명한 네이티브 입력(스위치·체크박스·슬라이더: 줄 높이로 따로 본다)은 뺀다 */
const pressables = (page: Page) => page.getByRole('main').locator('button, a')

test.describe('모양 (미리보기)', () => {
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만'))

  for (const theme of THEMES) {
    for (const [size, viewport] of Object.entries(SIZES)) {
      test(`음악재생 방: 스템과 플레이어, 분리 기록 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openRoom(page, `&stems=playing&theme=${theme}`)
        await expect(page).toHaveScreenshot(`karaoke-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await page.getByRole('button', { name: '이전 분리 결과 보기' }).click()
        await expect(section(page, '분리 히스토리')).toBeVisible()
        await settle(page)
        await expect(section(page, '분리 히스토리')).toHaveScreenshot(`karaoke-history-${theme}-${size}.png`, SHOT)
      })

      test(`가상음악: MIDI를 올린 모습, 악보를 올린 모습 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openVirtual(page, `&score=midi&theme=${theme}`)
        await expect(page).toHaveScreenshot(`karaoke-virtual-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        // 악보 그림(OSMD)은 가린다 — 틀·페이지 넘기기·둘레만 본다. 악보가 그려졌는지는 아래 "악보" 시험이 본다
        await openSheet(page, `&theme=${theme}`)
        await settle(page)
        await expect(section(page, '악보 및 플레이어')).toHaveScreenshot(`karaoke-score-${theme}-${size}.png`, { ...SHOT, mask: [scoreContainer(page)] })
      })
    }
  }

  test('음악재생 방의 상태: 처음(손님)·파일 고름·분리 중·실패·스템 올라옴 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    await openPreview(page, 'screen=karaoke')
    await expect(page.getByRole('main')).toHaveScreenshot('karaoke-guest-dark-pc.png', SHOT)
    for (const stems of ['picked', 'separating', 'failed', 'loaded']) {
      await openRoom(page, `&stems=${stems}`)
      await expect(page.getByRole('main')).toHaveScreenshot(`karaoke-${stems}-dark-pc.png`, SHOT)
    }
  })

  test('분리 기록의 상태: 불러오는 중·실패·없음 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    for (const list of ['loading', 'error', 'empty']) {
      await openRoom(page, `&history=open&list=${list}`, section(page, '분리 히스토리'))
      await expect(section(page, '분리 히스토리')).toHaveScreenshot(`karaoke-history-${list}-dark-pc.png`, SHOT)
    }
  })

  test('가상음악의 상태: 처음·올리는 중 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    await openVirtual(page)
    await expect(page.getByRole('main')).toHaveScreenshot('karaoke-virtual-none-dark-pc.png', SHOT)
    await openVirtual(page, '&busy=uploading')
    await expect(page.getByRole('main')).toHaveScreenshot('karaoke-virtual-uploading-dark-pc.png', SHOT)
  })
})

test.describe('배치 (미리보기)', () => {
  test('음악재생 방: 휴대폰에서 가로로 넘치지 않고, 버튼·스위치·슬라이더·재생 위치·기록 줄이 44px 이상', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openRoom(page, '&stems=playing&history=open')
    for (const [width, height] of PHONES) {
      await page.setViewportSize({ width, height })
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      await expectTouchTargets(pressables(page), '버튼')
      await expectTouchTargets(page.getByRole('tab'), '탭')
      await expectTouchTargets(page.getByRole('main').locator('label:has([role="switch"])'), '스위치 줄')
      await expectTouchTargets(page.getByRole('main').locator('input[type="range"]'), '슬라이더')
      await expectTouchTargets(page.getByRole('progressbar', { name: '재생 위치' }), '재생 위치')
      await expectTouchTargets(section(page, '분리 히스토리').getByRole('listitem'), '기록 줄')
    }
  })

  test('가상음악: 휴대폰에서 가로로 넘치지 않고, 파일 고르기·악기·재생·템포·악보 넘기기가 44px 이상', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openSheet(page)
    for (const [width, height] of PHONES) {
      await page.setViewportSize({ width, height })
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      await expectTouchTargets(pressables(page), '버튼')
      await expectTouchTargets(page.getByRole('main').locator('label:has([type="checkbox"])'), '악기 줄')
      await expectTouchTargets(page.getByRole('main').locator('input[type="range"]'), '슬라이더')
    }
  })

  test('기록이 40개여도 목록은 300px 안에서 스크롤되고 세션 선택·플레이어를 밀어내지 않는다. 스크롤해 고른 끝 줄이 불러와진다 (#285 리뷰 M-1)', async ({ page }) => {
    for (const viewport of [PHONE, PC]) {
      await page.setViewportSize(viewport)
      await openRoom(page, '&stems=loaded&history=long')
      const history = section(page, '분리 히스토리')
      const list = history.getByRole('list')
      await expect(history.getByRole('listitem')).toHaveCount(40)
      const size = await list.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight }))
      expect(size.client, `${viewport.width}: 목록 높이`).toBeLessThanOrEqual(300)
      expect(size.scroll, `${viewport.width}: 목록 안에서 스크롤`).toBeGreaterThan(size.client)
      expect((await history.boundingBox())!.height, `${viewport.width}: 기록 영역 높이`).toBeLessThanOrEqual(420)
      expect(await overflowX(page), `${viewport.width}: 가로 넘침`).toBeLessThanOrEqual(0)
      // 줄은 눌리지 않고 제 높이(44px 이상)를 지킨다
      expect((await history.getByRole('listitem').first().boundingBox())!.height).toBeGreaterThanOrEqual(44)

      // 끝 줄은 목록을 스크롤해야 보인다 — 스크롤해 진짜로 눌러 불러온다
      const last = history.getByRole('listitem').last()
      await expect(last).not.toBeInViewport()
      await press(page, last.getByRole('button', { name: '불러오기' }))
      await expect(history).toHaveCount(0)
      await press(page, page.getByRole('button', { name: '이전 분리 결과 보기' }))
      await expect(section(page, '분리 히스토리').getByRole('listitem').last()).toHaveAttribute('aria-current', 'true')
    }
  })

  test('띄어쓰기 없는 50자 파일 이름: 320에서 고른 파일·기록 줄·현재 파일이 화면 안에서 줄을 바꿔 전부 보인다', async ({ page }) => {
    const expectInside = async (target: Locator, what: string) => {
      const b = await target.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, right: r.right, viewport: document.documentElement.clientWidth, clipped: el.scrollWidth > el.clientWidth + 1 }
      })
      expect(b.left, `${what} 왼쪽`).toBeGreaterThanOrEqual(0)
      expect(b.right, `${what} 오른쪽`).toBeLessThanOrEqual(b.viewport)
      expect(b.clipped, `${what} 잘림`).toBe(false)
    }
    await page.setViewportSize({ width: 320, height: 568 })

    await openRoom(page, '&stems=picked&history=open')
    expect(await overflowX(page), '음악재생 방 가로 넘침').toBeLessThanOrEqual(0)
    await expectInside(page.getByTestId('stem-upload-file'), '고른 파일')
    await expectInside(section(page, '분리 히스토리').getByText(LONG_FILE_NAME), '기록 줄의 이름')

    await openRoom(page, '&stems=playing')
    expect(await overflowX(page), '불러온 뒤 가로 넘침').toBeLessThanOrEqual(0)
    await expectInside(page.getByRole('status').filter({ hasText: LONG_FILE_NAME }), '불러오기 완료 안내')

    await openVirtual(page, '&score=midi&busy=uploading')
    expect(await overflowX(page), '가상음악 가로 넘침').toBeLessThanOrEqual(0)
    await expectInside(page.getByRole('button', { name: /2026_겨울정기공연/ }), '고른 악보 파일')
  })
})

test.describe('누르기 (미리보기, 진짜 마우스 누름)', () => {
  test('음악재생 방: 기록 열기 → 줄을 눌러 불러오기 → 세션 끄기 → 재생·일시정지·정지 → 재생 위치 누르기', async ({ page }) => {
    await page.setViewportSize(PC)
    await openRoom(page)
    await expect(section(page, '세션 선택')).toHaveCount(0)

    await press(page, page.getByRole('button', { name: '이전 분리 결과 보기' }))
    const history = section(page, '분리 히스토리')
    await expect(history.getByRole('listitem')).toHaveCount(3)
    // 줄의 빈 곳(이름 옆)을 눌러도 불러온다
    const row = history.getByRole('listitem').nth(1)
    const box = (await row.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.up()
    await expect(history).toHaveCount(0)
    await expect(section(page, '세션 선택').getByRole('listitem')).toHaveCount(5)

    const bass = page.getByRole('switch', { name: '베이스' })
    await expect(bass).not.toBeChecked()
    await expect(page.getByRole('slider', { name: '베이스 볼륨' })).toBeDisabled()
    await press(page, page.getByTestId('stem-bass').locator('label'))
    await expect(bass).toBeChecked()
    await expect(page.getByRole('slider', { name: '베이스 볼륨' })).toBeEnabled()

    const player = section(page, '플레이어')
    const play = player.getByRole('button', { name: '재생', exact: true })
    const pause = player.getByRole('button', { name: '일시정지' })
    const stop = player.getByRole('button', { name: '정지', exact: true })
    await expect(pause).toBeDisabled()
    await expect(stop).toBeDisabled()
    await press(page, play)
    await expect(play).toBeDisabled()
    await press(page, pause)
    await expect(play).toBeEnabled()
    await expect(stop).toBeEnabled()

    // 재생 위치 막대의 3/4 지점을 누르면 그 자리로
    const seek = player.getByRole('progressbar', { name: '재생 위치' })
    const bar = (await seek.boundingBox())!
    await page.mouse.move(bar.x + bar.width * 0.75, bar.y + bar.height / 2)
    await page.mouse.down()
    await page.mouse.up()
    await expect(seek).toHaveAttribute('aria-valuenow', '75')
    await press(page, stop)
    await expect(seek).toHaveAttribute('aria-valuenow', '0')
    await expect(stop).toBeDisabled()

    // 기록을 다시 열면 불러온 줄이 표시돼 있다
    await press(page, page.getByRole('button', { name: '이전 분리 결과 보기' }))
    await expect(section(page, '분리 히스토리').getByRole('listitem').nth(1)).toHaveAttribute('aria-current', 'true')
  })

  test('탭 옮기기 → 가상음악: 악기 고르기(마지막 하나를 끄면 피아노로), 재생 버튼', async ({ page }) => {
    await page.setViewportSize(PC)
    await openRoom(page)
    await press(page, page.getByRole('tab', { name: '가상음악' }))
    await expect(page.getByRole('tab', { name: '가상음악' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByText('MusicXML 파일을 업로드하면 악보가 여기에 표시됩니다')).toBeVisible()
    await expect(page.getByRole('button', { name: '재생', exact: true })).toBeDisabled() // 올린 파일이 없다

    await openVirtual(page, '&score=midi')
    const instruments = page.getByRole('group', { name: '악기 선택 (복수 선택 가능)' })
    await press(page, instruments.locator('label').filter({ hasText: '드럼' }))
    await expect(instruments.getByRole('checkbox', { name: '드럼' })).toBeChecked()
    await press(page, instruments.locator('label').filter({ hasText: '피아노' }))
    await expect(instruments.getByRole('checkbox', { name: '피아노' })).not.toBeChecked()
    await press(page, instruments.locator('label').filter({ hasText: '드럼' }))
    await expect(instruments.getByRole('checkbox', { name: '피아노' })).toBeChecked()

    await press(page, page.getByRole('button', { name: '재생', exact: true }))
    await expect(page.getByRole('button', { name: '일시정지' })).toBeEnabled()
  })
})

test.describe('악보 (미리보기, 진짜 OSMD)', () => {
  test('악보가 그려지고 여러 페이지로 나뉜다: 다음·이전으로 넘기면 악보가 그 페이지로 옮겨지고, 폭이 바뀌면 다시 나눈다', async ({ page }) => {
    await page.setViewportSize(PC)
    await openSheet(page)
    const container = scoreContainer(page)
    const svg = container.locator('svg').first()
    const count = pager(page).getByText(/^\d+ \/ \d+$/)
    const total = async () => Number((await count.textContent())!.split('/')[1])
    const shift = () => svg.evaluate((el) => (el as SVGElement).style.transform)
    const prev = pager(page).getByRole('button', { name: '이전' })
    const next = pager(page).getByRole('button', { name: '다음' })

    expect(await total()).toBeGreaterThan(1)
    await expect(count).toHaveText(new RegExp(`^1 / ${await total()}$`))
    await expect(prev).toBeDisabled()
    // 보이는 창은 한 페이지 높이(컨테이너 폭 기준 A4)다
    const size = await container.evaluate((el) => ({ w: el.clientWidth, h: el.getBoundingClientRect().height }))
    expect(Math.abs(size.h - size.w * 1.414)).toBeLessThan(4)
    expect(await shift()).toBe('')

    await press(page, next)
    await expect(count).toHaveText(new RegExp(`^2 / ${await total()}$`))
    await expect.poll(shift).toMatch(/^translateY\(-\d+(\.\d+)?px\)$/)
    await expect(prev).toBeEnabled()
    await press(page, prev)
    await expect(count).toHaveText(new RegExp(`^1 / ${await total()}$`))
    await expect.poll(shift).toBe('')

    // 좁히면(휴대폰 폭) 한 페이지에 들어가는 줄이 줄어 페이지가 늘어난다
    const before = await total()
    await page.setViewportSize(PHONE)
    await expect.poll(total, { timeout: 10_000 }).toBeGreaterThan(before)
    expect(await overflowX(page), '악보 가로 넘침').toBeLessThanOrEqual(0)
  })
})
