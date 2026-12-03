import { randomUUID } from 'crypto'
import { ConflictError } from '../../src/repositories/errors'
import type {
  PaymentIntent,
  PaymentRecord,
  RecordPaymentInput,
  SubscriptionRecord,
  SubscriptionRepository,
} from '../../src/repositories/subscriptionRepository'

/**
 * 테스트 전용 메모리 저장소 — 007·015 마이그레이션의 DB 함수 의미(pending 전환, 멱등, 유니크 키, 한 트랜잭션,
 * 새 결제가 앞 활성 구독을 대체, 전부 해지)를 흉내 낸다.
 * SQL 자체는 test/migration-007.test.ts·migration-015.test.ts가 실제 Postgres(PGlite)로 검증한다.
 * shape '007': 015 전 DB — 대체하지 않고, 전부 해지 함수가 없다(null).
 * 운영 코드에서는 쓰지 않는다 (결제 정합성 때문에 메모리 폴백 금지).
 */
export class MemorySubscriptionRepository implements SubscriptionRepository {
  subscriptions: SubscriptionRecord[] = []
  payments: PaymentRecord[] = []

  /**
   * DB now()에 해당하는 시계. 서비스에 가상 시계를 주입하는 테스트는 같은 시계를 넘겨야 한다 —
   * 실제 시각으로 찍으면 created_at과 가상 시계 사이에 실행 지연(수 ms)이 끼어 경계값 비교가 흔들린다.
   */
  constructor(private readonly now: () => Date = () => new Date(), private readonly shape: '007' | '015' = '015') {}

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
      const sub = this.newSubscription(input)
      row.status = 'confirmed'
      row.subscriptionId = sub.id
      return sub
    }
    if (this.payments.some(p => p.paymentKey === input.paymentKey)) throw new ConflictError('duplicate payment_key', '23505')
    const sub = this.newSubscription(input)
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

  private newSubscription(input: RecordPaymentInput): SubscriptionRecord {
    const now = this.now()
    if (this.shape === '015') {
      for (const s of this.subscriptions) {
        if (s.userId === input.userId && s.status === 'active') s.status = s.endDate > now ? 'cancelled' : 'expired'
      }
    }
    const sub: SubscriptionRecord = {
      id: randomUUID(),
      userId: input.userId,
      planType: input.planType,
      status: 'active',
      startDate: now,
      endDate: new Date(now.getTime() + input.periodDays * 86_400_000),
      paymentKey: input.paymentKey,
      amount: input.amount,
      createdAt: now,
      updatedAt: now,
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
    const sub = this.subscriptions.find(s => s.id === subscriptionId && s.status === 'active')
    if (!sub) return false
    sub.status = 'cancelled'
    if (opts.paymentCancelled) {
      for (const p of this.payments) if (p.subscriptionId === sub.id && p.status === 'confirmed') p.status = 'cancelled'
    }
    return true
  }

  async cancelActiveSubscriptions(userId: string) {
    if (this.shape === '007') return null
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
