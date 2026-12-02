/**
 * 앱 틀(사이트 머리글·바닥글)과 그 안의 홈·합주실 목록 (UI 개편 3단계 a).
 * 시각 기준은 미리보기(/dev/shell — 서버 없이 가짜 값으로 그린다)로 찍는다: 실제 틀은 화면을 다 옮길 때까지 항상 다크라
 * 라이트는 미리보기에서만 볼 수 있다. PC 1200×700, 휴대폰 390×780. 기준 갱신 방법은 visual.e2e.ts 머리말과 같다.
 * 실제 화면에서의 동작(목록 데이터·장르·입장·로그인)은 rooms·home-auth·mobile-layout 스펙이 본다.
 */
import type { Page } from '@playwright/test'
import { ALICE, ROCK_ROOM } from './fixtures'
import { menuButton, menuLinks, openSiteMenu, roomLink, roomRow, roomRows, siteFooter, siteHeader, siteMenu } from './screens'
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

  test('넓은 머리글(901px~)은 로그인한 사용자의 항목까지 한 줄에 들어간다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.goto('/rooms')
    await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
    for (const width of [901, 1024, 1100, 1280]) {
      await page.setViewportSize({ width, height: 700 })
      await expect(menuButton(page)).toHaveCount(0)
      const header = (await siteHeader(page).boundingBox())!
      expect(header.height, `머리글 높이 ${width}`).toBeLessThanOrEqual(56)
      for (const item of [siteHeader(page).getByRole('link', { name: '프로필' }), siteHeader(page).getByRole('button', { name: '로그아웃' }), menuLinks(page).filter({ hasText: '노래방(데모)' })]) {
        await expect(item, `${width}px`).toBeInViewport({ ratio: 1 })
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
    }
  })

  test('키보드: 머리글은 서비스 이름 → 메뉴 → 오디오 설정 → 로그인 순서이고 포커스 선이 보인다', async ({ page }) => {
    await page.setViewportSize(PC)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    const order: string[] = []
    for (let i = 0; i < 9; i++) {
      await page.keyboard.press('Tab')
      order.push(await page.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()))
    }
    expect(order).toEqual(['IndigoMuseWeb', '홈', '합주실', '녹음', 'Mix Lab', '커뮤니티', '노래방(데모)', '오디오 설정', '로그인'])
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
