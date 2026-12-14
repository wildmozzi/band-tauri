// @vitest-environment jsdom
// 요금제 변경 견적: 서버 응답 검사, 카드·결제 화면에 적는 글, 받기·실패·다시 시도
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const h = vi.hoisted(() => ({ getPlanQuotes: vi.fn<() => Promise<unknown>>() }))
vi.mock('./paymentApi', () => ({ paymentApi: { getPlanQuotes: h.getPlanQuotes } }))
vi.mock('../../shared/lib/apiUrl', () => ({ isApiUrlConfigured: () => true }))

import { FIXTURE_SCHEDULED, planChangeFixture } from './dev/planChangeFixtures'
import {
  cardOffers,
  formatDate,
  formatDay,
  parsePlanChangeInfo,
  quoteAction,
  quotePeriod,
  quoteSummary,
  scheduledSummary,
  usePlanChange,
  useRefreshPlanChange,
  type PlanQuote,
} from './planChange'

const START = '2026-12-25T03:00:00.000Z'
const END = '2027-01-24T03:00:00.000Z'
const NOW = '2026-12-10T03:00:00.000Z'
const NOW_END = '2027-01-09T03:00:00.000Z'

/** 서버 GET /api/payment/quote 응답 모양(server/src/services/paymentOrderService.ts getQuotes) — Standard 사용자, 15일 남음 */
const body = (over: Record<string, unknown> = {}) => ({
  success: true,
  user: { planType: 'standard', subscription: { id: 's1', planType: 'standard', status: 'active', startDate: '2026-11-25T03:00:00.000Z', endDate: START } },
  scheduled: null,
  quotes: {
    standard: { planType: 'standard', kind: 'extend', available: true, price: 2900, amount: 2900, credit: 0, startsAt: START, endsAt: END },
    pro: { planType: 'pro', kind: 'upgrade', available: true, price: 6900, amount: 5450, credit: 1450, startsAt: NOW, endsAt: NOW_END },
  },
  freeDowngrade: { available: true },
  ...over,
})
const withPro = (pro: Record<string, unknown>) => body({ quotes: { ...body().quotes, pro: { ...body().quotes.pro, ...pro } } })
const quote = (over: Partial<PlanQuote>): PlanQuote => ({
  planType: 'pro', kind: 'upgrade', available: true, reason: null, price: 6900, amount: 5450, credit: 1450, startsAt: NOW, endsAt: NOW_END, scheduledMovesTo: null, ...over,
})

describe('parsePlanChangeInfo', () => {
  it('지금 요금제·끝나는 날·요금제별 견적을 꺼낸다', () => {
    const info = parsePlanChangeInfo(body())
    expect(info).toMatchObject({ currentPlan: 'standard', currentEndsAt: START, scheduled: null, freeDowngradeAvailable: true })
    expect(info?.quotes.pro).toEqual(quote({}))
    expect(info?.quotes.standard).toMatchObject({ kind: 'extend', amount: 2900, credit: 0, startsAt: START })
  })

  it('예약된 이용권과 거절 이유를 꺼낸다', () => {
    const info = parsePlanChangeInfo(
      body({
        scheduled: { id: 's2', planType: 'standard', status: 'scheduled', startDate: START, endDate: END, amount: 2900 },
        freeDowngrade: { available: false },
        quotes: { ...body().quotes, standard: { ...body().quotes.standard, available: false, code: 'SCHEDULED_EXISTS', reason: '이미 예약이 있습니다.' } },
      }),
    )
    expect(info?.scheduled).toEqual({ id: 's2', planType: 'standard', startDate: START, endDate: END, amount: 2900 })
    expect(info?.freeDowngradeAvailable).toBe(false)
    expect(info?.quotes.standard).toMatchObject({ available: false, reason: '이미 예약이 있습니다.' })
  })

  it('무료 사용자: 끝나는 날이 없다', () => {
    expect(parsePlanChangeInfo(body({ user: { planType: 'free', subscription: null } }))?.currentEndsAt).toBeNull()
  })

  it.each([
    ['본문 없음', null],
    ['success 아님', body({ success: false })],
    ['user 없음', body({ user: undefined })],
    ['모르는 요금제', body({ user: { planType: 'gold' } })],
    ['quotes 없음', body({ quotes: undefined })],
    ['요금제 하나 빠짐', body({ quotes: { standard: body().quotes.standard } })],
    ['모르는 kind', withPro({ kind: 'gift' })],
    ['글자 금액', withPro({ amount: '5450' })],
    ['음수 크레딧', withPro({ credit: -10 })],
    ['소수 금액', withPro({ amount: 5450.5 })],
    ['날짜가 아닌 시작일', withPro({ startsAt: 'soon' })],
    // 결제할 수 있는 견적은 "가격 − 크레딧 = 결제 금액"이어야 한다 — 어긋나면 금액을 보이지 않는다
    ['가격 − 크레딧 ≠ 결제 금액', withPro({ amount: 5000 })],
    ['0원 결제', withPro({ amount: 0, credit: 6900 })],
    ['어긋난 예약', body({ scheduled: { id: 's2', planType: 'free', startDate: START, endDate: END, amount: 0 } })],
  ])('%s → null (일부만 믿지 않는다)', (_name, value) => {
    expect(parsePlanChangeInfo(value)).toBeNull()
  })
})

