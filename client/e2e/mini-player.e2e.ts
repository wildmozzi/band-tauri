/**
 * 미니 플레이어: 합주실 밖 화면으로 나가도 세션(관람·연주)이 이어지고, 어디서든 돌아오거나 나갈 수 있다.
 * 모양이 곧 바뀌므로 요소는 역할·이름으로만 찾는다(클래스 이름 금지). 실제 소리·실제 엔진은 여기서 보지 못한다
 * — 관람 수신은 페이지 안 WebRTC, 연주는 가짜 Tauri 커맨드로 본다.
 */
import type { Page } from '@playwright/test'
import type { EngineStats } from '../src/native/engineApi'
import { ALICE, BOB, JAZZ_ROOM, POP_ROOM, PRIVATE_ROOM, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import type { MockBackend } from './mocks'
import { installFakeTauri, tauriCallArgs, tauriCalls } from './mocks/tauri'
import { negotiate, trackViewerCloses, viewerCloses } from './mocks/viewerRtc'
import { openSiteMenu } from './screens'
import { expect, test } from './test'
import { engineStatsFixture } from '../src/native/testing/engineStats'

const mini = (page: Page) => page.getByRole('region', { name: '미니 플레이어' })
const miniButton = (page: Page, name: string) => mini(page).getByRole('button', { name, exact: true })
const roomTitle = (page: Page, title: string = ROCK_ROOM.title) => page.getByRole('heading', { level: 1, name: title })
const roomCard = (page: Page, title: string) => page.getByRole('heading', { level: 3, name: title })
const navLink = (page: Page, name: string) => page.getByRole('navigation').getByRole('link', { name, exact: true })
const HOME = /^https?:\/\/[^/]+\/$/

const joins = (mock: MockBackend) => mock.signaling.messages('join')
const leaves = (mock: MockBackend) => mock.signaling.messages('leave')

/** 방에 들어가 입장 완료(서버가 방에 넣음 + 연주자 목록 표시)까지 기다린다 */
async function enterRoom(page: Page, mock: MockBackend) {
  mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
  await page.goto(`/rooms/${ROCK_ROOM.id}`)
  await expect(roomTitle(page)).toBeVisible()
  await expect(page.getByText(REMOTE_PERFORMER.nickname).first()).toBeVisible()
  expect(joins(mock)).toHaveLength(1)
}

/** 홈으로 나간다(세션 유지) */
async function goHome(page: Page) {
  await navLink(page, '홈').click()
  await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
}

/** 본체(빈 곳)를 눌러 돌아간다 */
async function returnByClick(page: Page) {
  await mini(page).click({ position: { x: 6, y: 6 } })
}

const stats: EngineStats = engineStatsFixture({
  running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0, outputLevel: 0, xruns: 0, estLatencyMs: 8, devicePeriodMs: 2.7, peers: [],
})

/**
 * 데스크톱 앱 합주실에서 홈으로 나간다(세션 유지). 창 전체를 쓰는 화면이라 내비게이션이 없다 —
 * 머리글의 '합주실 목록으로'로 목록에 나온 뒤(여기서 미니 플레이어가 된다) 홈으로 간다
 */
async function goHomeFromDesktopRoom(page: Page) {
  await page.getByRole('button', { name: '합주실 목록으로' }).click()
  await expect(page).toHaveURL(/\/rooms$/)
  await goHome(page)
}

/** 데스크톱 앱 흉내로 들어가 연주를 시작한다 */
async function enterAndPerform(page: Page, mock: MockBackend) {
  await installFakeTauri(page, {
    engine_start: { ssrc: 1234, key: 'e2e-key', candidates: [{ kind: 'lan', addr: '192.168.0.10:50000' }] },
    engine_stats: stats,
  })
  await mock.loginAs(BOB)
  await enterRoom(page, mock)
  await page.getByRole('button', { name: /연주 참여하기/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: /기타/ }).first().click()
  await expect.poll(() => mock.signaling.messages('start-performing').length).toBe(1)
}

/**
 * 합주실 화면과 미니 플레이어가 함께 있던 순간을 센다: DOM이 바뀔 때마다, 그리고 그릴 때마다(requestAnimationFrame).
 * 합주실 화면은 나가기 버튼으로 안다. 마지막 상태만 보면 한 프레임 겹침을 놓친다 (사용자 신고: "합주실을 보는데 미니 플레이어가 보일 때가 있다")
 */
async function watchOverlap(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __e2eOverlap: string[] }
    w.__e2eOverlap = []
    const check = (when: string) => {
      const miniShown = document.querySelector('[aria-label="미니 플레이어"]') !== null
      const roomShown = Array.from(document.querySelectorAll('main header button')).some(b => b.textContent?.trim() === '나가기')
      if (miniShown && roomShown) w.__e2eOverlap.push(`${when} ${location.pathname}`)
    }
    new MutationObserver(() => check('mutation')).observe(document, { childList: true, subtree: true })
    const frame = () => {
      check('frame')
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
}
const overlaps = (page: Page) => page.evaluate(() => (window as unknown as { __e2eOverlap: string[] }).__e2eOverlap)

test.describe('미니 플레이어: 합주실 화면과 겹치지 않는다', () => {
  test('본체 클릭·목록 카드·뒤로 가기·다른 방·재연결 중 복귀 어디서도 한 순간도 겹치지 않는다', async ({ page, mock }) => {
    await watchOverlap(page)
    mock.signaling.setRoom(POP_ROOM.id, { participants: [] })
    await enterRoom(page, mock)
    await goHome(page)
    await returnByClick(page)
    await expect(roomTitle(page)).toBeVisible()
    expect(await overlaps(page), '본체 클릭').toEqual([])

    await navLink(page, '합주실').click()
    await expect(mini(page)).toBeVisible()
    await roomCard(page, ROCK_ROOM.title).click()
    await expect(roomTitle(page)).toBeVisible()
    expect(await overlaps(page), '목록 카드').toEqual([])

    await page.goBack()
    await expect(mini(page)).toBeVisible()
    await page.goForward()
    await expect(roomTitle(page)).toBeVisible()
    expect(await overlaps(page), '앞으로 가기').toEqual([])

    await goHome(page)
    mock.signaling.setDown(true)
    await expect(mini(page).getByRole('status')).toBeVisible()
    await returnByClick(page)
    await expect(roomTitle(page)).toBeVisible()
    mock.signaling.setDown(false)
    await expect(page.getByText(/다시 연결하는 중/)).toHaveCount(0, { timeout: 10_000 })
    expect(await overlaps(page), '재연결 중 복귀').toEqual([])

    await navLink(page, '합주실').click()
    await roomCard(page, POP_ROOM.title).click()
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible()
    await expect.poll(() => mock.signaling.clientIdsIn(POP_ROOM.id).length).toBe(1)
    // 캐시된 방으로 바로 되돌아가기 (같은 합주실 화면에서 방만 바뀜)
    await navLink(page, '합주실').click()
    await roomCard(page, ROCK_ROOM.title).click()
    await expect(roomTitle(page)).toBeVisible()
    await page.evaluate(() => { history.go(-2) })
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    expect(await overlaps(page), '방 A→B→A').toEqual([])
  })

  test('앱에서 관람하다 로그인하고 돌아와도 겹치지 않는다 (인증 처리 중 복귀)', async ({ page, mock }) => {
    await installFakeTauri(page, {})
    await watchOverlap(page)
    await enterRoom(page, mock)
    await page.getByRole('button', { name: /연주 참여하기/ }).click() // 비로그인이면 로그인 화면으로 (돌아올 방 기억)
    await expect(mini(page)).toBeVisible()
    await page.locator('input[type="email"]').fill(BOB.email)
    await page.locator('input[type="password"]').first().fill(BOB.password)
    await page.keyboard.press('Enter')
    await expect(roomTitle(page)).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    expect(await overlaps(page)).toEqual([])
    expect(leaves(mock)).toHaveLength(0)
  })
})

test.describe('미니 플레이어: 왕복', () => {
  test('합주실 안에서는 없고, 다른 화면으로 나가면 보인다 — 방을 떠나지 않고, 누르면 다시 입장하지 않고 돌아온다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await expect(mini(page)).toHaveCount(0)

    await goHome(page)
    await expect(mini(page)).toBeVisible()
    await expect(mini(page)).toContainText('2') // 나 + 원격
    // 지연 로딩 화면으로 옮겨 다녀도 그대로
    await navLink(page, '커뮤니티').click()
    await expect(page).toHaveURL(/\/community$/)
    await expect(mini(page)).toBeVisible()

    await returnByClick(page)
    await expect(page).toHaveURL(new RegExp(`/rooms/${ROCK_ROOM.id}$`))
    await expect(roomTitle(page)).toBeVisible()
    await expect(page.getByText(REMOTE_PERFORMER.nickname).first()).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    expect(joins(mock)).toHaveLength(1)
    expect(leaves(mock)).toHaveLength(0)
  })

  test('미니 플레이어로 돌아왔다가 다시 나가도 매번 보인다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    for (let i = 1; i <= 3; i++) {
      await goHome(page)
      await expect(mini(page), `${i}번째 나감`).toBeVisible()
      await returnByClick(page)
      await expect(roomTitle(page)).toBeVisible()
      await expect(mini(page)).toHaveCount(0)
    }
    expect(joins(mock)).toHaveLength(1)
    expect(leaves(mock)).toHaveLength(0)
  })

  test('목록 카드로 돌아와도 같은 세션이고, 다시 나가면 보인다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await navLink(page, '합주실').click()
    await expect(mini(page)).toBeVisible()
    await roomCard(page, ROCK_ROOM.title).click()
    await expect(roomTitle(page)).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    await goHome(page)
    await expect(mini(page)).toBeVisible()
    expect(joins(mock)).toHaveLength(1)
    expect(leaves(mock)).toHaveLength(0)
  })

  test('뒤로·앞으로 가기로 오가도 보이고 숨는 것이 화면과 맞는다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await navLink(page, '합주실').click()
    await expect(mini(page)).toBeVisible()
    for (let i = 0; i < 2; i++) {
      await page.goBack()
      await expect(roomTitle(page)).toBeVisible()
      await expect(mini(page)).toHaveCount(0)
      await page.goForward()
      await expect(mini(page)).toBeVisible()
    }
    expect(joins(mock)).toHaveLength(1)
    expect(leaves(mock)).toHaveLength(0)
  })

  test('빠르게 왔다 갔다 해도 끝난 화면과 일치한다 (합주실이면 없음, 밖이면 있음)', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    await expect(mini(page)).toBeVisible()
    // 합주실 ↔ 홈을 화면이 그려지기를 기다리지 않고 연속으로 오간다
    await page.evaluate(async () => {
      const tick = (ms: number) => new Promise(r => setTimeout(r, ms))
      for (const ms of [0, 5, 0, 30, 1, 0, 50, 3, 0]) {
        document.querySelector<HTMLElement>('[aria-label="미니 플레이어"]')?.click()
        await tick(ms)
        document.querySelector<HTMLElement>('nav a[href="/"]')!.click()
        await tick(ms)
      }
      await tick(200)
    })
    await expect(page).toHaveURL(HOME)
    await expect(mini(page)).toBeVisible()
    await returnByClick(page)
    await expect(roomTitle(page)).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    expect(joins(mock)).toHaveLength(1)
    expect(leaves(mock)).toHaveLength(0)
  })

  test('누르자마자 다른 화면으로 가도 미니 플레이어가 사라지지 않는다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    await expect(mini(page)).toBeVisible()
    // 합주실 화면이 그려지기를 기다리지 않고 바로 홈으로 되돌아간다
    await mini(page).evaluate((el: HTMLElement) => {
      el.click()
      history.back()
    })
    await expect(page).toHaveURL(HOME)
    await expect(mini(page)).toBeVisible()
    expect(leaves(mock)).toHaveLength(0)
  })

  test('돌아가기를 연타해도 방문 기록이 겹치지 않는다 (뒤로 한 번이면 나갔던 화면)', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    await mini(page).evaluate((el: HTMLElement) => { el.click(); el.click() })
    await expect(roomTitle(page)).toBeVisible()
    await page.goBack()
    await expect(page).toHaveURL(HOME)
    await expect(mini(page)).toBeVisible()
  })

  test('키보드만으로 돌아간다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    const back = miniButton(page, '합주실로 돌아가기')
    await miniButton(page, '합주실 나가기').focus()
    await page.keyboard.press('Tab')
    await expect(back).toBeFocused()
    await expect(back).toHaveCSS('opacity', '1') // 포커스가 있으면 보인다
    await page.keyboard.press('Enter')
    await expect(roomTitle(page)).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
  })
})

