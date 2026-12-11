import { randomUUID } from 'crypto'
import { ConflictError, PlanStateError } from '../../src/repositories/errors'
import type { PaymentOrderRecord } from '../../src/repositories/paymentOrderRepository'
import type {
  PaymentIntent,
  PaymentRecord,
  RecordPaymentInput,
  SubscriptionRecord,
  SubscriptionRepository,
} from '../../src/repositories/subscriptionRepository'

/**
 * 테스트 전용 메모리 저장소 — 007·015·016 마이그레이션의 DB 함수 의미(pending 전환, 멱등, 유니크 키, 한 트랜잭션,
 * 새 결제가 앞 활성 구독을 대체, 전부 해지, 주문의 change_kind대로 기록, 예약을 활성으로 올리기)를 흉내 낸다.
 * SQL 자체는 test/migration-007.test.ts·migration-015.test.ts·migration-016.test.ts가 실제 Postgres(PGlite)로 검증한다.
 * shape '007': 015 전 DB — 대체하지 않고, 전부 해지 함수가 없다(null).
 * shape '015': 016 전 DB — 상태 함수가 없다(null), 주문의 change_kind를 보지 않는다(언제나 대체).
 * shape '016'(기본): 주문 저장소(orders)를 주면 그 주문의 change_kind대로 기록한다. 주문이 없으면 예전 방식(대체).
 * 운영 코드에서는 쓰지 않는다 (결제 정합성 때문에 메모리 폴백 금지).
 */
export class MemorySubscriptionRepository implements SubscriptionRepository {
  subscriptions: SubscriptionRecord[] = []
  payments: PaymentRecord[] = []

