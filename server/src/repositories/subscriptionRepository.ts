import type { SupabaseClient } from '@supabase/supabase-js'
import type { UserPlan } from '../types/payment'
import { StoreUnavailableError, toRepositoryError } from './errors'

/**
 * subscriptions / payments 테이블 접근 (docs/migrations/007_subscriptions.sql, 015_single_active_subscription.sql).
 * 쓰기는 service_role로만 가능하다(RLS). 결제+구독 기록과 취소는 DB 함수로 한 트랜잭션에서 처리한다.
 * 015 뒤로는 사용자당 활성 구독이 하나다(새 결제가 앞 구독을 대체, 유니크 인덱스). 이 코드는 015 전 DB에서도 동작한다.
 * 016 뒤로는 요금제 변경 규칙(업그레이드·연장·예약)을 DB 함수가 주문(payment_orders.change_kind)대로 적용한다
 * (docs/migrations/016_plan_change_rules.sql). 016 전 DB에서는 getSubscriptionState가 null이고 예전 방식으로 동작한다.
 */

/** scheduled: 결제는 됐고 아직 시작하지 않은 이용권(016) */
export type SubscriptionStatus = 'active' | 'cancelled' | 'expired' | 'scheduled'
export type PaidPlan = Exclude<UserPlan, 'free'>

export interface SubscriptionRecord {
  id: string
  userId: string
  planType: PaidPlan
  status: SubscriptionStatus
  startDate: Date
  endDate: Date
  paymentKey: string | null
  amount: number
  createdAt: Date
  updatedAt: Date
  /** 환불(결제 취소)이 진행 중이라는 표시(016). 있으면 이 구독 위에서 요금제를 바꾸지 않는다 */
  cancelRequestedAt?: Date | null
}

export interface PaymentRecord {
  id: string
  userId: string
  orderId: string
  paymentKey: string
  planType: PaidPlan
  amount: number
  status: PaymentStatus
  subscriptionId: string | null
  createdAt: Date
  updatedAt: Date
}

/** manual_review: 재조정이 오래(24h) 판정하지 못해 수동 확인으로 뺀 결제 */
export type PaymentStatus = 'pending' | 'manual_review' | 'confirmed' | 'cancelled'

/** 결제 의도 (토스 승인 요청 전 pending 행) */
export interface PaymentIntent {
  userId: string
  orderId: string
  paymentKey: string
  planType: PaidPlan
  amount: number
}

export interface RecordPaymentInput extends PaymentIntent {
  periodDays: number
}

