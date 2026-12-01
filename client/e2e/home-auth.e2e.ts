import { ALICE } from './fixtures'
import { siteHeader } from './screens'
import { expect, test } from './test'

test('홈 화면이 렌더되고 합주실로 이동할 수 있다', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: '온라인 합주실' })).toBeVisible()
  await expect(page.getByRole('link', { name: '로그인' })).toBeVisible()

  await page.getByRole('link', { name: '합주실 열기' }).click()
  await expect(page).toHaveURL(/\/rooms$/)
  await expect(page.getByRole('heading', { name: '합주실 찾기' })).toBeVisible()
})

test('로그인: 틀린 비밀번호는 오류, 맞는 비밀번호는 세션 생성 후 홈으로', async ({ page, mock, consoleErrors }) => {
  // 틀린 비밀번호 → 가짜 Auth가 400 (브라우저가 실패 응답을 콘솔에 남긴다)
  consoleErrors.allow(/Failed to load resource: the server responded with a status of 400.*\/auth\/v1\/token/)

  await page.goto('/auth')
  await page.getByPlaceholder('you@example.com').fill(ALICE.email)
  await page.getByPlaceholder('8자 이상 입력').fill('wrong-password')
  await page.locator('form.auth-form').getByRole('button', { name: '로그인' }).click()
  await expect(page.getByText('Invalid login credentials')).toBeVisible()
  await expect(page).toHaveURL(/\/auth$/)

  await page.getByPlaceholder('8자 이상 입력').fill(ALICE.password)
  await page.locator('form.auth-form').getByRole('button', { name: '로그인' }).click()

  // 돌아갈 곳(state.from)이 없으면 합주실 목록으로 (PR #22 리뷰 L-2: 기본 복귀 경로 /rooms 유지)
  await expect(page).toHaveURL(/\/rooms$/)
  await expect(siteHeader(page).getByText(ALICE.email, { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '로그아웃' })).toBeVisible()

  // 세션이 저장돼 새로고침 후에도 유지되고, 서버 API에는 Bearer 토큰으로 본인 확인이 간다
  await page.reload()
  await expect(siteHeader(page).getByText(ALICE.email, { exact: true })).toBeVisible()
  await expect.poll(() => mock.api.callsTo('GET', '/api/payment/subscription').map(c => c.userId)).toContain(ALICE.id)

  // 로그아웃
  await page.getByRole('button', { name: '로그아웃' }).click()
  await expect(siteHeader(page).getByRole('link', { name: '로그인' })).toBeVisible()
  await expect(page.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
})
