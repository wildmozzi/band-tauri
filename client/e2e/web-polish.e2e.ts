/**
 * P3-12 웹 점검 발견 사항(ego-browser, 2026-11-10) 회귀 테스트.
 * 번호는 docs/BACKLOG.md P3-12 행의 ①~⑪.
 */
import type { Page } from '@playwright/test'
import { ALICE, BOB, GUITAR_POST, ROCK_ROOM } from './fixtures'
import { mainNav, siteFooter, signInForm, siteHeader } from './screens'
import { expect, test } from './test'

/** 렌더 중 navigate() 호출 시 React Router가 남기는 경고를 모은다 (⑥) */
function collectNavigateWarnings(page: Page): string[] {
  const warnings: string[] = []
  page.on('console', msg => {
    if (msg.type() === 'warning' && /navigate\(\)/.test(msg.text())) warnings.push(msg.text())
  })
  return warnings
}

test.describe('탭 제목·서비스명 (①②)', () => {
  test('라우트마다 IndigoMuse 탭 제목, 이전 이름(BandSpace)과 템플릿 제목이 없다', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveTitle('IndigoMuse — 온라인 합주실')
    await expect(siteHeader(page).getByRole('link', { name: /^IndigoMuse/ })).toHaveAttribute('href', '/')
    await expect(siteFooter(page)).toContainText('IndigoMuse')
    await expect(page.locator('body')).not.toContainText('BandSpace')

    await mainNav(page).getByRole('link', { name: '합주실' }).click()
    await expect(page).toHaveTitle('IndigoMuse — 합주실')
    await mainNav(page).getByRole('link', { name: '커뮤니티' }).click()
    await expect(page).toHaveTitle('IndigoMuse — 커뮤니티')

    await page.goto('/auth')
    await expect(page).toHaveTitle('IndigoMuse — 로그인')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('IndigoMuse')
    await expect(page.locator('body')).not.toContainText('BandSpace')
  })
})

test.describe('홈 문구 (③④)', () => {
  test('근거 없는 수치·리전·경쟁사명이 없고 사실만 적는다', async ({ page }) => {
    await page.goto('/')
    const body = page.locator('body')
    await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
    for (const banned of [/18\s*ms/, /3\s*지역/, /KR · JP · US/, /서울 · 도쿄 · LA/, /20ms 이하/, /SYNCROOM/i]) {
      await expect(body).not.toContainText(banned)
    }
    const facts = page.getByRole('list', { name: '한눈에 보기' })
    await expect(facts).toContainText('최대 6명')
    await expect(facts).toContainText('웹 관람')
    // 배포본은 WASAPI만 — ASIO는 옵트인 빌드라 '지원'으로 단정하지 않는다 (PR #22 리뷰 M-1)
    await expect(body).not.toContainText(/ASIO\s*[·/]\s*WASAPI/)
    await expect(body).not.toContainText(/ASIO 지원(?! 예정)/)
    await expect(facts).toContainText('WASAPI 저지연(독점 모드) · ASIO 예정')
  })

  test('홈에 데스크톱 앱 다운로드 버튼 (VITE_DESKTOP_DOWNLOAD_URL)', async ({ page }) => {
    await page.goto('/')
    const download = page.getByRole('main').getByRole('link', { name: '데스크톱 앱 다운로드', exact: true })
    await expect(download).toHaveAttribute('href', 'https://download.e2e.test/band-desktop')
    await expect(download).toHaveAttribute('target', '_blank')
  })
})