export interface SubscriptionRepository {
  /** paymentKey 또는 orderId가 같은 결제 기록 (멱등성 확인용) */
  findPaymentsByKeyOrOrder(paymentKey: string, orderId: string): Promise<PaymentRecord[]>
  /** orderId의 결제 기록 (주문 상태 조회용, order_id 유니크) */
  findPaymentByOrderId(orderId: string): Promise<PaymentRecord | null>
  /** 토스 승인 요청 전 pending 행 기록. paymentKey/orderId가 이미 있으면 ConflictError */
  createPendingPayment(intent: PaymentIntent): Promise<void>
  /** pending 행 삭제 (승인 거절·미승인 확정·보상 취소 후). pending이 아니면 아무것도 안 함 */
  deletePendingPayment(orderId: string): Promise<void>
  /** createdBefore보다 먼저 생긴 pending 행 (재조정용, 마지막 확인이 오래된 순) */
  listPendingPayments(createdBefore: Date, limit: number): Promise<PaymentRecord[]>
  /** 판정 보류: updated_at을 갱신해 다음 회차 순서를 뒤로 미룬다 */
  touchPendingPayment(orderId: string, now: Date): Promise<void>
  /** pending → manual_review (오래 미해결) */
  markPaymentForManualReview(orderId: string, now: Date): Promise<void>
  /**
   * 승인된 결제와 구독을 한 트랜잭션으로 기록한다 (pending 행이 있으면 confirmed로 전환).
   * 같은 사용자의 같은 결제가 이미 있으면 기존 구독을 돌려준다(멱등). 다른 사용자의 결제면 ConflictError.
   * 015 뒤: 같은 트랜잭션에서 그 사용자의 다른 활성 구독을 끝낸다(대체). 015 전 DB는 끝내지 않는다.
   * 016 뒤: 주문의 change_kind대로 — 연장·하위 예약은 'scheduled' 구독을 돌려준다. 주문을 만들 때와 요금제 상태가
   * 달라졌으면 PlanStateError(아무것도 남기지 않는다).
   */
  recordConfirmedPayment(input: RecordPaymentInput): Promise<SubscriptionRecord>
  findSubscriptionById(id: string): Promise<SubscriptionRecord | null>
  /**
   * 지금의 활성 구독과 예약된 구독(016). 기간이 지난 활성 구독을 정리하고 시작할 예약을 활성으로 올린 뒤의 상태다.
   * DB에 함수가 없으면(016 미적용) null — 호출자가 findActiveSubscription으로 읽고 예전 방식으로 동작한다.
   */
  getSubscriptionState(userId: string): Promise<{ current: SubscriptionRecord | null; scheduled: SubscriptionRecord | null } | null>
  /** 현재 유효한(active, end_date > now) 가장 최근 구독. 여러 개면 created_at, 그다음 id가 큰 것 (항상 같은 답) */
  findActiveSubscription(userId: string, now: Date): Promise<SubscriptionRecord | null>
  /**
   * 구독을 cancelled로 바꾼다. paymentCancelled면 연결된 결제도 cancelled로(같은 트랜잭션).
   * active가 아니었으면 false. 016 뒤로는 scheduled(예약)도 취소한다.
   */
  cancelSubscription(subscriptionId: string, opts: { paymentCancelled: boolean; reason: string | null }): Promise<boolean>
  /**
   * 환불 진행 표시를 남기거나(cancelling = true) 지운다(false) — 사용자 잠금 안에서(016, mark_subscription_cancel).
   * true로 부를 때: 그 구독이 아직 active·scheduled면 표시하고 true, 이미 끝났으면 false(환불하지 않는다).
   * DB에 함수가 없으면(016 미적용) null — 호출자는 표시 없이 예전 방식으로 진행한다(016 전에는 크레딧이 없다).
   */
  markSubscriptionCancel(subscriptionId: string, cancelling: boolean): Promise<boolean | null>
  /**
   * 사용자의 활성 구독을 전부 해지한다(한 트랜잭션, 결제는 취소 표시하지 않음 — 무료로 내리기).
   * cancelled: 해지한 수, remaining: 해지 뒤에도 남은 유효 활성 구독 수(0이어야 한다).
   * DB에 함수가 없으면(015 미적용) null — 호출자가 예전 방식(하나씩 해지)으로 처리한다.
   * 016 뒤: 예약된 구독이 있으면 PlanStateError(scheduled_exists) — 아무것도 해지하지 않는다.
   */
  cancelActiveSubscriptions(userId: string): Promise<{ cancelled: number; remaining: number } | null>
  /** 기간이 지난 active 구독을 expired로. 바뀐 개수 */
  expireDueSubscriptions(now: Date): Promise<number>
}

interface SubscriptionRow {
  id: string
  user_id: string
  plan_type: PaidPlan
  status: SubscriptionStatus
  start_date: string
  end_date: string
  payment_key: string | null
  amount: number
  created_at: string
  updated_at: string
  cancel_requested_at?: string | null
}

interface PaymentRow {
  id: string
  user_id: string
  order_id: string
  payment_key: string
  plan_type: PaidPlan
  amount: number
  status: PaymentStatus
  subscription_id: string | null
  created_at: string
  updated_at: string
}

export function subscriptionFromRow(r: SubscriptionRow): SubscriptionRecord {
  return {
    id: r.id,
    userId: r.user_id,
    planType: r.plan_type,
    status: r.status,
    startDate: new Date(r.start_date),
    endDate: new Date(r.end_date),
    paymentKey: r.payment_key,
    amount: r.amount,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
    cancelRequestedAt: r.cancel_requested_at ? new Date(r.cancel_requested_at) : null,
  }
}

function paymentFromRow(r: PaymentRow): PaymentRecord {
  return {
    id: r.id,
    userId: r.user_id,
    orderId: r.order_id,
    paymentKey: r.payment_key,
    planType: r.plan_type,
    amount: r.amount,
    status: r.status,
    subscriptionId: r.subscription_id,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
  }
}