test.describe('미니 플레이어: 나가기', () => {
  test('나가기는 방을 한 번만 떠나고 지금 화면에 남으며, 다시 들어가면 새로 입장한다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    // 같은 틱 연타
    await miniButton(page, '합주실 나가기').evaluate((el: HTMLElement) => { el.click(); el.click() })
    await expect(mini(page)).toHaveCount(0)
    await expect(page).toHaveURL(HOME)
    await expect.poll(() => leaves(mock).length).toBe(1)
    expect(mock.signaling.clientIdsIn(ROCK_ROOM.id)).toHaveLength(0)

    await navLink(page, '합주실').click()
    await roomCard(page, ROCK_ROOM.title).click()
    await expect(roomTitle(page)).toBeVisible()
    await expect.poll(() => joins(mock).length).toBe(2)
    await goHome(page)
    await expect(mini(page)).toBeVisible()
    expect(leaves(mock)).toHaveLength(1)
  })

  test('합주실 화면의 나가기는 방을 한 번만 떠나고 미니 플레이어를 남기지 않는다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await page.getByRole('button', { name: '나가기', exact: true }).click()
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(roomCard(page, POP_ROOM.title)).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    await goHome(page)
    expect(leaves(mock)).toHaveLength(1)
    expect(joins(mock)).toHaveLength(1)
  })

  test('미니 플레이어로 돌아온 뒤 나가고 다른 방에 들어갔다 나오면 그 방의 미니 플레이어가 보인다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    await returnByClick(page)
    await page.getByRole('button', { name: '나가기', exact: true }).click()
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(mini(page)).toHaveCount(0)
    mock.signaling.setRoom(POP_ROOM.id, { participants: [] })
    await roomCard(page, POP_ROOM.title).click()
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible()
    await expect.poll(() => mock.signaling.clientIdsIn(POP_ROOM.id).length).toBe(1)
    await goHome(page)
    await expect(mini(page)).toBeVisible()
    await returnByClick(page)
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible()
  })

  test('다른 방에 들어가면 앞 방을 떠나고, 나가면 새 방의 미니 플레이어가 보인다', async ({ page, mock }) => {
    mock.signaling.setRoom(POP_ROOM.id, { participants: [] })
    await enterRoom(page, mock)
    await navLink(page, '합주실').click()
    await expect(mini(page)).toBeVisible()
    await roomCard(page, POP_ROOM.title).click()
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    await expect.poll(() => mock.signaling.clientIdsIn(POP_ROOM.id).length).toBe(1)
    expect(mock.signaling.clientIdsIn(ROCK_ROOM.id)).toHaveLength(0)
    expect(leaves(mock)).toHaveLength(1)
    expect(joins(mock).map(j => j.roomId)).toEqual([ROCK_ROOM.id, POP_ROOM.id])

    await goHome(page)
    await returnByClick(page)
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible()
    expect(joins(mock)).toHaveLength(2)
  })

  test('비밀번호를 통과하지 못하고 나가면 미니 플레이어가 없다', async ({ page, mock }) => {
    mock.signaling.setRoom(JAZZ_ROOM.id, { password: 'x' })
    await page.goto(`/rooms/${JAZZ_ROOM.id}`)
    await expect(page.getByPlaceholder('합주실 비밀번호')).toBeVisible()
    await goHome(page)
    await expect(mini(page)).toHaveCount(0)
    await navLink(page, '합주실').click()
    await expect(mini(page)).toHaveCount(0)
  })
})

