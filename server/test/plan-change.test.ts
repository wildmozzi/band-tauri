/**
 * 요금제 변경 규칙 (P2-43 ⑧) — 견적 계산(순수)과 서비스 흐름(메모리 저장소 + 가상 시계).
 * 업그레이드 크레딧·10원 올림·경계, 같은 요금제 연장, 하위 요금제 예약, 예약은 하나, 예약 취소 = 전액 환불,
 * 기간이 끝나면 예약이 활성으로, 금액 변조·상태 변경 거부, 겹친 결제(승인 중 상태가 바뀜)의 자동 환불.
 * 실제 SQL(016)은 migration-016.test.ts가 Postgres(PGlite)에서 실행한다.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { SubscriptionService, PLAN_STATE_REFUNDED_MESSAGE, type PaymentGateway } from '../src/services/subscriptionService'
import { PaymentOrderService, PLAN_STATE_CHANGED_MESSAGE } from '../src/services/paymentOrderService'
import {
  quotePlanChange, upgradeCharge, FREE_BLOCKED_BY_SCHEDULED_MESSAGE, SCHEDULED_EXISTS_MESSAGE, type PlanState,
  CANCEL_IN_PROGRESS_MESSAGE,
} from '../src/services/planChange'
import { ServiceError } from '../src/services/errors'
import { PlanStateError } from '../src/repositories/errors'
import type { PaidPlan, SubscriptionRecord } from '../src/repositories/subscriptionRepository'
import type { PaymentResponse, TossPaymentLookup } from '../src/types/payment'
import { MemorySubscriptionRepository } from './fakes/memorySubscriptionRepository'
import { MemoryPaymentOrderRepository } from './fakes/memoryPaymentOrderRepository'

const DAY = 86_400_000
const PERIOD = 30 * DAY
const T0 = new Date('2026-12-01T00:00:00.000Z')

const sub = (planType: PaidPlan, start: Date, status: SubscriptionRecord['status'] = 'active'): SubscriptionRecord => ({
  id: `sub-${planType}-${status}`, userId: 'u1', planType, status, startDate: start, endDate: new Date(start.getTime() + PERIOD),
  paymentKey: `pk-${planType}`, amount: 0, createdAt: start, updatedAt: start,
})
const at = (ms: number) => new Date(T0.getTime() + ms)
const state = (current: SubscriptionRecord | null, scheduled: SubscriptionRecord | null = null, legacy = false): PlanState => ({ current, scheduled, legacy })

describe('upgradeCharge: 새 가격 − 현재 가격 × 남은 시간 / 30일, 10원 올림', () => {
  it('the decision example: Standard 30,000 / Pro 100,000, 15 days left → 85,000', () => {
    assert.equal(upgradeCharge(100_000, 30_000, 15 * DAY), 85_000)
  })

  it('boundaries: nothing left → full price; everything left → price difference', () => {
    assert.equal(upgradeCharge(100_000, 30_000, 0), 100_000, 'exactly at the end')
    assert.equal(upgradeCharge(100_000, 30_000, 1), 100_000, '1 ms left: credit under 10 won rounds away')
    assert.equal(upgradeCharge(100_000, 30_000, 1000), 100_000, '1 s left')
    assert.equal(upgradeCharge(100_000, 30_000, PERIOD), 70_000, 'bought a moment ago')
    assert.equal(upgradeCharge(100_000, 30_000, PERIOD - 1), 70_010, '1 ms used: rounds up to the next 10')
  })

  it('remaining time is clamped to 0..30 days (never a negative credit, never more than the current price)', () => {
    assert.equal(upgradeCharge(100_000, 30_000, -5 * DAY), 100_000)
    assert.equal(upgradeCharge(100_000, 30_000, 45 * DAY), 70_000)
  })

  it('rounds UP to 10 won, with the real price table (2,900 / 6,900)', () => {
    assert.equal(upgradeCharge(6900, 2900, 15 * DAY), 5450, '6900 − 1450 (already a multiple of 10)')
    assert.equal(upgradeCharge(6900, 2900, 10 * DAY), 5940, '6900 − 966.67 = 5933.33 → 5940')
    assert.equal(upgradeCharge(6900, 2900, 1 * DAY), 6810, '6900 − 96.67 = 6803.33 → 6810')
    assert.equal(upgradeCharge(6900, 2900, 29 * DAY), 4100, '6900 − 2803.33 = 4096.67 → 4100')
    for (let h = 0; h <= 30 * 24; h += 7) {
      const charge = upgradeCharge(6900, 2900, h * 3_600_000)
      const exact = 6900 - 2900 * (h * 3_600_000) / PERIOD
      assert.equal(charge % 10, 0)
      assert.ok(charge >= exact && charge < exact + 10, `h=${h}: ${charge} is the smallest multiple of 10 ≥ ${exact}`)
    }
  })

  it('is exact at 10-won boundaries (integer arithmetic, no float drift)', () => {
    // 남은 시간이 정확히 기간의 1/3 → 크레딧 10,000 → 90,000 (1 더 올리지 않는다)
    assert.equal(upgradeCharge(100_000, 30_000, PERIOD / 3), 90_000)
    assert.equal(upgradeCharge(100_000, 30_000, PERIOD / 3 - 1), 90_010)
    assert.equal(upgradeCharge(100_000, 30_000, PERIOD / 3 + 1), 90_000)
  })
})

describe('quotePlanChange', () => {
  const prices = { free: 0, standard: 30_000, pro: 100_000 }

  it('no current pass → new: full price, 30 days from now', () => {
    const q = quotePlanChange(state(null), 'pro', at(0), prices)
    assert.deepEqual(q, { planType: 'pro', kind: 'new', available: true, price: 100_000, amount: 100_000, credit: 0, startsAt: at(0), endsAt: at(PERIOD) })
  })

  it('higher plan → upgrade: starts now, charge = price − credit, amount + credit = price', () => {
    const q = quotePlanChange(state(sub('standard', T0)), 'pro', at(15 * DAY), prices)
    assert.deepEqual(q, {
      planType: 'pro', kind: 'upgrade', available: true, price: 100_000, amount: 85_000, credit: 15_000,
      startsAt: at(15 * DAY), endsAt: at(45 * DAY),
    })
  })

  it('same plan → extend: full price, starts when the current pass ends', () => {
    const q = quotePlanChange(state(sub('standard', T0)), 'standard', at(10 * DAY), prices)
    assert.deepEqual(q, {
      planType: 'standard', kind: 'extend', available: true, price: 30_000, amount: 30_000, credit: 0, startsAt: at(PERIOD), endsAt: at(2 * PERIOD),
    })
  })

  it('lower paid plan → downgrade: full price of the lower plan, starts when the current pass ends', () => {
    const q = quotePlanChange(state(sub('pro', T0)), 'standard', at(29 * DAY), prices)
    assert.deepEqual([q.kind, q.available, q.amount, q.credit, q.startsAt, q.endsAt], ['downgrade', true, 30_000, 0, at(PERIOD), at(2 * PERIOD)])
  })

  it('a scheduled pass exists → extend and downgrade are refused; upgrade is still offered and says where the scheduled pass moves', () => {
    const withScheduled = state(sub('standard', T0), sub('standard', at(PERIOD), 'scheduled'))
    const extend = quotePlanChange(withScheduled, 'standard', at(DAY), prices)
    assert.deepEqual([extend.available, extend.code, extend.reason], [false, 'SCHEDULED_EXISTS', SCHEDULED_EXISTS_MESSAGE])
    const down = quotePlanChange(state(sub('pro', T0), sub('pro', at(PERIOD), 'scheduled')), 'standard', at(DAY), prices)
    assert.deepEqual([down.kind, down.available, down.code], ['downgrade', false, 'SCHEDULED_EXISTS'])
    const up = quotePlanChange(withScheduled, 'pro', at(15 * DAY), prices)
    assert.deepEqual([up.kind, up.available, up.amount, up.scheduledMovesTo], ['upgrade', true, 85_000, at(45 * DAY)])
  })

  it('database without 016 (legacy): same plan refused, another paid plan replaces at full price now — no credit, nothing scheduled', () => {
    const legacy = state(sub('standard', T0), null, true)
    const same = quotePlanChange(legacy, 'standard', at(DAY), prices)
    assert.deepEqual([same.available, same.code], [false, 'ALREADY_SUBSCRIBED'])
    const other = quotePlanChange(legacy, 'pro', at(15 * DAY), prices)
    assert.deepEqual([other.kind, other.available, other.amount, other.credit, other.startsAt], ['replace', true, 100_000, 0, at(15 * DAY)])
    assert.equal(quotePlanChange(state(null, null, true), 'pro', at(0), prices).kind, 'new')
  })
})

function setup(shape: '015' | '016' = '016') {
  let now = new Date(T0)
  const clock = () => now
  const calls = { confirm: [] as [string, string, number][], cancel: [] as [string, string][] }
  let confirm: PaymentResponse = { success: true, outcome: 'approved' }
  let cancelOk = true
  let lookup: TossPaymentLookup | 'throw' = 'throw'
  /** 토스 승인 호출 중에 한 번 실행 (겹친 결제 재현) */
  let onConfirm: (() => Promise<void>) | null = null
  /** 토스 취소(환불) 호출 중에 한 번 실행 (환불과 겹친 결제 재현) */
  let onCancel: (() => Promise<void>) | null = null
  const gateway: PaymentGateway = {
    async confirmPayment(k, o, a) {
      calls.confirm.push([k, o, a])
      const hook = onConfirm
      onConfirm = null
      if (hook) await hook()
      return confirm
    },
    async cancelPayment(k, r) {
      calls.cancel.push([k, r])
      const hook = onCancel
      onCancel = null
      if (hook) await hook()
      return cancelOk ? { success: true, paymentKey: k } : { success: false, error: 'cancel failed' }
    },
    async lookupPayment() {
      if (lookup === 'throw') throw new Error('lookup timeout')
      return lookup
    },
  }
  const orderRepo = new MemoryPaymentOrderRepository()
  const subRepo = new MemorySubscriptionRepository(clock, shape, orderRepo)
  const subs = new SubscriptionService(subRepo, gateway, { retryDelaysMs: [], now: clock })
  const orders = new PaymentOrderService(orderRepo, subs, { now: clock })
  let n = 0
  /** 주문 발급 → 서버가 정한 금액 그대로 승인 */
  async function buy(user: string, planType: PaidPlan) {
    const order = await orders.createOrder(user, planType)
    const paymentKey = `pk${++n}`
    const subscription = await orders.confirm(user, { paymentKey, orderId: order.orderId, planType, amount: order.amount })
    return { order, subscription, paymentKey }
  }
  return {
    subs, orders, subRepo, orderRepo, calls, buy,
    now: clock,
    advance: (ms: number) => { now = new Date(now.getTime() + ms) },
    setConfirm: (c: PaymentResponse) => { confirm = c },
    setCancelOk: (ok: boolean) => { cancelOk = ok },
    setLookup: (l: TossPaymentLookup | 'throw') => { lookup = l },
    setOnConfirm: (f: () => Promise<void>) => { onConfirm = f },
    setOnCancel: (f: () => Promise<void>) => { onCancel = f },
    rows: (user = 'u1') => subRepo.subscriptions.filter(s => s.userId === user).map(s => [s.planType, s.status]),
  }
}