const MIGRATION_HINT = 'subscriptions/payments 테이블 또는 함수가 없습니다 — docs/migrations/007_subscriptions.sql 실행 필요'

/** "함수가 없음" (Postgres undefined_function / PostgREST 스키마 캐시에 없음) */
const FUNCTION_MISSING_CODES = new Set(['42883', 'PGRST202'])

/** 테이블 미존재는 운영자가 바로 알아볼 수 있게 로그를 남긴다 (조용한 폴백 금지) */
function fail(err: { message: string; code?: string }, context: string): never {
  const e = toRepositoryError(err, context)
  if (e instanceof StoreUnavailableError) {
    console.error(`[DB][PAYMENT] ${MIGRATION_HINT} (${e.message})`)
  }
  throw e
}

export function createSupabaseSubscriptionRepository(supabase: SupabaseClient): SubscriptionRepository {
  return {
    async findPaymentsByKeyOrOrder(paymentKey, orderId) {
      // .or() 필터 문자열에 사용자 입력을 넣지 않도록 두 번 조회한다
      const [byKey, byOrder] = await Promise.all([
        supabase.from('payments').select('*').eq('payment_key', paymentKey),
        supabase.from('payments').select('*').eq('order_id', orderId),
      ])
      if (byKey.error) fail(byKey.error, 'payments.findByKey')
      if (byOrder.error) fail(byOrder.error, 'payments.findByOrder')
      const seen = new Map<string, PaymentRecord>()
      for (const r of [...(byKey.data ?? []), ...(byOrder.data ?? [])] as PaymentRow[]) {
        seen.set(r.id, paymentFromRow(r))
      }
      return [...seen.values()]
    },

    async findPaymentByOrderId(orderId) {
      const { data, error } = await supabase.from('payments').select('*').eq('order_id', orderId).maybeSingle()
      if (error) fail(error, 'payments.findByOrderId')
      return data ? paymentFromRow(data as PaymentRow) : null
    },

    async createPendingPayment(intent) {
      const { error } = await supabase.from('payments').insert({
        user_id: intent.userId,
        order_id: intent.orderId,
        payment_key: intent.paymentKey,
        plan_type: intent.planType,
        amount: intent.amount,
        status: 'pending',
      })
      if (error) fail(error, 'payments.createPending')
    },

    async deletePendingPayment(orderId) {
      const { error } = await supabase.from('payments').delete().eq('order_id', orderId).eq('status', 'pending')
      if (error) fail(error, 'payments.deletePending')
    },

    async listPendingPayments(createdBefore, limit) {
      const { data, error } = await supabase
        .from('payments')
        .select('*')
        .eq('status', 'pending')
        .lt('created_at', createdBefore.toISOString())
        .order('updated_at', { ascending: true })
        .limit(limit)
      if (error) fail(error, 'payments.listPending')
      return ((data ?? []) as PaymentRow[]).map(paymentFromRow)
    },

    async touchPendingPayment(orderId, now) {
      const { error } = await supabase.from('payments').update({ updated_at: now.toISOString() })
        .eq('order_id', orderId).eq('status', 'pending')
      if (error) fail(error, 'payments.touchPending')
    },

    async markPaymentForManualReview(orderId, now) {
      const { error } = await supabase.from('payments').update({ status: 'manual_review', updated_at: now.toISOString() })
        .eq('order_id', orderId).eq('status', 'pending')
      if (error) fail(error, 'payments.markManualReview')
    },

    async recordConfirmedPayment(input) {
      const { data, error } = await supabase.rpc('record_confirmed_payment', {
        p_user_id: input.userId,
        p_order_id: input.orderId,
        p_payment_key: input.paymentKey,
        p_plan_type: input.planType,
        p_amount: input.amount,
        p_period_days: input.periodDays,
      })
      if (error) fail(error, 'record_confirmed_payment')
      const row = (Array.isArray(data) ? data[0] : data) as SubscriptionRow | null
      if (!row) throw new Error('record_confirmed_payment returned no row')
      return subscriptionFromRow(row)
    },

    async findSubscriptionById(id) {
      const { data, error } = await supabase.from('subscriptions').select('*').eq('id', id).maybeSingle()
      if (error) fail(error, 'subscriptions.findById')
      return data ? subscriptionFromRow(data as SubscriptionRow) : null
    },

    async getSubscriptionState(userId) {
      const { data, error } = await supabase.rpc('subscription_state', { p_user_id: userId })
      if (error) {
        // 함수가 없다 = 016 미적용(또는 PostgREST 스키마 캐시 갱신 전). 장애가 아니다 — 예전 방식으로 동작한다
        if (error.code && FUNCTION_MISSING_CODES.has(error.code)) return null
        fail(error, 'subscription_state')
      }
      const rows = ((data ?? []) as SubscriptionRow[]).map(subscriptionFromRow)
      return {
        current: rows.find(r => r.status === 'active') ?? null,
        scheduled: rows.find(r => r.status === 'scheduled') ?? null,
      }
    },

    async findActiveSubscription(userId, now) {
      const { data, error } = await supabase
        .from('subscriptions')
        .select('*')
        .eq('user_id', userId)
        .eq('status', 'active')
        .gt('end_date', now.toISOString())
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (error) fail(error, 'subscriptions.findActive')
      return data ? subscriptionFromRow(data as SubscriptionRow) : null
    },

    async cancelSubscription(subscriptionId, opts) {
      const { data, error } = await supabase.rpc('cancel_subscription', {
        p_subscription_id: subscriptionId,
        p_cancel_payment: opts.paymentCancelled,
        p_reason: opts.reason,
      })
      if (error) fail(error, 'cancel_subscription')
      return data === true
    },

    async markSubscriptionCancel(subscriptionId, cancelling) {
      const { data, error } = await supabase.rpc('mark_subscription_cancel', { p_subscription_id: subscriptionId, p_cancelling: cancelling })
      if (error) {
        if (error.code && FUNCTION_MISSING_CODES.has(error.code)) return null
        fail(error, 'mark_subscription_cancel')
      }
      return data === true
    },

    async cancelActiveSubscriptions(userId) {
      const { data, error } = await supabase.rpc('cancel_active_subscriptions', { p_user_id: userId })
      if (error) {
        // 함수가 없다 = 015 미적용(또는 PostgREST 스키마 캐시 갱신 전). 테이블 미존재(007 전)와 달리 장애가 아니다
        if (error.code && FUNCTION_MISSING_CODES.has(error.code)) return null
        fail(error, 'cancel_active_subscriptions')
      }
      const row = (Array.isArray(data) ? data[0] : data) as { cancelled_count: number; remaining_active: number } | null
      if (!row) throw new Error('cancel_active_subscriptions returned no row')
      return { cancelled: Number(row.cancelled_count), remaining: Number(row.remaining_active) }
    },

    async expireDueSubscriptions(now) {
      const { data, error } = await supabase
        .from('subscriptions')
        .update({ status: 'expired', updated_at: now.toISOString() })
        .eq('status', 'active')
        .lte('end_date', now.toISOString())
        .select('id')
      if (error) fail(error, 'subscriptions.expireDue')
      return (data ?? []).length
    },
  }
}

/** 백엔드(Supabase) 미설정: 모든 호출이 StoreUnavailableError (메모리 폴백 금지) */
export function createUnavailableSubscriptionRepository(reason = 'Supabase가 설정되지 않았습니다'): SubscriptionRepository {
  const unavailable = async (): Promise<never> => {
    console.error(`[DB][PAYMENT] 결제 저장소를 사용할 수 없습니다: ${reason}`)
    throw new StoreUnavailableError(reason)
  }
  return {
    findPaymentsByKeyOrOrder: unavailable,
    findPaymentByOrderId: unavailable,
    createPendingPayment: unavailable,
    deletePendingPayment: unavailable,
    listPendingPayments: unavailable,
    touchPendingPayment: unavailable,
    markPaymentForManualReview: unavailable,
    recordConfirmedPayment: unavailable,
    findSubscriptionById: unavailable,
    getSubscriptionState: unavailable,
    findActiveSubscription: unavailable,
    cancelSubscription: unavailable,
    markSubscriptionCancel: unavailable,
    cancelActiveSubscriptions: unavailable,
    expireDueSubscriptions: unavailable,
  }
}
