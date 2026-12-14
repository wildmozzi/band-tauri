/**
 * 합주실 세션·로그아웃 뒷정리 (P2-34).
 * ⑤ 이 탭에서 고르지 않은 로그아웃(다른 탭의 로그아웃 — 만료와 같은 경로: 이 탭의 signOut 밖에서 온 SIGNED_OUT)으로 방에서 나오면 이유를 알린다.
 *    이 탭에서 고른 로그아웃은 알리지 않는다.
 * ④ 보통 로그아웃은 이 기기만(scope=local). 프로필의 '다른 기기에서 모두 로그아웃'은 scope=others이고 이 기기는 로그인을 유지한다.
 * ③ 로그아웃은 기억한 방 비밀번호를 지우고, 내려받지 않은 방송 녹음이 있으면 먼저 묻는다(녹음 목록에서 내려받고 돌아올 수 있다).
 * 요소는 역할·이름으로만 찾는다.
 */
import type { Page, Request } from '@playwright/test'
import { ALICE, BOB, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import type { MockBackend } from './mocks'
import { negotiate } from './mocks/viewerRtc'
import { expect, test } from './test'

const roomTitle = (page: Page) => page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })
const notice = (page: Page) => page.getByRole('alert').filter({ hasText: '합주실에서 나왔습니다' })
const logoutRequests = (requests: Request[]) => requests.filter(r => new URL(r.url()).pathname.endsWith('/auth/v1/logout'))
const scopeOf = (r: Request) => new URL(r.url()).searchParams.get('scope')

async function enterRoom(page: Page, mock: MockBackend) {
  mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
  await page.goto(`/rooms/${ROCK_ROOM.id}`)
  await expect(roomTitle(page)).toBeVisible()
  await expect(page.getByText(REMOTE_PERFORMER.nickname).first()).toBeVisible()
}

function recordRequests(page: Page): Request[] {
  const seen: Request[] = []
  page.on('request', r => seen.push(r))
  return seen
}

test.describe('로그인이 끝나 합주실에서 나옴 (P2-34 ⑤)', () => {
  test('다른 탭에서 로그아웃되면 이 탭은 방을 떠나고 이유를 알린다 — 로그인 버튼, 닫기', async ({ page, mock, context }) => {
    await mock.loginAs(BOB)
    await enterRoom(page, mock)

    const other = await context.newPage()
    const requests = recordRequests(other)
    await other.goto('/')
    await other.getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(other.getByRole('navigation').getByRole('link', { name: '로그인', exact: true })).toBeVisible()
    expect(logoutRequests(requests).map(scopeOf)).toEqual(['local'])
    // 로그아웃한 탭에는 안내가 없다(사용자가 고른 로그아웃)
    await expect(notice(other)).toHaveCount(0)

    await expect(notice(page)).toBeVisible()
    await expect(notice(page)).toContainText('로그인이 만료되었거나 다른 창에서 로그아웃되어')
    await expect.poll(() => mock.signaling.messages('leave').length).toBe(1)
    await expect(roomTitle(page)).toHaveCount(0)

    await notice(page).getByRole('button', { name: '안내 닫기' }).click()
    await expect(notice(page)).toHaveCount(0)
    await other.close()
  })

  test('안내의 로그인을 누르면 로그인 화면으로 간다', async ({ page, mock, context }) => {
    await mock.loginAs(BOB)
    await enterRoom(page, mock)
    const other = await context.newPage()
    await other.goto('/')
    await other.getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(notice(page)).toBeVisible()
    await notice(page).getByRole('button', { name: '로그인', exact: true }).click()
    await expect(page).toHaveURL(/\/auth$/)
    await expect(notice(page)).toHaveCount(0)
    await other.close()
  })

  test('이 탭에서 로그아웃하면 안내하지 않는다', async ({ page, mock }) => {
    await mock.loginAs(BOB)
    await enterRoom(page, mock)
    const requests = recordRequests(page)
    await page.getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    await expect.poll(() => mock.signaling.messages('leave').length).toBe(1)
    expect(logoutRequests(requests).map(scopeOf)).toEqual(['local'])
    await expect(notice(page)).toHaveCount(0)
  })
})

