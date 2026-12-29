/**
 * 웹 관람 화면(UI 개편 2단계 B — PC: 왼쪽 방송 카드·연주자 카드 / 오른쪽 채팅, 휴대폰: 세로로 쌓기).
 * - 모양: 미리보기(/dev/room?view=web|web-host — 서버 없이 가짜 상태로 그린다)를 기준 이미지와 비교한다.
 *   PC 1200×700 다크·라이트, 휴대폰 390×780 다크·라이트, 낮고 좁은 1024×600
 * - 배치: PC는 채팅이 오른쪽 칸에서 화면 아래까지, 휴대폰은 연주자가 한 줄이고 채팅이 그 아래 화면 폭 전체
 * - 지연 조각(대화상자·방장 도구)을 받지 못해도 방 화면이 그대로 돌고 다시 시도로 회복한다(#272 리뷰 H-1)
 * 실제 방 입장·수신·채팅·방장 동작은 web-viewer / room-entry / host-demote / mobile-layout / mini-player가 본다.
 */
import type { Page } from '@playwright/test'
import { ALICE, BOB, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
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

test.describe('모양 (미리보기)', () => {
  test.beforeEach(async ({ mock }) => {
    await mock.loginAs(BOB) // 채팅 입력창이 보이게
  })

  const SHOTS = [
    { name: 'web-room-dark', query: 'view=web&theme=dark', ...PC },
    { name: 'web-room-host-light', query: 'view=web-host&theme=light', ...PC },
    { name: 'web-room-phone-host-dark', query: 'view=web-host&theme=dark', ...PHONE },
    { name: 'web-room-phone-light', query: 'view=web&theme=light', ...PHONE },
    { name: 'web-room-dark-1024x600', query: 'view=web&theme=dark', width: 1024, height: 600 },
    // 프로필 사진(P2-32): 사진 있는 연주자(서연·하린)·없는 연주자(도윤·유나)·못 불러오는 주소(민재 — 첫 글자)
    { name: 'web-room-photo-dark', query: 'view=web&theme=dark&photo=some', ...PC },
    { name: 'web-room-photo-light', query: 'view=web&theme=light&photo=some', ...PC },
    { name: 'web-room-photo-phone-light', query: 'view=web&theme=light&photo=some', ...PHONE },
    // 연주자별 레벨 막대(P2-32): 사진 없음·있음 × 다크·라이트, 휴대폰. 민재는 관객 PA에서 음소거(막대 0). 막대가 없는 모습은 위의 기준 이미지들이다
    { name: 'web-room-levels-dark', query: 'view=web&theme=dark&levels=still', ...PC },
    { name: 'web-room-levels-photo-light', query: 'view=web&theme=light&photo=some&levels=still', ...PC },
    { name: 'web-room-levels-phone-dark', query: 'view=web&theme=dark&levels=still', ...PHONE },
    { name: 'web-room-levels-photo-phone-light', query: 'view=web&theme=light&photo=some&levels=still', ...PHONE },
    // 방송 담당이 바뀌는 사이: 막대가 0으로 내려가 자리만 남는다(카드가 들썩이지 않는다)
    { name: 'web-room-levels-zero-dark', query: 'view=web&theme=dark&levels=zero', ...PC },
  ]
  for (const shot of SHOTS) {
    test(`${shot.name} (${shot.width}×${shot.height})`, async ({ page }) => {
      await page.setViewportSize({ width: shot.width, height: shot.height })
      await openPreview(page, shot.query)
      if (shot.query.includes('web-host')) await expect(page.getByRole('button', { name: /참여 요청/ })).toBeVisible()
      // 사진 둘이 그려지고, 못 불러오는 주소는 첫 글자로 돌아간 뒤에 찍는다
      if (shot.query.includes('photo=')) await expect.poll(() => performers(page).locator('img').evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length)).toBe(2)
      if (shot.query.includes('photo=')) await expect(performers(page).locator('img')).toHaveCount(2)
      // 막대는 레벨이 올 때 받는 조각이다 — 카드 다섯에 다 그려진 뒤에 찍는다
      if (shot.query.includes('levels=')) await expect(performers(page).locator('[data-orientation="horizontal"]')).toHaveCount(5)
      await expect(page).toHaveScreenshot(`${shot.name}.png`, SHOT)
    })
  }
})

