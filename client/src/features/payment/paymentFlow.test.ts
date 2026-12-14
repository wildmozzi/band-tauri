import { describe, it, expect } from 'vitest'
import {
  CHECKING_STORAGE_KEY,
  MAX_CHECK_MS,
  POLL_DELAYS_MS,
  isUncertainConfirm,
  loadChecking,
  pollDelay,
  pollOrder,
  recheckOrder,
  CHECKING_STATE_MAX_AGE_MS,
  runPaymentFlow,
  type ConfirmOutcome,
  type ConfirmParams,
  type KeyValueStorage,
  type OrderStatusResult,
  type PaymentFlowDeps,
} from './paymentFlow'

/** 하네스 시계의 시작 시각 */
const T0 = 1_000_000

const PARAMS: ConfirmParams = { paymentKey: 'pk_1', orderId: 'ord_0123456789abcdef', amount: 6900, planType: 'pro' }

class MemoryStorage implements KeyValueStorage {
  map = new Map<string, string>()
  getItem(k: string) { return this.map.get(k) ?? null }
  setItem(k: string, v: string) { this.map.set(k, v) }
  removeItem(k: string) { this.map.delete(k) }
}

/** 가짜 시계·서버: sleep은 시계만 앞으로 돌린다 */
function harness(opts: {
  confirm?: ConfirmOutcome[]
  statuses?: (OrderStatusResult | ((t: number) => OrderStatusResult))[]
  storage?: MemoryStorage
}) {
  let t = T0
  const sleeps: number[] = []
  const confirms: ConfirmParams[] = []
  const statusCalls: string[] = []
  let checking = 0
  const storage = opts.storage ?? new MemoryStorage()
  const deps: PaymentFlowDeps = {
    async confirm(p) {
      confirms.push(p)
      const seq = opts.confirm ?? [{ httpStatus: 200, success: true }]
      return seq[Math.min(confirms.length - 1, seq.length - 1)]
    },
    async getStatus(id) {
      statusCalls.push(id)
      const seq = opts.statuses ?? [{ httpStatus: 200, status: 'processing' }]
      const s = seq[Math.min(statusCalls.length - 1, seq.length - 1)]
      return typeof s === 'function' ? s(t) : s
    },
    async sleep(ms) { sleeps.push(ms); t += ms },
    now: () => t,
    storage,
    onChecking: () => { checking++ },
  }
  return { deps, sleeps, confirms, statusCalls, storage, checkingCount: () => checking, now: () => t }
}

describe('backoff', () => {
  it('doubles up to a 30s cap', () => {
    expect([0, 1, 2, 3, 4, 5, 20].map(pollDelay)).toEqual([2000, 4000, 8000, 15000, 30000, 30000, 30000])
  })
  it('stays under the server payment rate limit (30/min)', () => {
    // 가장 빠른 첫 1분 동안의 조회 수
    let t = 0, n = 0
    for (let i = 0; t < 60_000; i++) { t += pollDelay(i); n++ }
    expect(n).toBeLessThan(30)
  })
  it('treats 503 / gateway errors / no response as uncertain, everything else as final', () => {
    for (const s of [0, 502, 503, 504]) expect(isUncertainConfirm(s)).toBe(true)
    for (const s of [200, 400, 401, 404, 409, 410, 429, 500]) expect(isUncertainConfirm(s)).toBe(false)
  })
})