async function rejectsWith(p: Promise<unknown>, status: number, code?: string, message?: string) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof ServiceError, `ServiceError expected, got ${e}`)
    assert.equal(e.status, status)
    if (code) assert.equal(e.body.code, code)
    if (message) assert.equal(e.body.error, message)
    return true
  })
}

describe('규칙 1: 업그레이드 — 지금부터 새 30일, 남은 기간 크레딧 차감, 앞 이용권은 끝난다', () => {
  it('Standard, 15 days in → Pro: charged 6900 − 1450 = 5450, Pro runs 30 days from now, Standard is superseded', async () => {
    const t = setup()
    const first = await t.buy('u1', 'standard')
    assert.deepEqual([first.order.kind, first.order.amount, first.order.credit], ['new', 2900, 0])
    t.advance(15 * DAY)

    const { order, subscription } = await t.buy('u1', 'pro')
    assert.deepEqual([order.kind, order.amount, order.credit], ['upgrade', 5450, 1450])
    assert.deepEqual([order.startsAt, order.endsAt], [at(15 * DAY), at(45 * DAY)])
    assert.deepEqual(t.calls.confirm.at(-1), ['pk2', order.orderId, 5450], 'Toss is asked for the server amount')
    assert.deepEqual([subscription.planType, subscription.status, subscription.amount], ['pro', 'active', 5450])
    assert.deepEqual([subscription.startDate, subscription.endDate], [at(15 * DAY), at(45 * DAY)])
    assert.deepEqual(t.rows(), [['standard', 'cancelled'], ['pro', 'active']])
    assert.equal((await t.subs.getUserSubscription('u1')).planType, 'pro')
    assert.deepEqual(t.calls.cancel, [], 'nothing refunded')
    // 주문에 판단이 남는다
    assert.deepEqual(
      t.orderRepo.orders.map(o => [o.changeKind, o.baseSubscriptionId === null, o.creditAmount]),
      [['new', true, 0], ['upgrade', false, 1450]],
    )
  })

  it('at the very end of the pass the credit is gone: full price', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    t.advance(PERIOD - 1)
    const order = await t.orders.createOrder('u1', 'pro')
    assert.deepEqual([order.kind, order.amount, order.credit], ['upgrade', 6900, 0])
    t.advance(1) // 정확히 끝난 시각: 이용권이 끝났다 → 새 결제
    const after = await t.orders.createOrder('u1', 'pro')
    assert.deepEqual([after.kind, after.amount], ['new', 6900])
  })
})

