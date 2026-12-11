/**
 * 결제 흐름의 고친 문제들(실제 화면, 진짜 누르기):
 * - 무료로 내리기는 서버에 해지를 요청한 뒤 요금제를 다시 물어 그 답대로만 알린다(거절되면 확인 창 안에 이유, 여전히 유료면 사실대로)
 * - 요금제는 서버가 기준 — 저장해 둔 값보다 낮은 답이 오면 낮은 값, 답을 받기 전·못 받았을 때는 모름(버튼 꺼짐), 로그아웃하면 현재 플랜 표시 없음
 * - 주소의 ?plan= 은 요금제 목록과 대조(constructor·toString 등은 요금제가 아니다)
 * - 로그인 전에도 무료 플랜 길에 닿는다
 * - 가격은 서버 가격표에서 받아 보인다(요금제 → 결제 → 결제창 → 완료가 같은 금액)
 */
import type { Locator, Page } from '@playwright/test'
import { ALICE } from './fixtures'
import { signInForm, siteHeader } from './screens'
import type { MockBackend } from './mocks'
import { expect, test } from './test'

/** 마우스를 내렸다 올린다(진짜 누르기) */
async function press(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.up()
}
const card = (page: Page, name: string) => page.getByRole('article', { name })
/** 머리글의 내 요금제 이름표(요금제 화면으로 가는 링크) */
const planBadge = (page: Page) => siteHeader(page).locator('a[href="/pricing"]')
const confirmDialog = (page: Page) => page.getByRole('dialog', { name: '무료 플랜으로 변경할까요?' })
const CORS_JSON = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }

async function openPricingAs(page: Page, mock: { loginAs: (user: typeof ALICE) => Promise<void> }) {
  await mock.loginAs(ALICE)
  await page.goto('/pricing')
  await expect(siteHeader(page).getByText(ALICE.email, { exact: true })).toBeVisible()
}

