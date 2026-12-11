// @vitest-environment jsdom
// 서버 가격표: 응답 검사, 금액 표기, 받기·실패·다시 시도
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const h = vi.hoisted(() => ({ getPlans: vi.fn<() => Promise<unknown>>() }))
vi.mock('./paymentApi', () => ({ paymentApi: { getPlans: h.getPlans } }))

import { formatWon, parsePlanPrices, priceLabel, usePlanPrices, useRefreshPlanPrices } from './planPrices'

/** 서버 GET /api/payment/plans 응답 모양(server/src/routes/payment.ts) */
const body = (standard: unknown = 2900, pro: unknown = 6900) => ({
  success: true,
  plans: {
    free: { name: '무료 플랜', price: 0, features: [] },
    standard: { name: 'Standard 플랜', price: standard, features: [] },
    pro: { name: 'Pro 플랜', price: pro, features: [] },
  },
})

describe('parsePlanPrices', () => {
  it('요금제별 가격을 꺼낸다', () => {
    expect(parsePlanPrices(body())).toEqual({ free: 0, standard: 2900, pro: 6900 })
  })

  it.each([
    ['본문 없음', null],
    ['plans 없음', { success: true }],
    ['요금제 하나 빠짐', { plans: { free: { price: 0 }, standard: { price: 2900 } } }],
    ['글자 가격', body('2900')],
    ['음수', body(-1)],
    ['소수', body(2900.5)],
    ['NaN', body(Number.NaN)],
    ['가격 없음', body(null)],
    // 유료 요금제의 0원은 잘못된 가격표다 — "₩0 결제하기"를 내놓지 않는다
    ['유료 요금제가 0원', body(0)],
    ['Pro가 0원', body(2900, 0)],
    ['무료가 0원이 아님', { plans: { free: { price: 100 }, standard: { price: 2900 }, pro: { price: 6900 } } }],
  ])('%s → null (일부만 믿지 않는다)', (_name, value) => {
    expect(parsePlanPrices(value)).toBeNull()
  })

  it('물려받은 키는 요금제로 치지 않는다', () => {
    const inherited = Object.create({ free: { price: 0 }, standard: { price: 1 }, pro: { price: 2 } })
    expect(parsePlanPrices({ plans: inherited })).toBeNull()
  })
})

describe('금액 표기', () => {
  it('오늘 화면의 글자 그대로다', () => {
    expect(formatWon(0)).toBe('₩0')
    expect(formatWon(2900)).toBe('₩2,900')
    expect(formatWon(6900)).toBe('₩6,900')
    expect(formatWon(1234567)).toBe('₩1,234,567')
  })

  it('가격을 모르면 줄표', () => {
    expect(priceLabel({ status: 'loading' }, 'pro')).toBe('—')
    expect(priceLabel({ status: 'failed', retry: () => {} }, 'pro')).toBe('—')
    expect(priceLabel({ status: 'ready', prices: { free: 0, standard: 2900, pro: 6900 } }, 'pro')).toBe('₩6,900')
  })
})

function Probe() {
  const state = usePlanPrices()
  const refresh = useRefreshPlanPrices()
  return (
    <>
      <output>{state.status === 'ready' ? `ready ${state.prices.standard}/${state.prices.pro}` : state.status}</output>
      {state.status === 'failed' && <button onClick={state.retry}>retry</button>}
      <button onClick={refresh}>refresh</button>
    </>
  )
}
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Probe />
      <Probe />
    </QueryClientProvider>,
  )
const states = () => screen.getAllByRole('status').map((o) => o.textContent)

describe('usePlanPrices', () => {
  beforeEach(() => h.getPlans.mockReset())
  afterEach(cleanup)

  it('받는 중 → 서버 값. 여러 화면이 같이 써도 한 번만 받는다', async () => {
    h.getPlans.mockResolvedValue(body(3300, 9900))
    show()
    expect(states()).toEqual(['loading', 'loading'])
    await waitFor(() => expect(states()).toEqual(['ready 3300/9900', 'ready 3300/9900']))
    expect(h.getPlans).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['요청 실패', () => Promise.reject(new Error('network'))],
    ['모양이 다른 응답', () => Promise.resolve({ plans: { free: { price: 0 } } })],
  ])('%s → failed, 다시 시도하면 받는다', async (_name, fail) => {
    h.getPlans.mockImplementation(fail)
    show()
    await waitFor(() => expect(states()).toEqual(['failed', 'failed']))
    h.getPlans.mockResolvedValue(body())
    fireEvent.click(screen.getAllByRole('button', { name: 'retry' })[0])
    await waitFor(() => expect(states()).toEqual(['ready 2900/6900', 'ready 2900/6900']))
  })

  // 오프라인이면 TanStack Query가 요청을 멈춰 두어(paused) 끝없이 받는 중이 된다 — 바로 시도해 실패로 끝나야 안내와 다시 시도가 보인다
  it('오프라인이어도 멈춰 두지 않고 시도한다 → 실패하면 failed, 다시 시도하면 받는다', async () => {
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    try {
      h.getPlans.mockRejectedValue(new TypeError('Failed to fetch'))
      show()
      await waitFor(() => expect(states()).toEqual(['failed', 'failed']))
      expect(h.getPlans).toHaveBeenCalled()
      h.getPlans.mockResolvedValue(body())
      fireEvent.click(screen.getAllByRole('button', { name: 'retry' })[0])
      await waitFor(() => expect(states()).toEqual(['ready 2900/6900', 'ready 2900/6900']))
    } finally {
      offline.mockRestore()
      window.dispatchEvent(new Event('online'))
    }
  })

  it('다시 받게 하면 새 가격으로 바뀐다', async () => {
    h.getPlans.mockResolvedValue(body())
    show()
    await waitFor(() => expect(states()[0]).toBe('ready 2900/6900'))
    h.getPlans.mockResolvedValue(body(3300))
    fireEvent.click(screen.getAllByRole('button', { name: 'refresh' })[0])
    await waitFor(() => expect(states()).toEqual(['ready 3300/6900', 'ready 3300/6900']))
  })
})
