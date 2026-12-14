/**
 * 요금제·결제·결제 완료·결제 실패·프리미엄 안내 (UI 개편 4단계 a).
 * - 모양: 미리보기(/dev/shell?screen=pricing|payment|payment-success|payment-fail, ?dialog=premium — 서버·토스 없이)를 기준 이미지와 비교한다(다크·라이트 × PC·휴대폰)
 * - 배치: 휴대폰(390·360·320)에서 가로로 넘치지 않고 누르는 자리가 44px 이상, 띄어쓰기 없는 50자 주문번호가 넘치지 않는다
 * - 진짜 누르기(마우스 내림·올림): 요금제 → 결제 → 약관 → 결제 버튼이 서버 주문과 토스 결제창(스텁)까지 간다
 * 결제 흐름(승인 503 → 조회 → 완료)은 payment-stems, 손가락 누르기는 mobile-layout(webkit-iphone)이 본다.
 */
import type { Locator, Page } from '@playwright/test'
import { ALICE } from './fixtures'
import { siteHeader } from './screens'
import { expect, test } from './test'
import { expectTouchTargets } from './touchTargets'
import { relayout } from './relayout'

const PC = { width: 1200, height: 700 }
const PHONE = { width: 390, height: 780 }
const SIZES = { pc: PC, phone: PHONE }
const PHONES = [[390, 780], [360, 640], [320, 568]] as const
const THEMES = ['dark', 'light'] as const
const SHOT = { maxDiffPixelRatio: 0.001 } as const
/** dev/PaymentPreview의 LONG_ORDER_ID(띄어쓰기 없는 50자) */
const LONG_ORDER_ID = 'order_20261202_standard_7f3a9c1e5b2d4f6a8c0e1b3d5f'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })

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
const openPricing = (page: Page, query = '') => openPreview(page, `screen=pricing&user=member${query}`, h1(page, '합주의 새로운 경험을 시작하세요'))
const openCheckout = (page: Page, query = '') => openPreview(page, `screen=payment&user=member${query}`, h1(page, '결제하기'))
const openSuccess = (page: Page, query: string, title: string) => openPreview(page, `screen=payment-success&user=member${query}`, h1(page, title))
const openFail = (page: Page, query: string, title: string) => openPreview(page, `screen=payment-fail${query}`, h1(page, title))
const openPremium = (page: Page, query = '') => openPreview(page, `screen=home${query}&dialog=premium`, page.getByRole('dialog', { name: '프리미엄 기능입니다' }))

/** 보이는 누르는 것 전부 — 체크박스는 누르는 자리인 label(안의 실제 입력은 보이지 않게 겹친 14px)로 본다 */
const pressables = (scope: Locator) => scope.locator('button, a, label')