test.describe('배치 (미리보기)', () => {
  test.beforeEach(async ({ mock }) => {
    await mock.loginAs(BOB)
  })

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

test.describe('지연 조각을 받지 못할 때 (#272 리뷰 H-1)', () => {
  // 받기 실패를 일부러 일으킨다 — 그 실패 로그는 예상된 것이다
  const EXPECTED = /불러오기 실패|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|net::ERR_FAILED|Failed to load resource|The above error occurred/
  const remote = { ...REMOTE_PERFORMER, isHost: false }

  test('방 정보 조각이 없어도 방에 그대로 있고(쓰던 채팅 글 유지), 안내의 다시 시도로 대화상자가 열린다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(EXPECTED)
    let block = true
    await page.route(/\/assets\/RoomInfoModal-[^/]+\.js$/, (route) => (block ? route.abort() : route.continue()))
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await mock.loginAs(BOB) // 채팅 입력창이 보이게
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(performers(page)).toContainText(remote.nickname)
    const draft = chat(page).getByRole('textbox', { name: '메시지' })
    await draft.fill('쓰던 글')

    await page.getByRole('button', { name: '방 정보' }).click()
    const alert = page.getByRole('alert').filter({ hasText: '방 정보를 불러오지 못했습니다' })
    await expect(alert).toBeVisible()
    // 방 화면·세션은 그대로다
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
    await expect(page.getByRole('banner')).toBeVisible()
    await expect(broadcast(page)).toBeVisible()
    await expect(draft).toHaveValue('쓰던 글')
    expect(mock.signaling.messages('leave')).toHaveLength(0)
    expect(mock.signaling.messages('join')).toHaveLength(1)

    block = false
    await alert.getByRole('button', { name: '다시 시도' }).click()
    await expect(page.getByRole('dialog', { name: '방 정보' })).toBeVisible()
    await expect(alert).toHaveCount(0)
    await expect(draft).toHaveValue('쓰던 글')
    expect(mock.signaling.messages('join')).toHaveLength(1)
  })

  test('방장 도구 조각이 없어도 방장 화면이 뜨고, 그 자리의 다시 시도로 요청 버튼과 연주자 메뉴가 돌아온다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(EXPECTED)
    let block = true
    await page.route(/\/assets\/(RequestsPopover|PerformerMenu)-[^/]+\.js$/, (route) => (block ? route.abort() : route.continue()))
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote, { oderId: 'viewer-1', nickname: '지호' }] })
    await mock.loginAs(ALICE) // ROCK_ROOM의 방장
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
    await expect(performers(page)).toContainText(remote.nickname)
    await expect(page.getByRole('button', { name: '방 설정' })).toBeVisible()
    const retryRequests = page.getByRole('button', { name: '참여 요청을 불러오지 못했습니다. 다시 시도' })
    const retryMenu = page.getByRole('button', { name: `${remote.nickname} 메뉴를 불러오지 못했습니다. 다시 시도` })
    await expect(retryRequests).toBeVisible()
    await expect(retryMenu).toBeVisible()
    expect(mock.signaling.messages('leave')).toHaveLength(0)

    block = false
    mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'perform-request-received', request: { oderId: 'viewer-1', nickname: '지호', instrument: 'guitar', timestamp: 1 } })
    await retryRequests.click()
    await expect(page.getByRole('button', { name: '참여 요청 1' })).toBeVisible()
    await retryMenu.click()
    await expect(page.getByRole('button', { name: `${remote.nickname} 메뉴`, exact: true })).toBeVisible()
    expect(mock.signaling.messages('join')).toHaveLength(1)
  })
})

/**
 * 레벨이 움직이는 모습(UI A+ 3단계, #382 리뷰 H1·H2) — 단위 시험은 가짜 움직임이라 실제 브라우저의 합성 움직임을 보지 못한다.
 * 미리보기에 'preview-levels' 이벤트로 값을 차례로 넣고 실제로 그려진 값(getComputedStyle)을 읽는다.
 */
