// @vitest-environment jsdom
// 결제 화면: 약관 동의 → 결제 버튼 → 서버 주문 발급(createOrder) → 토스 결제창(requestPayment) 순서와 값.
// 모양이 바뀌어도 버튼이 같은 함수를 같은 값으로 부르는지 역할·이름으로 본다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { CreateOrderResponse } from './paymentApi'
import type { PlanPricesState } from './planPrices'
import type { PlanStatus } from './useUserPlan'

const h = vi.hoisted(() => ({
  user: { id: 'u1', email: 'doyun@example.com' } as { id: string; email?: string } | null,
  createOrder: vi.fn<(plan: 'standard' | 'pro') => Promise<CreateOrderResponse>>(),
  requestPayment: vi.fn<(req: unknown) => Promise<void>>(),
  prices: { status: 'loading' } as PlanPricesState,
  refreshPrices: vi.fn(),
  planStatus: 'ready' as PlanStatus,
  plan: 'free' as 'free' | 'standard' | 'pro' | null,
  refreshPlan: vi.fn(async () => true),
}))
vi.mock('../auth', () => ({
  useRequireAuth: () => (h.user ? { user: h.user, gate: null } : { user: null, gate: <p>로그인 확인 중</p> }),
}))
vi.mock('./paymentApi', () => ({ paymentApi: { createOrder: h.createOrder } }))
// 서버 가격표(GET /plans)는 시험이 정한다 — 받기 자체는 planPrices.test가 본다
vi.mock('./planPrices', async (original) => ({
  ...(await original<typeof import('./planPrices')>()),
  usePlanPrices: () => h.prices,
  useRefreshPlanPrices: () => h.refreshPrices,
}))
vi.mock('./usePremium', () => ({ usePremium: () => ({ userPlan: h.plan, planStatus: h.planStatus, refreshPlan: h.refreshPlan }) }))
vi.mock('./tossPayments', () => ({ tossPaymentsService: { requestPayment: h.requestPayment } }))

import { SERVICE_NAME } from '../../shared/lib/brand'
import { Payment } from './Payment'

function Where() {
  const { pathname, search } = useLocation()
  return <span data-testid="where">{pathname + search}</span>
}
const show = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/payment" element={<Payment />} />
        <Route path="*" element={null} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
