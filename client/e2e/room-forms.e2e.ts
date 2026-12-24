/**
 * 방 만들기 화면, 내 합주실 대화상자, 방 설정 대화상자 (UI 개편 3단계 b).
 * - 모양: 미리보기(/dev/shell?screen=create-room, &dialog=my-rooms|room-edit — 서버 없이)를 기준 이미지와 비교한다(다크·라이트 × PC·휴대폰)
 * - 배치: 휴대폰에서 화면 안에 들어오고 누르는 자리가 44px 이상, 고대비·움직임 줄이기
 * - 동작: 실제 화면에서 진짜 누르기·글쇠로 — 만들기·검사·취소, 내 합주실 입장·설정·삭제, 지연 조각 받기 실패
 * 칸마다 보내는 값은 단위 시험(CreateRoom.test·MyRooms.test)이 본다.
 */
import type { Locator, Page } from '@playwright/test'
import { ALICE, PRIVATE_ROOM, ROCK_ROOM } from './fixtures'
import type { MockBackend } from './mocks'
import { fulfillJson } from './mocks/http'
import { roomRow, siteHeader } from './screens'
import { expect, test } from './test'
import { expectTouchTargets } from './touchTargets'
import { relayout } from './relayout'

const PC = { width: 1200, height: 700 }
const PHONE = { width: 390, height: 780 }
const SIZES = { pc: PC, phone: PHONE }
const THEMES = ['dark', 'light'] as const
const SHOT = { maxDiffPixelRatio: 0.001 } as const

const titleInput = (scope: Page | Locator) => scope.getByRole('textbox', { name: '방 제목 (필수)' })
const createButton = (page: Page) => page.getByRole('button', { name: '합주실 만들기', exact: true })
const myRooms = (page: Page) => page.getByRole('dialog', { name: '내가 만든 합주실' })
const editor = (page: Page) => page.getByRole('dialog', { name: '합주실 설정' })
const mine = (page: Page, title: string) => myRooms(page).getByRole('group', { name: title })

async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

async function openPreview(page: Page, query: string, ready: Locator) {
  await page.goto(`/dev/shell?${query}`)
  await expect(siteHeader(page)).toHaveCount(1)
  await expect(ready).toBeVisible()
  await settle(page)
  await relayout(page)
}

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** 누른 채 잠시 있다가 뗀다 — 누르는 사이에 배치가 움직이면 누름이 사라지거나 다른 것에 닿는다 */
async function press(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(120)
  await page.mouse.up()
}