test.describe('미니 플레이어: 소리 상태', () => {
  test('관람 수신은 왕복 동안 끊기지 않고(재협상 없음), 나가면 닫힌다', async ({ page, mock }) => {
    await trackViewerCloses(page)
    await enterRoom(page, mock)
    await negotiate(page, mock)
    await expect(page.getByTestId('broadcast-status')).toHaveAttribute('data-status', 'live')

    await goHome(page)
    await expect(mini(page)).toContainText('LIVE')
    await returnByClick(page)
    await expect(roomTitle(page)).toBeVisible()
    await goHome(page)
    await expect(mini(page)).toContainText('LIVE')
    expect(await viewerCloses(page)).toBe(0)
    expect(mock.signaling.messages('answer')).toHaveLength(1)

    await miniButton(page, '합주실 나가기').click()
    await expect.poll(() => viewerCloses(page)).toBe(1)
  })

  test('음소거는 합주실 마스터와 같은 상태다 (양방향), 볼륨 값은 그대로', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await page.getByRole('slider', { name: '음량' }).fill('0.4')
    await goHome(page)
    await miniButton(page, '음소거').click()
    await expect(miniButton(page, '음소거 해제')).toBeVisible()
    await expect(page).toHaveURL(HOME) // 버튼은 돌아가기를 일으키지 않는다

    await returnByClick(page)
    const masterUnmute = page.getByRole('region', { name: '합주 방송' }).getByRole('button', { name: '음소거', pressed: true })
    await expect(masterUnmute).toBeVisible()
    await expect(page.getByRole('slider', { name: '음량' })).toHaveValue('0.4')
    await masterUnmute.click()
    await goHome(page)
    await expect(miniButton(page, '음소거')).toBeVisible()
  })

  test('연주 중: 왕복해도 엔진을 멈추거나 다시 시작하지 않고, 음소거·모니터가 엔진과 합주실 화면에 그대로 간다', async ({ page, mock }) => {
    await enterAndPerform(page, mock)
    await goHomeFromDesktopRoom(page)
    await expect(mini(page)).toContainText('LIVE')

    await miniButton(page, '모니터링 켜기').click()
    await expect(miniButton(page, '모니터링 끄기')).toBeVisible()
    await expect.poll(async () => JSON.stringify((await tauriCallArgs(page, 'engine_set_monitor')).at(-1))).toContain('true')
    await miniButton(page, '음소거').click()
    await expect.poll(async () => JSON.stringify((await tauriCallArgs(page, 'engine_set_master_gain')).at(-1))).toContain(':0}')

    await returnByClick(page)
    await expect(page.getByRole('group', { name: '내 채널' }).getByRole('button', { name: '모니터링', pressed: true })).toBeVisible()
    await expect(page.getByRole('group', { name: '전체 채널' }).getByRole('button', { name: '음소거', pressed: true })).toBeVisible()
    await goHomeFromDesktopRoom(page)
    await expect(miniButton(page, '모니터링 끄기')).toBeVisible()

    const calls = await tauriCalls(page)
    expect(calls.filter(c => c === 'engine_start')).toHaveLength(1)
    expect(calls).not.toContain('engine_stop')
    expect(mock.signaling.messages('start-performing')).toHaveLength(1)
    expect(mock.signaling.messages('stop-performing')).toHaveLength(0)

    // 나가기: leave 한 번 + 엔진 정지 (leave가 전파되므로 stop-performing은 따로 보내지 않는다)
    await miniButton(page, '합주실 나가기').click()
    await expect(mini(page)).toHaveCount(0)
    await expect.poll(() => leaves(mock).length).toBe(1)
    await expect.poll(async () => (await tauriCalls(page)).filter(c => c === 'engine_stop').length).toBe(1)
    expect(mock.signaling.messages('stop-performing')).toHaveLength(0)
  })

  test('연주자가 아니면 모니터 버튼이 없다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    await expect(miniButton(page, '음소거')).toBeVisible()
    await expect(miniButton(page, '모니터링 켜기')).toHaveCount(0)
  })
})

