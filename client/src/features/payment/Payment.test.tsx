// @vitest-environment jsdom
// 결제 화면: 약관 동의 → 결제 버튼 → 서버 주문 발급(createOrder) → 토스 결제창(requestPayment) 순서와 값.
// 모양이 바뀌어도 버튼이 같은 함수를 같은 값으로 부르는지 역할·이름으로 본다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { CreateOrderResponse } from './paymentApi'

const h = vi.hoisted(() => ({
  user: { id: 'u1', email: 'doyun@example.com' } as { id: string; email?: string } | null,
  createOrder: vi.fn<(plan: 'standard' | 'pro') => Promise<CreateOrderResponse>>(),
  requestPayment: vi.fn<(req: unknown) => Promise<void>>(),
}))
vi.mock('../auth', () => ({
  useRequireAuth: () => (h.user ? { user: h.user, gate: null } : { user: null, gate: <p>로그인 확인 중</p> }),
}))
vi.mock('./paymentApi', () => ({ paymentApi: { createOrder: h.createOrder } }))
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

  it('금액은 화면 값이 아니라 서버가 발급한 주문 금액을 쓴다', async () => {
    h.createOrder.mockResolvedValue(order('standard', 1234))
    show('/payment?plan=standard')
    fireEvent.click(agree())
    await act(async () => fireEvent.click(payButton()))
    expect(h.requestPayment.mock.calls[0][0]).toMatchObject({ amount: 1234, orderId: 'order_standard_1' })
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

  it('로그인 확인 중이면 가드(gate)를 그린다', () => {
    h.user = null
    show('/payment?plan=standard')
    expect(screen.getByText('로그인 확인 중')).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('뒤로가기는 요금제 화면으로', () => {
    show('/payment?plan=standard')
    fireEvent.click(screen.getByText(/뒤로가기/))
    expect(where()).toBe('/pricing')
  })
})