test.describe('모양 (미리보기)', () => {
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만'))

  for (const theme of THEMES) {
    for (const [size, viewport] of Object.entries(SIZES)) {
      test(`방 만들기 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openPreview(page, `screen=create-room&user=member&theme=${theme}`, createButton(page))
        await page.getByRole('button', { name: '초보환영', exact: true }).click()
        await page.getByRole('textbox', { name: '직접 쓴 태그' }).fill('금요일')
        await page.getByRole('button', { name: '추가', exact: true }).click()
        await settle(page)
        await expect(page).toHaveScreenshot(`create-room-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`방 만들기: 검사에 걸림 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openPreview(page, `screen=create-room&user=member&theme=${theme}`, createButton(page))
        await page.getByRole('switch', { name: '비밀번호 사용' }).click()
        await titleInput(page).fill('금요일 잼')
        await page.getByLabel('합주실 비밀번호').fill('123')
        await createButton(page).click()
        await expect(page.getByRole('alert')).toHaveText('비밀번호는 6자 이상이어야 합니다.')
        await titleInput(page).fill('')
        await createButton(page).click()
        await expect(page.getByRole('alert')).toHaveText('방 제목을 입력하세요.')
        await settle(page)
        await expect(page).toHaveScreenshot(`create-room-invalid-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`내 합주실 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openPreview(page, `screen=rooms&user=member&dialog=my-rooms&theme=${theme}`, myRooms(page))
        await expect(page).toHaveScreenshot(`my-rooms-${theme}-${size}.png`, SHOT)
      })

      test(`방 설정 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openPreview(page, `screen=rooms&user=member&dialog=room-edit&theme=${theme}`, editor(page))
        await expect(page).toHaveScreenshot(`room-edit-${theme}-${size}.png`, SHOT)
      })
    }
  }

  test('방 만들기: 보내는 중·서버가 거부함 (dark, pc)', async ({ page, consoleErrors }) => {
    consoleErrors.allow(/Room creation error/)
    await page.setViewportSize(PC)
    for (const [create, name] of [['waiting', '생성 중...'], ['fails', '합주실 만들기']] as const) {
      await openPreview(page, `screen=create-room&user=member&create=${create}`, createButton(page))
      await titleInput(page).fill('금요일 잼')
      await createButton(page).click()
      if (create === 'fails') await expect(page.getByRole('alert')).toBeVisible()
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
      await settle(page)
      // 버튼 줄이 보이는 자리(화면 맨 아래)로 찍는다
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      await expect(page).toHaveScreenshot(`create-room-${create}-dark-pc.png`, SHOT)
    }
  })

  test('내 합주실: 불러오는 중·실패·빈 목록, 방 설정: 제목이 빔 (light, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    for (const list of ['loading', 'error', 'empty']) {
      await openPreview(page, `screen=not-found&user=member&dialog=my-rooms&list=${list}&theme=light`, myRooms(page))
      await expect(myRooms(page)).toHaveScreenshot(`my-rooms-${list}-light-pc.png`, SHOT)
    }
    await openPreview(page, 'screen=not-found&user=member&dialog=room-edit&theme=light', editor(page))
    await titleInput(editor(page)).fill('')
    await editor(page).getByRole('button', { name: '저장' }).click()
    await expect(editor(page).getByRole('alert')).toBeVisible()
    await settle(page)
    await expect(editor(page)).toHaveScreenshot('room-edit-invalid-light-pc.png', SHOT)
  })
})