describe('runPaymentFlow', () => {
  it('confirm 200 → paid without polling', async () => {
    const h = harness({})
    expect(await runPaymentFlow(PARAMS, h.deps)).toEqual({ kind: 'paid', planType: 'pro', amount: 6900, pass: null })
    expect(h.statusCalls).toEqual([])
    expect(h.checkingCount()).toBe(0)
  })

  it('confirm 4xx → failed with the server message, no polling', async () => {
    const h = harness({ confirm: [{ httpStatus: 400, success: false, error: '주문 정보와 결제 정보가 일치하지 않습니다.' }] })
    expect(await runPaymentFlow(PARAMS, h.deps)).toEqual({ kind: 'failed', error: '주문 정보와 결제 정보가 일치하지 않습니다.' })
    expect(h.statusCalls).toEqual([])
  })

  it('503 → checking → polls with exponential backoff → paid', async () => {
    const h = harness({
      confirm: [{ httpStatus: 503, success: false, error: '결제 결과를 확인하고 있습니다.' }],
      statuses: [
        { httpStatus: 200, status: 'processing' },
        { httpStatus: 0 }, // 네트워크 오류는 계속 조회
        { httpStatus: 429 },
        { httpStatus: 200, status: 'processing' },
        { httpStatus: 200, status: 'paid' },
      ],
    })
    const r = await runPaymentFlow(PARAMS, h.deps)
    expect(r).toEqual({ kind: 'paid', planType: 'pro', amount: null, pass: null })
    expect(h.checkingCount()).toBe(1)
    expect(h.sleeps).toEqual(POLL_DELAYS_MS.slice(0, 5))
    expect(h.statusCalls.every(id => id === PARAMS.orderId)).toBe(true)
    expect(h.confirms).toHaveLength(1) // 조회 중엔 다시 승인하지 않는다
    expect(h.storage.getItem(CHECKING_STORAGE_KEY)).toBeNull() // 끝나면 지운다
  })

  it('503 → checking state is persisted while polling (survives reload)', async () => {
    let seen: unknown = null
    const storage = new MemoryStorage()
    const h = harness({
      storage,
      confirm: [{ httpStatus: 503, success: false }],
      statuses: [() => { seen = loadChecking(storage, T0); return { httpStatus: 200, status: 'paid' } }],
    })
    await runPaymentFlow(PARAMS, h.deps)
    expect(seen).toMatchObject(PARAMS)
  })

  it('response lost (fetch failed) is treated like 503', async () => {
    const h = harness({ confirm: [{ httpStatus: 0, success: false }], statuses: [{ httpStatus: 200, status: 'paid' }] })
    expect((await runPaymentFlow(PARAMS, h.deps)).kind).toBe('paid')
    expect(h.checkingCount()).toBe(1)
  })

  // 조회 경로는 서버가 요청 금액을 대조하지 않는다 — 금액은 서버 주문의 값만 쓰고, 없으면 모른다(null). 주소에서 온 값(PARAMS.amount)을 쓰지 않는다
  it('503 → poll paid: amount is the server order amount, not the request amount', async () => {
    const h = harness({ confirm: [{ httpStatus: 503, success: false }], statuses: [{ httpStatus: 200, status: 'paid', amount: 2900 }] })
    expect(await runPaymentFlow({ ...PARAMS, amount: 1 }, h.deps)).toEqual({ kind: 'paid', planType: 'pro', amount: 2900, pass: null })
  })

  it('reload while checking: restores and polls without re-sending confirm', async () => {
    const storage = new MemoryStorage()
    storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 }))
    const h = harness({ storage, statuses: [{ httpStatus: 200, status: 'processing' }, { httpStatus: 200, status: 'paid' }] })
    expect(await runPaymentFlow(PARAMS, h.deps)).toEqual({ kind: 'paid', planType: 'pro', amount: null, pass: null })
    expect(h.confirms).toHaveLength(0)
    expect(h.checkingCount()).toBe(1)
    expect(storage.getItem(CHECKING_STORAGE_KEY)).toBeNull()
  })

  it('stored state for a different order is ignored (new payment confirms normally)', async () => {
    const storage = new MemoryStorage()
    storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, orderId: 'ord_other_order_1', startedAt: T0 }))
    const h = harness({ storage })
    expect((await runPaymentFlow(PARAMS, h.deps)).kind).toBe('paid')
    expect(h.confirms).toHaveLength(1)
  })

  it('corrupt stored state is ignored', () => {
    const s = new MemoryStorage()
    s.setItem(CHECKING_STORAGE_KEY, '{not json')
    expect(loadChecking(s)).toBeNull()
    s.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ orderId: 'x', planType: 'enterprise' }))
    expect(loadChecking(s)).toBeNull()
    expect(loadChecking(null)).toBeNull()
  })
})

describe('pollOrder final states', () => {
  for (const [status, msg] of [['failed', '완료되지 않았습니다'], ['cancelled', '취소'], ['expired', '만료']] as const) {
    it(`${status} → failed with a message, state cleared`, async () => {
      const storage = new MemoryStorage()
      storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 }))
      const h = harness({ storage, statuses: [{ httpStatus: 200, status }] })
      const r = await pollOrder({ ...PARAMS, startedAt: T0 }, h.deps)
      expect(r.kind).toBe('failed')
      expect(r.kind === 'failed' && r.error).toContain(msg)
      expect(storage.getItem(CHECKING_STORAGE_KEY)).toBeNull()
    })
  }

  it('404 (not my order / unknown) → failed', async () => {
    const h = harness({ statuses: [{ httpStatus: 404, error: '주문을 찾을 수 없습니다.' }] })
    expect(await pollOrder({ ...PARAMS, startedAt: T0 }, h.deps)).toEqual({ kind: 'failed', error: '주문을 찾을 수 없습니다.' })
  })

  it('created (server never received confirm) → re-sends confirm once', async () => {
    const h = harness({
      confirm: [{ httpStatus: 200, success: true }],
      statuses: [{ httpStatus: 200, status: 'created' }],
    })
    expect(await pollOrder({ ...PARAMS, startedAt: T0 }, h.deps)).toEqual({ kind: 'paid', planType: 'pro', amount: 6900, pass: null })
    expect(h.confirms).toEqual([PARAMS])
  })

  it('times out after MAX_CHECK_MS but keeps the state for a later re-check', async () => {
    const storage = new MemoryStorage()
    storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 }))
    const h = harness({ storage })
    expect(await pollOrder({ ...PARAMS, startedAt: T0 }, h.deps)).toEqual({ kind: 'timeout' })
    const waited = h.sleeps.reduce((a, b) => a + b, 0)
    expect(waited).toBeGreaterThanOrEqual(MAX_CHECK_MS)
    expect(waited).toBeLessThan(MAX_CHECK_MS + 30_001)
    expect(storage.getItem(CHECKING_STORAGE_KEY)).not.toBeNull()
  })

  it('stops when the screen is left', async () => {
    const h = harness({})
    let left = false
    h.deps.isCancelled = () => left
    h.deps.sleep = async () => { left = true }
    expect(await pollOrder({ ...PARAMS, startedAt: T0 }, h.deps)).toEqual({ kind: 'aborted' })
    expect(h.statusCalls).toEqual([])
  })
})

