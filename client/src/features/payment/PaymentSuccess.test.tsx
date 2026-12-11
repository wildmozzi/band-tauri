// @vitest-environment jsdom
// 결제 완료 화면: 상태마다 보이는 것과 버튼·링크가 부르는 것(승인 confirmPayment, 주문 조회 getOrderStatus, 요금제를 서버에 다시 묻기 refreshPlan).
// 흐름 자체(재시도·저장)는 paymentFlow.test가 본다 — 여기서는 화면이 그 흐름을 같은 값으로 부르는지 본다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { CHECKING_STORAGE_KEY, type OrderStatusResult } from './paymentFlow'
import type { PaymentResponse } from './paymentApi'

const h = vi.hoisted(() => ({
  auth: { user: { id: 'u1' } as { id: string } | null, loading: false },
  refreshPlan: vi.fn(async () => true),
  confirmPayment: vi.fn<(p: unknown) => Promise<PaymentResponse>>(),
  getOrderStatus: vi.fn<(id: string) => Promise<OrderStatusResult>>(),
  refreshChange: vi.fn(async () => {}),
}))
vi.mock('../auth', () => ({ useAuth: () => h.auth }))
vi.mock('./usePremium', () => ({ usePremium: () => ({ refreshPlan: h.refreshPlan }) }))
vi.mock('./planChange', async (original) => ({
  ...(await original<typeof import('./planChange')>()),
  useRefreshPlanChange: () => h.refreshChange,
}))
vi.mock('./paymentApi', () => ({ paymentApi: { confirmPayment: h.confirmPayment, getOrderStatus: h.getOrderStatus } }))

import { PaymentSuccess } from './PaymentSuccess'

const PARAMS = '?paymentKey=pk_1&orderId=order_1&amount=2900&planType=standard'