describe('규칙 2·3: 같은 요금제 = 연장, 하위 유료 요금제 = 예약 — 지금 기간이 끝난 뒤 시작, 가격표 금액', () => {
  it('same plan: full price, scheduled to start at the current end; the current pass is untouched', async () => {
    const t = setup()
    const first = await t.buy('u1', 'standard')
    t.advance(10 * DAY)
    const { order, subscription } = await t.buy('u1', 'standard')
    assert.deepEqual([order.kind, order.amount, order.credit], ['extend', 2900, 0])
    assert.deepEqual([order.startsAt, order.endsAt], [at(PERIOD), at(2 * PERIOD)])
    assert.deepEqual([subscription.status, subscription.startDate, subscription.endDate], ['scheduled', at(PERIOD), at(2 * PERIOD)])
    assert.deepEqual(t.rows(), [['standard', 'active'], ['standard', 'scheduled']])
    const s = await t.subs.getPlanState('u1')
    assert.equal(s.current?.id, first.subscription.id)
    assert.deepEqual([s.current?.endDate, s.scheduled?.id], [at(PERIOD), subscription.id])
    assert.equal((await t.subs.getUserSubscription('u1')).subscription?.endDate.getTime(), at(PERIOD).getTime(), 'the active plan and its end are unchanged')
  })

  it('lower paid plan: full price of the lower plan, scheduled; the user stays on Pro until then', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    t.advance(20 * DAY)
    const { order, subscription } = await t.buy('u1', 'standard')
    assert.deepEqual([order.kind, order.amount, order.credit], ['downgrade', 2900, 0])
    assert.deepEqual([subscription.planType, subscription.status, subscription.startDate], ['standard', 'scheduled', at(PERIOD)])
    assert.equal((await t.subs.getUserSubscription('u1')).planType, 'pro')
  })

  it('replaying the confirm of a scheduled pass returns it (idempotent), Toss is not called again', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    const { order, subscription, paymentKey } = await t.buy('u1', 'pro')
    const again = await t.orders.confirm('u1', { paymentKey, orderId: order.orderId, planType: 'pro', amount: order.amount })
    assert.equal(again.id, subscription.id)
    assert.equal(t.calls.confirm.length, 2)
    assert.equal((await t.orders.getOrderStatus('u1', order.orderId)).subscription?.status, 'scheduled')
  })
})