describe('리뷰 #8 L1: 새로고침해도 대기 한도·재전송 횟수 유지', () => {
  it('reload restores the original deadline instead of starting a new 10-minute window', async () => {
    const storage = new MemoryStorage()
    // 9분 30초 전에 시작한 확인 창
    storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 - 9.5 * 60_000 }))
    const h = harness({ storage })
    expect(await runPaymentFlow(PARAMS, h.deps)).toEqual({ kind: 'timeout' })
    // 남은 30초 + 마지막 간격(최대 30초) 안에 끝난다 (새 10분 창이 아님)
    expect(h.sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(30_000 + 30_000)
    expect(h.confirms).toHaveLength(0)
  })

  it('reload after the deadline still checks once (a late result is shown)', async () => {
    const storage = new MemoryStorage()
    storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 - 60 * 60_000 }))
    const h = harness({ storage, statuses: [{ httpStatus: 200, status: 'paid' }] })
    expect((await runPaymentFlow(PARAMS, h.deps)).kind).toBe('paid')
    expect(h.statusCalls).toHaveLength(1)
  })

  it('confirm re-send is persisted: a reload does not re-send again in the same window', async () => {
    const storage = new MemoryStorage()
    storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 }))
    const first = harness({ storage, confirm: [{ httpStatus: 503, success: false }], statuses: [{ httpStatus: 200, status: 'created' }] })
    let calls = 0
    first.deps.isCancelled = () => ++calls > 3 // 몇 번 조회 후 "새로고침"
    await runPaymentFlow(PARAMS, first.deps)
    expect(first.confirms).toHaveLength(1)
    expect(loadChecking(storage, T0)?.resent).toBe(true)

    const second = harness({ storage, statuses: [{ httpStatus: 200, status: 'created' }, { httpStatus: 200, status: 'paid' }] })
    expect((await runPaymentFlow(PARAMS, second.deps)).kind).toBe('paid')
    expect(second.confirms).toHaveLength(0)
  })

  it('"다시 확인" opens a fresh window (new deadline, one more re-send allowed)', async () => {
    const storage = new MemoryStorage()
    storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 - 60 * 60_000, resent: true }))
    const h = harness({ storage, statuses: [{ httpStatus: 200, status: 'created' }], confirm: [{ httpStatus: 200, success: true }] })
    expect((await recheckOrder(PARAMS, h.deps)).kind).toBe('paid')
    expect(h.confirms).toEqual([PARAMS])
  })

  it('stored state older than 24h is discarded', () => {
    const s = new MemoryStorage()
    s.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 }))
    expect(loadChecking(s, T0 + CHECKING_STATE_MAX_AGE_MS - 1)).not.toBeNull()
    expect(loadChecking(s, T0 + CHECKING_STATE_MAX_AGE_MS + 1)).toBeNull()
    expect(s.getItem(CHECKING_STORAGE_KEY)).toBeNull()
  })

  it('confirm requests carry only the confirm fields (no stored metadata)', async () => {
    const storage = new MemoryStorage()
    storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 }))
    const h = harness({ storage, statuses: [{ httpStatus: 200, status: 'created' }] })
    await runPaymentFlow(PARAMS, h.deps)
    expect(h.confirms[0]).toEqual(PARAMS)
  })
})

describe('리뷰 #8 L2: 폴링 중 401/403이면 중단', () => {
  for (const code of [401, 403]) {
    it(`${code} → unauthorized immediately, checking state kept for after login`, async () => {
      const storage = new MemoryStorage()
      storage.setItem(CHECKING_STORAGE_KEY, JSON.stringify({ ...PARAMS, startedAt: T0 }))
      const h = harness({ storage, statuses: [{ httpStatus: 200, status: 'processing' }, { httpStatus: code }] })
      expect(await runPaymentFlow(PARAMS, h.deps)).toEqual({ kind: 'unauthorized' })
      expect(h.statusCalls).toHaveLength(2)
      expect(loadChecking(storage, T0)).toMatchObject(PARAMS)
    })
  }
})
