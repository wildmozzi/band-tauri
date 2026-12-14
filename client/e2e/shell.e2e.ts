/**
 * 앱 틀(사이트 머리글·바닥글)과 그 안의 홈·합주실 목록 (UI 개편 3단계 a).
 * 시각 기준은 미리보기(/dev/shell — 서버 없이 가짜 값으로 그린다)로 찍는다: 테마를 주소(?theme=)로 고를 수 있다.
 * PC 1200×700, 휴대폰 390×780. 기준 갱신 방법은 visual.e2e.ts 머리말과 같다.
 * 실제 화면에서의 동작(목록 데이터·장르·입장·로그인)은 rooms·home-auth·mobile-layout 스펙이 본다.
 */
import type { Page } from '@playwright/test'
import { ALICE, ROCK_ROOM } from './fixtures'
import {
  chosenTheme,
  headerPartsReady,
  menuButton,
  menuLinks,
  openSiteMenu,
  roomLink,
  roomRow,
  roomRows,
  siteFooter,
  siteHeader,
  siteMenu,
  themeButton,
  themeChoice,
  themePopup,
} from './screens'
import { expect, test } from './test'

const PC = { width: 1200, height: 700 }
const PHONE = { width: 390, height: 780 }
const PHONE_SMALL = { width: 320, height: 568 }
const THEMES = [
  { id: 'dark', bg: 'rgb(14, 15, 17)' },
  { id: 'light', bg: 'rgb(246, 246, 250)' },
] as const
const SHOT = { maxDiffPixelRatio: 0.001 } as const

const preview = (page: Page) => page.getByTestId('shell-preview')
/** 넓은 머리글이 빠듯한 폭(901~1100px)을 보려는 긴 이메일 — 1100px 이하에서는 이메일을 숨긴다 */
const LONG_EMAIL_USER = { ...ALICE, email: 'alexandra.very-long-mailbox-name@e2e-long-domain.test' }

async function open(page: Page, query: string) {
  await page.goto(`/dev/shell?${query}`)
  // 미리보기가 실제 앱 틀을 숨긴 뒤(머리글이 하나만 남은 뒤)에 본다
  await expect(siteHeader(page)).toHaveCount(1)
  await expect(preview(page).getByTestId('app-header')).toBeVisible()
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
}

test.describe('시각 기준', () => {
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만'))

  for (const theme of THEMES) {
    for (const [size, viewport] of Object.entries({ pc: PC, phone: PHONE })) {
      test(`홈 (${theme.id}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await open(page, `screen=home&user=member&theme=${theme.id}`)
        await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
        await expect(preview(page).locator('> div')).toHaveCSS('background-color', theme.bg)
        await expect(page).toHaveScreenshot(`home-${theme.id}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`합주실 목록 (${theme.id}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await open(page, `screen=rooms&user=guest&theme=${theme.id}`)
        await expect(roomRows(page)).toHaveCount(6)
        await expect(page).toHaveScreenshot(`rooms-${theme.id}-${size}.png`, { ...SHOT, fullPage: true })
      })

      if (size === 'pc') {
        test(`머리글: 로그인한 사용자 (${theme.id}, ${size})`, async ({ page }) => {
          await page.setViewportSize(viewport)
          await open(page, `screen=rooms&user=member&theme=${theme.id}`)
          await expect(siteHeader(page)).toHaveScreenshot(`header-member-${theme.id}-${size}.png`, SHOT)
        })

        // 넓은 머리글의 테마 팝업(로그인 전): 오디오 설정 앞 테마 버튼 아래 세 줄, 지금 고른 것(시스템 설정)에 체크와 포커스
        test(`머리글: 테마 팝업 (${theme.id}, ${size})`, async ({ page }) => {
          await page.setViewportSize(viewport)
          await open(page, `screen=rooms&user=guest&theme=${theme.id}`)
          await themeButton(page).click()
          await expect(themePopup(page)).toBeVisible()
          await page.mouse.move(0, 0)
          await expect(themeChoice(themePopup(page), '시스템 설정')).toBeFocused()
          await expect(page).toHaveScreenshot(`header-theme-open-${theme.id}-${size}.png`, { ...SHOT, clip: { x: 0, y: 0, width: viewport.width, height: 200 } })
        })
      }
    }

    // 좁은 머리글: 닫힌 줄(서비스 이름 · 메뉴 버튼)과 연 메뉴 패널(주 메뉴 · 오디오 설정 · 계정 항목). 가장 좁은 320×568도 본다
    for (const [size, viewport] of Object.entries({ '390': PHONE, '320': PHONE_SMALL })) {
      test(`휴대폰 머리글: 닫힘·열림 (${theme.id}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await open(page, `screen=rooms&user=member&theme=${theme.id}`)
        await expect(siteHeader(page)).toHaveScreenshot(`header-phone-closed-${theme.id}-${size}.png`, SHOT)
        await openSiteMenu(page)
        await page.mouse.move(0, 0)
        await expect(siteMenu(page).getByRole('button', { name: '로그아웃' })).toBeVisible()
        await expect(page).toHaveScreenshot(`header-phone-open-${theme.id}-${size}.png`, SHOT)
      })
    }

    test(`데스크톱 앱 안의 머리글: "Web" 표시 없음 (${theme.id})`, async ({ page }) => {
      await page.setViewportSize(PC)
      await open(page, `screen=rooms&user=member&app=desktop&theme=${theme.id}`)
      await expect(siteHeader(page).getByRole('link', { name: /^IndigoMuse/ })).toHaveText('IndigoMuse')
      await expect(siteHeader(page)).toHaveScreenshot(`header-desktop-app-${theme.id}-pc.png`, SHOT)
    })
  }

  test('합주실 목록의 불러오기 실패·빈 목록 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    await open(page, 'screen=rooms&list=error')
    await expect(page.getByRole('region', { name: '공개 합주실' })).toHaveScreenshot('rooms-error-dark-pc.png', SHOT)
    await open(page, 'screen=rooms&list=empty')
    await expect(page.getByRole('region', { name: '공개 합주실' })).toHaveScreenshot('rooms-empty-dark-pc.png', SHOT)
  })
})

