/**
 * 합주실의 대화상자(방 정보·방 설정·녹음 목록·악기 선택·악기 변경 요청)와 미니 플레이어의 새 모양 (UI 개편 2단계 C).
 * - 모양: 미리보기(/dev/room?dialog=… , ?view=mini|mini-performer — 엔진·서버 없이 가짜 상태)를 기준 이미지와 비교한다.
 *   PC 다크와 휴대폰 390×780 라이트(대화상자), PC·휴대폰 × 다크·라이트(미니 플레이어)
 * - 배치: 휴대폰에서 대화상자가 화면 안에 들어오고 누르는 자리가 44px 이상, 미니 플레이어 버튼도 44px 이상(전에는 28px)
 * - 입장 전 안내(비밀번호 카드)의 모양: 실제 화면(비밀번호 방)
 * 대화상자를 여닫는 동작·세션 동작은 room-entry / mobile-layout / mini-player / desktop-room이 실제 화면에서 본다.
 */
import type { Locator, Page } from '@playwright/test'
import { BOB, JAZZ_ROOM, JAZZ_ROOM_PASSWORD } from './fixtures'
import { expect, test } from './test'
import { relayout } from './relayout'
import { expectTouchTargets } from './touchTargets'

const SHOT = { maxDiffPixelRatio: 0.001 } as const
const PC = { width: 1200, height: 700 }
const APP = { width: 960, height: 600 }
const PHONE = { width: 390, height: 780 }

const mini = (page: Page) => page.getByRole('region', { name: '미니 플레이어' })

/** 미리보기를 열고 다 그려질 때까지(지연 조각·글꼴) 기다린다 */
async function openPreview(page: Page, query: string, ready: Locator) {
  await page.goto(`/dev/room?${query}`)
  await expect(ready).toBeVisible()
  // 방 설정은 열린 직후에 지금 방의 값으로 채워진다 — 채워진 글자의 글꼴 조각까지 받은 뒤에 찍는다(CI에서 한 번 흔들렸다)
  if (query.includes('dialog=settings')) await expect(page.getByLabel('방 제목 (필수)')).not.toHaveValue('')
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  if (query.includes('dialog=settings')) await relayout(page)
}

const DIALOGS = [
  { key: 'info', name: '방 정보', view: 'web-host', size: PC },
  { key: 'settings', name: '합주실 설정', view: 'web-host', size: PC },
  { key: 'recordings', name: '녹음 목록', view: 'web', size: PC },
  { key: 'instrument', name: '악기 선택', view: 'viewer', size: APP },
  { key: 'instrument-change', name: '악기 변경 요청', view: 'member', size: APP },
] as const

/** 미리보기는 로그인한 모습으로 본다(채팅 입력창이 보이게) */
const loggedIn = () =>
  test.beforeEach(async ({ mock }) => {
    await mock.loginAs(BOB)
  })