test.describe('무료로 내리기', () => {
  test('Pro 사용자: 무료로 시작하기 → 확인 → 서버 해지 한 번 → 화면 안 안내, 새로고침해도 무료', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'pro')
    await openPricingAs(page, mock)
    await expect(planBadge(page)).toHaveText('Pro')
    await expect(card(page, 'Pro 플랜').getByRole('button', { name: '30일 연장' })).toBeEnabled()

    // 취소하면 서버에 보내지 않는다
    await press(page, page.getByRole('button', { name: '무료로 시작하기' }))
    await expect(confirmDialog(page)).toContainText('유료 구독 해지를 요청합니다.')
    await press(page, confirmDialog(page).getByRole('button', { name: '취소' }))
    await expect(confirmDialog(page)).toHaveCount(0)
    expect(mock.api.callsTo('POST', '/api/payment/change-plan')).toHaveLength(0)
    await expect(planBadge(page)).toHaveText('Pro')

    let alerts = 0
    page.on('dialog', (dialog) => {
      alerts++
      void dialog.dismiss()
    })
    await press(page, page.getByRole('button', { name: '무료로 시작하기' }))
    await press(page, confirmDialog(page).getByRole('button', { name: '무료 플랜으로 변경' }))
    const done = page.getByRole('status').filter({ hasText: '지금 요금제는 무료 플랜입니다.' })
    await expect(done).toBeInViewport()
    await expect(confirmDialog(page)).toHaveCount(0)
    // 포커스는 body가 아니라 결과 안내에 있다
    expect(await done.evaluate((notice) => document.activeElement !== document.body && document.activeElement!.contains(notice))).toBe(true)
    await expect(planBadge(page)).toHaveText('무료 플랜')
    await expect(card(page, '무료 플랜').getByRole('button', { name: '현재 플랜' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Pro 시작하기' })).toBeEnabled()
    expect(alerts).toBe(0)

    // 서버에는 본인 토큰으로 한 번, newPlan만
    const calls = mock.api.callsTo('POST', '/api/payment/change-plan')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({ method: 'POST', path: '/api/payment/change-plan', userId: ALICE.id, body: { newPlan: 'free' } })
    // 해지 뒤 요금제를 서버에 다시 물었다(해지 요청 다음의 구독 조회)
    const order = mock.api.calls.map((c) => `${c.method} ${c.path}`)
    expect(order.lastIndexOf('GET /api/payment/subscription')).toBeGreaterThan(order.indexOf('POST /api/payment/change-plan'))

    // 서버에서 바뀌었으므로 새로고침해도 무료다(예전에는 기기에서만 바뀌어 서버 답이 오면 Pro로 돌아갔다)
    await page.reload()
    await expect(planBadge(page)).toHaveText('무료 플랜')
    await expect(card(page, '무료 플랜').getByRole('button', { name: '현재 플랜' })).toBeDisabled()
  })

  test('서버가 거절하면 확인 창이 닫히지 않고 그 안에 이유가 보인다(alert 없음) — 요금제는 그대로, 그 자리에서 다시 시도할 수 있다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/status of 503.*\/api\/payment\/change-plan/)
    mock.api.setSubscriptions(ALICE.id, 'standard')
    let fail = true
    const succeed = mock.api.handler('POST /api/payment/change-plan')
    mock.api.on('POST /api/payment/change-plan', (call, route) =>
      fail
        ? route.fulfill({ status: 503, headers: CORS_JSON, body: JSON.stringify({ success: false, error: '결제 시스템을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.' }) })
        : succeed(call, route),
    )
    let alerts = 0
    page.on('dialog', (dialog) => {
      alerts++
      void dialog.dismiss()
    })
    await openPricingAs(page, mock)
    await expect(planBadge(page)).toHaveText('Standard')

    await press(page, page.getByRole('button', { name: '무료로 시작하기' }))
    await press(page, confirmDialog(page).getByRole('button', { name: '무료 플랜으로 변경' }))
    await expect(confirmDialog(page).getByRole('alert')).toHaveText('결제 시스템을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.')
    await expect(confirmDialog(page).getByRole('alert')).toBeInViewport()
    await expect(planBadge(page)).toHaveText('Standard')
    await expect(card(page, 'Standard 플랜').getByRole('button', { name: '30일 연장' })).toBeEnabled()
    expect(await page.evaluate((id) => localStorage.getItem(`userPlan_${id}`), ALICE.id)).toBe('standard')
    expect(alerts).toBe(0)

    fail = false
    await press(page, confirmDialog(page).getByRole('button', { name: '다시 시도' }))
    await expect(page.getByRole('status').filter({ hasText: '지금 요금제는 무료 플랜입니다.' })).toBeInViewport()
    await expect(confirmDialog(page)).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(planBadge(page)).toHaveText('무료 플랜')
    expect(mock.api.callsTo('POST', '/api/payment/change-plan')).toHaveLength(2)
  })

  // 서버는 새 결제 때 앞 구독을 끝내지 않고, 무료로 내리기는 가장 새 구독 하나만 해지하면서 늘 newPlan: 'free'로 답한다.
  // 예전: 그 답을 믿어 "무료 플랜으로 변경되었습니다"가 뜨고, 새로고침하면 다시 유료였다
  test('Standard → Pro로 올린 사용자(구독 둘): 한 번 내려도 서버가 Standard라고 하면 무료가 됐다고 하지 않는다 — 다시 내리면 무료', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'standard', 'pro')
    await openPricingAs(page, mock)
    await expect(planBadge(page)).toHaveText('Pro')

    await press(page, page.getByRole('button', { name: '무료로 시작하기' }))
    await press(page, confirmDialog(page).getByRole('button', { name: '무료 플랜으로 변경' }))
    const still = page.getByRole('alert').filter({ hasText: '남은 구독이 있어 지금 요금제는 Standard 플랜입니다.' })
    await expect(still).toBeInViewport()
    await expect(still).toContainText('다시 시도해 주세요.')
    await expect(page.getByRole('main')).not.toContainText('지금 요금제는 무료 플랜입니다.')
    await expect(page.getByRole('status')).toHaveCount(0)
    await expect(planBadge(page)).toHaveText('Standard')
    await expect(card(page, 'Standard 플랜').getByRole('button', { name: '30일 연장' })).toBeEnabled()
    expect(await page.evaluate((id) => localStorage.getItem(`userPlan_${id}`), ALICE.id)).toBe('standard')

    // 화면이 말한 그대로다: 새로고침해도 Standard
    await page.reload()
    await expect(planBadge(page)).toHaveText('Standard')

    // 다시 내리면 남은 구독이 해지돼 무료
    await press(page, page.getByRole('button', { name: '무료로 시작하기' }))
    await press(page, confirmDialog(page).getByRole('button', { name: '무료 플랜으로 변경' }))
    await expect(page.getByRole('status').filter({ hasText: '지금 요금제는 무료 플랜입니다.' })).toBeInViewport()
    await expect(planBadge(page)).toHaveText('무료 플랜')
    await page.reload()
    await expect(planBadge(page)).toHaveText('무료 플랜')
    expect(mock.api.callsTo('POST', '/api/payment/change-plan')).toHaveLength(2)
  })
})