test.describe('배치 (미리보기)', () => {
  const VIEWPORTS = [[390, 780], [360, 640], [320, 568]] as const

  test('방 만들기: 휴대폰에서 가로로 넘치지 않고 누르는 자리가 44px 이상', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openPreview(page, 'screen=create-room&user=member', createButton(page))
    await page.getByRole('switch', { name: '비밀번호 사용' }).click()
    await page.getByRole('button', { name: '초보환영', exact: true }).click()
    for (const [width, height] of VIEWPORTS) {
      await page.setViewportSize({ width, height })
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      const form = page.locator('form')
      await expectTouchTargets(form.getByRole('button'), '버튼')
      await expectTouchTargets(form.locator('input:not([type="checkbox"]), select, textarea'), '입력칸')
      await expectTouchTargets(form.locator('label').filter({ has: page.getByRole('switch') }), '스위치')
    }
  })

  for (const [dialog, query] of [['내가 만든 합주실', 'my-rooms'], ['합주실 설정', 'room-edit']]) {
    test(`${dialog}: 휴대폰에서 화면 안에 들어오고 누르는 자리가 44px 이상, 내용이 길면 안에서 스크롤된다`, async ({ page }) => {
      await page.setViewportSize(PHONE)
      const panel = page.getByRole('dialog', { name: dialog })
      await openPreview(page, `screen=rooms&user=member&dialog=${query}`, panel)
      for (const [width, height] of VIEWPORTS) {
        await page.setViewportSize({ width, height })
        const box = (await panel.boundingBox())!
        expect(box.x, '왼쪽').toBeGreaterThanOrEqual(0)
        expect(box.y, '위').toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, '오른쪽').toBeLessThanOrEqual(width)
        expect(box.y + box.height, '아래').toBeLessThanOrEqual(height)
        expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth), '대화상자 가로 넘침').toBeLessThanOrEqual(0)
        // 태그 "+N"은 보이는 크기를 두고 누르는 자리만 넓힌다(아래 시험)
        await expectTouchTargets(panel.getByRole('button').filter({ hasNotText: /^\+\d$/ }), '버튼')
        if (query === 'my-rooms') await expectTouchTargets(panel.getByRole('link'), '입장')
        else await expectTouchTargets(panel.locator('input:not([type="checkbox"]), select, textarea, label:has(input[role="switch"])'), '입력칸')
        await expect(panel.getByRole('button', { name: '닫기' })).toBeInViewport({ ratio: 1 })
        if (query === 'room-edit') await expect(panel.getByRole('button', { name: '저장' })).toBeInViewport({ ratio: 1 })
      }
    })
  }

  test('방 설정: 긴 설명도 칸 안에서 스크롤되지 않는다(대화상자만 스크롤된다)', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openPreview(page, 'screen=rooms&user=member&dialog=room-edit', editor(page))
    test.skip(!(await page.evaluate(() => CSS.supports('field-sizing', 'content'))), '이 브라우저는 field-sizing이 없다(칸 높이가 고정된다)')
    const area = editor(page).getByRole('textbox', { name: '설명' })
    const innerScroll = () => area.evaluate((el) => el.scrollHeight - el.clientHeight)
    const height = async () => (await area.boundingBox())!.height
    expect(await innerScroll()).toBeLessThanOrEqual(0)
    const initial = await height()
    // 화면 절반보다 짧은 긴 설명(여러 줄)은 다 보이게 자란다
    await area.fill('긴 설명 '.repeat(60))
    expect(await innerScroll()).toBeLessThanOrEqual(0)
    const grown = await height()
    expect(grown).toBeGreaterThan(initial + 100)
    // 줄바꿈만 가득해도 화면 절반까지만 자라고, 그때는 칸 안에서 스크롤한다
    await area.fill('\n'.repeat(499))
    expect(await height()).toBeLessThanOrEqual(PHONE.height / 2 + 1)
    expect(await height()).toBeGreaterThan(grown)
    expect(await innerScroll()).toBeGreaterThan(0)
    // 비우면 세 줄 높이까지만 줄어든다
    await area.fill('')
    expect(await height()).toBeLessThan(grown)
    expect(await height()).toBeGreaterThanOrEqual(3 * 16 * 1.4)
  })

  test('내 합주실: 휴대폰에서 태그 "+N"의 누르는 자리가 44px이고, 펼쳐도 옆 버튼이 눌린다', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openPreview(page, 'screen=rooms&user=member&dialog=my-rooms', myRooms(page))
    const more = myRooms(page).getByRole('button', { name: '태그 2개 더 보기' })
    const box = (await more.boundingBox())!
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    for (const [dx, dy] of [[0, 0], [0, -21], [0, 21], [-21, 0], [21, 0]]) {
      const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') ?? null, [center.x + dx, center.y + dy])
      expect(hit, `(${dx}, ${dy})`).toBe('태그 2개 더 보기')
    }
    await press(page, more)
    await expect(myRooms(page).getByText('녹음가능')).toBeVisible()
    await press(page, myRooms(page).getByRole('button', { name: '태그 접기' }))
    await expect(myRooms(page).getByText('녹음가능')).toHaveCount(0)
  })

  test('고대비 모드: 스위치의 켜짐·꺼짐·꺼진 상태가 다르게 그려진다', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', '고대비 모드 흉내는 chromium만')
    await page.emulateMedia({ forcedColors: 'active' })
    await openPreview(page, 'screen=create-room&user=member', createButton(page))
    const track = (name: string) =>
      page.getByRole('switch', { name }).evaluate((input) => {
        const el = input.nextElementSibling!
        const { backgroundColor, borderTopColor } = getComputedStyle(el)
        return { backgroundColor, borderTopColor, thumb: getComputedStyle(el.firstElementChild!).backgroundColor }
      })
    const on = await track('자유 참여')
    const off = await track('비밀번호 사용')
    expect(on.backgroundColor).not.toBe(off.backgroundColor)
    for (const state of [on, off]) expect(state.thumb, '손잡이와 면').not.toBe(state.backgroundColor)
  })

  test('움직임 줄이기: 스위치가 바로 바뀐다', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openPreview(page, 'screen=create-room&user=member', createButton(page))
    const durations = await page.getByRole('switch', { name: '자유 참여' }).evaluate((input) =>
      [input.nextElementSibling!, input.nextElementSibling!.firstElementChild!].map((el) => getComputedStyle(el).transitionDuration),
    )
    expect(durations).toEqual(['0s', '0s'])
  })

  test('키보드: 스위치 포커스 선이 보이고 Space로 바뀐다', async ({ page }) => {
    await openPreview(page, 'screen=create-room&user=member', createButton(page))
    const toggle = page.getByRole('switch', { name: '자유 참여' })
    await toggle.focus()
    await page.keyboard.press('Space')
    await expect(toggle).not.toBeChecked()
    expect(await toggle.evaluate((input) => getComputedStyle(input.nextElementSibling!).outlineStyle)).toBe('solid')
  })
})