test.describe('미니 플레이어: 세션이 흔들릴 때', () => {
  test('방장이 관람자로 내리면 연주 상태가 풀리고 이유를 알린다', async ({ page, mock }) => {
    await enterAndPerform(page, mock)
    await goHomeFromDesktopRoom(page)
    await expect(miniButton(page, '모니터링 켜기')).toBeVisible()
    mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'demoted-to-viewer' })
    await expect(miniButton(page, '모니터링 켜기')).toHaveCount(0)
    await expect.poll(() => tauriCalls(page)).toContain('engine_stop')
    await expect(mini(page)).toContainText('에러')
    await expect(mini(page).getByTitle(/방장이 나를 관람자로 전환했습니다/)).toBeVisible()

    await returnByClick(page)
    await expect(page.getByText(/방장이 나를 관람자로 전환했습니다/).first()).toBeVisible()
    expect(leaves(mock)).toHaveLength(0)
  })

  test('재연결 중을 알리고 조작할 수 있으며, 복구되면 표시가 사라지고 다시 입장은 한 번이다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    mock.signaling.setDown(true)
    await expect(mini(page).getByRole('status')).toHaveText('재연결 중')
    await miniButton(page, '음소거').click()
    await expect(miniButton(page, '음소거 해제')).toBeVisible()

    // 재연결 중에도 돌아가고 다시 나올 수 있다
    await returnByClick(page)
    await expect(roomTitle(page)).toBeVisible()
    await expect(page.getByText(/다시 연결하는 중/)).toBeVisible()
    await goHome(page)
    await expect(mini(page).getByRole('status')).toHaveText('재연결 중')

    mock.signaling.setDown(false)
    await expect(mini(page).getByRole('status')).toHaveCount(0, { timeout: 10_000 })
    await expect(mini(page)).toBeVisible()
    await expect.poll(() => joins(mock).length).toBe(2)
    expect(joins(mock)[1]).toMatchObject({ roomId: ROCK_ROOM.id, isRejoin: true })
  })

  test('재연결 중에 나가면 사라지고, 서버가 돌아와도 그 방에 다시 들어가지 않는다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    mock.signaling.setDown(true)
    await expect(mini(page).getByRole('status')).toBeVisible()
    await miniButton(page, '합주실 나가기').click()
    await expect(mini(page)).toHaveCount(0)
    mock.signaling.setDown(false)

    mock.signaling.setRoom(POP_ROOM.id, { participants: [] })
    await navLink(page, '합주실').click()
    await roomCard(page, POP_ROOM.title).click()
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible({ timeout: 10_000 })
    await expect.poll(() => joins(mock).length, { timeout: 10_000 }).toBe(2)
    expect(joins(mock)[1]).toMatchObject({ roomId: POP_ROOM.id })
    expect(joins(mock)[1].isRejoin).toBeUndefined()
  })

  test('끊긴 사이 방이 종료되면 그렇게 알리고, 나가기로 정리된다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    mock.signaling.setDown(true)
    await expect(mini(page).getByRole('status')).toBeVisible()
    mock.signaling.endRoom(ROCK_ROOM.id)
    mock.signaling.setDown(false)
    await expect(mini(page).getByRole('alert')).toHaveText('합주실 종료됨', { timeout: 10_000 })

    await miniButton(page, '합주실 나가기').click()
    await expect(mini(page)).toHaveCount(0)
  })

  test('끊긴 사이 방이 종료된 뒤 돌아가면 목록으로 가고 미니 플레이어가 남지 않는다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource/) // 없어진 방 조회(406)
    await enterRoom(page, mock)
    await goHome(page)
    mock.signaling.setDown(true)
    await expect(mini(page).getByRole('status')).toBeVisible()
    mock.signaling.endRoom(ROCK_ROOM.id)
    mock.signaling.setDown(false)
    await expect(mini(page).getByRole('alert')).toBeVisible({ timeout: 10_000 })
    await returnByClick(page)
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(mini(page)).toHaveCount(0)
  })

  test('연결은 살아 있는데 방이 삭제됐으면: 돌아갈 때 방을 떠나고 목록으로 간다 (유령 미니 플레이어 없음)', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource/) // 없어진 방 조회(406)
    await enterRoom(page, mock)
    await goHome(page)
    mock.signaling.endRoom(ROCK_ROOM.id)
    await returnByClick(page)
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(roomCard(page, POP_ROOM.title)).toBeVisible()
    await expect.poll(() => leaves(mock).length).toBe(1)
    await expect(mini(page)).toHaveCount(0)
    expect(mock.signaling.clientIdsIn(ROCK_ROOM.id)).toHaveLength(0)
  })

  test('방장이 방을 삭제하면 한 번만 떠나고 미니 플레이어가 없다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await enterRoom(page, mock)
    await page.getByRole('button', { name: /정보/ }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: /삭제/ }).click()
    await page.getByRole('dialog', { name: '이 합주실을 삭제할까요?' }).getByRole('button', { name: '삭제' }).click()
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(mini(page)).toHaveCount(0)
    await goHome(page)
    expect(leaves(mock)).toHaveLength(1)
  })
})

