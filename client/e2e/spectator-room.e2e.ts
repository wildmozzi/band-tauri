/**
 * 웹 관람 화면(UI 개편 2단계 B — PC: 왼쪽 방송 카드·연주자 카드 / 오른쪽 채팅, 휴대폰: 세로로 쌓기).
 * - 모양: 미리보기(/dev/room?view=web|web-host — 서버 없이 가짜 상태로 그린다)를 기준 이미지와 비교한다.
 *   PC 1200×700 다크·라이트, 휴대폰 390×780 다크·라이트, 낮고 좁은 1024×600
 * - 배치: PC는 채팅이 오른쪽 칸에서 화면 아래까지, 휴대폰은 연주자가 한 줄이고 채팅이 그 아래 화면 폭 전체
 * 실제 방 입장·수신·채팅·방장 동작은 web-viewer / room-entry / host-demote / mobile-layout / mini-player가 본다.
 */
import type { Page } from '@playwright/test'
import { BOB } from './fixtures'
import { expect, test } from './test'

const SHOT = { maxDiffPixelRatio: 0.001 } as const
const PC = { width: 1200, height: 700 }
const PHONE = { width: 390, height: 780 }

const broadcast = (page: Page) => page.getByRole('region', { name: '합주 방송' })
const performers = (page: Page) => page.getByRole('region', { name: '연주자' })
const chat = (page: Page) => page.getByRole('complementary', { name: '채팅' })
const box = async (target: ReturnType<typeof chat>) => (await target.boundingBox())!
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** 미리보기 화면을 열고 다 그려질 때까지(지연 조각·글꼴) 기다린다 */
async function openPreview(page: Page, query: string) {
  await page.goto(`/dev/room?${query}`)
  await expect(broadcast(page)).toBeVisible()
  await expect(performers(page).getByRole('listitem').first()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
}

test.beforeEach(async ({ mock }) => {
  await mock.loginAs(BOB) // 채팅 입력창이 보이게
})

test.describe('모양 (미리보기)', () => {
  const SHOTS = [
    { name: 'web-room-dark', query: 'view=web&theme=dark', ...PC },
    { name: 'web-room-host-light', query: 'view=web-host&theme=light', ...PC },
    { name: 'web-room-phone-host-dark', query: 'view=web-host&theme=dark', ...PHONE },
    { name: 'web-room-phone-light', query: 'view=web&theme=light', ...PHONE },
    { name: 'web-room-dark-1024x600', query: 'view=web&theme=dark', width: 1024, height: 600 },
  ]
  for (const shot of SHOTS) {
    test(`${shot.name} (${shot.width}×${shot.height})`, async ({ page }) => {
      await page.setViewportSize({ width: shot.width, height: shot.height })
      await openPreview(page, shot.query)
      if (shot.query.includes('web-host')) await expect(page.getByRole('button', { name: /참여 요청/ })).toBeVisible()
      await expect(page).toHaveScreenshot(`${shot.name}.png`, SHOT)
    })
  }
})

test.describe('배치 (미리보기)', () => {
  test('PC: 채팅은 오른쪽 칸(약 360px)에서 화면 아래까지, 입력창이 스크롤 없이 보인다', async ({ page }) => {
    await page.setViewportSize(PC)
    await openPreview(page, 'view=web')
    for (const [width, height] of [[1200, 700], [1920, 1080], [1024, 600], [900, 600]]) {
      await test.step(`${width}×${height}`, async () => {
        await page.setViewportSize({ width, height })
        expect(await overflowX(page)).toBeLessThanOrEqual(0)
        const card = await box(broadcast(page))
        const side = await box(chat(page))
        // 채팅은 방송 카드 오른쪽에 나란히
        expect(side.x).toBeGreaterThanOrEqual(card.x + card.width)
        expect(side.width).toBe(width > 1024 ? 360 : 300)
        // 내비게이션 높이(--ui-nav-height)는 창 크기가 바뀐 다음 프레임에 갱신된다 — 자리 잡을 때까지 본다
        await expect
          .poll(async () => {
            const b = await box(chat(page))
            return b.y + b.height
          }, { message: '채팅 칸 아래쪽(px)' })
          .toBeLessThanOrEqual(height + 1)
        await expect(chat(page).getByRole('textbox', { name: '메시지' })).toBeInViewport({ ratio: 1 })
        await expect(page.getByRole('button', { name: '나가기' })).toBeInViewport({ ratio: 1 })
        expect(await page.evaluate(() => window.scrollY)).toBe(0)
      })
    }
  })

  test('휴대폰: 방송 카드 → 연주자 한 줄 → 채팅 순서로 쌓이고, 채팅은 화면 폭을 쓴다', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openPreview(page, 'view=web')
    for (const [width, height] of [[390, 780], [360, 640], [768, 900]]) {
      await test.step(`${width}×${height}`, async () => {
        await page.setViewportSize({ width, height })
        expect(await overflowX(page)).toBeLessThanOrEqual(0)
        const card = await box(broadcast(page))
        const people = await box(performers(page))
        const side = await box(chat(page))
        expect(people.y).toBeGreaterThanOrEqual(card.y + card.height)
        expect(side.y).toBeGreaterThanOrEqual(people.y + people.height)
        expect(side.width).toBeGreaterThanOrEqual(width - 32 - 1)
        // 대화를 읽을 높이가 남는다
        expect(side.height).toBeGreaterThanOrEqual(300)
        // 연주자는 한 줄(넘치면 그 줄만 옆으로 민다)
        const tops = await performers(page).getByRole('listitem').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))
        expect(new Set(tops).size).toBe(1)
      })
    }
  })
})