/** 마우스를 내렸다 올린다 — 누르는 사이에 배치가 움직이면 누름이 사라지거나 다른 것에 닿는다 */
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
      test(`요금제·결제 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openPricing(page, `&plan=standard&theme=${theme}`)
        await expect(page).toHaveScreenshot(`pricing-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await openCheckout(page, `&pay=agreed&theme=${theme}`)
        await expect(page).toHaveScreenshot(`payment-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`결제 완료·실패, 프리미엄 안내 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openSuccess(page, `&theme=${theme}`, '결제가 완료되었습니다!')
        await expect(page).toHaveScreenshot(`payment-success-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await openFail(page, `&theme=${theme}`, '결제에 실패했습니다')
        await expect(page).toHaveScreenshot(`payment-fail-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await openPremium(page, `&theme=${theme}`)
        await expect(page).toHaveScreenshot(`premium-${theme}-${size}.png`, SHOT)
      })
    }
  }

  test('요금제: 로그인 전(무료가 현재 플랜)·Pro 사용자, 결제: 동의 전·처리 중 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    for (const plan of ['free', 'pro']) {
      await openPricing(page, `&plan=${plan}`)
      // 무료는 "현재 플랜"(꺼짐), 유료는 이름표 + "30일 연장"(서버 견적)
      if (plan === 'free') await expect(page.getByRole('button', { name: '현재 플랜' })).toBeDisabled()
      else await expect(page.getByRole('button', { name: '30일 연장' })).toBeEnabled()
      // 카드 셋(지금 요금제의 테두리·버튼)
      await expect(page.getByRole('article', { name: '무료 플랜' }).locator('..')).toHaveScreenshot(`pricing-plan-${plan}-dark-pc.png`, SHOT)
    }
    for (const pay of ['idle', 'processing']) {
      await openCheckout(page, `&pay=${pay}&plan=pro`)
      await expect(page.getByRole('main')).toHaveScreenshot(`payment-${pay}-dark-pc.png`, SHOT)
    }
  })

  // 요금제 변경 규칙(P2-43 ⑧): 예약이 있는 요금제 화면, 업그레이드·예약 결제, 예약 결제의 완료
  for (const theme of THEMES) {
    test(`요금제 변경: 예약이 있는 요금제 화면, 업그레이드 결제, 예약 결제와 완료 (${theme}, pc)`, async ({ page }) => {
      await page.setViewportSize(PC)
      await openPricing(page, `&plan=pro&change=scheduled&theme=${theme}`)
      await expect(page.getByTestId('pricing-scheduled')).toBeVisible()
      await expect(page.getByRole('button', { name: '30일 연장' })).toBeDisabled()
      await expect(page).toHaveScreenshot(`pricing-scheduled-${theme}-pc.png`, { ...SHOT, fullPage: true })
      await openCheckout(page, `&change=upgrade&pay=agreed&theme=${theme}`)
      await expect(page.getByRole('button', { name: '₩5,450 결제하기' })).toBeEnabled()
      await expect(page.getByRole('main')).toHaveScreenshot(`payment-upgrade-${theme}-pc.png`, SHOT)
      await openCheckout(page, `&change=downgrade&pay=agreed&theme=${theme}`)
      await expect(page.getByRole('main')).toHaveScreenshot(`payment-downgrade-${theme}-pc.png`, SHOT)
      await openSuccess(page, `&change=downgrade&theme=${theme}`, '결제가 완료되었습니다!')
      await expect(page.getByRole('main')).toHaveScreenshot(`payment-success-scheduled-${theme}-pc.png`, SHOT)
    })
  }

  test('요금제 변경: 휴대폰에서 예약이 있는 요금제 화면과 업그레이드 결제 (dark, phone)', async ({ page }) => {
    await page.setViewportSize(SIZES.phone)
    await openPricing(page, '&plan=pro&change=scheduled')
    await expect(page).toHaveScreenshot('pricing-scheduled-dark-phone.png', { ...SHOT, fullPage: true })
    expect(await overflowX(page)).toBeLessThanOrEqual(0)
    await openCheckout(page, '&change=upgrade&pay=agreed')
    await expect(page).toHaveScreenshot('payment-upgrade-dark-phone.png', { ...SHOT, fullPage: true })
    expect(await overflowX(page)).toBeLessThanOrEqual(0)
  })

  test('결제 완료의 상태: 정보 없음·로그인 전·처리 중·확인 중·로그인 만료·지연·실패, 실패 화면의 정보 없음 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    const states = [
      ['no-params', '확인할 결제 정보가 없습니다'],
      ['login', '로그인이 필요합니다'],
      ['confirming', '결제를 처리하고 있습니다...'],
      ['checking', '결제 확인 중'],
      ['unauthorized', '로그인이 필요합니다'],
      ['timeout', '결제 확인이 지연되고 있습니다'],
      ['failed', '결제 처리에 실패했습니다'],
    ] as const
    for (const [result, title] of states) {
      await openSuccess(page, `&result=${result}`, title)
      // 돌아가는 표시는 멈춰 찍는다
      await expect(page.getByRole('main')).toHaveScreenshot(`payment-success-${result}-dark-pc.png`, { ...SHOT, animations: 'disabled' })
    }
    await openFail(page, '&fail=none', '표시할 결제 실패 정보가 없습니다')
    await expect(page.getByRole('main')).toHaveScreenshot('payment-fail-none-dark-pc.png', SHOT)
  })
})