test.describe('방 만들기 (실제 화면)', () => {
  /** 만들기 요청을 받아 새 방을 DB에 넣는다 */
  function acceptCreate(mock: MockBackend) {
    const id = 'aaaaaaaa-0000-4000-8000-0000000000c1'
    mock.api.on('POST /api/rooms', (call, route) => {
      const { title } = call.body as { title: string }
      mock.supabase.db.table('rooms').unshift({ ...ROCK_ROOM, id, title, host_id: call.userId })
      return fulfillJson(route, 201, { success: true, room: { id } })
    })
    return id
  }
  const created = (mock: MockBackend) => mock.api.calls.filter((c) => c.method === 'POST' && c.path === '/api/rooms')

  test.beforeEach(async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.goto('/rooms')
    await page.getByRole('button', { name: '새 합주실 만들기' }).click()
    await expect(page).toHaveURL(/\/rooms\/create$/)
    await expect(createButton(page)).toBeVisible()
  })

  test('진짜 누르기로 채워 만들면 그 방으로 간다', async ({ page, mock }) => {
    const id = acceptCreate(mock)
    await titleInput(page).fill('토요일 낮 잼')
    await press(page, page.getByRole('button', { name: '커버곡', exact: true }))
    const tag = page.getByRole('textbox', { name: '직접 쓴 태그' })
    await tag.fill('토요일')
    await tag.press('Enter')
    await expect(page.getByRole('list', { name: '고른 태그' }).getByRole('listitem')).toHaveCount(2)
    expect(created(mock), '태그 칸의 Enter는 방을 만들지 않는다').toHaveLength(0)
    // 누를 때마다 줄이 생기고 사라지는 조작을 잇달아 누른다
    await press(page, page.getByRole('button', { name: '커버곡 태그 빼기' }))
    await press(page, page.getByRole('button', { name: '기타 자리 늘리기' }))
    await press(page, page.getByRole('button', { name: '보컬 빼기' }))
    await page.getByRole('combobox', { name: '악기 추가' }).selectOption('other')
    await press(page, page.getByText('합주실 목록에 공개'))
    await press(page, page.getByText('비밀번호 사용'))
    await page.getByLabel('합주실 비밀번호').fill('bluenote42')
    await press(page, createButton(page))
    await expect(page).toHaveURL(new RegExp(`/rooms/${id}$`))
    expect(created(mock)).toHaveLength(1)
    expect(created(mock)[0].body).toMatchObject({
      title: '토요일 낮 잼',
      tags: ['토요일'],
      isPrivate: true,
      freeJoin: true,
      password: 'bluenote42',
      instrumentSlots: [
        { instrument: 'guitar', count: 2 },
        { instrument: 'bass', count: 1 },
        { instrument: 'keyboard', count: 1 },
        { instrument: 'drums', count: 1 },
        { instrument: 'other', count: 1 },
      ],
    })
  })

  test('제목을 비운 채 아래의 만들기를 누르면 제목 칸이 머리글에 가리지 않고 화면에 올라와 포커스를 받는다', async ({ page, mock }) => {
    acceptCreate(mock)
    await page.setViewportSize({ width: 1000, height: 420 })
    await press(page, createButton(page))
    await expect(titleInput(page)).toBeFocused()
    await expect(titleInput(page)).toHaveAccessibleDescription('방 제목을 입력하세요.')
    const input = (await titleInput(page).boundingBox())!
    const header = (await siteHeader(page).boundingBox())!
    expect(input.y).toBeGreaterThanOrEqual(header.y + header.height)
    await expect(titleInput(page)).toBeInViewport({ ratio: 1 })
    expect(created(mock)).toHaveLength(0)
    // 제목 칸의 Enter로도 제출된다
    await titleInput(page).fill('일요일 잼')
    await expect(page.getByRole('alert')).toHaveCount(0)
    await titleInput(page).press('Enter')
    await expect.poll(() => created(mock).length).toBe(1)
  })

  test('서버가 거부하면 이유를 보이고 쓴 내용이 남는다, 취소는 목록으로', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/status of 400|Room creation error/)
    mock.api.on('POST /api/rooms', (_call, route) => fulfillJson(route, 400, { success: false, error: '방을 너무 많이 만들었습니다.' }))
    await titleInput(page).fill('월요일 잼')
    await press(page, createButton(page))
    await expect(page.getByRole('alert')).toContainText('방을 너무 많이 만들었습니다.')
    await expect(titleInput(page)).toHaveValue('월요일 잼')
    await press(page, page.getByRole('button', { name: '취소' }))
    await expect(page).toHaveURL(/\/rooms$/)
  })
})