test.describe('미니 플레이어: 방 조회가 잠깐 실패할 때 (#268 H-1)', () => {
  test('비공개 방에서 돌아올 때 get_room이 503이어도 세션이 끊기지 않는다 (일반 조회는 RLS로 0행)', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource|Failed to fetch room/)
    await mock.loginAs(BOB) // 방장이 아님
    mock.signaling.setRoom(PRIVATE_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.goto(`/rooms/${PRIVATE_ROOM.id}`)
    await expect(page.getByText(REMOTE_PERFORMER.nickname).first()).toBeVisible()
    await goHome(page)

    let failed = 0
    await page.route(/\/rest\/v1\/rpc\/get_room/, route => {
      failed++
      return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '{"message":"unavailable"}' })
    })
    await page.route(/\/rest\/v1\/rooms\?.*id=eq\./, route =>
      route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: '[]' }))
    await returnByClick(page)
    await expect.poll(() => failed).toBeGreaterThan(0)
    await expect(roomTitle(page, PRIVATE_ROOM.title)).toBeVisible()
    await goHome(page)
    await expect(mini(page)).toBeVisible()
    expect(leaves(mock)).toHaveLength(0)
    expect(mock.signaling.clientIdsIn(PRIVATE_ROOM.id)).toHaveLength(1)
  })
})