test.describe('배치 (미리보기)', () => {
  const SCREENS: [string, (page: Page) => Promise<void>, (page: Page) => Locator][] = [
    ['요금제', (p) => openPricing(p, '&plan=standard'), (p) => p.getByRole('main')],
    ['결제', (p) => openCheckout(p, '&pay=agreed'), (p) => p.getByRole('main')],
    ['결제 완료', (p) => openSuccess(p, '', '결제가 완료되었습니다!'), (p) => p.getByRole('main')],
    ['로그인 만료', (p) => openSuccess(p, '&result=unauthorized', '로그인이 필요합니다'), (p) => p.getByRole('main')],
    ['결제 실패', (p) => openFail(p, '', '결제에 실패했습니다'), (p) => p.getByRole('main')],
    ['프리미엄 안내', (p) => openPremium(p), (p) => p.getByRole('dialog')],
  ]
  for (const [name, open, scope] of SCREENS) {
    test(`${name}: 휴대폰에서 가로로 넘치지 않고, 누르는 것이 44px 이상`, async ({ page }) => {
      await page.setViewportSize(PHONE)
      await open(page)
      for (const [width, height] of PHONES) {
        await page.setViewportSize({ width, height })
        expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
        await expectTouchTargets(pressables(scope(page)), `${name} ${width}`)
      }
    })
  }

  test('띄어쓰기 없는 50자 주문번호: 320px에서 카드 안에서 줄을 바꾼다', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await openFail(page, '', '결제에 실패했습니다')
    const order = page.getByText(`주문번호: ${LONG_ORDER_ID}`)
    await expect(order).toBeVisible()
    expect(await overflowX(page)).toBeLessThanOrEqual(0)
    const [line, card] = await Promise.all([order.boundingBox(), page.getByRole('main').locator('h1').locator('..').boundingBox()])
    expect(line!.x + line!.width).toBeLessThanOrEqual(card!.x + card!.width)
  })

  // 결과 표시(둥근 칸 안의 아이콘)는 바탕과 구분돼야 한다 — 실패 표시가 채움 없는 -ink 색이라 라이트에서 흰 바탕에 흰 아이콘이던 것(#284 확인)
  for (const theme of THEMES) {
    test(`결과 표시: 완료·실패·안내 아이콘이 제 바탕과 3:1 이상 (${theme})`, async ({ page }) => {
      await page.setViewportSize(PC)
      const marks = [
        ['완료(ok)', () => openSuccess(page, `&theme=${theme}`, '결제가 완료되었습니다!')],
        ['결제 처리 실패(bad)', () => openSuccess(page, `&result=failed&theme=${theme}`, '결제 처리에 실패했습니다')],
        ['결제 실패(bad)', () => openFail(page, `&theme=${theme}`, '결제에 실패했습니다')],
        ['정보 없음(안내)', () => openSuccess(page, `&result=no-params&theme=${theme}`, '확인할 결제 정보가 없습니다')],
      ] as const
      for (const [name, open] of marks) {
        await open()
        const mark = page.locator('[data-part="result-mark"]')
        await expect(mark).toHaveCount(1)
        const ratio = await mark.evaluate((el) => {
          const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number) as number[]
          // 칸의 바탕: 자기와 조상의 배경을 겹쳐 실제로 보이는 색을 만든다
          let bg = [0, 0, 0, 0]
          for (let node: Element | null = el; node && bg[3] < 1; node = node.parentElement) {
            const [r, g, b, a = 1] = parse(getComputedStyle(node).backgroundColor)
            if (a === 0) continue
            const rest = 1 - bg[3]
            bg = [bg[0] + r * a * rest, bg[1] + g * a * rest, bg[2] + b * a * rest, bg[3] + a * rest]
          }
          const base = bg[3] > 0 ? bg.slice(0, 3).map((v) => v / bg[3]) : [255, 255, 255]
          const [fr, fg, fb, fa = 1] = parse(getComputedStyle(el.querySelector('svg') ?? el).color)
          const fore = [fr, fg, fb].map((v, i) => v * fa + base[i] * (1 - fa))
          const lum = (c: number[]) => {
            const [r, g, b] = c.map((v) => {
              const x = v / 255
              return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
            })
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
          }
          const [hi, lo] = [lum(fore), lum(base)].sort((x, y) => y - x)
          return (hi + 0.05) / (lo + 0.05)
        })
        expect(ratio, `${name} ${theme}`).toBeGreaterThanOrEqual(3)
      }
    })
  }

  test('비교표: 320px에서 페이지는 넘치지 않는다(표는 제 칸 안에서만 민다)', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await openPricing(page)
    await expect(page.getByRole('table')).toBeVisible()
    expect(await overflowX(page)).toBeLessThanOrEqual(0)
  })
})