describe('규칙 4: 예약은 사용자당 하나, 시작 전 취소 = 전액 환불', () => {
  it('a second extension or a downgrade is refused while one is scheduled (409, no order row)', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    await t.buy('u1', 'pro')
    const before = t.orderRepo.orders.length
    await rejectsWith(t.orders.createOrder('u1', 'pro'), 409, 'SCHEDULED_EXISTS', SCHEDULED_EXISTS_MESSAGE)
    await rejectsWith(t.orders.createOrder('u1', 'standard'), 409, 'SCHEDULED_EXISTS')
    assert.equal(t.orderRepo.orders.length, before)
    assert.equal((await t.orders.createOrder('u2', 'pro')).kind, 'new', 'other users are not affected')
  })

  it('cancelling the scheduled pass refunds it in full (Toss cancel of that payment) and cancels the row; the current pass stays', async () => {
    const t = setup()
    const cur = await t.buy('u1', 'pro')
    const scheduled = await t.buy('u1', 'standard')
    await t.subs.cancelScheduled('u1', '예약 취소')
    assert.deepEqual(t.calls.cancel, [[scheduled.paymentKey, '예약 취소']], 'full cancel of the scheduled payment only')
    assert.deepEqual(t.rows(), [['pro', 'active'], ['standard', 'cancelled']])
    assert.deepEqual(t.subRepo.payments.map(p => [p.paymentKey, p.status]), [[cur.paymentKey, 'confirmed'], [scheduled.paymentKey, 'cancelled']])
    assert.equal((await t.subs.getPlanState('u1')).scheduled, null)
    assert.equal((await t.subs.getUserSubscription('u1')).planType, 'pro')
    assert.equal((await t.orders.getOrderStatus('u1', scheduled.order.orderId)).status, 'cancelled')
    // 취소한 뒤에는 다시 예약할 수 있다
    assert.equal((await t.orders.createOrder('u1', 'standard')).kind, 'downgrade')
  })

  it('nothing scheduled → 404; Toss cancel fails → 400 and nothing changes', async () => {
    const t = setup()
    await rejectsWith(t.subs.cancelScheduled('u1', 'x'), 404, 'NO_SCHEDULED')
    await t.buy('u1', 'pro')
    await rejectsWith(t.subs.cancelScheduled('u1', 'x'), 404, 'NO_SCHEDULED')
    assert.deepEqual(t.calls.cancel, [], 'the active pass is never refunded by this path')
    await t.buy('u1', 'pro')
    t.setCancelOk(false)
    t.setLookup({ found: true, payment: { paymentKey: 'pk2', orderId: 'o', status: 'DONE', totalAmount: 6900 } })
    await rejectsWith(t.subs.cancelScheduled('u1', 'x'), 400)
    assert.deepEqual(t.rows(), [['pro', 'active'], ['pro', 'scheduled']])
    assert.equal(t.subRepo.subscriptions[1].cancelRequestedAt, null, 'the refund mark is cleared when Toss refused')
  })

  it('a scheduled row whose start time has passed (store did not promote it) is never refunded: 409 ALREADY_STARTED', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    await t.buy('u1', 'standard')
    // 저장소가 올리지 않은 채로 시작 시각이 지난 예약 행을 답한다(있어서는 안 되는 상태 — 그래도 환불하지 않는다)
    const state = await t.subRepo.getSubscriptionState('u1')
    t.advance(PERIOD)
    t.subRepo.getSubscriptionState = async () => state
    await rejectsWith(t.subs.cancelScheduled('u1', 'x'), 409, 'ALREADY_STARTED')
    assert.deepEqual(t.calls.cancel, [])
  })

  it('once it has started it is no longer "scheduled": cancel-scheduled finds nothing and refunds nothing', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    await t.buy('u1', 'standard')
    t.advance(PERIOD)
    await rejectsWith(t.subs.cancelScheduled('u1', 'x'), 404)
    assert.deepEqual(t.calls.cancel, [])
    assert.equal((await t.subs.getUserSubscription('u1')).planType, 'standard')
  })
})

describe('규칙 5: 지금 기간이 끝나면 예약이 활성으로', () => {
  it('1 ms before the end the old pass is still active; exactly at the end the scheduled one is — with its own period, no gap', async () => {
    const t = setup()
    const pro = await t.buy('u1', 'pro')
    const std = await t.buy('u1', 'standard')
    t.advance(PERIOD - 1)
    assert.equal((await t.subs.getUserSubscription('u1')).subscription?.id, pro.subscription.id)
    assert.deepEqual(t.rows(), [['pro', 'active'], ['standard', 'scheduled']])
    t.advance(1)
    const view = await t.subs.getUserSubscription('u1')
    assert.deepEqual([view.planType, view.subscription?.id, view.subscription?.status], ['standard', std.subscription.id, 'active'])
    assert.deepEqual([view.subscription?.startDate, view.subscription?.endDate], [at(PERIOD), at(2 * PERIOD)])
    assert.deepEqual(t.rows(), [['pro', 'expired'], ['standard', 'active']])
    assert.equal(t.subRepo.subscriptions.filter(s => s.status === 'active').length, 1)
    assert.equal((await t.subs.getPlanState('u1')).scheduled, null)
  })

  it('promoted late (nobody looked for 12 days): the period is still the scheduled one, 18 days are left', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    await t.buy('u1', 'standard')
    t.advance(PERIOD + 12 * DAY)
    const view = await t.subs.getUserSubscription('u1')
    assert.deepEqual([view.planType, view.subscription?.startDate, view.subscription?.endDate], ['standard', at(PERIOD), at(2 * PERIOD)])
    // 올라온 이용권 위에서 다시 연장할 수 있다
    assert.equal((await t.orders.createOrder('u1', 'standard')).startsAt.getTime(), at(2 * PERIOD).getTime())
  })

  it('looked at only after the scheduled period is over too → expired, free', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    await t.buy('u1', 'standard')
    t.advance(2 * PERIOD)
    assert.equal((await t.subs.getUserSubscription('u1')).planType, 'free')
    assert.deepEqual(t.rows(), [['standard', 'expired'], ['standard', 'expired']])
  })

  it('the current pass ends early (refund-cancel): the scheduled pass starts now, same length', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    await t.buy('u1', 'standard')
    t.advance(5 * DAY)
    await t.subs.cancelPayment('u1', undefined, '사용자 요청')
    const view = await t.subs.getUserSubscription('u1')
    assert.deepEqual([view.planType, view.subscription?.startDate, view.subscription?.endDate], ['standard', at(5 * DAY), at(35 * DAY)])
  })

  it('upgrade while a pass is scheduled: the scheduled pass moves behind the new period and starts when that ends', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    await t.buy('u1', 'standard')
    t.advance(15 * DAY)
    const up = await t.buy('u1', 'pro')
    assert.deepEqual([up.order.kind, up.order.amount], ['upgrade', 5450])
    const s = await t.subs.getPlanState('u1')
    assert.deepEqual([s.current?.planType, s.current?.endDate], ['pro', at(45 * DAY)])
    assert.deepEqual([s.scheduled?.planType, s.scheduled?.startDate, s.scheduled?.endDate], ['standard', at(45 * DAY), at(75 * DAY)])
    t.advance(30 * DAY)
    assert.equal((await t.subs.getUserSubscription('u1')).planType, 'standard')
  })
})