test.describe('내 합주실 (실제 화면)', () => {
  test.beforeEach(async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.goto('/rooms')
    await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
  })

  test('비공개 방까지 내 방만 보이고, 설정을 고쳐 저장하면 목록에도 반영된다', async ({ page, mock }) => {
    // 키보드로 연다(webkit은 누르기로 버튼에 포커스를 주지 않는다)
    const opener = page.getByRole('button', { name: '내 합주실' })
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(myRooms(page).getByRole('heading', { level: 3 })).toHaveText([ROCK_ROOM.title, PRIVATE_ROOM.title])
    const settings = mine(page, ROCK_ROOM.title).getByRole('button', { name: '설정' })
    await settings.focus()
    await page.keyboard.press('Enter')
    await expect(editor(page)).toBeFocused()
    await titleInput(editor(page)).fill('')
    await press(page, editor(page).getByRole('button', { name: '저장' }))
    await expect(titleInput(editor(page))).toBeFocused()
    await expect(titleInput(editor(page))).toHaveAccessibleDescription('방 제목을 입력하세요.')
    await titleInput(editor(page)).fill('일요일 록 잼')
    await press(page, editor(page).getByText('자유 참여'))
    await press(page, editor(page).getByRole('button', { name: '저장' }))
    await expect(editor(page)).toHaveCount(0)
    await expect(myRooms(page).getByRole('heading', { level: 3, name: '일요일 록 잼' })).toBeVisible()
    expect(mock.supabase.db.table('rooms').find((r) => r.id === ROCK_ROOM.id)).toMatchObject({ title: '일요일 록 잼', free_join: false })
    // 닫힌 설정에서 내 합주실의 설정 버튼으로, 다시 여는 버튼으로 포커스가 돌아온다
    await expect(settings.or(mine(page, '일요일 록 잼').getByRole('button', { name: '설정' }))).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(myRooms(page)).toHaveCount(0)
    await expect(opener).toBeFocused()
    await expect(roomRow(page, '일요일 록 잼')).toBeVisible()
  })

  test('삭제: 취소하면 남고, 확인하면 사라진다', async ({ page, mock, browserName }) => {
    await press(page, page.getByRole('button', { name: '내 합주실' }))
    const remove = mine(page, PRIVATE_ROOM.title).getByRole('button', { name: '삭제' })
    const ask = page.getByRole('dialog', { name: '이 합주실을 삭제할까요?' })
    await press(page, remove)
    await press(page, ask.getByRole('button', { name: '취소' }))
    await expect(ask).toHaveCount(0)
    await expect(remove).toBeVisible()
    // 확인 창을 닫으면 연 자리로(WebKit은 Safari처럼 눌러도 버튼에 포커스를 주지 않아 돌아갈 자리가 없다)
    if (browserName !== 'webkit') await expect(remove).toBeFocused()
    await press(page, remove)
    await press(page, ask.getByRole('button', { name: '삭제' }))
    await expect(myRooms(page).getByRole('heading', { level: 3 })).toHaveText([ROCK_ROOM.title])
    expect(mock.supabase.db.table('rooms').some((r) => r.id === PRIVATE_ROOM.id)).toBe(false)
  })

  test('입장을 누르면 대화상자가 닫히고 그 방으로 간다', async ({ page, mock }) => {
    mock.signaling.setRoom(PRIVATE_ROOM.id, { participants: [] })
    await press(page, page.getByRole('button', { name: '내 합주실' }))
    await press(page, mine(page, PRIVATE_ROOM.title).getByRole('link', { name: '입장' }))
    await expect(page).toHaveURL(new RegExp(`/rooms/${PRIVATE_ROOM.id}$`))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: PRIVATE_ROOM.title })).toBeVisible()
  })
})