test.describe('진짜 누르기 (실제 화면)', () => {
  test('요금제 Pro 시작하기 → 결제 → 약관 → 결제 버튼: 주문(pro) 한 번, 토스 결제창(스텁)은 서버 주문 값으로 successUrl에', async ({ page, mock }) => {
    // 결제 완료 화면이 보내는 승인 — 성공으로 답한다
    mock.api.on('POST /api/payment/confirm', (_call, route) =>
      route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify({ success: true }) }),
    )
    await mock.loginAs(ALICE)
    await page.goto('/pricing')
    await expect(siteHeader(page).getByText(ALICE.email, { exact: true })).toBeVisible()
    await press(page, page.getByRole('button', { name: 'Pro 시작하기' }))
    await expect(page).toHaveURL(/\/payment\?plan=pro$/)

    const pay = page.getByRole('button', { name: '₩6,900 결제하기' })
    await expect(pay).toBeDisabled()
    await press(page, page.getByRole('checkbox', { name: '이용약관 및 개인정보처리방침에 동의합니다.' }).locator('..'))
    await expect(pay).toBeEnabled()
    // 다시 누르면 동의가 풀리고 버튼이 꺼진다
    await press(page, page.getByText('이용약관 및 개인정보처리방침에 동의합니다.'))
    await expect(pay).toBeDisabled()
    await press(page, page.getByText('이용약관 및 개인정보처리방침에 동의합니다.'))
    await press(page, pay)

    await expect(page).toHaveURL(/\/payment\/success\?planType=pro&paymentKey=pk_e2e_test&orderId=order_e2e_pro_1&amount=6900$/)
    await expect(h1(page, '결제가 완료되었습니다!')).toBeVisible()
    expect(mock.api.callsTo('POST', '/api/payment/confirm')[0]).toMatchObject({ body: { paymentKey: 'pk_e2e_test', orderId: 'order_e2e_pro_1', amount: 6900, planType: 'pro' } })
    const orders = mock.api.callsTo('POST', '/api/payment/orders')
    expect(orders).toHaveLength(1)
    expect(orders[0]).toMatchObject({ userId: ALICE.id, body: { planType: 'pro' } })
  })

  test('결제 화면의 뒤로가기는 요금제로, 로그인 전 요금제 버튼은 로그인 화면으로', async ({ page, mock }) => {
    await page.goto('/pricing')
    await press(page, page.getByRole('button', { name: 'Standard 시작하기' }))
    await expect(page).toHaveURL(/\/auth$/)

    await mock.loginAs(ALICE)
    await page.goto('/payment?plan=standard')
    await press(page, page.getByRole('link', { name: '뒤로가기' }))
    await expect(page).toHaveURL(/\/pricing$/)
    expect(mock.api.callsTo('POST', '/api/payment/orders')).toHaveLength(0)
  })
})