describe('규칙 6: 무료로 내리기 — 예약이 있으면 받지 않는다', () => {
  it('409 SCHEDULED_EXISTS, nothing cancelled, nothing refunded; works once the scheduled pass is cancelled', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    await t.buy('u1', 'standard')
    await rejectsWith(t.subs.downgradeToFree('u1'), 409, 'SCHEDULED_EXISTS', FREE_BLOCKED_BY_SCHEDULED_MESSAGE)
    assert.deepEqual(t.rows(), [['pro', 'active'], ['standard', 'scheduled']])
    assert.deepEqual(t.calls.cancel, [])
    assert.equal((await t.orders.getQuotes('u1')).freeDowngrade.available, false)

    await t.subs.cancelScheduled('u1', '예약 취소')
    assert.equal((await t.orders.getQuotes('u1')).freeDowngrade.available, true)
    assert.deepEqual(await t.subs.downgradeToFree('u1'), { id: 'u1', planType: 'free', subscription: null })
    assert.deepEqual(t.rows(), [['pro', 'cancelled'], ['standard', 'cancelled']])
  })

  it('the service refuses before touching the store (the store check is only the second layer)', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    await t.buy('u1', 'standard')
    let storeCalls = 0
    t.subRepo.cancelActiveSubscriptions = async () => { storeCalls++; return 0 }
    await rejectsWith(t.subs.downgradeToFree('u1'), 409, 'SCHEDULED_EXISTS')
    assert.equal(storeCalls, 0)
  })

  it('a pass gets scheduled between the check and the cancel (store refuses) → same 409, not a 500', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    t.subRepo.cancelActiveSubscriptions = async () => { throw new PlanStateError('scheduled_exists', 'scheduled_exists', 'BS016') }
    await rejectsWith(t.subs.downgradeToFree('u1'), 409, 'SCHEDULED_EXISTS')
  })
})

describe('규칙 8: 금액은 서버가 정한다 — 변조·상태 변경은 토스에 묻기 전에 거부', () => {
  it('an upgrade order cannot be confirmed with any other amount (lower, or the list price)', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    t.advance(15 * DAY)
    const order = await t.orders.createOrder('u1', 'pro')
    const calls = t.calls.confirm.length
    for (const amount of [10, 5440, 6900]) {
      await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_t', orderId: order.orderId, planType: 'pro', amount }), 400)
    }
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_t', orderId: order.orderId, planType: 'standard', amount: order.amount }), 400)
    assert.equal(t.calls.confirm.length, calls, 'Toss was never called')
    assert.equal((await t.subs.getUserSubscription('u1')).planType, 'standard')
  })

  it('the quote is locked on the order: confirming 20 minutes later still charges the order amount', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    t.advance(15 * DAY)
    const order = await t.orders.createOrder('u1', 'pro')
    t.advance(20 * 60_000)
    const s = await t.orders.confirm('u1', { paymentKey: 'pk_l', orderId: order.orderId, planType: 'pro', amount: order.amount })
    assert.equal(s.amount, 5450)
  })

  it('two upgrade orders priced against the same pass: the second is refused before Toss (the credit is used once)', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    t.advance(15 * DAY)
    const a = await t.orders.createOrder('u1', 'pro')
    const b = await t.orders.createOrder('u1', 'pro')
    assert.deepEqual([a.amount, b.amount], [5450, 5450])
    await t.orders.confirm('u1', { paymentKey: 'pk_a', orderId: a.orderId, planType: 'pro', amount: a.amount })
    const calls = t.calls.confirm.length
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_b', orderId: b.orderId, planType: 'pro', amount: b.amount }), 409, 'PLAN_STATE_CHANGED', PLAN_STATE_CHANGED_MESSAGE)
    assert.equal(t.calls.confirm.length, calls)
    assert.deepEqual(t.rows(), [['standard', 'cancelled'], ['pro', 'active']])
  })

  it('two "new" orders from a free user: the second no longer double-charges for one pass — refused before Toss', async () => {
    const t = setup()
    const a = await t.orders.createOrder('u1', 'pro')
    const b = await t.orders.createOrder('u1', 'pro')
    await t.orders.confirm('u1', { paymentKey: 'pk_a', orderId: a.orderId, planType: 'pro', amount: 6900 })
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_b', orderId: b.orderId, planType: 'pro', amount: 6900 }), 409, 'PLAN_STATE_CHANGED')
    assert.equal(t.calls.confirm.length, 1)
  })

  it('an extension ordered just before the pass ends, confirmed after it ended → refused (it would start in the past)', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    t.advance(PERIOD - 10 * 60_000)
    const order = await t.orders.createOrder('u1', 'standard')
    assert.equal(order.kind, 'extend')
    t.advance(20 * 60_000)
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_late', orderId: order.orderId, planType: 'standard', amount: 2900 }), 409, 'PLAN_STATE_CHANGED')
    assert.equal(t.calls.confirm.length, 1)
  })

  it('an extension order is refused once another pass got scheduled; a downgrade to free in between also invalidates orders', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    const extend = await t.orders.createOrder('u1', 'pro')
    await t.buy('u1', 'standard') // 하위 예약이 먼저 결제됨
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_x', orderId: extend.orderId, planType: 'pro', amount: 6900 }), 409, 'PLAN_STATE_CHANGED')

    const u2 = setup()
    await u2.buy('u1', 'standard')
    const up = await u2.orders.createOrder('u1', 'pro')
    await u2.subs.downgradeToFree('u1')
    await rejectsWith(u2.orders.confirm('u1', { paymentKey: 'pk_y', orderId: up.orderId, planType: 'pro', amount: up.amount }), 409, 'PLAN_STATE_CHANGED')
  })
})