test.describe('다른 기기에서 모두 로그아웃 (P2-34 ④)', () => {
  const section = (page: Page) => page.getByRole('region', { name: '보안' })
  const openButton = (page: Page) => section(page).getByRole('button', { name: '다른 기기에서 로그아웃' })
  const dialog = (page: Page) => page.getByRole('dialog', { name: '다른 기기에서 모두 로그아웃할까요?' })

  test.beforeEach(async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.goto('/profile')
    await expect(page.getByRole('heading', { level: 2, name: ALICE.nickname })).toBeVisible()
  })

  test('확인 창에서 취소하면 아무것도 보내지 않는다', async ({ page }) => {
    const requests = recordRequests(page)
    await expect(section(page)).toContainText('최대 1시간')
    await openButton(page).click()
    await expect(dialog(page)).toContainText('최대 1시간쯤 로그인된 채로')
    await dialog(page).getByRole('button', { name: '취소' }).click()
    await expect(dialog(page)).toHaveCount(0)
    expect(logoutRequests(requests)).toHaveLength(0)
  })

  test('확인하면 scope=others로 보내고 성공을 알린다 — 이 기기는 로그인된 채다', async ({ page }) => {
    const requests = recordRequests(page)
    await openButton(page).click()
    await dialog(page).getByRole('button', { name: '모두 로그아웃' }).click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(section(page).getByRole('status')).toContainText('다른 기기에서 모두 로그아웃했습니다')
    expect(logoutRequests(requests).map(scopeOf)).toEqual(['others'])
    await page.reload()
    await expect(page.getByRole('heading', { level: 2, name: ALICE.nickname })).toBeVisible()
    await expect(page.getByRole('button', { name: '로그아웃', exact: true })).toBeVisible()
  })

  test('실패하면 알리고 다시 시도할 수 있다', async ({ page, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource|다른 기기 로그아웃 실패/)
    let calls = 0
    await page.route(/\/auth\/v1\/logout/, route => {
      calls++
      return route.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '{"msg":"boom"}' })
    })
    await openButton(page).click()
    await dialog(page).getByRole('button', { name: '모두 로그아웃' }).click()
    await expect(section(page).getByRole('alert')).toContainText('다른 기기에서 로그아웃하지 못했습니다')
    expect(calls).toBe(1)
    await page.unroute(/\/auth\/v1\/logout/)
    await openButton(page).click()
    await expect(section(page).getByRole('alert')).toHaveCount(0)
    await dialog(page).getByRole('button', { name: '모두 로그아웃' }).click()
    await expect(section(page).getByRole('status')).toContainText('다른 기기에서 모두 로그아웃했습니다')
  })
})