test.describe('미니 플레이어: 로그아웃 (사용자 결정 2026-12-01)', () => {
  test('연주 중 로그아웃하면 방을 떠나고 엔진을 멈추고, 익명 새 연결로 바뀐다', async ({ page, mock }) => {
    await enterAndPerform(page, mock)
    await goHomeFromDesktopRoom(page)
    await expect(mini(page)).toContainText('LIVE')
    const authsBefore = mock.signaling.messages('auth').length
    await page.getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(page.getByRole('navigation').getByRole('link', { name: '로그인', exact: true })).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    await expect.poll(() => leaves(mock).length).toBe(1)
    await expect.poll(async () => (await tauriCalls(page)).filter(c => c === 'engine_stop').length).toBe(1)
    await expect.poll(() => mock.signaling.messages('auth').length).toBe(authsBefore + 1)
    const auth = mock.signaling.messages('auth').at(-1)!
    expect(auth.accessToken).toBeNull()
    expect(auth.resumeClientId).toBeUndefined()
    expect(mock.signaling.clientIdsIn(ROCK_ROOM.id)).toHaveLength(0)
  })

  test('합주실 화면에서 로그아웃하면 홈으로 나가고 방에 다시 들어가지 않는다', async ({ page, mock }) => {
    await mock.loginAs(BOB)
    await enterRoom(page, mock)
    await page.getByRole('button', { name: '로그아웃', exact: true }).click()
    await expect(page).toHaveURL(HOME)
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    await expect(mini(page)).toHaveCount(0)
    expect(leaves(mock)).toHaveLength(1)
    expect(joins(mock)).toHaveLength(1)
  })
})