test.describe('요금제는 서버가 기준', () => {
  // 예전: 저장 값이 없는 유료 사용자는 서버 답 전에 '무료'로 보여, 무료가 "현재 플랜"이고 자기 요금제의 "시작하기"가 켜져 있었다
  test('서버 답을 기다리는 동안은 요금제를 모른다 — 현재 플랜 표시가 없고 버튼이 꺼져 있으며, 결제 화면도 결제 버튼을 내놓지 않는다', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'pro')
    const answer = mock.api.handler('GET /api/payment/subscription')
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    mock.api.on('GET /api/payment/subscription', async (call, route) => {
      await held
      return answer(call, route)
    })
    await openPricingAs(page, mock)
    await expect(planBadge(page)).toHaveText('요금제 확인 중')
    await expect(page.getByRole('button', { name: '현재 플랜' })).toHaveCount(0)
    for (const name of ['무료로 시작하기', 'Standard 시작하기', 'Pro 시작하기']) await expect(page.getByRole('button', { name })).toBeDisabled()
    await expect(card(page, 'Pro 플랜')).toContainText('내 요금제를 확인하는 중입니다.')

    // 주소로 결제 화면을 바로 열어도 결제를 시작할 수 없다(앱 안 이동 — 기다리는 요청이 그대로다)
    await page.evaluate(() => {
      window.history.pushState({}, '', '/payment?plan=pro')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(page.getByRole('status').filter({ hasText: '내 요금제를 확인하는 중' })).toBeVisible()
    await expect(page.getByRole('button', { name: /결제하기/ })).toHaveCount(0)
    await press(page, page.getByRole('link', { name: '요금제로 돌아가기' }))
    await expect(page).toHaveURL(/\/pricing$/)

    release()
    await expect(planBadge(page)).toHaveText('Pro')
    await expect(card(page, 'Pro 플랜').getByRole('button', { name: '30일 연장' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Standard 예약' })).toBeEnabled()
    expect(mock.api.callsTo('POST', '/api/payment/orders')).toHaveLength(0)
  })

  test('서버 답을 받지 못하면 무료로 치지 않는다 — 안내와 다시 확인, 버튼은 꺼져 있고, 다시 확인하면 요금제가 보인다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/status of 500.*\/api\/payment\/subscription/)
    mock.api.setSubscriptions(ALICE.id, 'standard')
    // 저장해 둔 값이 있어도 답을 받지 못했으면 보이지 않는다
    await page.addInitScript((id) => localStorage.setItem(`userPlan_${id}`, 'free'), ALICE.id)
    const answer = mock.api.handler('GET /api/payment/subscription')
    let fail = true
    mock.api.on('GET /api/payment/subscription', (call, route) =>
      fail ? route.fulfill({ status: 500, headers: CORS_JSON, body: JSON.stringify({ success: false, error: '구독 정보 조회 중 오류가 발생했습니다.' }) }) : answer(call, route),
    )
    await openPricingAs(page, mock)
    const failed = page.getByRole('alert').filter({ hasText: '내 요금제를 확인하지 못해 요금제를 바꿀 수 없습니다.' })
    await expect(failed).toBeInViewport()
    await expect(planBadge(page)).toHaveText('요금제 확인 안 됨')
    await expect(page.getByRole('button', { name: '현재 플랜' })).toHaveCount(0)
    for (const name of ['무료로 시작하기', 'Standard 시작하기', 'Pro 시작하기']) await expect(page.getByRole('button', { name })).toBeDisabled()

    fail = false
    await press(page, failed.getByRole('button', { name: '다시 확인' }))
    await expect(planBadge(page)).toHaveText('Standard')
    await expect(card(page, 'Standard 플랜').getByRole('button', { name: '30일 연장' })).toBeEnabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('저장해 둔 값이 Pro여도 서버가 무료라고 하면 무료로 보이고 저장 값도 바뀐다', async ({ page, mock }) => {
    await page.addInitScript((id) => localStorage.setItem(`userPlan_${id}`, 'pro'), ALICE.id)
    await openPricingAs(page, mock)
    await expect(planBadge(page)).toHaveText('무료 플랜')
    await expect(card(page, '무료 플랜').getByRole('button', { name: '현재 플랜' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Pro 시작하기' })).toBeEnabled()
  })

  test('로그아웃하면 앞 사용자의 요금제가 남지 않는다 — 현재 플랜 표시가 없고 세 버튼이 모두 켜진다', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'pro')
    await openPricingAs(page, mock)
    await expect(card(page, 'Pro 플랜').getByRole('button', { name: '30일 연장' })).toBeEnabled()

    await press(page, page.getByRole('button', { name: '로그아웃' }))
    await expect(siteHeader(page).getByRole('link', { name: '로그인' })).toBeVisible()
    // 로그아웃은 홈으로 간다 — 새로고침 없이 뒤로가기로 요금제 화면에 돌아온다(앱 상태가 그대로 남는 길)
    await page.goBack()
    await expect(page).toHaveURL(/\/pricing$/)
    await expect(card(page, 'Pro 플랜')).toContainText('₩6,900 / 30일')
    await expect(page.getByRole('button', { name: '현재 플랜' })).toHaveCount(0)
    for (const name of ['무료로 시작하기', 'Standard 시작하기', 'Pro 시작하기']) await expect(page.getByRole('button', { name })).toBeEnabled()
  })
})

test.describe('주소의 요금제 값', () => {
  // 예전: PLAN_INFO['constructor']가 참이라 검사를 통과 → TypeError(toLocaleString)로 화면이 깨졌다. consoleErrors가 예외를 잡는다
  for (const plan of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'free']) {
    test(`/payment?plan=${plan} 은 깨지지 않고 요금제 화면으로 간다`, async ({ page, mock }) => {
      await mock.loginAs(ALICE)
      await page.goto(`/payment?plan=${plan}`)
      await expect(page).toHaveURL(/\/pricing$/)
      await expect(page.getByRole('heading', { level: 1, name: '합주의 새로운 경험을 시작하세요' })).toBeVisible()
      await expect(card(page, 'Standard 플랜')).toContainText('₩2,900 / 30일')
      expect(mock.api.callsTo('POST', '/api/payment/orders')).toHaveLength(0)
    })
  }
})

test.describe('로그인 전 무료 플랜', () => {
  test('무료로 시작하기가 켜져 있고 → 로그인 화면 → 로그인하면 합주실 목록(무료 플랜)으로', async ({ page, mock }) => {
    await page.goto('/pricing')
    await expect(page.getByRole('button', { name: '현재 플랜' })).toHaveCount(0)
    const free = page.getByRole('button', { name: '무료로 시작하기' })
    await expect(free).toBeEnabled()
    await press(page, free)
    await expect(page).toHaveURL(/\/auth$/)

    await page.getByPlaceholder('you@example.com').fill(ALICE.email)
    await page.getByPlaceholder('8자 이상 입력').fill(ALICE.password)
    await press(page, signInForm(page).getByRole('button', { name: '로그인' }))
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(planBadge(page)).toHaveText('무료 플랜')
    // 무료 플랜을 고른 것만으로는 서버의 요금제를 건드리지 않는다
    expect(mock.api.callsTo('POST', '/api/payment/change-plan')).toHaveLength(0)
    expect(mock.api.callsTo('POST', '/api/payment/orders')).toHaveLength(0)
  })
})

test.describe('가격은 서버 가격표', () => {
  test('서버 가격이 다르면 요금제 · 결제 · 결제창 · 완료 화면이 모두 그 금액이다', async ({ page, mock }) => {
    mock.api.setPlanPrices({ standard: 3300, pro: 9900 })
    mock.api.on('POST /api/payment/confirm', (_call, route) => route.fulfill({ status: 200, headers: CORS_JSON, body: JSON.stringify({ success: true }) }))
    await openPricingAs(page, mock)
    await expect(card(page, '무료 플랜')).toContainText('₩0')
    await expect(card(page, '무료 플랜')).not.toContainText('/ 30일')
    await expect(card(page, 'Standard 플랜')).toContainText('₩3,300 / 30일')
    await expect(card(page, 'Pro 플랜')).toContainText('₩9,900 / 30일')
    await expect(page.getByRole('main')).not.toContainText('2,900')

    await press(page, page.getByRole('button', { name: 'Standard 시작하기' }))
    const pay = page.getByRole('button', { name: '₩3,300 결제하기' })
    await expect(pay).toBeDisabled()
    await press(page, page.getByText('이용약관 및 개인정보처리방침에 동의합니다.'))
    await press(page, pay)

    // 결제창(스텁)에는 서버 주문 금액, 완료 화면에는 서버가 승인한 금액
    await expect(page).toHaveURL(/\/payment\/success\?planType=standard&paymentKey=pk_e2e_test&orderId=order_e2e_standard_1&amount=3300$/)
    await expect(page.getByRole('heading', { name: '결제가 완료되었습니다!' })).toBeVisible()
    await expect(page.getByRole('main')).toContainText('결제 금액₩3,300 / 30일')
    expect(mock.api.callsTo('POST', '/api/payment/confirm')[0]).toMatchObject({ body: { amount: 3300, planType: 'standard' } })
    // 가격표는 요금제 → 결제 화면으로 넘어가도 한 번만 받는다
    expect(mock.api.callsTo('GET', '/api/payment/plans')).toHaveLength(1)
  })

  test('가격표를 못 받으면 요금제는 안내 + 다시 시도, 결제 화면은 결제 버튼을 내놓지 않는다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/status of 500.*\/api\/payment\/plans/)
    const plans = mock.api.handler('GET /api/payment/plans')
    let fail = true
    mock.api.on('GET /api/payment/plans', (call, route) =>
      fail ? route.fulfill({ status: 500, headers: CORS_JSON, body: JSON.stringify({ success: false }) }) : plans(call, route),
    )
    await mock.loginAs(ALICE)
    await page.goto('/payment?plan=pro')
    const failed = page.getByRole('alert').filter({ hasText: '요금제 가격을 불러오지 못해 결제를 진행할 수 없습니다.' })
    await expect(failed).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: /결제하기/ })).toHaveCount(0)

    await press(page, page.getByRole('link', { name: '요금제로 돌아가기' }))
    await expect(page).toHaveURL(/\/pricing$/)
    await expect(page.getByRole('alert').filter({ hasText: '요금제 가격을 불러오지 못했습니다.' })).toBeVisible()
    await expect(card(page, 'Pro 플랜')).toContainText('— / 30일')

    fail = false
    await press(page, page.getByRole('button', { name: '다시 시도' }))
    await expect(card(page, 'Pro 플랜')).toContainText('₩6,900 / 30일')
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(mock.api.callsTo('POST', '/api/payment/orders')).toHaveLength(0)
  })

  // 오프라인(데스크톱 앱은 화면 파일이 로컬이라 화면은 뜬다): 예전에는 요청을 멈춰 두어 가격이 끝없이 "받는 중"이고 다시 시도도 나갈 길도 없었다
  test('오프라인이면 받는 중으로 멈추지 않고 실패 안내 + 다시 시도, 결제 화면에는 요금제로 돌아가기가 있다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource: net::ERR_FAILED.*\/api\/payment\/plans|Failed to fetch|Load failed/)
    const plans = mock.api.handler('GET /api/payment/plans')
    let offline = true
    mock.api.on('GET /api/payment/plans', (call, route) => (offline ? route.abort() : plans(call, route)))
    await mock.loginAs(ALICE)
    await page.goto('/')
    await expect(planBadge(page)).toHaveText('무료 플랜')
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await press(page, planBadge(page))
    await expect(page).toHaveURL(/\/pricing$/)
    const failed = page.getByRole('alert').filter({ hasText: '요금제 가격을 불러오지 못했습니다.' })
    await expect(failed).toBeInViewport({ timeout: 15_000 })
    expect(mock.api.callsTo('GET', '/api/payment/plans').length).toBeGreaterThan(0)
    // 오프라인인 채로 다시 시도: 요청이 실제로 나가고, 여전히 실패 안내다(받는 중으로 멈추지 않는다)
    const before = mock.api.callsTo('GET', '/api/payment/plans').length
    await press(page, failed.getByRole('button', { name: '다시 시도' }))
    await expect.poll(() => mock.api.callsTo('GET', '/api/payment/plans').length).toBeGreaterThan(before)
    await expect(failed).toBeInViewport({ timeout: 15_000 })

    await press(page, page.getByRole('button', { name: 'Standard 시작하기' }))
    await expect(page.getByRole('alert').filter({ hasText: '요금제 가격을 불러오지 못해 결제를 진행할 수 없습니다.' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('button', { name: /결제하기/ })).toHaveCount(0)
    await press(page, page.getByRole('link', { name: '요금제로 돌아가기' }))
    await expect(page).toHaveURL(/\/pricing$/)

    // 연결이 돌아온 뒤 다시 시도하면 받는다(돌아오며 스스로 다시 받았으면 안내가 이미 없다)
    offline = false
    const retry = page.getByRole('alert').filter({ hasText: '요금제 가격을 불러오지 못했습니다.' }).getByRole('button', { name: '다시 시도' })
    await retry.click({ timeout: 2_000 }).catch(() => {})
    await expect(card(page, 'Standard 플랜')).toContainText('₩2,900 / 30일')
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
})

// 요금제 변경 규칙(P2-43 ⑧): 금액·크레딧·시작일은 서버 견적 그대로 보이고, 결제창에는 서버 주문 금액이 간다
test.describe('요금제 변경', () => {
  /**
   * 약관에 동의하고 결제 버튼을 누른다 → 토스 결제창(스텁)이 서버 주문 금액으로 완료 화면에 돌아온다 → 승인에 보낸 금액.
   * subscription = 승인 응답에 담는 이용권(예약이면 status 'scheduled')
   */
  const pay = async (page: Page, mock: MockBackend, label: string, subscription?: Record<string, string>) => {
    mock.api.on('POST /api/payment/confirm', (_call, route) => route.fulfill({ status: 200, headers: CORS_JSON, body: JSON.stringify({ success: true, subscription }) }))
    await page.getByRole('checkbox', { name: /동의합니다/ }).check()
    await press(page, page.getByRole('button', { name: label }))
    await expect(page.getByRole('heading', { level: 1, name: '결제가 완료되었습니다!' })).toBeVisible()
    return (mock.api.callsTo('POST', '/api/payment/confirm')[0].body as { amount: number }).amount
  }
  const LATER = { status: 'scheduled', startDate: '2026-12-25T03:00:00.000Z', endDate: '2027-01-24T03:00:00.000Z' }

  // 리뷰 M2: 웹이 서버보다 먼저 배포된 동안 — 서버에 GET /quote가 없다(404). #291 전처럼 가격표 금액으로 결제한다
  test('예전 서버(견적 주소 없음 404): 무료 사용자의 결제가 막히지 않는다 — 가격표 금액으로 결제', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/status of 404.*\/api\/payment\/quote/)
    mock.api.on('GET /api/payment/quote', (_call, route) => route.fulfill({ status: 404, headers: CORS_JSON, body: JSON.stringify({ error: 'Not Found' }) }))
    await openPricingAs(page, mock)
    await expect(card(page, '무료 플랜').getByRole('button', { name: '현재 플랜' })).toBeDisabled()
    await press(page, card(page, 'Pro 플랜').getByRole('button'))
    await expect(page).toHaveURL(/\/payment\?plan=pro$/)
    const main = page.getByRole('main')
    await expect(main).toContainText('총 결제 금액₩6,900')
    await expect(main).not.toContainText('크레딧')
    expect(await pay(page, mock, '₩6,900 결제하기')).toBe(6900)
    expect(mock.api.callsTo('GET', '/api/payment/quote').length).toBeGreaterThan(0)
  })

  test('Standard → Pro 업그레이드: 카드와 결제 화면에 크레딧 차감 금액, 결제창에는 서버 주문 금액(₩5,450)', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'standard')
    await openPricingAs(page, mock)
    await expect(card(page, 'Standard 플랜').getByText('현재 플랜')).toBeVisible()
    await expect(card(page, 'Pro 플랜')).toContainText('지금 업그레이드: ₩5,450 (남은 기간 크레딧 ₩1,450 차감), 오늘부터 30일.')
    await press(page, page.getByRole('button', { name: '지금 업그레이드' }))
    await expect(page).toHaveURL(/\/payment\?plan=pro$/)
    const main = page.getByRole('main')
    await expect(main).toContainText('요금제 가격₩6,900')
    await expect(main).toContainText('남은 기간 크레딧−₩1,450')
    await expect(main).toContainText('총 결제 금액₩5,450')
    expect(await pay(page, mock, '₩5,450 결제하기')).toBe(5450)
    await expect(page).toHaveURL(/amount=5450$/)
    await expect(page.getByRole('main')).toContainText('결제일부터 30일 동안 이용할 수 있습니다.')
    expect(mock.api.callsTo('POST', '/api/payment/orders').map((c) => c.body)).toEqual([{ planType: 'pro' }])
  })

  test('같은 요금제는 연장: Pro 사용자의 "30일 연장" → 가격표 금액, 지금 기간이 끝난 뒤 시작', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'pro')
    await openPricingAs(page, mock)
    await expect(card(page, 'Pro 플랜')).toContainText(/연장: ₩6,900, 지금 기간이 끝나는 \d+\/\d+부터 30일\./)
    await press(page, card(page, 'Pro 플랜').getByRole('button', { name: '30일 연장' }))
    await expect(page).toHaveURL(/\/payment\?plan=pro$/)
    await expect(page.getByTestId('checkout-change')).toContainText(/연장: ₩6,900/)
    await expect(page.getByRole('main')).toContainText(/이용 기간\d+\/\d+부터 30일 \(\d+\/\d+까지\)/)
    await expect(page.getByRole('main')).not.toContainText('이미 이용 중인 요금제입니다.')
    expect(await pay(page, mock, '₩6,900 결제하기', LATER)).toBe(6900)
    await expect(page.getByRole('main')).toContainText('Pro 플랜을 예약했습니다. 지금 이용 기간이 끝나는 2026. 12. 25.부터 30일 동안 이용할 수 있습니다.')
  })

  test('하위 요금제는 예약: Pro 사용자의 "Standard 예약" → 현재 기간이 끝난 뒤 시작', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'pro')
    await openPricingAs(page, mock)
    await expect(card(page, 'Standard 플랜')).toContainText(/예약: ₩2,900, 현재 기간이 끝나는 \d+\/\d+부터 Standard 30일\./)
    await press(page, page.getByRole('button', { name: 'Standard 예약' }))
    await expect(page).toHaveURL(/\/payment\?plan=standard$/)
    await expect(page.getByTestId('checkout-change')).toContainText(/예약: ₩2,900/)
    expect(await pay(page, mock, '₩2,900 결제하기', LATER)).toBe(2900)
    await expect(page.getByRole('main')).toContainText('Standard 플랜을 예약했습니다.')
    await expect(page.getByRole('main')).toContainText('이용 기간2026. 12. 25. ~ 2027. 1. 24. (자동결제 없음)')
  })

  test('예약이 있으면: 요금제 화면에 예약 안내, 연장·예약·무료로 내리기는 꺼짐 → 프로필에서 예약 취소(전액 환불) → 다시 켜진다', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'pro')
    mock.api.setScheduled(ALICE.id, 'standard')
    await openPricingAs(page, mock)
    await expect(page.getByTestId('pricing-scheduled')).toContainText(/예약된 이용권이 있습니다: Standard 플랜 · /)
    await expect(page.getByRole('button', { name: '30일 연장' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Standard 예약' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '무료로 시작하기' })).toBeDisabled()
    await expect(card(page, '무료 플랜')).toContainText('예약된 이용권을 먼저 취소해야 무료 플랜으로 바꿀 수 있습니다.')
    // 주소로 바로 열어도 결제 버튼을 내놓지 않는다
    await page.goto('/payment?plan=pro')
    await expect(page.getByRole('status').filter({ hasText: '이미 예약된 이용권이 있습니다.' })).toBeVisible()
    await expect(page.getByRole('button', { name: /결제하기/ })).toHaveCount(0)

    await page.goto('/profile?tab=plan')
    const section = page.getByRole('region', { name: '예약된 이용권' })
    await expect(section).toContainText(/Standard 플랜 · .*부터 30일 .* · 결제 금액 ₩2,900/)
    // 확인 창에서 "예약 유지"를 누르면 서버에 보내지 않는다
    await press(page, section.getByRole('button', { name: '예약 취소 (전액 환불)' }))
    const dialog = page.getByRole('dialog', { name: '예약을 취소할까요?' })
    await press(page, dialog.getByRole('button', { name: '예약 유지' }))
    await expect(dialog).toHaveCount(0)
    expect(mock.api.callsTo('POST', '/api/payment/scheduled/cancel')).toHaveLength(0)

    await press(page, section.getByRole('button', { name: '예약 취소 (전액 환불)' }))
    await press(page, dialog.getByRole('button', { name: '예약 취소', exact: true }))
    await expect(page.getByTestId('scheduled-cancelled')).toContainText('예약을 취소했습니다. 결제 금액은 전액 환불됩니다.')
    await expect(section).toHaveCount(0)
    const calls = mock.api.callsTo('POST', '/api/payment/scheduled/cancel')
    expect(calls).toHaveLength(1)
    expect(calls[0].userId).toBe(ALICE.id)
    await expect(planBadge(page)).toHaveText('Pro')

    await page.goto('/pricing')
    await expect(page.getByTestId('pricing-scheduled')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Standard 예약' })).toBeEnabled()
    await expect(page.getByRole('button', { name: '무료로 시작하기' })).toBeEnabled()
  })

  test('프로필 요금제 탭: 이용 기한은 서버가 답한 날짜다', async ({ page, mock }) => {
    mock.api.setSubscriptions(ALICE.id, 'standard')
    await mock.loginAs(ALICE)
    await page.goto('/profile?tab=plan')
    await expect(page.getByRole('tabpanel')).toContainText(/이용 기한\d{4}\. \d+\. \d+\.까지/)
    await expect(page.getByRole('region', { name: '예약된 이용권' })).toHaveCount(0)
  })

  test('견적을 받지 못하면 유료 사용자의 버튼은 꺼지고 다시 시도가 있다 — 다시 받으면 켜진다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/Failed to load resource/)
    mock.api.setSubscriptions(ALICE.id, 'pro')
    const ok = mock.api.handler('GET /api/payment/quote')
    let fail = true
    mock.api.on('GET /api/payment/quote', (call, route) => (fail ? route.fulfill({ status: 500, headers: CORS_JSON, body: '{"success":false}' }) : ok(call, route)))
    await openPricingAs(page, mock)
    const warn = page.getByRole('alert').filter({ hasText: '요금제 변경 정보를 불러오지 못해 요금제를 바꿀 수 없습니다.' })
    await expect(warn).toBeVisible()
    await expect(page.getByRole('button', { name: '무료로 시작하기' })).toBeDisabled()
    fail = false
    await press(page, warn.getByRole('button', { name: '다시 시도' }))
    await expect(page.getByRole('button', { name: '30일 연장' })).toBeEnabled()
    await expect(warn).toHaveCount(0)
  })
})