test.describe('지연 조각 받기 실패 (실제 화면)', () => {
  test.beforeEach(async ({ mock, consoleErrors }) => {
    // WebKit은 import() 전에 fetch로 받아 보다 실패한다(vite/lazyChunks) — 그 TypeError만 더 허용
    consoleErrors.allow(/Failed to load resource|Importing a module script failed|dynamically imported module|preloadable|The above error|Unable to preload https?:\/\/|^(TypeError|ModuleLoadError): (Load failed|Failed to fetch)( @ |$)/)
    await mock.loginAs(ALICE)
  })

  test('내 합주실: 목록은 그대로이고 안내에서 다시 시도하면 열린다', async ({ page }) => {
    let block = true
    await page.route(/\/assets\/MyRooms-[^/]+\.js$/, (route) => (block ? route.abort() : route.continue()))
    await page.setViewportSize(PHONE)
    await page.goto('/rooms')
    await page.getByRole('button', { name: '내 합주실' }).click()
    await expect(page.getByRole('alert')).toContainText('내 합주실을 불러오지 못했습니다.')
    await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 })
    await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
    block = false
    const retry = page.getByRole('alert').getByRole('button', { name: '다시 시도' })
    await retry.click()
    await expect(myRooms(page).getByRole('heading', { level: 3, name: ROCK_ROOM.title })).toBeVisible()
  })

  test('방 만들기: 앱은 그대로이고 안내가 뜨며, 다른 화면으로 갈 수 있다', async ({ page }) => {
    await page.route(/\/assets\/CreateRoom-[^/]+\.js$/, (route) => route.abort())
    await page.goto('/rooms/create')
    await expect(page.getByRole('alert')).toContainText('방 만들기 화면을 불러오지 못했습니다.')
    await expect(siteHeader(page)).toBeVisible()
    await siteHeader(page).getByRole('link', { name: '합주실', exact: true }).click()
    await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
  })
})