const where = () => screen.getByTestId('where').textContent
const agree = () => screen.getByRole<HTMLInputElement>('checkbox', { name: /동의합니다/ })
const payButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /결제하기$|결제 처리 중/ })
const order = (planType: 'standard' | 'pro', amount: number): CreateOrderResponse => ({
  success: true,
  order: { orderId: `order_${planType}_1`, planType, amount, expiresAt: '2026-12-02T00:00:00Z' },
})
let alertSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  h.user = { id: 'u1', email: 'doyun@example.com' }
  h.createOrder.mockReset()
  h.requestPayment.mockReset().mockResolvedValue()
  h.prices = { status: 'ready', prices: { free: 0, standard: 2900, pro: 6900 } }
  h.refreshPrices.mockReset()
  h.planStatus = 'ready'
  h.plan = 'free'
  h.refreshPlan.mockClear()
  alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Payment 결제 버튼 → 주문·결제창', () => {
  it.each([
    ['standard', 2900, '₩2,900 결제하기'],
    ['pro', 6900, '₩6,900 결제하기'],
  ] as const)('%s: 약관에 동의하기 전에는 꺼져 있고, 누르면 createOrder(plan) 다음 requestPayment(정확한 값)', async (plan, amount, label) => {
    h.createOrder.mockResolvedValue(order(plan, amount))
    show(`/payment?plan=${plan}`)
    const pay = screen.getByRole<HTMLButtonElement>('button', { name: label })
    expect(pay.disabled).toBe(true)

    fireEvent.click(agree())
    expect(agree().checked).toBe(true)
    expect(pay.disabled).toBe(false)
    await act(async () => fireEvent.click(pay))

    expect(h.createOrder).toHaveBeenCalledTimes(1)
    expect(h.createOrder).toHaveBeenCalledWith(plan)
    expect(h.requestPayment).toHaveBeenCalledTimes(1)
    // 결제창에 넘기는 값 전부(다른 키가 더해지지도 빠지지도 않는다)
    expect(h.requestPayment.mock.calls[0][0]).toStrictEqual({
      amount,
      orderId: `order_${plan}_1`,
      orderName: `${SERVICE_NAME} ${plan} Plan`,
      customerName: 'doyun',
      customerEmail: 'doyun@example.com',
      successUrl: `${window.location.origin}/payment/success?planType=${plan}`,
      failUrl: `${window.location.origin}/payment/fail`,
    })
    // 주문 발급이 먼저다
    expect(h.createOrder.mock.invocationCallOrder[0]).toBeLessThan(h.requestPayment.mock.invocationCallOrder[0])
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it('보이는 금액은 서버 가격표의 값이고, 결제창에는 서버가 발급한 주문 금액을 넘긴다', async () => {
    h.prices = { status: 'ready', prices: { free: 0, standard: 1234, pro: 6900 } }
    h.createOrder.mockResolvedValue(order('standard', 1234))
    show('/payment?plan=standard')
    expect(document.body.textContent).toContain('₩1,234')
    expect(document.body.textContent).not.toContain('2,900')
    fireEvent.click(agree())
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '₩1,234 결제하기' })))
    expect(h.requestPayment.mock.calls[0][0]).toMatchObject({ amount: 1234, orderId: 'order_standard_1' })
  })

  it('보인 금액과 주문 금액이 다르면 결제창을 열지 않고, 알린 뒤 가격표를 다시 받는다', async () => {
    h.createOrder.mockResolvedValue(order('standard', 1234))
    show('/payment?plan=standard')
    fireEvent.click(agree())
    await act(async () => fireEvent.click(payButton()))
    expect(h.requestPayment).not.toHaveBeenCalled()
    expect(alertSpy).toHaveBeenCalledWith('요금제 가격이 변경되었습니다. 새 가격을 확인한 뒤 다시 결제해 주세요.')
    expect(h.refreshPrices).toHaveBeenCalledTimes(1)
    expect(payButton().disabled).toBe(false)
  })

  it('가격표를 받는 중이면 결제 버튼 없이 받는 중 안내와 요금제로 돌아가기만 보인다(받는 중이 길어져도 갇히지 않는다)', () => {
    h.prices = { status: 'loading' }
    show('/payment?plan=standard')
    expect(screen.getByRole('status').textContent).toContain('요금제 정보를 불러오는 중')
    expect(screen.queryByRole('button')).toBeNull()
    expect(document.body.textContent).not.toContain('₩')
    fireEvent.click(screen.getByRole('link', { name: '요금제로 돌아가기' }))
    expect(where()).toBe('/pricing')
  })

  // 이미 유료인 사용자가 서버 답을 기다리는 사이(또는 답을 못 받았을 때) 같은 요금제를 또 결제하지 않게
  it('내 요금제를 확인하는 중이면 결제 버튼 없이 안내와 요금제로 돌아가기만 보인다', () => {
    h.planStatus = 'loading'
    show('/payment?plan=pro')
    expect(screen.getByRole('status').textContent).toContain('내 요금제를 확인하는 중')
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('link', { name: '요금제로 돌아가기' }).getAttribute('href')).toBe('/pricing')
  })

  // 결제 완료 화면에서 뒤로가기, 또는 주소로 바로 열기 — 서버는 이미 구독 중인지 보지 않고 주문을 발급하므로 화면이 막는다(#288 재리뷰 R-1)
  it.each(['standard', 'pro'] as const)('지금 요금제(%s)와 같은 요금제의 결제 화면: 결제 버튼·약관 없이 이미 이용 중이라는 안내와 요금제로 돌아가기만 있다', (plan) => {
    h.plan = plan
    show(`/payment?plan=${plan}`)
    expect(screen.getByRole('status').textContent).toContain('이미 이용 중인 요금제입니다.')
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(document.body.textContent).not.toContain('결제하기')
    expect(h.createOrder).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('link', { name: '요금제로 돌아가기' }))
    expect(where()).toBe('/pricing')
  })

  it('다른 유료 요금제(Standard 사용자의 Pro)는 결제할 수 있다', () => {
    h.plan = 'standard'
    show('/payment?plan=pro')
    expect(screen.getByRole('button', { name: /결제하기/ })).toBeTruthy()
    expect(document.body.textContent).not.toContain('이미 이용 중인 요금제입니다.')
  })

  it('내 요금제를 확인하지 못했으면 결제 버튼 없이 안내 · 다시 시도(서버에 다시 묻는다) · 요금제로 돌아가기', () => {
    h.planStatus = 'failed'
    show('/payment?plan=pro')
    expect(screen.getByRole('alert').textContent).toContain('내 요금제를 확인하지 못해 결제를 진행할 수 없습니다.')
    expect(screen.queryByRole('button', { name: /결제하기/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(h.refreshPlan).toHaveBeenCalledTimes(1)
    expect(h.createOrder).not.toHaveBeenCalled()
    expect(screen.getByRole('link', { name: '요금제로 돌아가기' }).getAttribute('href')).toBe('/pricing')
  })

  it('가격표를 못 받으면 결제 버튼 없이 안내 · 다시 시도 · 요금제로 돌아가기', () => {
    const retry = vi.fn()
    h.prices = { status: 'failed', retry }
    show('/payment?plan=pro')
    expect(screen.getByRole('alert').textContent).toContain('요금제 가격을 불러오지 못해 결제를 진행할 수 없습니다.')
    expect(screen.queryByRole('button', { name: /결제하기/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(h.createOrder).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('link', { name: '요금제로 돌아가기' }))
    expect(where()).toBe('/pricing')
  })

  it('처리 중에는 버튼이 꺼지고 "결제 처리 중..."이며, 끝나면 다시 켜진다', async () => {
    let resolve!: (r: CreateOrderResponse) => void
    h.createOrder.mockReturnValue(new Promise((r) => (resolve = r)))
    show('/payment?plan=standard')
    fireEvent.click(agree())
    fireEvent.click(payButton())
    expect(payButton().textContent).toContain('결제 처리 중...')
    expect(payButton().disabled).toBe(true)
    // 처리 중에 다시 눌러도 주문을 또 만들지 않는다
    fireEvent.click(payButton())
    expect(h.createOrder).toHaveBeenCalledTimes(1)
    await act(async () => resolve(order('standard', 2900)))
    expect(payButton().disabled).toBe(false)
    expect(payButton().textContent).toBe('₩2,900 결제하기')
  })

  it('주문 발급이 실패하면 그 이유를 알리고 결제창을 열지 않는다', async () => {
    h.createOrder.mockResolvedValue({ success: false, error: '요청이 너무 많습니다.' })
    show('/payment?plan=pro')
    fireEvent.click(agree())
    await act(async () => fireEvent.click(payButton()))
    expect(alertSpy).toHaveBeenCalledWith('요청이 너무 많습니다.')
    expect(h.requestPayment).not.toHaveBeenCalled()
    expect(payButton().disabled).toBe(false)
  })

  it('결제창 호출이 실패하면 그 오류 문구를 알린다', async () => {
    h.createOrder.mockResolvedValue(order('standard', 2900))
    h.requestPayment.mockRejectedValue(new Error('VITE_TOSS_PAYMENTS_CLIENT_KEY가 설정되지 않았습니다'))
    show('/payment?plan=standard')
    fireEvent.click(agree())
    await act(async () => fireEvent.click(payButton()))
    expect(alertSpy).toHaveBeenCalledWith('VITE_TOSS_PAYMENTS_CLIENT_KEY가 설정되지 않았습니다')
  })

  it('이메일이 없는 계정이면 "로그인이 필요합니다." 알림, 주문을 만들지 않는다', async () => {
    h.user = { id: 'u1' }
    show('/payment?plan=standard')
    fireEvent.click(agree())
    await act(async () => fireEvent.click(payButton()))
    expect(alertSpy).toHaveBeenCalledWith('로그인이 필요합니다.')
    expect(h.createOrder).not.toHaveBeenCalled()
  })

  it.each(['/payment', '/payment?plan=free', '/payment?plan=enterprise'])('플랜이 없거나 잘못되면(%s) 요금제 화면으로', (path) => {
    show(path)
    expect(where()).toBe('/pricing')
  })

  // 객체가 물려받은 키 이름 — 예전에는 PLAN_INFO[값]이 참이라 검사를 통과하고 화면이 깨졌다(TypeError: toLocaleString)
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', 'STANDARD', 'standard '])('?plan=%s 는 요금제가 아니다 → 깨지지 않고 요금제 화면으로', (plan) => {
    show(`/payment?plan=${encodeURIComponent(plan)}`)
    expect(where()).toBe('/pricing')
    expect(screen.queryByRole('heading', { name: '결제하기' })).toBeNull()
  })

  it('로그인 확인 중이면 가드(gate)를 그린다', () => {
    h.user = null
    show('/payment?plan=standard')
    expect(screen.getByText('로그인 확인 중')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  // 서버는 결제 한 번에 30일을 열고 자동결제·환불 정책이 없다 — 하지 않는 일을 약속하지 않는다(P2-43)
  it('결제 정보·결제 안내는 서버가 하는 일만 말한다: 30일 이용, 자동결제 없음', () => {
    show('/payment?plan=standard')
    const text = document.body.textContent ?? ''
    expect(text).toContain('₩2,900 / 30일')
    expect(text).toContain('결제 주기30일 이용 (자동결제 없음)')
    expect(text).toContain('한 번 결제하면 30일 동안 이용할 수 있습니다. 자동결제(정기 결제)는 없습니다.')
    for (const claim of ['자동결제됩니다', '매월', '/월', '다음 결제일', '환불 보장', '언제든', '데이터 보장', '데이터 유지']) expect(text).not.toContain(claim)
  })

  it('뒤로가기는 요금제 화면으로', () => {
    show('/payment?plan=standard')
    fireEvent.click(screen.getByText(/뒤로가기/))
    expect(where()).toBe('/pricing')
  })
})