test.describe('미니 플레이어: 음소거는 다음 방으로 이어지지 않는다 (사용자 결정 2026-12-01)', () => {
  test('마스터 음소거한 채 나가서 다른 방에 들어가면 풀려 있고 볼륨은 그대로', async ({ page, mock }) => {
    mock.signaling.setRoom(POP_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await enterRoom(page, mock)
    await page.getByRole('slider', { name: '음량' }).fill('0.4')
    await navLink(page, '합주실').click()
    await miniButton(page, '음소거').click()
    await miniButton(page, '합주실 나가기').click()
    await roomCard(page, POP_ROOM.title).click()
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible()
    await expect(page.getByRole('region', { name: '합주 방송' }).getByRole('button', { name: '음소거', pressed: false })).toBeVisible()
    await expect(page.getByRole('slider', { name: '음량' })).toHaveValue('0.4')
  })
})

test.describe('미니 플레이어: 방 이름', () => {
  const LONG = '아주 길어서 한 줄에 다 들어가지 않는 합주실 이름 — 매주 금요일 밤 열 시 하드록 커버와 즉흥 연주를 함께하는 방'
  const rename = (mock: MockBackend, title: string) => {
    const row = mock.supabase.db.table('rooms').find(r => r.id === ROCK_ROOM.id)!
    row.title = title
    return row
  }

  test('나가 있는 동안 어느 방인지 보이고, 다른 방으로 옮기면 그 방 이름이다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    await expect(mini(page).getByText(ROCK_ROOM.title, { exact: true })).toBeVisible()
    await expect(miniButton(page, '합주실로 돌아가기')).toHaveAccessibleDescription(ROCK_ROOM.title)
    await navLink(page, '합주실').click()
    await roomCard(page, POP_ROOM.title).click()
    await expect(roomTitle(page, POP_ROOM.title)).toBeVisible()
    await goHome(page)
    await expect(mini(page).getByText(POP_ROOM.title, { exact: true })).toBeVisible()
    await expect(mini(page).getByText(ROCK_ROOM.title, { exact: true })).toHaveCount(0)
  })

  test('방장이 방 안에서 이름을 바꾸고 나가면 새 이름이다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await enterRoom(page, mock)
    await page.getByRole('button', { name: '방 설정', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '합주실 설정' })
    await dialog.getByRole('textbox', { name: /제목/ }).fill('토요일 낮 록 잼')
    await dialog.getByRole('button', { name: '저장', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await goHome(page)
    await expect(mini(page).getByText('토요일 낮 록 잼', { exact: true })).toBeVisible()
  })

  test('방장이 나가 있는 채 내 합주실 설정에서 이름을 바꾸면 바로 바뀐다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await enterRoom(page, mock)
    await navLink(page, '합주실').click()
    await expect(mini(page).getByText(ROCK_ROOM.title, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /내 합주실/ }).click()
    const mine = page.getByRole('dialog', { name: '내가 만든 합주실' })
    await mine.getByRole('button', { name: '설정', exact: true }).first().click()
    const editor = page.getByRole('dialog', { name: '합주실 설정' })
    await editor.getByRole('textbox', { name: /방 제목/ }).fill('일요일 록 잼')
    await editor.getByRole('button', { name: '저장', exact: true }).click()
    await expect(editor).toHaveCount(0)
    await expect(mini(page).getByText('일요일 록 잼', { exact: true })).toBeVisible()
  })

  test('다른 기기의 방장이 이름을 바꾸면 합주실 목록에서 실시간으로 따라간다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await navLink(page, '합주실').click()
    await expect(mini(page).getByText(ROCK_ROOM.title, { exact: true })).toBeVisible()
    await expect.poll(() => mock.supabase.realtimeSubscriptions('rooms')).toBeGreaterThan(0)
    // 목록의 첫 조회가 끝난 뒤에 바꾼다 — 첫 조회 중에 온 변경은 그 조회에 묻혀 다시 읽지 않는다(react-query는 진행 중인 첫 조회를
    // 다시 시작하지 않는다). 그러면 아래 양성 대조가 시점에 따라 실패한다(#353 재리뷰 N-3, webkit)
    await expect(roomCard(page, POP_ROOM.title)).toBeVisible()
    // 어느 방이 바뀌든(서버가 입·퇴장마다 고친다) 방 상세를 다시 읽지 않는다
    const reads: string[] = []
    page.on('request', r => { if (r.url().includes('/rpc/get_room')) reads.push(r.url()) })
    const lists = mock.supabase.db.count('GET', 'rooms')
    for (let i = 0; i < 5; i++) mock.supabase.pushTableChange('rooms', 'UPDATE', { ...POP_ROOM, current_participants: i })
    await expect.poll(() => mock.supabase.db.count('GET', 'rooms'), '양성 대조: 목록은 다시 읽는다').toBeGreaterThan(lists)
    mock.supabase.pushTableChange('rooms', 'UPDATE', rename(mock, '이름이 바뀐 방'))
    await expect(mini(page).getByText('이름이 바뀐 방', { exact: true })).toBeVisible()
    expect(reads).toEqual([])
    expect(leaves(mock)).toHaveLength(0)
  })

  test('긴 이름은 잘려 보이고 전체 이름은 남는다 — 앱에서 연주 중·재연결 중에도 좁은 화면을 넘치지 않는다', async ({ page, mock }) => {
    rename(mock, LONG)
    await installFakeTauri(page, {
      engine_start: { ssrc: 1234, key: 'e2e-key', candidates: [{ kind: 'lan', addr: '192.168.0.10:50000' }] },
      engine_stats: stats,
    })
    await mock.loginAs(BOB)
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await page.getByRole('button', { name: /연주 참여하기/ }).click()
    await page.getByRole('dialog').getByRole('button', { name: /기타/ }).first().click()
    await expect.poll(() => mock.signaling.messages('start-performing').length).toBe(1)
    await goHomeFromDesktopRoom(page)

    const title = mini(page).getByTitle(LONG)
    await expect(title).toHaveText(LONG)
    const check = async (widths: number[]) => {
      for (const width of widths) {
        await page.setViewportSize({ width, height: 700 })
        const box = (await title.boundingBox())!
        expect(await title.evaluate(el => el.scrollWidth > el.clientWidth), `${width}px 말줄임`).toBe(true)
        expect(box.height, `${width}px 한 줄`).toBeLessThan(30)
        expect(box.width, `${width}px 이름 자리`).toBeGreaterThan(80)
        for (const name of ['모니터링 켜기', '음소거', '합주실 나가기']) {
          await expect(miniButton(page, name), `${width}px ${name}`).toBeInViewport({ ratio: 1 })
          const b = (await miniButton(page, name).boundingBox())!
          expect(b.x, `${width}px ${name}이 이름과 겹치지 않는다`).toBeGreaterThanOrEqual(box.x + box.width)
        }
        const over = await mini(page).evaluate(el => el.scrollWidth - el.clientWidth)
        expect(over, `${width}px 넘침`).toBeLessThanOrEqual(0)
      }
    }
    await check([1200, 390, 360, 320])
    mock.signaling.setDown(true)
    await expect(mini(page).getByRole('status')).toBeVisible()
    await check([1200, 390, 360, 320])
  })
})