describe('카드·결제 화면에 적는 글', () => {
  // 날짜는 보는 사람의 시간대로 적는다 — 기대값도 같은 방법으로 만든다
  const day = (iso: string) => `${new Date(iso).getMonth() + 1}/${new Date(iso).getDate()}`

  it('업그레이드: 서버 금액과 크레딧 그대로, 오늘부터 30일', () => {
    expect(quoteAction(quote({}))).toBe('지금 업그레이드')
    expect(quoteSummary(quote({}))).toBe('지금 업그레이드: ₩5,450 (남은 기간 크레딧 ₩1,450 차감), 오늘부터 30일.')
    expect(quotePeriod(quote({}))).toBe(`오늘부터 30일 (${day(NOW_END)}까지)`)
  })

  it('업그레이드하면 예약이 옮겨 가는 날을 알린다', () => {
    expect(quoteSummary(quote({ scheduledMovesTo: NOW_END }))).toBe(
      `지금 업그레이드: ₩5,450 (남은 기간 크레딧 ₩1,450 차감), 오늘부터 30일. 예약된 이용권은 ${day(NOW_END)}부터로 옮겨집니다.`,
    )
  })

  it('연장: 지금 기간이 끝나는 날부터 30일', () => {
    const q = quote({ kind: 'extend', amount: 6900, credit: 0, startsAt: START, endsAt: END })
    expect(quoteAction(q)).toBe('30일 연장')
    expect(quoteSummary(q)).toBe(`연장: ₩6,900, 지금 기간이 끝나는 ${day(START)}부터 30일.`)
    expect(quotePeriod(q)).toBe(`${day(START)}부터 30일 (${day(END)}까지)`)
  })

  it('하위 요금제 예약: 현재 기간이 끝나는 날부터 그 요금제 30일', () => {
    const q = quote({ planType: 'standard', kind: 'downgrade', price: 2900, amount: 2900, credit: 0, startsAt: START, endsAt: END })
    expect(quoteAction(q)).toBe('Standard 예약')
    expect(quoteSummary(q)).toBe(`예약: ₩2,900, 현재 기간이 끝나는 ${day(START)}부터 Standard 30일.`)
  })

  it('새 결제는 덧붙일 말이 없고, 고를 수 없으면 서버가 준 이유를 적는다', () => {
    expect([quoteAction(quote({ kind: 'new' })), quoteSummary(quote({ kind: 'new' }))]).toEqual([null, null])
    expect(quoteSummary(quote({ kind: 'extend', available: false, reason: '이미 예약이 있습니다.' }))).toBe('이미 예약이 있습니다.')
    expect(quoteSummary(quote({ available: false, reason: null }))).toBe('지금은 이 요금제로 바꿀 수 없습니다.')
  })

  it('날짜 표기와 예약 한 줄', () => {
    expect(formatDay('2026-12-25T03:00:00.000Z')).toBe(day('2026-12-25T03:00:00.000Z'))
    expect(formatDate('2026-06-15T12:00:00.000Z')).toBe('2026. 6. 15.')
    expect(scheduledSummary(FIXTURE_SCHEDULED)).toBe(`Standard 플랜 · ${formatDate(FIXTURE_SCHEDULED.startDate)}부터 30일 (${formatDate(FIXTURE_SCHEDULED.endDate)}까지)`)
  })
})