test.describe('미리보기', () => {
  test('실제 앱 틀은 숨기고 미리보기 틀 하나만 그린다, 장르 고르기와 태그 펼치기는 움직인다', async ({ page }) => {
    await page.setViewportSize(PC)
    await open(page, 'screen=rooms&user=guest')
    await expect(siteHeader(page)).toHaveCount(1)
    await expect(siteFooter(page)).toHaveCount(1)
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(siteHeader(page).getByRole('link', { name: '로그인' })).toBeVisible()

    await page.getByRole('group', { name: '장르' }).getByRole('button', { name: '재즈', exact: true }).click()
    await expect(roomRows(page)).toHaveCount(1)
    const jazz = roomRows(page).first()
    await expect(jazz.getByText('세션구함', { exact: true })).toHaveCount(0)
    await jazz.getByRole('button', { name: '태그 2개 더 보기' }).click()
    await expect(jazz.getByText('세션구함', { exact: true })).toBeVisible()
    // 펼치기를 눌러도 방으로 들어가지 않는다(줄을 덮은 링크 위에 있다)
    await expect(page).toHaveURL(/\/dev\/shell\?/)
    await jazz.getByRole('button', { name: '태그 접기' }).click()
    await expect(jazz.getByText('세션구함', { exact: true })).toHaveCount(0)
  })

  test('휴대폰: 태그 "+N"은 보이는 크기보다 넓은 44px 자리로 눌린다 — 조금 빗나가도 방에 들어가지 않는다 (#275 리뷰 M-3)', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await open(page, 'screen=rooms&user=guest')
    const row = roomRows(page).filter({ hasText: '재즈 스탠더드 연습' })
    const more = row.getByRole('button', { name: '태그 2개 더 보기' })
    const box = (await more.boundingBox())!
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    // 가운데에서 위·아래·왼쪽·오른쪽으로 21px 떨어진 자리(44px 상자의 가장자리 안쪽)가 모두 이 버튼이다
    for (const [dx, dy] of [[0, 0], [0, -21], [0, 21], [-21, 0], [21, 0]]) {
      const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') ?? null, [center.x + dx, center.y + dy])
      expect(hit, `(${dx}, ${dy})`).toBe('태그 2개 더 보기')
    }
    // 버튼 위쪽 가장자리 밖 8px을 눌러도 태그가 펼쳐지고 방으로 가지 않는다
    await page.mouse.click(center.x, box.y - 8)
    await expect(row.getByText('세션구함', { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/\/dev\/shell\?/)
  })

  test('로그인한 사용자: 머리글에 계정 항목, 홈에 내 플랜 상태', async ({ page }) => {
    await page.setViewportSize(PC)
    await open(page, 'screen=home&user=member')
    const header = siteHeader(page)
    await expect(header.getByRole('link', { name: '로그인' })).toHaveCount(0)
    await expect(header.getByRole('button', { name: '로그아웃' })).toBeVisible()
    await expect(header.getByRole('link', { name: '프로필' })).toBeVisible()
    await expect(page.getByRole('region', { name: '내 플랜 상태' })).toBeVisible()
  })
})

test.describe('실제 화면의 메뉴 패널 (좁은 머리글)', () => {
  test('지금 화면의 메뉴가 표시된 패널 (dark, 390) — 미리보기는 주소가 /dev/shell이라 지금 화면 표시가 없다', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만')
    await page.setViewportSize(PHONE)
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await openSiteMenu(page)
    await page.mouse.move(0, 0)
    await expect(menuLinks(page).and(page.locator('[aria-current="page"]'))).toHaveText(['합주실'])
    await expect(siteMenu(page)).toHaveScreenshot('menu-panel-current-dark-390.png', SHOT)
  })

  test('고대비 모드에서는 지금 화면 표시가 밑줄이고, 움직임 줄이기에서는 항목의 전환 효과가 없다', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    await openSiteMenu(page)
    const current = menuLinks(page).and(page.locator('[aria-current="page"]'))
    await expect(current).toHaveCSS('text-decoration-line', 'underline')
    await expect(current).toHaveCSS('transition-duration', '0s')
    await expect(menuLinks(page).first()).toHaveCSS('text-decoration-line', 'none')
  })
})

