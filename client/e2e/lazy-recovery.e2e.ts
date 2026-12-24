/**
 * 지연 조각 받기 실패와 회복 (#276 리뷰 M-1·M-2) — chromium·webkit.
 * 조각 자신의 JS, 그 조각이 import하는 안쪽 묶음, CSS가 잠깐(미리 받는 동안 또는 누를 때) 끊겨도 회복하는지 본다:
 * - 조용한 미리 받기가 실패해도 다음 누름에 열린다
 * - 누를 때 실패하면 안내가 뜨고, 다시 시도하면 열린다. 또 실패하면 새로고침을 준다
 * - CSS만 못 받아도 스타일 없는 화면을 그리지 않는다
 * - 여러 조각이 같이 쓰는 안쪽 묶음(kit·form)도 같다 — WebKit은 받지 못한 모듈을 기억하므로, 빌드(vite/lazyChunks)가 import() 전에
 *   fetch로 받아 보고 못 받으면 import()를 부르지 않는다(#278 리뷰 M-2). 두 엔진 모두 새로고침 없이 다시 시도로 열려야 한다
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
  // 막은 요청, 경계가 잡은 실패(preloadable), 도우미의 미리 받기 실패(WebKit은 fetch로 받아 보다 실패 — TypeError, 경계에 닿으면 ModuleLoadError로 감싸 기록)만.
  // "preload"가 든 다른 오류는 통과시키지 않는다(#278 리뷰 L-4)
  consoleErrors.allow(
    /Failed to load resource|Importing a module script failed|dynamically imported module|\[preloadable\] |The above error occurred|Unable to preload CSS for |Unable to preload https?:\/\/|^(TypeError|ModuleLoadError): (Load failed|Failed to fetch)( @ |$)/,
  )
})

for (const part of PARTS) {
  test.describe(part.name, () => {
    const alert = (page: Page) => page.getByRole('alert').filter({ hasText: part.message })

    for (const [what, url] of [['JS', JS(part.chunk)], ['CSS', LAZY_CSS], [`안쪽 묶음(${part.inner})`, JS(part.inner)]] as const) {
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

    test('키보드로 다시 시도해도 포커스가 body로 빠지지 않고, 열린 대화상자를 닫으면 연 버튼으로 돌아간다', async ({ page, mock }) => {
      const net = await blockable(page, JS(part.chunk))
      await part.open(page, mock)
      await part.button(page).focus()
      await page.keyboard.press('Enter')
      const retry = alert(page).getByRole('button', { name: '다시 시도' })
      await retry.focus()
      await page.keyboard.press('Enter')
      // 또 실패: 새 안내의 다시 시도 버튼에 있다
      await expect(alert(page).getByRole('button', { name: '새로고침' })).toBeVisible()
      await expect(retry).toBeFocused()
      net.on = false
      await page.keyboard.press('Enter')
      await expectStyled(part.dialog(page))
      await page.keyboard.press('Escape')
      await expect(part.dialog(page)).toHaveCount(0)
      await expect(part.button(page)).toBeFocused()
    })

    test('계속 못 받으면 새로고침을 주고, 새로고침하면 열린다', async ({ page, mock }) => {
      const net = await blockable(page, JS(part.chunk))
      await part.open(page, mock)
      await part.button(page).click()
      await expect(alert(page)).toBeVisible()
      await alert(page).getByRole('button', { name: '다시 시도' }).click()
      const reload = alert(page).getByRole('button', { name: '새로고침' })
      await expect(reload).toBeVisible()
      net.on = false
      // 합주실 안(방 정보)이면 앱 안 확인 창이 먼저 뜬다. 방 밖(내 합주실)이면 바로 새로고침
      const reloaded = page.waitForEvent('load')
      await reload.click()
      if (part.chunk === 'RoomInfoModal') await page.getByRole('dialog', { name: '새로고침할까요?' }).getByRole('button', { name: '새로고침' }).click()
      await reloaded
      await expect(part.alive(page)).toBeVisible()
      if (part.chunk === 'MyRooms') await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible()
      await part.button(page).click()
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
    await alert.getByRole('button', { name: '새로고침' }).click()
    const ask = page.getByRole('dialog', { name: '새로고침할까요?' })
    await expect(ask).toContainText('합주실')
    // 처음 포커스는 취소, Esc로 닫으면 새로고침하지 않는다
    await expect(ask.getByRole('button', { name: '취소' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(ask).toHaveCount(0)
    await page.waitForTimeout(500)
    expect(mock.signaling.messages('join').length).toBe(joins)
    await expect(alert).toBeVisible()
  })
  // #353 리뷰 H-1: 조각을 못 받는 상황(배포 뒤 옛 묶음, 연결 끊김)이면 확인 창 묶음도 못 받는다 — 그래도 물을 수 있어야 회복된다
  test('확인 창 묶음까지 계속 못 받아도 첫 화면 부품으로 묻고, 확인하면 새로고침한다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource|Importing a module script failed|dynamically imported module|Unable to preload|^(TypeError|ModuleLoadError): (Load failed|Failed to fetch)( @ |$)/)
    const part = PARTS[1]
    await blockable(page, JS(part.chunk))
    const dialogs = await blockable(page, JS('NoticeDialogs'))
    await part.open(page, mock)
    await part.button(page).click()
    const alert = page.getByRole('alert').filter({ hasText: part.message })
    await alert.getByRole('button', { name: '다시 시도' }).click()
    await alert.getByRole('button', { name: '새로고침' }).click()
    const ask = page.getByRole('alertdialog', { name: '새로고침할까요?' })
    await expect(ask).toBeVisible()
    expect(dialogs.blocked.length).toBeGreaterThan(0)
    await expect(ask).toContainText('합주실')
    await expect(ask.getByRole('button', { name: '취소' })).toBeFocused()
    // 받기 실패 안내(1200)·업데이트 알림보다 위에 그려진다 — 가운데 점이 이 창이다
    const box = (await ask.boundingBox())!
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[role="alertdialog"]') != null, [box.x + box.width / 2, box.y + box.height / 2])).toBe(true)
    // 취소하면 그대로, 다시 눌러 확인하면 새로고침
    await page.keyboard.press('Escape')
    await expect(ask).toHaveCount(0)
    await alert.getByRole('button', { name: '새로고침' }).click()
    const reloaded = page.waitForEvent('load')
    await ask.getByRole('button', { name: '새로고침' }).click()
    await reloaded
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

  test('1500ms 걸리면 0.3초 뒤부터 보인다', async ({ page, mock }) => {
    await page.route(JS('MyRooms'), async (route) => {
      await new Promise((r) => setTimeout(r, 1500))
      await route.continue()
    })
    await PARTS[0].open(page, mock)
    await watchDelay(page)
    await PARTS[0].button(page).click()
    await expect(PARTS[0].dialog(page)).toBeVisible()
    const seen = await page.evaluate(() => (window as unknown as { seen: { at: number; visible: boolean }[] }).seen)
    const first = seen.find((s) => s.visible)
    expect(seen.length, '안내가 문서에 있었다').toBeGreaterThan(0)
    expect(first, '안내가 보였다').toBeDefined()
    expect(first!.at - seen[0].at).toBeGreaterThanOrEqual(250)
    expect(first!.at - seen[0].at).toBeLessThan(1000)
  })

  // 금방 받는 경우를 벽시계로 재면 바쁜 기계에서 안쪽 묶음까지 0.3초를 넘겨 (정상으로) 보인다(#278 리뷰 M-3).
  // 받기를 붙잡아 둔 채 안내의 애니메이션 시계를 직접 옮겨 본다 — 0.3초 직전까지 숨고, 그 뒤에 보인다
  test('0.3초 전에는 보이지 않는다(애니메이션 시계로)', async ({ page, mock }) => {
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    await page.route(JS('MyRooms'), async (route) => {
      await held
      await route.continue()
    })
    await PARTS[0].open(page, mock)
    await PARTS[0].button(page).click()
    // 숨은 동안은 접근성 트리에 없어 getByRole로 찾지 않는다
    const status = page.locator('[role="status"]', { hasText: '내 합주실을 불러오는 중' })
    await expect(status).toBeAttached()
    const at = (ms: number) =>
      status.evaluate((el, t) => {
        const [animation, ...rest] = el.getAnimations()
        if (!animation || rest.length) throw new Error(`애니메이션이 하나여야 한다: ${el.getAnimations().length}`)
        animation.pause()
        animation.currentTime = t
        return getComputedStyle(el).visibility
      }, ms)
    for (const ms of [0, 100, 299]) expect(await at(ms), `${ms}ms`).toBe('hidden')
    for (const ms of [301, 1000]) expect(await at(ms), `${ms}ms`).toBe('visible')
    release()
    await expect(PARTS[0].dialog(page)).toBeVisible()
    await expect(status).toHaveCount(0)
  })

  // 웹 관람 화면의 대화상자는 입장 2초 뒤에 미리 받는다 — 그 전에(또는 느린 회선에서) 누르면 받는 동안 안내가 뜬다(P2-35 ⑤)
  test('방 정보: 미리 받기 전에 누르면 받는 동안 안내가 뜨고, 받으면 안내가 사라지며 대화상자가 열린다', async ({ page, mock }) => {
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    await page.route(JS('RoomInfoModal'), async (route) => {
      await held
      await route.continue()
    })
    await PARTS[1].open(page, mock)
    await PARTS[1].button(page).click()
    const status = page.getByRole('status').filter({ hasText: '방 정보를 불러오는 중...' })
    await expect(status).toBeVisible()
    await expect(PARTS[1].alive(page), '방 화면은 그대로').toBeVisible()
    release()
    await expectStyled(PARTS[1].dialog(page))
    await expect(status).toHaveCount(0)
  })
})

// 라우트에 들어갈 때 받는 화면(커뮤니티·프로필·결제·데모·오디오 설정 — app/routeScreen). 예전에는 React.lazy를 경계 없이 써서
// 못 받으면 앱 전체가 빈 화면이 되고 뒤로 가도 돌아오지 않았다
test.describe('라우트 화면(커뮤니티)', () => {
  test('못 받으면 앱 틀 안에 안내가 뜨고 합주실 세션과 미니 플레이어는 그대로이며, 다시 시도하면 열린다', async ({ page, mock }) => {
    const net = await blockable(page, JS('community'))
    await PARTS[1].open(page, mock)
    await expect(page.getByText(REMOTE_PERFORMER.nickname).first()).toBeVisible()
    const joins = mock.signaling.messages('join').length
    const mini = page.getByRole('region', { name: '미니 플레이어' })
    await page.getByRole('navigation').getByRole('link', { name: '커뮤니티', exact: true }).click()
    const alert = page.getByRole('alert').filter({ hasText: '이 화면을 불러오지 못했습니다.' })
    await expect(alert).toBeVisible()
    await expect(page).toHaveURL(/\/community$/)
    // 앱 틀(머리글)과 합주실 세션(미니 플레이어)이 그대로다
    await expect(page.getByRole('navigation').getByRole('link', { name: '커뮤니티', exact: true })).toBeVisible()
    await expect(mini).toBeVisible()
    expect(mock.signaling.messages('leave')).toHaveLength(0)
    net.on = false
    await alert.getByRole('button', { name: '다시 시도' }).click()
    await expect(page.getByRole('heading', { name: /커뮤니티/ }).first()).toBeVisible()
    await expect(alert).toHaveCount(0)
    await expect(mini).toBeVisible()
    expect(mock.signaling.messages('join')).toHaveLength(joins)
    expect(mock.signaling.messages('leave')).toHaveLength(0)
  })
  // #278 재리뷰 N-1: 예전에는 실패한 화면을 다시 찾아가면 요청도 없이 안내가 다시 떴다
  test('한 번 못 받은 화면도 나갔다 다시 들어오면 새로 받아 열린다', async ({ page }) => {
    const net = await blockable(page, JS('community'))
    await page.goto('/rooms')
    const nav = (name: string) => page.getByRole('navigation').getByRole('link', { name, exact: true })
    await nav('커뮤니티').click()
    const alert = page.getByRole('alert').filter({ hasText: '이 화면을 불러오지 못했습니다.' })
    await expect(alert).toBeVisible()
    net.on = false
    await nav('홈').click()
    await expect(alert).toHaveCount(0)
    await nav('커뮤니티').click()
    await expect(page.getByRole('heading', { name: /커뮤니티/ }).first()).toBeVisible()
    await expect(alert).toHaveCount(0)
  })
})

// #353 재리뷰 N-1: 미니 플레이어 본체(지연 묶음)를 못 받으면 그 자리에 안내가 뜬다 — 닫기는 합주실로 돌아가고, 풀린 뒤에는 미니 플레이어가 뜬다
test.describe('미니 플레이어 본체', () => {
  test('못 받으면 안내가 뜨고, 닫으면 방을 떠나지 않고 합주실로 돌아간다. 풀리면 다시 나갈 때 미니 플레이어가 뜬다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource|Importing a module script failed|dynamically imported module|Unable to preload|^(TypeError|ModuleLoadError): (Load failed|Failed to fetch)( @ |$)/)
    const net = await blockable(page, /\/assets\/FloatingMiniPlayer-[^/]+\.(js|css)$/)
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    const title = page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })
    await expect(title).toBeVisible()
    await expect(page.getByText(REMOTE_PERFORMER.nickname).first()).toBeVisible()
    // 방에 들어가면 미리 받는다(여기서는 막혀 실패)
    await expect.poll(() => net.blocked.length, { message: '미리 받기를 막았다' }).toBeGreaterThan(0)

    await page.getByRole('navigation').getByRole('link', { name: '홈', exact: true }).click()
    await expect(page).toHaveURL(/\/$/)
    const alert = page.getByRole('alert').filter({ hasText: '미니 플레이어를 불러오지 못했습니다' })
    await expect(alert).toBeVisible()
    // 미리 받기와 그리기가 둘 다 실패했다 — 다시 시도로 안 될 수 있으니 새로고침도 준다
    await expect(alert.getByRole('button', { name: '새로고침' })).toBeVisible()

    await alert.getByRole('button', { name: '닫기' }).click()
    await expect(page).toHaveURL(new RegExp(`/rooms/${ROCK_ROOM.id}$`))
    await expect(title).toBeVisible()
    await expect(alert).toHaveCount(0)
    expect(mock.signaling.messages('join')).toHaveLength(1)
    expect(mock.signaling.messages('leave')).toHaveLength(0)

    net.on = false
    await page.getByRole('navigation').getByRole('link', { name: '홈', exact: true }).click()
    await expect(page.getByRole('region', { name: '미니 플레이어' })).toBeVisible()
    await expect(alert).toHaveCount(0)
    expect(mock.signaling.messages('leave')).toHaveLength(0)
  })
})
