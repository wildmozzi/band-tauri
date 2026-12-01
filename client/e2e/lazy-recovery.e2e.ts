/**
 * 지연 조각 받기 실패와 회복 (#276 리뷰 M-1·M-2) — chromium·webkit.
 * 조각 자신의 JS, 그 조각이 import하는 안쪽 묶음, CSS가 잠깐(미리 받는 동안 또는 누를 때) 끊겨도 회복하는지 본다:
 * - 조용한 미리 받기가 실패해도 다음 누름에 열린다
 * - 누를 때 실패하면 안내가 뜨고, 다시 시도하면 열린다. 또 실패하면 새로고침을 준다
 * - CSS만 못 받아도 스타일 없는 화면을 그리지 않는다
 */
import type { Locator, Page } from '@playwright/test'
import { ALICE, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import type { MockBackend } from './mocks'
import { roomRow } from './screens'
import { expect, test } from './test'

const JS = (name: string) => new RegExp(`/assets/${name}-[^/]+\\.js$`)
/** 합주실 조각의 CSS(글꼴 선언은 막지 않는다) */
const LAZY_CSS = /\/assets\/(form|kit|RoomEditDialog|MyRooms|RoomInfoModal|RecordingsModal)-[^/]+\.css$/

/** 그 주소의 요청을 막았다 풀 수 있게 한다. seen은 지금까지 막은 요청 */
async function blockable(page: Page, url: RegExp) {
  const state = { on: true, blocked: [] as string[] }
  await page.route(url, (route) => {
    if (!state.on) return route.continue()
    state.blocked.push(route.request().url())
    return route.abort()
  })
  return state
}

/** 대화상자가 제 모양(화면에 고정된 층)으로 그려졌는지 */
async function expectStyled(dialog: Locator) {
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate((el) => getComputedStyle(el.parentElement!).position)).toBe('fixed')
  expect(await dialog.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
}

const PARTS = [
  {
    name: '내 합주실(목록 화면)',
    chunk: 'MyRooms',
    inner: 'form',
    message: '내 합주실을 불러오지 못했습니다.',
    open: async (page: Page, mock: MockBackend) => {
      await mock.loginAs(ALICE)
      await page.goto('/rooms')
      await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
      // 로그인이 복원된 뒤
      await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible()
    },
    button: (page: Page) => page.getByRole('button', { name: '내 합주실' }),
    dialog: (page: Page) => page.getByRole('dialog', { name: '내가 만든 합주실' }),
    alive: (page: Page) => roomRow(page, ROCK_ROOM.title),
  },
  {
    name: '방 정보(웹 관람 화면)',
    chunk: 'RoomInfoModal',
    inner: 'kit',
    message: '방 정보를 불러오지 못했습니다.',
    open: async (page: Page, mock: MockBackend) => {
      mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
      await page.goto(`/rooms/${ROCK_ROOM.id}`)
      await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
    },
    button: (page: Page) => page.getByRole('button', { name: '방 정보' }),
    dialog: (page: Page) => page.getByRole('dialog', { name: '방 정보' }),
    alive: (page: Page) => page.getByRole('heading', { level: 1, name: ROCK_ROOM.title }),
  },
]

test.beforeEach(({ consoleErrors }) => {
  consoleErrors.allow(/Failed to load resource|Importing a module script failed|dynamically imported module|preloadable|The above error|Unable to preload CSS|Preload|preload/)
})

for (const part of PARTS) {
  test.describe(part.name, () => {
    const alert = (page: Page) => page.getByRole('alert').filter({ hasText: part.message })

    for (const [what, url] of [['JS', JS(part.chunk)], ['CSS', LAZY_CSS]] as const) {
      test(`${what}: 조용한 미리 받기가 실패한 뒤 풀리면 처음 누름에 제 모양으로 열린다`, async ({ page, mock }) => {
        const net = await blockable(page, url)
        await part.open(page, mock)
        await expect.poll(() => net.blocked.length, { message: '미리 받기를 막았다' }).toBeGreaterThan(0)
        await page.waitForTimeout(500) // 같이 받던 것까지 끝난다
        await expect(page.getByRole('alert')).toHaveCount(0)
        net.on = false
        await part.button(page).click()
        await expectStyled(part.dialog(page))
        await expect(alert(page)).toHaveCount(0)
      })

      test(`${what}: 누를 때 못 받으면 안내만 뜨고 화면은 그대로이며, 다시 시도하면 제 모양으로 열린다`, async ({ page, mock }) => {
        const net = await blockable(page, url)
        await part.open(page, mock)
        await part.button(page).click()
        await expect(alert(page)).toBeVisible()
        await expect(part.dialog(page)).toHaveCount(0)
        await expect(part.alive(page)).toBeVisible()
        net.on = false
        await alert(page).getByRole('button', { name: '다시 시도' }).click()
        await expectStyled(part.dialog(page))
        await expect(alert(page)).toHaveCount(0)
      })
    }

    test('계속 못 받으면 새로고침을 주고, 새로고침하면 열린다', async ({ page, mock }) => {
      const net = await blockable(page, JS(part.chunk))
      await part.open(page, mock)
      await part.button(page).click()
      await expect(alert(page)).toBeVisible()
      await alert(page).getByRole('button', { name: '다시 시도' }).click()
      const reload = alert(page).getByRole('button', { name: '새로고침' })
      await expect(reload).toBeVisible()
      net.on = false
      page.once('dialog', (d) => void d.accept())
      await Promise.all([page.waitForEvent('load'), reload.click()])
      await expect(part.alive(page)).toBeVisible()
      if (part.chunk === 'MyRooms') await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible()
      await part.button(page).click()
      await expectStyled(part.dialog(page))
    })

    test('안쪽 묶음을 못 받아도 안내가 뜨고, 늦어도 새로고침하면 열린다', async ({ page, mock }) => {
      const net = await blockable(page, JS(part.inner))
      await part.open(page, mock)
      await part.button(page).click()
      await expect(alert(page)).toBeVisible()
      net.on = false
      // 브라우저에 따라 다시 시도로 열리거나(chromium), 안쪽 묶음의 실패를 기억해 새로고침해야 열린다(webkit)
      await alert(page).getByRole('button', { name: '다시 시도' }).click()
      const reload = alert(page).getByRole('button', { name: '새로고침' })
      await expect(part.dialog(page).or(reload)).toBeVisible()
      if (await reload.isVisible()) {
        page.once('dialog', (d) => void d.accept())
        await Promise.all([page.waitForEvent('load'), reload.click()])
        await expect(part.alive(page)).toBeVisible()
        if (part.chunk === 'MyRooms') await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible()
        await part.button(page).click()
      }
      await expectStyled(part.dialog(page))
    })
  })
}

test.describe('새로고침은 합주실에 있으면 먼저 묻는다', () => {
  test('취소하면 새로고침하지 않고 방이 그대로다', async ({ page, mock }) => {
    const part = PARTS[1]
    await blockable(page, JS(part.chunk))
    await part.open(page, mock)
    await part.button(page).click()
    const alert = page.getByRole('alert').filter({ hasText: part.message })
    await alert.getByRole('button', { name: '다시 시도' }).click()
    const joins = mock.signaling.messages('join').length
    let asked = ''
    page.once('dialog', (d) => {
      asked = d.message()
      void d.dismiss()
    })
    await alert.getByRole('button', { name: '새로고침' }).click()
    expect(asked).toContain('합주실')
    await page.waitForTimeout(500)
    expect(mock.signaling.messages('join').length).toBe(joins)
    await expect(alert).toBeVisible()
  })
})

test.describe('받는 동안의 안내', () => {
  /** 안내가 문서에 생긴 때부터 처음 보일 때까지(ms). 프레임마다 본다 — 한 프레임도 먼저 보이지 않아야 한다 */
  async function watchDelay(page: Page) {
    await page.evaluate(() => {
      const w = window as unknown as { seen: { at: number; visible: boolean }[] }
      w.seen = []
      const tick = () => {
        const el = Array.from(document.querySelectorAll('[role="status"]')).find((e) => e.textContent?.includes('내 합주실을 불러오는 중'))
        if (el) w.seen.push({ at: performance.now(), visible: getComputedStyle(el).visibility === 'visible' })
        requestAnimationFrame(tick)
      }
      tick()
    })
  }

  for (const [held, shown] of [[1500, true], [120, false]] as const) {
    test(`${held}ms 걸리면 ${shown ? '0.3초 뒤부터 보인다' : '한 번도 보이지 않는다'}`, async ({ page, mock }) => {
      await page.route(JS('MyRooms'), async (route) => {
        await new Promise((r) => setTimeout(r, held))
        await route.continue()
      })
      await PARTS[0].open(page, mock)
      await watchDelay(page)
      await PARTS[0].button(page).click()
      await expect(PARTS[0].dialog(page)).toBeVisible()
      const seen = await page.evaluate(() => (window as unknown as { seen: { at: number; visible: boolean }[] }).seen)
      const first = seen.find((s) => s.visible)
      if (!shown) {
        expect(first).toBeUndefined()
        return
      }
      expect(seen.length, '안내가 문서에 있었다').toBeGreaterThan(0)
      expect(first, '안내가 보였다').toBeDefined()
      expect(first!.at - seen[0].at).toBeGreaterThanOrEqual(250)
      expect(first!.at - seen[0].at).toBeLessThan(1000)
    })
  }
})