test.describe('커뮤니티 목록 링크 (⑤)', () => {
  test('글 제목이 실제 링크라 새 탭으로 열 수 있고, 키보드로 이동한다', async ({ page }) => {
    await page.goto('/community')
    const link = page.getByRole('link', { name: GUITAR_POST.title }).first()
    await expect(link).toHaveAttribute('href', `/community/${GUITAR_POST.id}`)

    await link.focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/community/${GUITAR_POST.id}$`))
    await expect(page.getByRole('heading', { level: 1, name: GUITAR_POST.title })).toBeVisible()
  })

  test('글의 줄 빈 곳을 눌러도 상세로 가고, 좋아요는 이동하지 않는다', async ({ page }) => {
    await page.goto('/community')
    const like = page.getByTestId(`post-like-${GUITAR_POST.id}`)
    await like.click() // 비로그인 좋아요 → 로그인 안내(알림 줄)
    await expect(page.getByTestId('app-notices')).toContainText('좋아요를 누르려면 로그인이 필요합니다.')
    await expect(page).toHaveURL(/\/community$/)

    const card = page.getByRole('region', { name: '세션별 게시판' }).getByRole('listitem').filter({ has: like })
    const box = await card.boundingBox()
    if (!box) throw new Error('card not visible')
    await page.mouse.click(box.x + box.width - 8, box.y + box.height - 8)
    await expect(page).toHaveURL(new RegExp(`/community/${GUITAR_POST.id}$`))
  })
})

test.describe('렌더 중 navigate 제거 (⑥)', () => {
  test('비로그인 /profile → /auth, 경고 없음', async ({ page }) => {
    const warnings = collectNavigateWarnings(page)
    await page.goto('/profile')
    await expect(page).toHaveURL(/\/auth$/)
    await expect(signInForm(page)).toBeVisible()
    expect(warnings).toEqual([])
  })

  test('/payment(플랜 없음) → /pricing, 경고 없음', async ({ page }) => {
    const warnings = collectNavigateWarnings(page)
    await page.goto('/payment')
    await expect(page).toHaveURL(/\/pricing$/)
    expect(warnings).toEqual([])
  })

  test('로그인 상태로 /profile 직접 진입하면 프로필이 보인다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: '프로필 설정' })).toBeVisible()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(page).toHaveTitle('IndigoMuse — 프로필')
  })
})

test('없는 경로는 404 화면 (⑦)', async ({ page }) => {
  await page.goto('/no-such-page')
  await expect(page.getByRole('heading', { level: 1, name: '페이지를 찾을 수 없습니다' })).toBeVisible()
  await expect(page).toHaveTitle('IndigoMuse — 페이지를 찾을 수 없음')
  await page.getByRole('region', { name: '페이지를 찾을 수 없습니다' }).getByRole('link', { name: '홈으로' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('방 만들기: 최대 인원은 관람 포함, 연주자는 최대 6명이라고 안내한다 (⑧)', async ({ page, mock }) => {
  await mock.loginAs(ALICE)
  await page.goto('/rooms/create')
  const select = page.getByLabel('최대 인원 (관람 포함)')
  await expect(select).toHaveAccessibleDescription('연주자는 최대 6명이고, 나머지 인원은 관람으로 입장합니다. 로그인하지 않은 관람자는 빈자리가 있을 때만 들어옵니다.')
  await expect(select.locator('option:checked')).toHaveText('8명 (연주 6 + 관람 2)')
  await expect(select.locator('option').first()).toHaveText('2명 (모두 연주 가능)')
})

for (const viewport of [{ width: 1280, height: 720 }, { width: 1366, height: 600 }, { width: 1920, height: 1080 }]) {
  test(`합주실: 채팅 입력창이 스크롤 없이 첫 화면에 보인다 (⑨) ${viewport.width}×${viewport.height}`, async ({ page, mock }) => {
    await mock.loginAs(BOB) // 입력창은 로그인 사용자에게만 있다(P2-14c)
    await page.setViewportSize(viewport)
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
    const chat = page.getByRole('complementary', { name: '채팅' })
    await expect(chat.getByRole('textbox', { name: '메시지' })).toBeInViewport({ ratio: 1 })
    await expect(chat.getByRole('button', { name: '전송' })).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })
}

// 769~1024px에서도 채팅 칸이 옆에 보인다 — 예전(채팅을 숨긴 2열)에는 태블릿 관람자가 채팅을 볼 수도 쓸 수도 없었다 (P3-24)
test('합주실: 769~1024px에서도 내용 | 채팅 두 칸이 화면 안에 맞고 채팅 입력 자리가 보인다 (⑨, P3-24)', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 })
  await page.goto(`/rooms/${ROCK_ROOM.id}`)
  await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
  await expect(page.getByRole('complementary', { name: '채팅' }).getByRole('link', { name: '로그인' })).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  const overflow = await page.getByRole('complementary', { name: '채팅' }).evaluate((el) => el.getBoundingClientRect().bottom - window.innerHeight)
  expect(overflow).toBeLessThanOrEqual(1)
})

test.describe('결제 (⑩⑪)', () => {
  test('비로그인으로 결제 URL을 열면 로그인 후 그 결제 화면으로 돌아온다', async ({ page }) => {
    await page.goto('/payment?plan=pro')
    await expect(page).toHaveURL(/\/auth$/)
    await page.getByPlaceholder('you@example.com').fill(ALICE.email)
    await page.getByPlaceholder('8자 이상 입력').fill(ALICE.password)
    await signInForm(page).getByRole('button', { name: '로그인' }).click()
    await expect(page).toHaveURL(/\/payment\?plan=pro$/)
    await expect(page.getByRole('heading', { name: '결제하기' })).toBeVisible()
  })

  test('약관 체크박스는 접근 가능한 이름이 있고 키보드로 켤 수 있다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.goto('/payment?plan=standard')
    const agree = page.getByRole('checkbox', { name: /이용약관.*개인정보처리방침에 동의합니다/ })
    await expect(agree).not.toBeChecked()
    const pay = page.getByRole('button', { name: '₩2,900 결제하기' })
    await expect(pay).toBeDisabled()

    await agree.focus()
    await expect(agree).toBeFocused()
    await page.keyboard.press('Space')
    await expect(agree).toBeChecked()
    await expect(pay).toBeEnabled()
  })
})