test.describe('레벨의 움직임 (미리보기)', () => {
  /** gap ms 간격으로 값을 차례로 넣는다(페이지 안의 타이머로 — 간격이 시험 쪽 왕복에 흔들리지 않게) */
  const play = (page: Page, levels: number[], gap: number) =>
    page.evaluate(
      ({ levels, gap }) =>
        new Promise<void>((done) => {
          let i = 0
          const next = () => {
            window.dispatchEvent(new CustomEvent('preview-levels', { detail: { level: levels[i++] } }))
            if (i < levels.length) setTimeout(next, gap)
            else done()
          }
          next()
        }),
      { levels, gap },
    )
  const bars = (page: Page) => page.locator('[data-part="bar"]')
  /** 막대마다 켜진 길이(0~1, 창이 가리지 않은 부분) — 꺼져 숨긴 막대는 0 */
  const lit = (page: Page) =>
    bars(page).evaluateAll((els) =>
      els.map((bar) => {
        if (bar.hasAttribute('data-off')) return 0
        const win = bar.firstElementChild!.firstElementChild as HTMLElement
        const m = new DOMMatrixReadOnly(getComputedStyle(win).transform)
        const size = win.getBoundingClientRect()
        const moved = bar.getAttribute('data-orientation') === 'vertical' ? Math.abs(m.m42) / win.offsetHeight : Math.abs(m.m41) / win.offsetWidth
        return size.width === 0 ? 0 : Math.max(0, Math.round((1 - moved) * 100) / 100)
      }),
    )

  for (const sequence of [
    { name: '웹 관람: 0.1초마다 0.9 → 0.5 → 0.2 → 0.05 → 0', query: 'view=web&levels=still', levels: [0.9, 0.5, 0.2, 0.05, 0], gap: 100, size: PC },
    { name: '웹 관람: 0.1초마다 0.9 → 0.4 → 0', query: 'view=web&levels=still', levels: [0.9, 0.4, 0], gap: 100, size: PC },
    { name: '앱 합주실: 0.5초마다 1.0 → 0.3 → 0', query: 'view=performer', levels: [1, 0.3, 0], gap: 500, size: { width: 960, height: 600 } },
  ]) {
    test(`잦아들다 0으로 끝나면 막대가 모두 꺼진다 — ${sequence.name}`, async ({ page }) => {
      await page.setViewportSize(sequence.size)
      await page.goto(`/dev/room?${sequence.query}`)
      await expect(bars(page).first()).toBeVisible()
      // 먼저 한 번 움직여 움직임 조각(levelMotion)을 받게 한다 — 받기 전에는 바로 그리므로 이 시험이 뜻이 없다
      await play(page, [0.6, 0.5], 100)
      await page.waitForLoadState('networkidle')
      await page.waitForTimeout(600)
      await play(page, sequence.levels, sequence.gap)
      await expect.poll(async () => Math.max(...(await lit(page))), { timeout: 5000 }).toBe(0)
      await expect(page.locator('[data-part="bar"]:not([data-off])')).toHaveCount(0)
    })
  }

  test('VU 바늘은 새 값 쪽으로만 간다 — 한 프레임에 뛰었다가 되돌아오지 않는다', async ({ page }) => {
    await page.setViewportSize(PC)
    await openPreview(page, 'view=web&levels=still')
    const needle = page.locator('[data-part="needle"]')
    await expect(needle).toBeVisible()
    for (const [from, to] of [
      [0.05, 0.95],
      [0.95, 0.1],
    ]) {
      await play(page, [from], 100)
      await page.waitForTimeout(900) // 앞 움직임이 끝나고 멈춘 뒤
      const angles = await page.evaluate(
        (level) =>
          new Promise<number[]>((done) => {
            const el = document.querySelector<HTMLElement>('[data-part="needle"]')!
            const read = () => {
              const m = new DOMMatrixReadOnly(getComputedStyle(el).transform)
              return (Math.atan2(m.b, m.a) * 180) / Math.PI
            }
            const out = [read()]
            window.dispatchEvent(new CustomEvent('preview-levels', { detail: { level } }))
            const started = performance.now()
            const frame = () => {
              out.push(read())
              if (performance.now() - started < 700) requestAnimationFrame(frame)
              else done(out)
            }
            requestAnimationFrame(frame)
          }),
        to,
      )
      const start = angles[0]
      const end = angles[angles.length - 1]
      const span = end - start
      expect(Math.abs(span), `${from} → ${to}: 바늘이 움직였다`).toBeGreaterThan(20)
      // 가는 쪽으로만: 프레임마다 앞 프레임보다 뒤로 가지 않는다(반올림 1° 여유)
      const progress = angles.map((a) => (a - start) / span)
      for (let i = 1; i < progress.length; i++) expect(progress[i], `${from} → ${to}: ${i}번째 프레임 ${angles[i].toFixed(1)}° (앞 ${angles[i - 1].toFixed(1)}°)`).toBeGreaterThanOrEqual(progress[i - 1] - 0.03)
      // 뛰지 않는다: 값이 오고 첫 두 프레임에는 아직 절반도 가지 않았다(0.32초에 걸쳐 간다)
      expect(progress[2], `${from} → ${to}: 첫 프레임들 ${angles.slice(0, 4).map((a) => a.toFixed(1)).join(', ')}`).toBeLessThan(0.5)
    }
  })
})