describe('cardOffers', () => {
  it('무료 사용자·견적을 묻지 않는 상태는 기본 모습이다', () => {
    expect(cardOffers('free', { status: 'loading' })).toBeUndefined()
    expect(cardOffers('pro', { status: 'off' })).toBeUndefined()
  })

  it('서버가 견적을 모르면(예전 서버) 유료 사용자도 기본 모습이다 — 지금 요금제는 꺼지고 나머지는 켜진다', () => {
    expect(cardOffers('pro', { status: 'unsupported' })).toBeUndefined()
    expect(cardOffers('standard', { status: 'unsupported' })).toBeUndefined()
  })

  it('받은 견적이 지금 요금제와 어긋나면 쓰지 않는다(곧 새 견적이 온다)', () => {
    expect(cardOffers('pro', { status: 'ready', info: planChangeFixture('standard') })).toBeUndefined()
  })

  it('유료 사용자: 견적대로 버튼을 정한다', () => {
    const offers = cardOffers('pro', { status: 'ready', info: planChangeFixture('pro') })
    expect(offers?.pro).toMatchObject({ label: '30일 연장', disabled: false })
    expect(offers?.standard).toMatchObject({ label: 'Standard 예약', disabled: false })
    expect(offers?.free).toBeUndefined()
  })

  it('예약이 있으면 무료로 내리기를 막는다', () => {
    const offers = cardOffers('pro', { status: 'ready', info: planChangeFixture('pro', { scheduled: FIXTURE_SCHEDULED }) })
    expect(offers?.free?.disabled).toBe(true)
    expect(offers?.pro?.disabled).toBe(true)
  })
})

describe('usePlanChange', () => {
  function Probe({ userId = 'u1' as string | null, plan = 'standard' as 'standard' | null }) {
    const state = usePlanChange(userId, plan)
    const refresh = useRefreshPlanChange()
    return (
      <div>
        <span data-testid="state">{state.status === 'ready' ? `ready:${state.info.quotes.pro.amount}` : state.status}</span>
        {state.status === 'failed' && <button onClick={state.retry}>retry</button>}
        <button onClick={() => void refresh()}>refresh</button>
      </div>
    )
  }
  const show = (props: Parameters<typeof Probe>[0] = {}) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}>
        <Probe {...props} />
      </QueryClientProvider>,
    )
  const state = () => screen.getByTestId('state').textContent

  beforeEach(() => h.getPlanQuotes.mockReset())
  afterEach(cleanup)

  it('로그인 전·요금제를 모를 때는 묻지 않는다', () => {
    show({ userId: null })
    expect(state()).toBe('off')
    cleanup()
    show({ plan: null })
    expect(state()).toBe('off')
    expect(h.getPlanQuotes).not.toHaveBeenCalled()
  })

  it('받는 중 → 받음', async () => {
    h.getPlanQuotes.mockResolvedValue(body())
    show()
    expect(state()).toBe('loading')
    await waitFor(() => expect(state()).toBe('ready:5450'))
  })

  it('어긋난 응답·실패는 failed이고, 다시 시도하면 다시 묻는다', async () => {
    h.getPlanQuotes.mockResolvedValue(withPro({ amount: 1 }))
    show()
    await waitFor(() => expect(state()).toBe('failed'))
    h.getPlanQuotes.mockResolvedValue(body())
    fireEvent.click(screen.getByRole('button', { name: 'retry' }))
    await waitFor(() => expect(state()).toBe('ready:5450'))
  })

  it('서버에 견적 주소가 없으면(404 → null) 실패가 아니라 unsupported다', async () => {
    h.getPlanQuotes.mockResolvedValue(null)
    show()
    await waitFor(() => expect(state()).toBe('unsupported'))
    expect(h.getPlanQuotes).toHaveBeenCalledTimes(1)
  })

  it('다시 받게 하면(결제·취소 뒤) 새 금액으로 바뀐다', async () => {
    h.getPlanQuotes.mockResolvedValue(body())
    show()
    await waitFor(() => expect(state()).toBe('ready:5450'))
    h.getPlanQuotes.mockResolvedValue(withPro({ amount: 5460, credit: 1440 }))
    fireEvent.click(screen.getByRole('button', { name: 'refresh' }))
    await waitFor(() => expect(state()).toBe('ready:5460'))
  })
})