test.describe('로그아웃 전 확인: 내려받지 않은 방송 녹음 (P2-34 ③)', () => {
  const header = (page: Page) => page.getByRole('banner')
  const confirm = (page: Page) => page.getByRole('dialog', { name: '로그아웃할까요?' })
  const recordingsDialog = (page: Page) => page.getByRole('dialog', { name: '녹음 목록' })

  /** MediaRecorder 흉내: 멈추면 1바이트 덩어리 하나(소리는 없다 — 녹음 목록에 하나 생기는지만 본다) */
  async function fakeRecorder(page: Page) {
    await page.addInitScript(() => {
      class FakeRecorder {
        static isTypeSupported = () => true
        mimeType = 'audio/webm'
        state: 'inactive' | 'recording' = 'inactive'
        ondataavailable: ((e: { data: Blob }) => void) | null = null
        onstop: (() => void) | null = null
        start() { this.state = 'recording' }
        stop() {
          if (this.state !== 'recording') return
          this.state = 'inactive'
          this.ondataavailable?.({ data: new Blob(['x'], { type: 'audio/webm' }) })
          this.onstop?.()
        }
      }
      Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: FakeRecorder })
    })
  }

  /** 방송을 듣다가 녹음 하나를 남긴다 */
  async function recordOnce(page: Page, mock: MockBackend) {
    await fakeRecorder(page)
    await mock.loginAs(BOB)
    await enterRoom(page, mock)
    await negotiate(page, mock)
    await expect(page.getByTestId('broadcast-status')).toHaveAttribute('data-status', 'live')
    await page.getByRole('button', { name: '녹음', exact: true }).click()
    await page.getByRole('button', { name: '녹음 중지' }).click()
    await expect(page.getByRole('button', { name: '녹음 목록 (1)' })).toBeVisible()
  }

  test('묻고, 취소하면 방에 남는다 — 목록에서 내려받고 돌아오면 다시 세고, 로그아웃하면 비밀번호를 지운다', async ({ page, mock }) => {
    await recordOnce(page, mock)
    await page.evaluate(() => sessionStorage.setItem('band:room-pw:other-room', 'pw'))
    const requests = recordRequests(page)

    await header(page).getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(confirm(page)).toContainText('내려받지 않은 녹음 1개가 있습니다. 로그아웃하면 사라집니다.')
    await confirm(page).getByRole('button', { name: '취소' }).click()
    await expect(confirm(page)).toHaveCount(0)
    await expect(roomTitle(page)).toBeVisible()
    expect(logoutRequests(requests)).toHaveLength(0)

    await header(page).getByRole('button', { name: '로그아웃', exact: true }).click()
    await confirm(page).getByRole('button', { name: '녹음 목록 보기' }).click()
    const download = page.waitForEvent('download')
    await recordingsDialog(page).getByRole('button', { name: /녹음 내려받기$/ }).click()
    expect((await download).suggestedFilename()).toMatch(/^recording_\d{8}_\d{4}\.webm$/)
    await expect(recordingsDialog(page)).toContainText('내려받음')
    await recordingsDialog(page).getByRole('button', { name: '닫기' }).click()
    await expect(confirm(page)).toContainText('녹음을 모두 내려받았습니다')

    await confirm(page).getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    await expect.poll(() => mock.signaling.messages('leave').length).toBe(1)
    expect(logoutRequests(requests).map(scopeOf)).toEqual(['local'])
    expect(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('band:room-pw:')))).toEqual([])
  })

  test('녹음을 모두 내려받았으면 묻지 않는다', async ({ page, mock }) => {
    await recordOnce(page, mock)
    await page.getByRole('button', { name: '녹음 목록 (1)' }).click()
    const download = page.waitForEvent('download')
    await recordingsDialog(page).getByRole('button', { name: /녹음 내려받기$/ }).click()
    await download
    await recordingsDialog(page).getByRole('button', { name: '닫기' }).click()

    await header(page).getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    await expect(confirm(page)).toHaveCount(0)
  })

  test('녹음 중이면 그것도 세어 묻고, 로그아웃하면 녹음을 멈추고 나간다 (#293 리뷰 L-1)', async ({ page, mock }) => {
    await fakeRecorder(page)
    await mock.loginAs(BOB)
    await enterRoom(page, mock)
    await negotiate(page, mock)
    await expect(page.getByTestId('broadcast-status')).toHaveAttribute('data-status', 'live')
    await page.getByRole('button', { name: '녹음', exact: true }).click()
    await expect(page.getByRole('button', { name: '녹음 중지' })).toBeVisible()

    await header(page).getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(confirm(page)).toContainText('내려받지 않은 녹음 1개(녹음 중인 것 포함)가 있습니다. 로그아웃하면 사라집니다.')
    await confirm(page).getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    await expect.poll(() => mock.signaling.messages('leave').length).toBe(1)
  })
})