  /**
   * DB now()에 해당하는 시계. 서비스에 가상 시계를 주입하는 테스트는 같은 시계를 넘겨야 한다 —
   * 실제 시각으로 찍으면 created_at과 가상 시계 사이에 실행 지연(수 ms)이 끼어 경계값 비교가 흔들린다.
   */
  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly shape: '007' | '015' | '016' = '016',
    private readonly orders?: { findOrder(orderId: string): Promise<PaymentOrderRecord | null> },
  ) {}

  /** promote_scheduled_subscription: 기간이 지난 활성 구독 정리 + 활성이 없으면 예약을 올린다 */
  private promote(userId: string) {
    const now = this.now()
    const mine = this.subscriptions.filter(s => s.userId === userId)
    for (const s of mine) if (s.status === 'active' && s.endDate <= now) s.status = 'expired'
    if (mine.some(s => s.status === 'active')) return
    for (const s of mine) {
      if (s.status !== 'scheduled') continue
      const length = s.endDate.getTime() - s.startDate.getTime()
      if (s.startDate > now) s.startDate = now
      s.endDate = new Date(s.startDate.getTime() + length)
      s.status = s.endDate > now ? 'active' : 'expired'
    }
  }

  async getSubscriptionState(userId: string) {
    if (this.shape !== '016') return null
    this.promote(userId)
    const mine = this.subscriptions.filter(s => s.userId === userId)
    return {
      current: mine.find(s => s.status === 'active') ?? null,
      scheduled: mine.find(s => s.status === 'scheduled') ?? null,
    }
  }

  async findPaymentsByKeyOrOrder(paymentKey: string, orderId: string) {
    return this.payments.filter(p => p.paymentKey === paymentKey || p.orderId === orderId)
  }

  async findPaymentByOrderId(orderId: string) {
    const p = this.payments.find(p => p.orderId === orderId)
    return p ? { ...p } : null
  }

  async createPendingPayment(intent: PaymentIntent, createdAt = this.now()) {
    if (this.payments.some(p => p.paymentKey === intent.paymentKey || p.orderId === intent.orderId)) {
      throw new ConflictError('duplicate key', '23505')
    }
    this.payments.push({ id: randomUUID(), ...intent, status: 'pending', subscriptionId: null, createdAt, updatedAt: createdAt })
  }

  async deletePendingPayment(orderId: string) {
    this.payments = this.payments.filter(p => !(p.orderId === orderId && p.status === 'pending'))
  }

  async listPendingPayments(createdBefore: Date, limit: number) {
    return this.payments
      .filter(p => p.status === 'pending' && p.createdAt < createdBefore)
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .slice(0, limit)
      .map(p => ({ ...p }))
  }

  async touchPendingPayment(orderId: string, now: Date) {
    for (const p of this.payments) if (p.orderId === orderId && p.status === 'pending') p.updatedAt = now
  }

  async markPaymentForManualReview(orderId: string, now: Date) {
    for (const p of this.payments) if (p.orderId === orderId && p.status === 'pending') { p.status = 'manual_review'; p.updatedAt = now }
  }

  async recordConfirmedPayment(input: RecordPaymentInput) {
    const row = this.payments.find(p => p.orderId === input.orderId)
    if (row) {
      if (row.userId !== input.userId || row.paymentKey !== input.paymentKey || row.planType !== input.planType || row.amount !== input.amount) {
        throw new ConflictError('payment conflict', '23505')
      }
      if (row.status === 'confirmed') {
        const sub = this.subscriptions.find(s => s.id === row.subscriptionId)
        if (sub) return sub
      }
      if (row.status !== 'pending') throw new ConflictError(`payment already ${row.status}`, '23505')
      const sub = await this.newSubscription(input)
      row.status = 'confirmed'
      row.subscriptionId = sub.id
      return sub
    }
    if (this.payments.some(p => p.paymentKey === input.paymentKey)) throw new ConflictError('duplicate payment_key', '23505')
    const sub = await this.newSubscription(input)
    this.payments.push({
      id: randomUUID(),
      userId: input.userId,
      orderId: input.orderId,
      paymentKey: input.paymentKey,
      planType: input.planType,
      amount: input.amount,
      status: 'confirmed',
      subscriptionId: sub.id,
      createdAt: this.now(),
      updatedAt: this.now(),
    })
    return sub
  }

  private async newSubscription(input: RecordPaymentInput): Promise<SubscriptionRecord> {
    // 주문 읽기(비동기)를 먼저 끝내고, 그 뒤의 검사·변경은 한 번에 한다(DB의 한 트랜잭션 흉내)
    const order = this.shape === '016' ? (await this.orders?.findOrder(input.orderId)) ?? null : null
    const now = this.now()
    const mine = () => this.subscriptions.filter(s => s.userId === input.userId)
    const make = (status: 'active' | 'scheduled', start: Date): SubscriptionRecord => ({
      id: randomUUID(),
      userId: input.userId,
      planType: input.planType,
      status,
      startDate: start,
      endDate: new Date(start.getTime() + input.periodDays * 86_400_000),
      paymentKey: input.paymentKey,
      amount: input.amount,
      createdAt: now,
      updatedAt: now,
    })

    if (this.shape === '016') this.promote(input.userId)
    const cur = mine().find(s => s.status === 'active' && (this.shape !== '016' || s.endDate > now)) ?? null
    const kind = order?.changeKind ?? null
    if (order && kind) {
      if (order.userId !== input.userId || order.planType !== input.planType || order.amount !== input.amount) {
        throw new ConflictError('payment does not match its order', '23505')
      }
      if ((cur?.id ?? null) !== order.baseSubscriptionId) throw new PlanStateError('plan_state_changed', 'state_changed', 'BS017')
      // 그 구독이 환불되는 중이면 그 위에 쌓지 않는다 (016 — 리뷰 H1)
      if (cur?.cancelRequestedAt) throw new PlanStateError('plan_state_changed', 'state_changed', 'BS017')
    }

    if (kind === 'extend' || kind === 'downgrade') {
      if (mine().some(s => s.status === 'scheduled')) throw new PlanStateError('scheduled_exists', 'scheduled_exists', 'BS016')
      const sub = make('scheduled', cur!.endDate)
      this.subscriptions.push(sub)
      return sub
    }

    if (this.shape !== '007') {
      for (const s of mine()) if (s.status === 'active') s.status = s.endDate > now ? 'cancelled' : 'expired'
    }
    const sub = make('active', now)
    for (const s of mine()) {
      if (s.status !== 'scheduled') continue
      const length = s.endDate.getTime() - s.startDate.getTime()
      s.startDate = sub.endDate
      s.endDate = new Date(sub.endDate.getTime() + length)
    }
    this.subscriptions.push(sub)
    return sub
  }

  async findSubscriptionById(id: string) {
    return this.subscriptions.find(s => s.id === id) ?? null
  }

  async findActiveSubscription(userId: string, now: Date) {
    const active = this.subscriptions
      .filter(s => s.userId === userId && s.status === 'active' && s.endDate > now)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
    return active[0] ?? null
  }

  async cancelSubscription(subscriptionId: string, opts: { paymentCancelled: boolean; reason: string | null }) {
    const cancellable = this.shape === '016' ? ['active', 'scheduled'] : ['active']
    const sub = this.subscriptions.find(s => s.id === subscriptionId && cancellable.includes(s.status))
    if (!sub) {
      // 환불 진행 표시가 있는 구독이 다른 경로로 끝났다: 결제 행만 취소로 맞춘다 (016)
      const ended = this.subscriptions.find(s => s.id === subscriptionId)
      if (this.shape === '016' && opts.paymentCancelled && ended?.cancelRequestedAt) {
        for (const p of this.payments) if (p.subscriptionId === ended.id && p.status === 'confirmed') p.status = 'cancelled'
        return true
      }
      return false
    }
    sub.status = 'cancelled'
    if (opts.paymentCancelled) {
      for (const p of this.payments) if (p.subscriptionId === sub.id && p.status === 'confirmed') p.status = 'cancelled'
    }
    if (this.shape === '016') this.promote(sub.userId)
    return true
  }

  async markSubscriptionCancel(subscriptionId: string, cancelling: boolean) {
    if (this.shape !== '016') return null
    const sub = this.subscriptions.find(s => s.id === subscriptionId)
    if (!sub) return false
    if (!cancelling) {
      const had = !!sub.cancelRequestedAt
      sub.cancelRequestedAt = null
      return had
    }
    this.promote(sub.userId)
    if (sub.status !== 'active' && sub.status !== 'scheduled') return false
    sub.cancelRequestedAt ??= this.now()
    return true
  }

  async cancelActiveSubscriptions(userId: string) {
    if (this.shape === '007') return null
    if (this.shape === '016') {
      this.promote(userId)
      if (this.subscriptions.some(s => s.userId === userId && s.status === 'scheduled')) {
        throw new PlanStateError('scheduled_exists', 'scheduled_exists', 'BS016')
      }
    }
    const now = this.now()
    let cancelled = 0
    for (const s of this.subscriptions) {
      if (s.userId !== userId || s.status !== 'active') continue
      if (s.endDate > now) { s.status = 'cancelled'; cancelled++ } else s.status = 'expired'
    }
    return { cancelled, remaining: 0 }
  }

  async expireDueSubscriptions(now: Date) {
    let n = 0
    for (const s of this.subscriptions) {
      if (s.status === 'active' && s.endDate <= now) { s.status = 'expired'; n++ }
    }
    return n
  }
}