function Where() {
  const { pathname, state } = useLocation()
  return <span data-testid="where">{`${pathname}|${(state as { from?: string } | null)?.from ?? ''}`}</span>
}
const show = (search = PARAMS) =>
  render(
    <MemoryRouter initialEntries={[`/payment/success${search}`]}>
      <Routes>
        <Route path="/payment/success" element={<PaymentSuccess />} />
        <Route path="*" element={null} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
const where = () => screen.getByTestId('where').textContent
const link = (name: string) => screen.getByRole('link', { name })
const heading = (name: string) => screen.getByRole('heading', { name })
/** 승인 응답(503 = 결과 미확정) 뒤 조회 간격(2초)만큼 시계를 민다 */
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(2_100) })

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  h.auth = { user: { id: 'u1' }, loading: false }
  h.refreshPlan.mockReset().mockResolvedValue(true)
  h.confirmPayment.mockReset()
  h.getOrderStatus.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('PaymentSuccess', () => {
  it('정보 없이 열면: 안내와 요금제 보기(/pricing)·내 구독 확인(/profile), 승인을 보내지 않는다', () => {
    show('')
    expect(heading('확인할 결제 정보가 없습니다')).toBeTruthy()
    expect(link('요금제 보기').getAttribute('href')).toBe('/pricing')
    expect(link('내 구독 확인').getAttribute('href')).toBe('/profile')
    expect(h.confirmPayment).not.toHaveBeenCalled()
  })

  it('결제 정보가 있는데 로그인 전: 로그인하기는 이 주소를 돌아올 곳으로 넘긴다, 승인을 보내지 않는다', () => {
    h.auth = { user: null, loading: false }
    show()
    expect(heading('로그인이 필요합니다')).toBeTruthy()
    fireEvent.click(link('로그인하기'))
    expect(where()).toBe(`/auth|/payment/success${PARAMS}`)
    expect(h.confirmPayment).not.toHaveBeenCalled()
  })

  it('로그인 확인 중에는 승인을 보내지 않고 처리 중으로 보인다', () => {
    h.auth = { user: null, loading: true }
    show()
    expect(heading('결제를 처리하고 있습니다...')).toBeTruthy()
    expect(h.confirmPayment).not.toHaveBeenCalled()
  })

  it('승인 성공: confirmPayment(URL 값, 금액은 숫자) 한 번, 요금제는 서버에 다시 묻는다(refreshPlan), 완료 화면과 다음 링크', async () => {
    h.confirmPayment.mockResolvedValue({ success: true, httpStatus: 200 })
    show()
    expect(heading('결제를 처리하고 있습니다...')).toBeTruthy()
    await act(async () => {})
    expect(h.confirmPayment).toHaveBeenCalledTimes(1)
    expect(h.confirmPayment.mock.calls[0][0]).toStrictEqual({ paymentKey: 'pk_1', orderId: 'order_1', amount: 2900, planType: 'standard' })
    expect(h.refreshPlan).toHaveBeenCalledTimes(1)
    expect(heading('결제가 완료되었습니다!')).toBeTruthy()
    expect(screen.getAllByText('Standard 플랜').length).toBeGreaterThan(0)
    expect(screen.getByText('₩2,900 / 30일')).toBeTruthy()
    // 자동결제가 없으므로 다음 결제일 대신 이용 기간을 적는다
    expect(screen.getByText('결제일부터 30일 이용 (자동결제 없음)')).toBeTruthy()
    expect(screen.queryByText('다음 결제일')).toBeNull()
    expect(link('합주실 만들기').getAttribute('href')).toBe('/rooms')
    expect(link('홈으로 가기').getAttribute('href')).toBe('/')
  })

  it('결제 금액은 화면에 적어 둔 값이 아니라 서버가 승인한 금액(주소의 amount)을 보인다', async () => {
    h.confirmPayment.mockResolvedValue({ success: true, httpStatus: 200 })
    show('?paymentKey=pk_1&orderId=order_1&amount=3300&planType=standard')
    await act(async () => {})
    expect(h.confirmPayment.mock.calls[0][0]).toMatchObject({ amount: 3300 })
    expect(screen.getByText('₩3,300 / 30일')).toBeTruthy()
    expect(screen.queryByText('₩2,900 / 30일')).toBeNull()
  })

  // 예전에는 조회 경로에서도 주소의 amount를 그대로 보였다(amount=1 → "결제 금액 ₩1 / 30일"). 조회 경로는 서버가 금액을 대조하지 않는다
  it('조회로 완료된 결제는 서버 주문의 금액을 보인다 — 주소의 금액이 아니다', async () => {
    h.confirmPayment.mockResolvedValue({ success: false, httpStatus: 503 })
    h.getOrderStatus.mockResolvedValue({ httpStatus: 200, status: 'paid', amount: 2900 })
    show('?paymentKey=pk_1&orderId=order_1&amount=1&planType=standard')
    await act(async () => {})
    await flush()
    expect(heading('결제가 완료되었습니다!')).toBeTruthy()
    expect(screen.getByText('₩2,900 / 30일')).toBeTruthy()
    expect(screen.queryByText('₩1 / 30일')).toBeNull()
  })

  it('조회 응답에 금액이 없으면 결제 금액 줄을 보이지 않는다(주소의 값으로 채우지 않는다)', async () => {
    h.confirmPayment.mockResolvedValue({ success: false, httpStatus: 503 })
    h.getOrderStatus.mockResolvedValue({ httpStatus: 200, status: 'paid' })
    show('?paymentKey=pk_1&orderId=order_1&amount=1&planType=standard')
    await act(async () => {})
    await flush()
    expect(heading('결제가 완료되었습니다!')).toBeTruthy()
    expect(screen.queryByText('결제 금액')).toBeNull()
    expect(document.body.textContent).not.toContain('₩1')
  })

  // 결제 직후 구독 조회가 실패하면: 결제는 됐다고 알리고 요금제 표시를 다시 받게 한다(조용히 넘어가지 않는다)
  it('결제는 됐는데 요금제를 다시 받지 못하면 그 사실과 다시 시도를 보이고, 누르면 다시 묻는다. 받으면 안내가 사라진다', async () => {
    h.confirmPayment.mockResolvedValue({ success: true, httpStatus: 200 })
    h.refreshPlan.mockResolvedValue(false)
    show()
    await act(async () => {})
    expect(heading('결제가 완료되었습니다!')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('결제는 완료됐습니다. 화면의 요금제 표시를 새로 고치지 못했습니다.')
    h.refreshPlan.mockResolvedValue(true)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '다시 시도' })))
    expect(h.refreshPlan).toHaveBeenCalledTimes(2)
    expect(h.confirmPayment).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('요금제를 다시 받으면 완료 화면에 경고가 없다', async () => {
    h.confirmPayment.mockResolvedValue({ success: true, httpStatus: 200 })
    show()
    await act(async () => {})
    expect(heading('결제가 완료되었습니다!')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['constructor', 'toString', '__proto__', 'free'])('planType=%s 는 결제 정보로 치지 않는다 — 승인을 보내지 않는다', (plan) => {
    show(`?paymentKey=pk_1&orderId=order_1&amount=2900&planType=${plan}`)
    expect(heading('확인할 결제 정보가 없습니다')).toBeTruthy()
    expect(h.confirmPayment).not.toHaveBeenCalled()
  })

  it('승인 거절(400): 실패 화면에 서버 문구, 다시 시도하기(/pricing)·홈으로 가기, 요금제는 그대로', async () => {
    h.confirmPayment.mockResolvedValue({ success: false, httpStatus: 400, error: '금액이 주문과 다릅니다.' })
    show()
    await act(async () => {})
    expect(heading('결제 처리에 실패했습니다')).toBeTruthy()
    expect(screen.getByText('금액이 주문과 다릅니다.')).toBeTruthy()
    expect(link('다시 시도하기').getAttribute('href')).toBe('/pricing')
    expect(link('홈으로 가기').getAttribute('href')).toBe('/')
    expect(h.refreshPlan).not.toHaveBeenCalled()
  })

  it('결과 미확정(503): 결제 확인 중(role=status) → 주문 조회 paid → 완료', async () => {
    h.confirmPayment.mockResolvedValue({ success: false, httpStatus: 503 })
    h.getOrderStatus.mockResolvedValue({ httpStatus: 200, status: 'paid' })
    show()
    await act(async () => {})
    expect(screen.getByRole('status').textContent).toContain('결제 확인 중')
    expect(localStorage.getItem(CHECKING_STORAGE_KEY)).toContain('order_1')
    await flush()
    expect(h.getOrderStatus).toHaveBeenCalledWith('order_1')
    expect(heading('결제가 완료되었습니다!')).toBeTruthy()
    expect(h.refreshPlan).toHaveBeenCalledTimes(1)
  })

  it('로그인 만료(조회 401): 로그인하기(/auth, 돌아올 곳 /payment/success), 다시 확인하기는 승인 없이 조회만 다시', async () => {
    h.confirmPayment.mockResolvedValue({ success: false, httpStatus: 503 })
    h.getOrderStatus.mockResolvedValue({ httpStatus: 401 })
    show()
    await act(async () => {})
    await flush()
    expect(heading('로그인이 필요합니다')).toBeTruthy()
    expect(h.confirmPayment).toHaveBeenCalledTimes(1)
    expect(h.getOrderStatus).toHaveBeenCalledTimes(1)

    h.getOrderStatus.mockResolvedValue({ httpStatus: 200, status: 'paid' })
    fireEvent.click(screen.getByRole('button', { name: '다시 확인하기' }))
    expect(screen.getByRole('status').textContent).toContain('결제 확인 중')
    await flush()
    expect(h.confirmPayment).toHaveBeenCalledTimes(1)
    expect(h.getOrderStatus).toHaveBeenCalledTimes(2)
    expect(h.getOrderStatus).toHaveBeenLastCalledWith('order_1')
    expect(heading('결제가 완료되었습니다!')).toBeTruthy()

    cleanup()
    h.getOrderStatus.mockResolvedValue({ httpStatus: 401 })
    show()
    await act(async () => {})
    await flush()
    fireEvent.click(link('로그인하기'))
    expect(where()).toBe('/auth|/payment/success')
  })

  it('확인 지연(10분 넘게 processing): 다시 확인하기는 조회만 다시, 내 구독 확인(/profile)', async () => {
    h.confirmPayment.mockResolvedValue({ success: false, httpStatus: 503 })
    h.getOrderStatus.mockResolvedValue({ httpStatus: 200, status: 'processing' })
    show()
    await act(async () => {})
    await act(async () => { await vi.advanceTimersByTimeAsync(11 * 60_000) })
    expect(heading('결제 확인이 지연되고 있습니다')).toBeTruthy()
    expect(link('내 구독 확인').getAttribute('href')).toBe('/profile')
    const polled = h.getOrderStatus.mock.calls.length

    h.getOrderStatus.mockResolvedValue({ httpStatus: 200, status: 'failed' })
    fireEvent.click(screen.getByRole('button', { name: '다시 확인하기' }))
    expect(screen.getByRole('status').textContent).toContain('결제 확인 중')
    await flush()
    expect(h.confirmPayment).toHaveBeenCalledTimes(1)
    expect(h.getOrderStatus).toHaveBeenCalledTimes(polled + 1)
    expect(heading('결제 처리에 실패했습니다')).toBeTruthy()
    expect(screen.getByText('결제가 완료되지 않았습니다. 다시 시도해 주세요.')).toBeTruthy()
  })
})