test.describe('실제 화면의 앱 틀', () => {
  test('머리글·본문·바닥글이 하나씩이고, 지금 화면의 메뉴만 표시된다', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [] })
    await page.setViewportSize(PC)
    await page.goto('/rooms')
    await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
    // 머리글(banner) · 본문(main) · 바닥글(contentinfo)이 하나씩이고 표식이 그 요소에 붙어 있다
    await expect(page.getByRole('banner')).toHaveCount(1)
    await expect(page.getByRole('banner')).toHaveAttribute('data-testid', 'app-header')
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('contentinfo')).toHaveCount(1)
    await expect(page.getByRole('contentinfo')).toHaveAttribute('data-testid', 'app-footer')
    await expect(page.getByRole('banner').getByRole('navigation')).toHaveCount(1)
    await expect(siteFooter(page)).toContainText('연주는 데스크톱 앱에서, 관람은 웹에서.')
    const current = menuLinks(page).and(page.locator('[aria-current="page"]'))
    await expect(current).toHaveText(['합주실'])
    // 방 안(하위 화면)에서도 합주실 메뉴가 표시된다
    await roomLink(page, ROCK_ROOM.title).click()
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
    await expect(current).toHaveText(['합주실'])
    await menuLinks(page).filter({ hasText: /^홈$/ }).click()
    await expect(current).toHaveText(['홈'])
  })

  test('넓은 머리글(901px~)은 로그인한 사용자(긴 이메일)의 항목과 테마 버튼까지 한 줄에 들어간다', async ({ page, mock }) => {
    await mock.loginAs(LONG_EMAIL_USER)
    await page.goto('/rooms')
    await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
    await expect(siteHeader(page).getByRole('button', { name: '로그아웃' })).toBeVisible()
    for (const width of [901, 1024, 1100, 1280]) {
      await page.setViewportSize({ width, height: 700 })
      await expect(menuButton(page)).toHaveCount(0)
      const header = (await siteHeader(page).boundingBox())!
      expect(header.height, `머리글 높이 ${width}`).toBeLessThanOrEqual(56)
      const items = [
        themeButton(page),
        siteHeader(page).getByRole('button', { name: '오디오 설정' }),
        siteHeader(page).getByRole('link', { name: '프로필' }),
        siteHeader(page).getByRole('button', { name: '로그아웃' }),
        menuLinks(page).filter({ hasText: '노래방(데모)' }),
      ]
      if (width > 1100) items.push(siteHeader(page).getByText(LONG_EMAIL_USER.email, { exact: true }))
      for (const item of items) {
        await expect(item, `${width}px`).toBeInViewport({ ratio: 1 })
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
    }
  })

  // 요금제를 모를 때의 이름표("요금제 확인 중"·"요금제 확인 안 됨")는 요금제 이름보다 길다 — 테마 버튼이 생긴 빠듯한 폭에서도 한 줄이어야 한다
  for (const [state, badge] of [
    ['기다리는 중', '요금제 확인 중'],
    ['못 받음', '요금제 확인 안 됨'],
  ] as const) {
    test(`넓은 머리글(901~1100px): 요금제를 모를 때(${state})의 이름표 "${badge}"도 한 줄에 들어간다`, async ({ page, mock, consoleErrors }) => {
      consoleErrors.allow(/status of 500.*\/api\/payment\/subscription/)
      mock.api.on('GET /api/payment/subscription', (_call, route) =>
        state === '못 받음'
          ? route.fulfill({ status: 500, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify({ success: false, error: '오류' }) })
          : new Promise<void>(() => {}),
      )
      await mock.loginAs(LONG_EMAIL_USER)
      await page.goto('/rooms')
      await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
      const planBadge = siteHeader(page).locator('a[href="/pricing"]')
      await expect(planBadge).toHaveText(badge)
      for (const width of [901, 960, 1024, 1100]) {
        await page.setViewportSize({ width, height: 700 })
        await expect(menuButton(page)).toHaveCount(0)
        expect((await siteHeader(page).boundingBox())!.height, `머리글 높이 ${width}`).toBeLessThanOrEqual(56)
        // 이름표 글자가 줄바꿈되거나 잘리지 않는다
        const fit = await planBadge.evaluate((el) => ({ clipped: el.scrollWidth > el.clientWidth, height: el.getBoundingClientRect().height }))
        expect(fit.clipped, `이름표 잘림 ${width}`).toBe(false)
        expect(fit.height, `이름표 한 줄 ${width}`).toBeLessThanOrEqual(44)
        for (const item of [
          planBadge,
          themeButton(page),
          siteHeader(page).getByRole('button', { name: '오디오 설정' }),
          siteHeader(page).getByRole('link', { name: '프로필' }),
          siteHeader(page).getByRole('button', { name: '로그아웃' }),
          menuLinks(page).filter({ hasText: '노래방(데모)' }),
        ]) {
          await expect(item, `${width}px`).toBeInViewport({ ratio: 1 })
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        expect(overflow, `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      }
    })
  }

  test('키보드: 머리글은 서비스 이름 → 메뉴 → 오디오 설정 → 로그인 순서이고 포커스 선이 보인다', async ({ page }) => {
    await page.setViewportSize(PC)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    // 순서를 보는 시험이다 — 대신 선 버튼이 바뀌는 순간(아래 "조각을 붙잡은 채" 시험이 본다)과 겹치지 않게
    await headerPartsReady(page)
    const order: string[] = []
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab')
      order.push(await page.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()))
    }
    expect(order).toEqual(['IndigoMuseWeb', '홈', '합주실', '녹음', 'Mix Lab', '커뮤니티', '노래방(데모)', '테마', '오디오 설정', '로그인'])
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)
    expect(outline).toBe('solid')
  })

  test('목록의 줄: 끝의 입장 표시를 눌러도 그 방으로 들어가고, 키보드 포커스 선은 줄 전체에 그려진다', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [] })
    await page.setViewportSize(PC)
    await page.goto('/rooms')
    const row = roomRow(page, ROCK_ROOM.title)
    await expect(row).toBeVisible()
    // 키보드로 옮겨 온 포커스(:focus-visible)
    await roomLink(page, ROCK_ROOM.title).focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(roomLink(page, ROCK_ROOM.title)).toBeFocused()
    const ring = await roomLink(page, ROCK_ROOM.title).evaluate((el) => {
      const after = getComputedStyle(el, '::after')
      return { style: after.outlineStyle, width: Math.round(parseFloat(after.width)), row: Math.round(el.closest('li')!.getBoundingClientRect().width) }
    })
    expect(ring.style).toBe('solid')
    expect(ring.width).toBe(ring.row)
    // 입장 표시는 장식이고 그 위를 방 이름 링크가 덮는다 — 그 자리를 누른다
    const enter = (await row.getByText('입장', { exact: true }).boundingBox())!
    await page.mouse.click(enter.x + enter.width / 2, enter.y + enter.height / 2)
    await expect(page).toHaveURL(new RegExp(`/rooms/${ROCK_ROOM.id}$`))
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
  })
})

test.describe('테마 고르기: 로그인하지 않아도 머리글에서 (P2-42)', () => {
  const html = (page: Page) => page.locator('html')
  const radiogroupIn = (scope: ReturnType<typeof siteMenu>) => scope.getByRole('radiogroup')

  test('넓은 머리글: 마우스로 골라 바로 바뀌고 새로고침해도 남는다. Esc·바깥 누르기로 닫히고 포커스는 테마 버튼으로', async ({ page }) => {
    await page.setViewportSize(PC)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    await expect(html(page)).toHaveAttribute('data-theme', 'dark')
    // 로그인 전에도 오디오 설정 바로 앞에 있다
    await expect(siteHeader(page).getByRole('link', { name: '로그인' })).toBeVisible()
    await themeButton(page).click()
    const popup = themePopup(page)
    await expect(popup).toBeVisible()
    await expect(popup.getByRole('radio')).toHaveText(['시스템 설정', '다크', '라이트'])
    await expect(chosenTheme(popup)).toHaveText(['시스템 설정'])
    await expect(themeChoice(popup, '시스템 설정')).toBeFocused()

    await themeChoice(popup, '라이트').click()
    await expect(html(page)).toHaveAttribute('data-theme', 'light')
    await expect(chosenTheme(popup)).toHaveText(['라이트'])
    await expect(popup, '고른 뒤에도 열려 있다').toBeVisible()

    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    await expect(themeButton(page)).toBeFocused()

    await themeButton(page).click()
    await expect(popup).toBeVisible()
    // 본문 왼쪽의 빈 곳(본문 폭 1040px 바깥)
    await page.mouse.click(20, 400)
    await expect(popup).toHaveCount(0)
    await expect(themeButton(page)).toBeFocused()

    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    await expect(html(page)).toHaveAttribute('data-theme', 'light')
    expect(await page.evaluate(() => localStorage.getItem('band.theme'))).toBe('light')
    await themeButton(page).click()
    await expect(chosenTheme(themePopup(page))).toHaveText(['라이트'])
  })

  test('넓은 머리글: 키보드로 열면 고른 항목에 포커스, 화살표로 옮기며 고르고 Esc로 닫으면 버튼으로 돌아온다', async ({ page }) => {
    await page.setViewportSize(PC)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    await headerPartsReady(page)
    await themeButton(page).focus()
    await page.keyboard.press('Enter')
    const popup = themePopup(page)
    await expect(themeChoice(popup, '시스템 설정')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(themeChoice(popup, '다크')).toBeFocused()
    await expect(chosenTheme(popup)).toHaveText(['다크'])
    await page.keyboard.press('ArrowDown')
    await expect(html(page)).toHaveAttribute('data-theme', 'light')
    await page.keyboard.press('ArrowDown')
    await expect(chosenTheme(popup), '끝에서 처음으로 돈다').toHaveText(['시스템 설정'])
    // 묶음 안의 Tab 자리는 고른 항목 하나 — Tab은 팝업 밖으로 나가 팝업을 닫는다
    await page.keyboard.press('Escape')
    await expect(popup).toHaveCount(0)
    await expect(themeButton(page)).toBeFocused()
  })

  test('머리글 팝업·메뉴 패널·프로필 탭이 같은 값을 보이고 서로 바로 따라온다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PC)
    await page.goto('/profile?tab=theme')
    const profile = page.getByRole('radiogroup', { name: '화면 테마' })
    await expect(profile).toBeVisible()
    await themeButton(page).click()
    const popup = themePopup(page)
    await themeChoice(popup, '라이트').click()
    await expect(chosenTheme(profile)).toHaveText(['라이트'])
    // 프로필에서 고르면 팝업(닫혔다 다시 연)도 그 값이다
    await themeChoice(profile, '다크').click()
    await expect(popup).toHaveCount(0)
    await themeButton(page).click()
    await expect(chosenTheme(popup)).toHaveText(['다크'])
    await page.keyboard.press('Escape')

    // 좁은 머리글의 메뉴 패널: 같은 값, 고르면 프로필이 따라오고 메뉴는 열린 채다
    await page.setViewportSize(PHONE)
    await openSiteMenu(page)
    const row = siteMenu(page).getByRole('radiogroup', { name: '테마' })
    await expect(chosenTheme(row)).toHaveText(['다크'])
    await themeChoice(row, '시스템 설정').click()
    await expect(chosenTheme(profile)).toHaveText(['시스템 설정'])
    await expect(siteMenu(page)).toBeVisible()
    await expect(html(page)).toHaveAttribute('data-theme', 'dark')
  })

  test('좁은 머리글(320~900px): 메뉴 패널의 테마 한 줄은 셋이 화면 안에 보이고 44px, 가로로 넘치지 않는다', async ({ page }) => {
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    for (const width of [320, 360, 390, 768, 900]) {
      await page.setViewportSize({ width, height: 700 })
      await expect(themeButton(page), `${width}px — 줄에는 테마 버튼이 없다`).toHaveCount(0)
      await openSiteMenu(page)
      const row = radiogroupIn(siteMenu(page))
      await row.scrollIntoViewIfNeeded()
      for (const choice of await row.getByRole('radio').all()) {
        await expect(choice, `${width}px`).toBeInViewport({ ratio: 1 })
        const box = (await choice.boundingBox())!
        expect(box.height, `${width}px 높이`).toBeGreaterThanOrEqual(44)
        expect(box.width, `${width}px 폭`).toBeGreaterThanOrEqual(44)
      }
      // 글자가 잘리지 않는다
      for (const choice of await row.getByRole('radio').all()) {
        expect(await choice.evaluate((el) => { const label = el.querySelector('span')!; return label.scrollWidth <= label.clientWidth }), `${width}px 글자 잘림`).toBe(true)
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      await page.keyboard.press('Escape')
    }
  })
})

/** 머리글의 지연 조각(headerParts)을 붙잡아 둔다 — 돌려받은 함수를 부르면 풀린다. 그동안 머리글에는 대신 선 버튼(data-placeholder)이 있다 */
async function holdHeaderParts(page: Page): Promise<() => void> {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/assets\/headerParts-[^/]+\.js$/, async (route) => {
    await gate
    await route.fallback()
  })
  return release
}

test.describe('지연 조각을 붙잡은 채: 대신 선 버튼의 포커스와 누름 (#287 리뷰 M-1)', () => {
  const placeholder = (page: Page) => siteHeader(page).locator('[data-placeholder]')
  const CASES = [
    { name: '넓은 머리글의 테마 버튼', viewport: PC, button: themeButton, popup: themePopup },
    { name: '좁은 머리글의 메뉴 버튼', viewport: PHONE, button: menuButton, popup: siteMenu },
  ] as const

  for (const { name, viewport, button, popup } of CASES) {
    test(`${name}: 키보드 포커스가 있는 채 조각이 오면 포커스는 바뀐 진짜 버튼에 있다(열리지는 않는다)`, async ({ page }) => {
      await page.setViewportSize(viewport)
      const release = await holdHeaderParts(page)
      await page.goto('/rooms')
      await expect(roomRows(page).first()).toBeVisible()
      await expect(placeholder(page)).toHaveCount(1)
      // 키보드로 그 버튼까지 간다(서비스 이름부터 Tab)
      await siteHeader(page).getByRole('link', { name: /^IndigoMuse/ }).focus()
      for (let i = 0; i < 10 && !(await button(page).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
      await expect(button(page)).toBeFocused()
      release()
      await headerPartsReady(page)
      await expect(button(page)).toBeFocused()
      await expect(button(page)).toHaveAttribute('aria-expanded', 'false')
      await expect(popup(page)).toHaveCount(0)
      // 진짜 버튼이다: Enter로 열린다
      await page.keyboard.press('Enter')
      await expect(popup(page)).toBeVisible()
    })

    test(`${name}: 받기 전에 마우스로 누른 것은 받는 대로 열리고 포커스는 팝업 안에 있다`, async ({ page }) => {
      await page.setViewportSize(viewport)
      const release = await holdHeaderParts(page)
      await page.goto('/rooms')
      await expect(roomRows(page).first()).toBeVisible()
      await expect(placeholder(page)).toHaveCount(1)
      await button(page).click()
      await expect(popup(page)).toHaveCount(0)
      release()
      await expect(popup(page)).toBeVisible()
      await expect.poll(() => popup(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
    })

    test(`${name}: 받기 전에 Enter로 누른 것도 받는 대로 열린다`, async ({ page }) => {
      await page.setViewportSize(viewport)
      const release = await holdHeaderParts(page)
      await page.goto('/rooms')
      await expect(roomRows(page).first()).toBeVisible()
      await expect(placeholder(page)).toHaveCount(1)
      await button(page).focus()
      await page.keyboard.press('Enter')
      release()
      await expect(popup(page)).toBeVisible()
      await expect.poll(() => popup(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
    })
  }

  test('폭이 900px을 넘나들면 열린 팝업·메뉴 안의 포커스는 그 폭의 버튼으로 간다 (#287 리뷰 L-2)', async ({ page }) => {
    await page.setViewportSize(PC)
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    await headerPartsReady(page)
    await themeButton(page).click()
    await expect(themePopup(page)).toBeVisible()
    await page.setViewportSize(PHONE)
    await expect(menuButton(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(siteMenu(page)).toBeVisible()
    await page.setViewportSize(PC)
    await expect(themeButton(page)).toBeFocused()
  })
})

test.describe('낮은 화면(320×568)의 메뉴 패널: 로그인·로그아웃에 닿는다 (#287 리뷰 M-2)', () => {
  const more = (page: Page) => siteMenu(page).getByTestId('menu-more')

  test('로그인 전: 로그인이 스크롤 없이 보이고, 아래의 테마 줄은 "더 있음" 표시를 보고 내려 누른다', async ({ page }) => {
    await page.setViewportSize(PHONE_SMALL)
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    await openSiteMenu(page)
    const signIn = siteMenu(page).getByRole('link', { name: '로그인' })
    await expect(signIn).toBeInViewport({ ratio: 1 })
    // 패널 안에서 보이는 자리인지(패널 바닥보다 위)
    const panel = (await siteMenu(page).boundingBox())!
    const box = (await signIn.boundingBox())!
    expect(box.y + box.height, '로그인이 패널 안에 보인다').toBeLessThanOrEqual(panel.y + panel.height)
    // 테마 줄이 패널보다 아래로 넘치면 "더 있음" 표시가 보이고, 끝까지 내리면 사라진다
    const light = themeChoice(siteMenu(page).getByRole('radiogroup', { name: '테마' }), '라이트')
    const lightBox = (await light.boundingBox())!
    if (lightBox.y + lightBox.height > panel.y + panel.height) {
      await expect(more(page)).toBeVisible()
      await page.mouse.move(panel.x + panel.width / 2, panel.y + panel.height / 2)
      await page.mouse.wheel(0, 400)
      await expect(more(page)).toHaveCount(0)
    } else {
      await expect(more(page)).toHaveCount(0)
    }
    await light.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    // 진짜 누르기로 로그인
    await page.mouse.move(panel.x + panel.width / 2, panel.y + panel.height / 2)
    await page.mouse.wheel(0, -1000)
    await expect(signIn).toBeInViewport({ ratio: 1 })
    const at = (await signIn.boundingBox())!
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
    await expect(page).toHaveURL(/\/auth$/)
  })

  test('로그인 후: 로그아웃은 패널 바닥의 "더 있음" 표시를 보고 내려 누른다(마우스 휠), 끝까지 내리면 표시가 사라진다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONE_SMALL)
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    await openSiteMenu(page)
    const signOut = siteMenu(page).getByRole('button', { name: '로그아웃' })
    await signOut.waitFor()
    const panel = (await siteMenu(page).boundingBox())!
    const hidden = (await signOut.boundingBox())!
    expect(hidden.y + hidden.height, '320×568에서는 로그아웃이 처음에 가려져 있다(이 시험의 전제)').toBeGreaterThan(panel.y + panel.height)
    await expect(more(page)).toBeVisible()
    await page.mouse.move(panel.x + panel.width / 2, panel.y + panel.height / 2)
    await page.mouse.wheel(0, 1000)
    await expect(more(page)).toHaveCount(0)
    const box = (await signOut.boundingBox())!
    expect(box.y + box.height, '내리면 로그아웃이 패널 안에 보인다').toBeLessThanOrEqual(panel.y + panel.height)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect(siteHeader(page).getByRole('button', { name: '메뉴' })).toHaveAttribute('aria-expanded', 'false')
    await openSiteMenu(page)
    await expect(siteMenu(page).getByRole('link', { name: '로그인' })).toBeVisible()
  })
})