describe('겹친 결제: 토스 승인 중에 상태가 바뀌면 기록하지 않고 그 결제를 자동 취소(환불)한다', () => {
  it('two upgrades at once: one Pro pass, the other payment is refunded (409), no pending row left', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    t.advance(15 * DAY)
    const a = await t.orders.createOrder('u1', 'pro')
    const b = await t.orders.createOrder('u1', 'pro')
    // A가 토스 승인을 기다리는 동안 B가 끝까지 간다(둘 다 승인 전 검사를 통과한 상태)
    t.setOnConfirm(async () => {
      await t.orders.confirm('u1', { paymentKey: 'pk_b', orderId: b.orderId, planType: 'pro', amount: b.amount })
    })
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_a', orderId: a.orderId, planType: 'pro', amount: a.amount }), 409, 'PLAN_STATE_CHANGED', PLAN_STATE_REFUNDED_MESSAGE)
    assert.deepEqual(t.calls.cancel.map(c => c[0]), ['pk_a'], 'the losing payment is cancelled at Toss')
    assert.deepEqual(t.rows(), [['standard', 'cancelled'], ['pro', 'active']])
    assert.deepEqual(t.subRepo.payments.map(p => [p.paymentKey, p.status]), [['pk1', 'confirmed'], ['pk_b', 'confirmed']])
    assert.equal((await t.orders.getOrderStatus('u1', a.orderId)).status, 'failed')
  })

  it('extension + downgrade at once: exactly one scheduled pass, the other payment is refunded', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    const extend = await t.orders.createOrder('u1', 'pro')
    const down = await t.orders.createOrder('u1', 'standard')
    t.setOnConfirm(async () => {
      await t.orders.confirm('u1', { paymentKey: 'pk_down', orderId: down.orderId, planType: 'standard', amount: 2900 })
    })
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_ext', orderId: extend.orderId, planType: 'pro', amount: 6900 }), 409, 'PLAN_STATE_CHANGED')
    assert.deepEqual(t.calls.cancel.map(c => c[0]), ['pk_ext'])
    assert.deepEqual(t.rows(), [['pro', 'active'], ['standard', 'scheduled']])
  })

  it('the refund itself fails → 500 CRITICAL path (not reported as success, pending row kept for manual handling)', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    const extend = await t.orders.createOrder('u1', 'pro')
    const down = await t.orders.createOrder('u1', 'standard')
    t.setOnConfirm(async () => {
      await t.orders.confirm('u1', { paymentKey: 'pk_down', orderId: down.orderId, planType: 'standard', amount: 2900 })
      t.setCancelOk(false)
    })
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_ext', orderId: extend.orderId, planType: 'pro', amount: 6900 }), 500)
    assert.equal(t.subRepo.payments.find(p => p.paymentKey === 'pk_ext')?.status, 'pending')
  })

  it('reconciler: an approved payment whose plan state changed meanwhile is refunded and discarded, not retried forever', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    const extend = await t.orders.createOrder('u1', 'pro')
    const down = await t.orders.createOrder('u1', 'standard')
    // 연장 결제: 승인 결과를 모른 채 끊김(503) → pending 행만 남는다
    t.setConfirm({ success: false, outcome: 'unknown', error: 'timeout' })
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_ext', orderId: extend.orderId, planType: 'pro', amount: 6900 }), 503)
    // 그 사이 하위 예약이 결제됨
    t.setConfirm({ success: true, outcome: 'approved' })
    await t.orders.confirm('u1', { paymentKey: 'pk_down', orderId: down.orderId, planType: 'standard', amount: 2900 })
    // 재조정: 토스는 연장 결제가 승인됐다고 답한다
    t.advance(3 * 60_000)
    t.setLookup({ found: true, payment: { paymentKey: 'pk_ext', orderId: extend.orderId, status: 'DONE', totalAmount: 6900 } })
    assert.deepEqual(await t.subs.reconcilePendingPayments(), { recorded: 0, discarded: 1, unresolved: 0, manualReview: 0 })
    assert.deepEqual(t.calls.cancel.map(c => c[0]), ['pk_ext'])
    assert.equal(t.subRepo.payments.some(p => p.paymentKey === 'pk_ext'), false)
    assert.deepEqual(t.rows(), [['pro', 'active'], ['standard', 'scheduled']])
  })
})