test.describe('미니 플레이어: 다른 UI와 겹침', () => {
  test('모달이 열리면 모달 아래에 있다 (버튼이 모달 위로 올라오지 않는다)', async ({ page, mock }) => {
    await page.setViewportSize({ width: 390, height: 700 })
    await enterRoom(page, mock)
    await openSiteMenu(page) // 좁은 머리글: 메뉴 링크·오디오 설정은 메뉴 패널 안에 있다
    await goHome(page)
    const box = (await miniButton(page, '합주실 나가기').boundingBox())!
    await openSiteMenu(page)
    await page.getByRole('button', { name: '오디오 설정', exact: true }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    const topIsMini = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest('[aria-label="미니 플레이어"]') != null,
      [box.x + box.width / 2, box.y + box.height / 2],
    )
    expect(topIsMini).toBe(false)
  })

  test('좁은 화면에서 가로로 넘치지 않고 버튼이 모두 화면 안이다 (재연결 중 포함)', async ({ page, mock }) => {
    await enterAndPerform(page, mock)
    await goHomeFromDesktopRoom(page)
    const check = async () => {
      for (const width of [390, 360, 320]) {
        await page.setViewportSize({ width, height: 700 })
        for (const name of ['모니터링 켜기', '음소거', '합주실 나가기']) {
          await expect(miniButton(page, name), `${width}px ${name}`).toBeInViewport({ ratio: 1 })
        }
        const over = await mini(page).evaluate(el => el.scrollWidth - el.clientWidth)
        expect(over, `${width}px 넘침`).toBeLessThanOrEqual(0)
      }
    }
    await check()
    mock.signaling.setDown(true)
    await expect(mini(page).getByRole('status')).toBeVisible()
    await check()
  })

  test('보이지 않는 돌아가기 힌트가 아래 화면의 클릭을 가로채지 않는다', async ({ page, mock }) => {
    await enterRoom(page, mock)
    await goHome(page)
    const hint = (await miniButton(page, '합주실로 돌아가기').boundingBox())!
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest('[aria-label="미니 플레이어"]') != null,
      [hint.x + hint.width / 2, hint.y + hint.height - 2],
    )
    expect(hit).toBe(false)
  })
})