test.describe('대화상자 모양 (미리보기)', () => {
  loggedIn()

  for (const d of DIALOGS) {
    test(`${d.key} — 다크 ${d.size.width}×${d.size.height}`, async ({ page }) => {
      await page.setViewportSize(d.size)
      await openPreview(page, `view=${d.view}&dialog=${d.key}&theme=dark`, page.getByRole('dialog', { name: d.name }))
      await expect(page).toHaveScreenshot(`dialog-${d.key}-dark.png`, SHOT)
    })
  }
  for (const [size, viewport] of Object.entries({ pc: PC, phone: PHONE })) {
    test(`settings 아래쪽(스위치·비밀번호 바꾸기) — 라이트 ${size}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      const dialog = page.getByRole('dialog', { name: '합주실 설정' })
      await openPreview(page, 'view=web-host&dialog=settings&theme=light', dialog)
      await dialog.getByRole('combobox', { name: '비밀번호 바꾸기' }).selectOption('set')
      await dialog.getByLabel('새 비밀번호').scrollIntoViewIfNeeded()
      await dialog.getByText('이미 들어와 있는 참여자는').scrollIntoViewIfNeeded()
      await page.evaluate(() => document.fonts.ready)
      await expect(dialog).toHaveScreenshot(`dialog-settings-bottom-light-${size}.png`, SHOT)
    })
  }
  // 웹에서 여는 대화상자는 휴대폰에서도 본다
  for (const d of DIALOGS.filter((x) => x.size === PC)) {
    test(`${d.key} — 라이트 휴대폰 ${PHONE.width}×${PHONE.height}`, async ({ page }) => {
      await page.setViewportSize(PHONE)
      await openPreview(page, `view=${d.view}&dialog=${d.key}&theme=light`, page.getByRole('dialog', { name: d.name }))
      await expect(page).toHaveScreenshot(`dialog-${d.key}-phone-light.png`, SHOT)
    })
  }
})

test.describe('대화상자 배치 (미리보기)', () => {
  loggedIn()

  for (const d of DIALOGS.filter((x) => x.size === PC)) {
    test(`${d.key}: 휴대폰에서 화면 안에 들어오고 누르는 자리가 44px 이상, 내용이 길면 안쪽에서 스크롤된다`, async ({ page }) => {
      await page.setViewportSize(PHONE)
      const dialog = page.getByRole('dialog', { name: d.name })
      await openPreview(page, `view=${d.view}&dialog=${d.key}`, dialog)
      for (const [width, height] of [[390, 780], [360, 640], [320, 568]]) {
        await test.step(`${width}×${height}`, async () => {
          await page.setViewportSize({ width, height })
          const box = (await dialog.boundingBox())!
          expect(box.x, '왼쪽').toBeGreaterThanOrEqual(0)
          expect(box.y, '위').toBeGreaterThanOrEqual(0)
          expect(box.x + box.width, '오른쪽').toBeLessThanOrEqual(width)
          expect(box.y + box.height, '아래').toBeLessThanOrEqual(height)
          expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), '대화상자 가로 넘침').toBeLessThanOrEqual(0)
          await expectTouchTargets(dialog.getByRole('button'), `${d.name} 버튼`)
          await expectTouchTargets(dialog.locator('input:not([type="checkbox"]), select, textarea'), `${d.name} 입력칸`).catch((e: Error) => {
            // 입력칸이 없는 대화상자는 건너뛴다
            if (!e.message.includes('보이는 요소가 있어야 한다')) throw e
          })
          // 닫기는 늘 보인다(머리글은 스크롤되지 않는다)
          await expect(dialog.getByRole('button', { name: '닫기' })).toBeInViewport({ ratio: 1 })
          // 그 자리의 맨 위 요소가 닫기 버튼이다(방장의 요청 알림 같은 떠 있는 것에 가려지지 않는다)
          const onTop = await dialog.getByRole('button', { name: '닫기' }).evaluate((el) => {
            const r = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
          })
          expect(onTop, '닫기 버튼이 맨 위').toBe(true)
        })
      }
    })
  }

  test('방 설정: 내용이 길어도 저장·취소가 늘 보이고, Esc로 닫기 동작이 대화상자에 간다', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 568 })
    const dialog = page.getByRole('dialog', { name: '합주실 설정' })
    await openPreview(page, 'view=web-host&dialog=settings', dialog)
    await expect(dialog.getByRole('button', { name: '저장' })).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('button', { name: '취소' })).toBeInViewport({ ratio: 1 })
    // 포커스는 대화상자 안에서 돈다
    await expect(dialog).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(dialog.getByRole('button', { name: '저장' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: '닫기' })).toBeFocused()
  })
})

test.describe('미니 플레이어 모양 (미리보기)', () => {
  loggedIn()

  const SHOTS = [
    { name: 'mini-dark', query: 'view=mini&theme=dark', ...PC },
    { name: 'mini-performer-light', query: 'view=mini-performer&theme=light', ...PC },
    { name: 'mini-phone-light', query: 'view=mini&theme=light', ...PHONE },
    { name: 'mini-performer-phone-dark', query: 'view=mini-performer&theme=dark', ...PHONE },
  ]
  for (const shot of SHOTS) {
    test(`${shot.name} (${shot.width}×${shot.height})`, async ({ page }) => {
      await page.setViewportSize({ width: shot.width, height: shot.height })
      await openPreview(page, shot.query, mini(page))
      await expect(page).toHaveScreenshot(`${shot.name}.png`, SHOT)
    })
  }
})

test.describe('미니 플레이어 배치 (미리보기)', () => {
  loggedIn()

  test('휴대폰: 버튼이 44px 이상이고 화면 안이며 가로로 넘치지 않는다 — 연주 중·재연결 표시가 있어도', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openPreview(page, 'view=mini-performer', mini(page))
    await expect(mini(page).getByRole('status')).toContainText('재연결 중')
    for (const width of [390, 360, 320]) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 700 })
        const buttons = mini(page).getByRole('button', { name: /^(모니터링 끄기|음소거|합주실 나가기)$/ })
        await expect(buttons).toHaveCount(3)
        await expectTouchTargets(buttons, '미니 플레이어 버튼')
        for (const button of await buttons.all()) await expect(button).toBeInViewport({ ratio: 1 })
        // 버튼 줄이 아래로 내려가 왼쪽이 비지 않는다: 버튼은 상태 글과 같은 줄에서 시작한다(#273 리뷰 L-7 — 390px에서 2px 모자라 내려갔다)
        const status = (await mini(page).getByRole('status').boundingBox())!
        const first = (await buttons.first().boundingBox())!
        expect(first.y, '버튼 위쪽').toBeLessThanOrEqual(status.y)
        expect(first.x, '버튼은 상태 글 오른쪽').toBeGreaterThanOrEqual(status.x + status.width)
        expect(await mini(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      })
    }
  })

  test('PC: 오른쪽 아래에 있고, 화면 아래에 뜨는 알림(업데이트 알림)이 차지한 높이만큼 위로 올라간다', async ({ page }) => {
    await page.setViewportSize(PC)
    await openPreview(page, 'view=mini', mini(page))
    const at = async () => {
      const box = (await mini(page).boundingBox())!
      return { right: PC.width - (box.x + box.width), bottom: PC.height - (box.y + box.height) }
    }
    expect(await at()).toEqual({ right: 24, bottom: 24 })
    // 업데이트 알림(settings/UpdateNotice)이 뜨면 이 값을 적는다 — 알림 높이 + 아래 여백 + 간격
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-bottom-notice', '84px'))
    expect(await at()).toEqual({ right: 24, bottom: 84 })
    await page.setViewportSize({ width: 390, height: 700 })
    const box = (await mini(page).boundingBox())!
    expect(700 - (box.y + box.height)).toBe(84)
  })
})

test.describe('입장 전 안내 모양 (비밀번호 방)', () => {
  for (const size of [PC, PHONE]) {
    test(`비밀번호 카드 ${size.width}×${size.height} — 화면 안에 들어오고 좁은 화면에서는 누르는 자리가 44px 이상`, async ({ page, mock }) => {
      mock.signaling.setRoom(JAZZ_ROOM.id, { password: JAZZ_ROOM_PASSWORD, maxAttempts: 5 })
      await page.setViewportSize(size)
      await page.goto('/rooms')
      await page.getByRole('heading', { level: 3, name: JAZZ_ROOM.title }).click()
      const gate = page.getByRole('region', { name: '합주실 입장' })
      await expect(gate.getByRole('heading', { name: JAZZ_ROOM.title })).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await page.waitForLoadState('networkidle')
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      if (size === PHONE) {
        await expectTouchTargets(gate.getByRole('button'), '입장 카드 버튼')
        await expectTouchTargets(gate.getByLabel('합주실 비밀번호'), '비밀번호 입력칸')
      }
      await expect(page).toHaveScreenshot(`entry-password-${size.width}.png`, SHOT)
    })
  }
})