// PR #291 리뷰 H1: 쓰던 이용권의 환불(/cancel)과 업그레이드 승인이 겹치면 크레딧을 쓰고 환불도 받았다.
// 환불은 토스를 부르기 전에 그 구독에 "환불 진행 중" 표시를 남기고(사용자 잠금 안), 표시된 구독 위의 변경은 기록되지 않는다
describe('환불 취소와 요금제 변경이 겹칠 때: 크레딧과 환불 중 하나만 (리뷰 H1)', () => {
  /** Standard 활성(2,900원 결제) + 그 위에서 만든 Pro 업그레이드 주문 */
  async function standardWithUpgradeOrder() {
    const t = setup()
    const std = await t.buy('u1', 'standard')
    const up = await t.orders.createOrder('u1', 'pro')
    assert.deepEqual([up.kind, up.amount, up.credit], ['upgrade', 4000, 2900])
    const confirmUpgrade = () => t.orders.confirm('u1', { paymentKey: 'pk_up', orderId: up.orderId, planType: 'pro', amount: up.amount })
    /** 토스에 실제로 남은 돈: 승인된 금액 합 − 환불된 결제의 금액 합 */
    const net = () => {
      const paid = new Map(t.calls.confirm.map(([k, , a]) => [k, a]))
      return [...paid.values()].reduce((a, b) => a + b, 0) - [...new Set(t.calls.cancel.map(c => c[0]))].reduce((a, k) => a + (paid.get(k) ?? 0), 0)
    }
    return { t, std, up, confirmUpgrade, net }
  }

  it("the reviewer's scenario — the upgrade is confirmed while Toss is refunding the Standard pass: the upgrade is refused before Toss, only the refund happens", async () => {
    const { t, confirmUpgrade, net } = await standardWithUpgradeOrder()
    let upgrade: unknown = 'not run'
    t.setOnCancel(async () => { upgrade = await confirmUpgrade().then(() => 'recorded', (e: ServiceError) => [e.status, e.body.code]) })
    await t.subs.cancelPayment('u1', undefined, '사용자 취소')
    assert.deepEqual(upgrade, [409, 'PLAN_STATE_CHANGED'])
    assert.deepEqual(t.calls.confirm.map(c => c[0]), ['pk1'], 'the upgrade never reached Toss')
    assert.deepEqual(t.calls.cancel.map(c => c[0]), ['pk1'])
    assert.deepEqual(t.rows(), [['standard', 'cancelled']])
    assert.equal(net(), 0, 'paid 2,900, refunded 2,900, holds nothing')
    assert.equal((await t.subs.getUserSubscription('u1')).planType, 'free')
  })

  it('the upgrade is already approved at Toss when the refund is marked: the store refuses to record it → that payment is refunded too', async () => {
    const { t, std, confirmUpgrade, net } = await standardWithUpgradeOrder()
    // 업그레이드가 승인 전 검사를 통과하고 토스에 가 있는 동안 /cancel이 표시 단계까지 간다
    t.setOnConfirm(async () => { assert.equal(await t.subRepo.markSubscriptionCancel(std.subscription.id, true), true) })
    await rejectsWith(confirmUpgrade(), 409, 'PLAN_STATE_CHANGED', PLAN_STATE_REFUNDED_MESSAGE)
    assert.deepEqual(t.calls.cancel.map(c => c[0]), ['pk_up'], 'the upgrade payment was cancelled at Toss')
    assert.deepEqual(t.rows(), [['standard', 'active']])
    // 그 뒤 /cancel이 마저 끝난다
    await t.subs.cancelPayment('u1', undefined, '사용자 취소')
    assert.deepEqual(t.rows(), [['standard', 'cancelled']])
    assert.equal(net(), 0)
  })

  it('the upgrade was recorded first: the pass is gone when the refund tries to mark it → 409, nothing is refunded', async () => {
    const { t, confirmUpgrade, net } = await standardWithUpgradeOrder()
    // /cancel이 "Standard가 활성"을 읽은 뒤, 표시하기 전에 업그레이드가 끝까지 기록된다
    const mark = t.subRepo.markSubscriptionCancel.bind(t.subRepo)
    t.subRepo.markSubscriptionCancel = async (id, cancelling) => {
      t.subRepo.markSubscriptionCancel = mark
      await confirmUpgrade()
      return mark(id, cancelling)
    }
    await rejectsWith(t.subs.cancelPayment('u1', undefined, '사용자 취소'), 409, 'PLAN_STATE_CHANGED')
    assert.deepEqual(t.calls.cancel, [], 'Toss refund was never called')
    assert.deepEqual(t.rows(), [['standard', 'cancelled'], ['pro', 'active']])
    assert.equal(net(), 6900, 'paid 2,900 + 4,000, holds Pro')
  })

  it('while the refund is in progress no change is quoted or ordered on that pass (409 CANCEL_IN_PROGRESS)', async () => {
    const { t, std } = await standardWithUpgradeOrder()
    await t.subRepo.markSubscriptionCancel(std.subscription.id, true)
    const { quotes } = await t.orders.getQuotes('u1')
    assert.deepEqual([quotes.pro.available, quotes.pro.code, quotes.standard.available, quotes.standard.code], [false, 'CANCEL_IN_PROGRESS', false, 'CANCEL_IN_PROGRESS'])
    assert.equal(quotes.pro.reason, CANCEL_IN_PROGRESS_MESSAGE)
    await rejectsWith(t.orders.createOrder('u1', 'pro'), 409, 'CANCEL_IN_PROGRESS')
    await rejectsWith(t.orders.createOrder('u1', 'standard'), 409, 'CANCEL_IN_PROGRESS')
  })

  it('Toss refuses the refund (payment still DONE) → 400, the mark is cleared and the upgrade works again', async () => {
    const { t, confirmUpgrade } = await standardWithUpgradeOrder()
    t.setCancelOk(false)
    t.setLookup({ found: true, payment: { paymentKey: 'pk1', orderId: 'o', status: 'DONE', totalAmount: 2900 } })
    await rejectsWith(t.subs.cancelPayment('u1', undefined, 'x'), 400)
    assert.equal(t.subRepo.subscriptions[0].cancelRequestedAt, null)
    assert.equal((await confirmUpgrade()).planType, 'pro')
  })

  it('refund result unknown (cancel failed, lookup failed) → 503, the mark stays: the pass is still active but its credit cannot be used; retrying the cancel finishes it', async () => {
    const { t, confirmUpgrade } = await standardWithUpgradeOrder()
    t.setCancelOk(false) // 조회는 기본이 실패(throw)
    await rejectsWith(t.subs.cancelPayment('u1', undefined, 'x'), 503, 'CANCEL_UNCERTAIN')
    assert.deepEqual(t.rows(), [['standard', 'active']])
    assert.ok(t.subRepo.subscriptions[0].cancelRequestedAt)
    await rejectsWith(confirmUpgrade(), 409, 'PLAN_STATE_CHANGED')
    assert.deepEqual(t.calls.confirm.map(c => c[0]), ['pk1'], 'the upgrade never reached Toss')
    // 다시 요청: 토스 취소는 멱등(이미 취소됐으면 성공으로 답한다) → 마저 끝난다
    t.setCancelOk(true)
    await t.subs.cancelPayment('u1', undefined, 'x')
    assert.deepEqual(t.rows(), [['standard', 'cancelled']])
    assert.equal(t.subRepo.payments[0].status, 'cancelled')
  })

  it('cancel call failed but Toss shows the payment CANCELED → treated as refunded: the pass is cancelled', async () => {
    const { t } = await standardWithUpgradeOrder()
    t.setCancelOk(false)
    t.setLookup({ found: true, payment: { paymentKey: 'pk1', orderId: 'o', status: 'CANCELED', totalAmount: 2900 } })
    await t.subs.cancelPayment('u1', undefined, 'x')
    assert.deepEqual(t.rows(), [['standard', 'cancelled']])
  })

  it('the marked pass ended another way before the refund finished (downgraded to free): the refund is still recorded on the payment', async () => {
    const { t } = await standardWithUpgradeOrder()
    t.setOnCancel(async () => { await t.subs.downgradeToFree('u1') })
    await t.subs.cancelPayment('u1', undefined, 'x')
    assert.deepEqual(t.rows(), [['standard', 'cancelled']])
    assert.equal(t.subRepo.payments[0].status, 'cancelled')
  })

  it('016 전 DB(표시 함수 없음): 예전 순서 그대로 환불·취소한다', async () => {
    const t = setup('015')
    await t.buy('u1', 'standard')
    await t.subs.cancelPayment('u1', undefined, 'x')
    assert.deepEqual(t.calls.cancel.map(c => c[0]), ['pk1'])
    assert.deepEqual(t.rows(), [['standard', 'cancelled']])
  })
})

