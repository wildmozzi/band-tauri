// 결제 API 래퍼(paymentApi·subscriptionApi): 무료로 내리기·구독 조회·요금제 정보 — 보내는 값과 서버 답의 검사
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../shared/lib/apiUrl', () => ({ getApiUrl: () => 'https://api.test' }))
vi.mock('../../shared/lib/authHeaders', () => ({ authHeaders: async () => ({ Authorization: 'Bearer token-a' }) }))

import { paymentApi } from './paymentApi'
import * as subscriptionApi from './subscriptionApi'

const fetchMock = vi.fn<typeof fetch>()
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('downgradeToFree', () => {
  it('POST /change-plan 에 newPlan=free만 보낸다 — 누구인지는 토큰으로만(본문에 userId 없음)', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, message: '플랜이 변경되었습니다.', newPlan: 'free' }))
    // 응답의 newPlan은 돌려주지 않는다 — 서버가 실제 구독과 무관하게 고정 값으로 답하므로, 지금 요금제는 구독 조회로 확인한다
    expect(await subscriptionApi.downgradeToFree()).toEqual({ success: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.test/api/payment/change-plan')
    expect(init?.method).toBe('POST')
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-a', 'Content-Type': 'application/json' })
    expect(JSON.parse(init?.body as string)).toStrictEqual({ newPlan: 'free' })
  })

  it.each([
    ['401', json(401, { success: false, error: '로그인이 필요합니다.' }), '로그인이 필요합니다.'],
    ['503', json(503, { success: false, error: '결제 시스템을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.' }), '결제 시스템을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.'],
    ['JSON이 아닌 오류 페이지', new Response('<html>Bad Gateway</html>', { status: 502 }), '플랜 변경에 실패했습니다. 잠시 후 다시 시도해 주세요.'],
    ['200인데 success가 아님', json(200, { newPlan: 'free' }), '플랜 변경에 실패했습니다. 잠시 후 다시 시도해 주세요.'],
  ])('%s → 실패와 이유', async (_name, response, error) => {
    fetchMock.mockResolvedValue(response)
    expect(await subscriptionApi.downgradeToFree()).toEqual({ success: false, error })
  })

  it('요청이 실패하면(네트워크) 실패로 돌려준다', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await subscriptionApi.downgradeToFree()).toEqual({ success: false, error: '플랜 변경 요청에 실패했습니다. 네트워크를 확인해 주세요.' })
  })
})

describe('getUserSubscription', () => {
  it('GET /subscription 을 토큰으로 묻고 서버가 답한 요금제를 돌려준다', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, user: { id: 'a', planType: 'pro', subscription: null } }))
    const result = await subscriptionApi.getUserSubscription()
    expect(result.success).toBe(true)
    expect(result.user?.planType).toBe('pro')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.test/api/payment/subscription')
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-a' })
  })

  it.each([
    ['401', json(401, { success: false, error: '로그인이 필요합니다.' })],
    ['요금제가 아닌 값(물려받은 키 이름)', json(200, { success: true, user: { id: 'a', planType: 'constructor' } })],
    ['모르는 요금제', json(200, { success: true, user: { id: 'a', planType: 'enterprise' } })],
    ['user 없음', json(200, { success: true })],
    ['JSON이 아닌 본문', new Response('oops', { status: 200 })],
  ])('%s → 받지 않은 것으로 친다', async (_name, response) => {
    fetchMock.mockResolvedValue(response)
    const result = await subscriptionApi.getUserSubscription()
    expect(result.success).toBe(false)
    expect(result.user).toBeUndefined()
  })
})

describe('getPlans', () => {
  it('GET /plans 의 본문을 그대로 돌려준다(공개 — 토큰 없이)', async () => {
    const body = { success: true, plans: { free: { price: 0 }, standard: { price: 2900 }, pro: { price: 6900 } } }
    fetchMock.mockResolvedValue(json(200, body))
    expect(await paymentApi.getPlans()).toEqual(body)
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/payment/plans')
    expect(fetchMock.mock.calls[0][1]).toBeUndefined()
  })

  it('오류 응답이면 던진다', async () => {
    fetchMock.mockResolvedValue(json(500, { success: false }))
    await expect(paymentApi.getPlans()).rejects.toThrow('요금제 정보 조회 실패 (500)')
  })
})

describe('getOrderStatus', () => {
  it('서버 주문의 상태와 금액을 돌려준다', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, order: { orderId: 'order_1', planType: 'pro', amount: 6900, status: 'paid' } }))
    expect(await paymentApi.getOrderStatus('order_1')).toEqual({ httpStatus: 200, status: 'paid', amount: 6900, pass: null, error: undefined })
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/api/payment/orders/order_1')
  })

  it.each([
    ['금액 없음', { orderId: 'order_1', status: 'paid' }],
    ['글자 금액', { orderId: 'order_1', status: 'paid', amount: '6900' }],
    ['소수', { orderId: 'order_1', status: 'paid', amount: 1.5 }],
  ])('%s → 금액을 모르는 것으로 친다', async (_name, order) => {
    fetchMock.mockResolvedValue(json(200, { success: true, order }))
    expect((await paymentApi.getOrderStatus('order_1')).amount).toBeUndefined()
  })
})

describe('getPlanQuotes', () => {
  it('GET /quote 를 토큰으로 묻고 본문을 그대로 돌려준다', async () => {
    fetchMock.mockResolvedValue(json(200, { success: true, quotes: {} }))
    expect(await paymentApi.getPlanQuotes()).toEqual({ success: true, quotes: {} })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.test/api/payment/quote')
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer token-a' })
  })

  it('404(서버에 이 주소가 없다 — 예전 서버)는 던지지 않고 null', async () => {
    fetchMock.mockResolvedValue(new Response('<pre>Cannot GET /api/payment/quote</pre>', { status: 404 }))
    expect(await paymentApi.getPlanQuotes()).toBeNull()
  })

  it.each([401, 500, 503])('%i 는 던진다(화면은 다시 시도를 보인다)', async (status) => {
    fetchMock.mockResolvedValue(json(status, { success: false }))
    await expect(paymentApi.getPlanQuotes()).rejects.toThrow(String(status))
  })
})