// 리뷰 L1: 승인 전 검사의 두 조건을 따로 본다(DB가 다시 막기 전에, 토스에 가지 않고 409)
describe('승인 전 검사의 두 조건 (리뷰 L1)', () => {
  it('same kind is still possible but on another pass (cancelled and bought again) → 409 before Toss', async () => {
    const t = setup()
    await t.buy('u1', 'standard')
    const up = await t.orders.createOrder('u1', 'pro')
    await t.subs.cancelPayment('u1', undefined, 'x')
    await t.buy('u1', 'standard')
    assert.equal((await t.orders.getQuotes('u1')).quotes.pro.kind, 'upgrade', 'an upgrade is still what a fresh quote offers')
    const before = t.calls.confirm.length
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_up', orderId: up.orderId, planType: 'pro', amount: up.amount }), 409, 'PLAN_STATE_CHANGED', PLAN_STATE_CHANGED_MESSAGE)
    assert.equal(t.calls.confirm.length, before, 'Toss was not asked')
  })

  it('same pass but the change is no longer possible (a pass got scheduled after the extension order) → 409 before Toss', async () => {
    const t = setup()
    await t.buy('u1', 'pro')
    const ext = await t.orders.createOrder('u1', 'pro')
    const down = await t.orders.createOrder('u1', 'standard')
    await t.orders.confirm('u1', { paymentKey: 'pk_down', orderId: down.orderId, planType: 'standard', amount: down.amount })
    const before = t.calls.confirm.length
    await rejectsWith(t.orders.confirm('u1', { paymentKey: 'pk_ext', orderId: ext.orderId, planType: 'pro', amount: ext.amount }), 409, 'PLAN_STATE_CHANGED', PLAN_STATE_CHANGED_MESSAGE)
    assert.equal(t.calls.confirm.length, before, 'Toss was not asked')
    assert.deepEqual(t.rows(), [['pro', 'active'], ['standard', 'scheduled']])
  })
})

describe('GET /quote의 내용 (getQuotes)', () => {
  it('free user, paid user, paid user with a scheduled pass', async () => {
    const t = setup()
    let q = await t.orders.getQuotes('u1')
    assert.deepEqual([q.user.planType, q.scheduled, q.freeDowngrade.available], ['free', null, true])
    assert.deepEqual([q.quotes.standard.kind, q.quotes.standard.amount, q.quotes.pro.kind, q.quotes.pro.amount], ['new', 2900, 'new', 6900])

    await t.buy('u1', 'standard')
    t.advance(15 * DAY)
    q = await t.orders.getQuotes('u1')
    assert.equal(q.user.planType, 'standard')
    assert.deepEqual([q.quotes.standard.kind, q.quotes.standard.startsAt], ['extend', at(PERIOD)])
    assert.deepEqual([q.quotes.pro.kind, q.quotes.pro.amount, q.quotes.pro.credit], ['upgrade', 5450, 1450])

    const scheduled = await t.buy('u1', 'standard')
    q = await t.orders.getQuotes('u1')
    assert.deepEqual(q.scheduled, { id: scheduled.subscription.id, planType: 'standard', startDate: at(PERIOD), endDate: at(2 * PERIOD), amount: 2900 })
    assert.deepEqual([q.quotes.standard.available, q.quotes.standard.code], [false, 'SCHEDULED_EXISTS'])
    assert.deepEqual([q.quotes.pro.available, q.quotes.pro.scheduledMovesTo], [true, at(45 * DAY)])
    assert.equal(q.freeDowngrade.available, false)
  })
})

describe('016 전 DB(상태 함수 없음): 예전 방식으로 동작한다', () => {
  it('no credit, no scheduling: another paid plan replaces now at full price, the same plan is refused, orders carry no change kind', async () => {
    const t = setup('015')
    await t.buy('u1', 'standard')
    t.advance(15 * DAY)
    await rejectsWith(t.orders.createOrder('u1', 'standard'), 409, 'ALREADY_SUBSCRIBED')
    const { order, subscription } = await t.buy('u1', 'pro')
    assert.deepEqual([order.kind, order.amount, order.credit], ['replace', 6900, 0])
    assert.deepEqual([subscription.status, subscription.startDate], ['active', at(15 * DAY)])
    assert.deepEqual(t.rows(), [['standard', 'cancelled'], ['pro', 'active']])
    assert.deepEqual(t.orderRepo.orders.map(o => [o.changeKind, o.baseSubscriptionId, o.creditAmount]), [[null, null, 0], [null, null, 0]])
    const q = await t.orders.getQuotes('u1')
    assert.deepEqual([q.quotes.pro.available, q.quotes.pro.code, q.quotes.standard.kind, q.scheduled], [false, 'ALREADY_SUBSCRIBED', 'replace', null])
    await rejectsWith(t.subs.cancelScheduled('u1', 'x'), 404)
    assert.equal((await t.subs.downgradeToFree('u1')).planType, 'free')
  })
})
