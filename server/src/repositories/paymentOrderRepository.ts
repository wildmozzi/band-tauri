import type { SupabaseClient } from '@supabase/supabase-js'
import { StoreUnavailableError, toRepositoryError } from './errors'
import type { PaidPlan } from './subscriptionRepository'

/**
 * payment_orders 테이블 접근 (docs/migrations/009_payment_orders.sql, 016_plan_change_rules.sql).
 * 서버가 발급한 결제 주문: orderId ↔ 사용자·플랜·금액·만료. 쓰기는 service_role로만(RLS).
 * 016 뒤로는 주문을 만들 때의 판단(변경 종류·기준 구독·크레딧)도 함께 남긴다 — DB 함수가 기록할 때 이 값으로 판단한다.
 */

/** 주문 때 정한 변경 종류 (services/planChange.ts의 OrderChangeKind와 같다) */
export type OrderChangeKind = 'new' | 'upgrade' | 'extend' | 'downgrade'

/** 주문 때의 판단. changeKind가 null이면 016 전 방식의 주문(바로 대체, 가격표 금액) */
export interface OrderPricing {
  changeKind: OrderChangeKind | null
  /** 주문 때의 활성 구독 (new·예전 방식은 null) */
  baseSubscriptionId: string | null
  /** 업그레이드 크레딧(원). 그 밖은 0 */
  creditAmount: number
}

export interface PaymentOrderRecord extends OrderPricing {
  orderId: string
  userId: string
  planType: PaidPlan
  amount: number
  expiresAt: Date
  /** confirm을 한 번이라도 시도한 시각 (없으면 null) */
  confirmAttemptedAt: Date | null
  createdAt: Date
}

export interface NewPaymentOrder extends OrderPricing {
  orderId: string
  userId: string
  planType: PaidPlan
  amount: number
  expiresAt: Date
  createdAt: Date
}

export interface PaymentOrderRepository {
  /** 주문 생성. orderId가 이미 있으면 ConflictError */
  createOrder(order: NewPaymentOrder): Promise<void>
  findOrder(orderId: string): Promise<PaymentOrderRecord | null>
  /** confirm 시도 시각 기록 (이미 있으면 유지) */
  markConfirmAttempted(orderId: string, at: Date): Promise<void>
  /** 사용자의 since 이후 생성 주문 수 (발급 속도 제한) */
  countOrdersCreatedSince(userId: string, since: Date): Promise<number>
  /** 사용자의 미결 주문 수: 만료 전이고 confirm 시도가 없는 주문 */
  countOpenOrders(userId: string, now: Date): Promise<number>
  /** before 이전에 만료됐고 confirm 시도가 없는 주문 삭제. 지운 개수 */
  deleteStaleOrders(before: Date): Promise<number>
}

interface PaymentOrderRow {
  order_id: string
  user_id: string
  plan_type: PaidPlan
  amount: number
  expires_at: string
  confirm_attempted_at: string | null
  created_at: string
  /** 016 전 DB에는 아래 세 컬럼이 없다 */
  change_kind?: OrderChangeKind | null
  base_subscription_id?: string | null
  credit_amount?: number | null
}

function orderFromRow(r: PaymentOrderRow): PaymentOrderRecord {
  return {
    orderId: r.order_id,
    userId: r.user_id,
    planType: r.plan_type,
    amount: r.amount,
    expiresAt: new Date(r.expires_at),
    confirmAttemptedAt: r.confirm_attempted_at ? new Date(r.confirm_attempted_at) : null,
    createdAt: new Date(r.created_at),
    changeKind: r.change_kind ?? null,
    baseSubscriptionId: r.base_subscription_id ?? null,
    creditAmount: r.credit_amount ?? 0,
  }
}

const MIGRATION_HINT = 'payment_orders 테이블이 없습니다 — docs/migrations/009_payment_orders.sql 실행 필요'

function fail(err: { message: string; code?: string }, context: string): never {
  const e = toRepositoryError(err, context)
  if (e instanceof StoreUnavailableError) console.error(`[DB][PAYMENT] ${MIGRATION_HINT} (${e.message})`)
  throw e
}

export function createSupabasePaymentOrderRepository(supabase: SupabaseClient): PaymentOrderRepository {
  return {
    async createOrder(order) {
      const { error } = await supabase.from('payment_orders').insert({
        order_id: order.orderId,
        user_id: order.userId,
        plan_type: order.planType,
        amount: order.amount,
        expires_at: order.expiresAt.toISOString(),
        created_at: order.createdAt.toISOString(),
        // 예전 방식의 주문은 새 컬럼을 적지 않는다 — 016 전 DB에는 그 컬럼이 없다
        ...(order.changeKind
          ? { change_kind: order.changeKind, base_subscription_id: order.baseSubscriptionId, credit_amount: order.creditAmount }
          : {}),
      })
      if (error) fail(error, 'payment_orders.create')
    },

    async findOrder(orderId) {
      const { data, error } = await supabase.from('payment_orders').select('*').eq('order_id', orderId).maybeSingle()
      if (error) fail(error, 'payment_orders.find')
      return data ? orderFromRow(data as PaymentOrderRow) : null
    },

    async markConfirmAttempted(orderId, at) {
      const { error } = await supabase.from('payment_orders')
        .update({ confirm_attempted_at: at.toISOString() })
        .eq('order_id', orderId)
        .is('confirm_attempted_at', null)
      if (error) fail(error, 'payment_orders.markConfirmAttempted')
    },

    async countOrdersCreatedSince(userId, since) {
      const { count, error } = await supabase.from('payment_orders')
        .select('order_id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .gte('created_at', since.toISOString())
      if (error) fail(error, 'payment_orders.countRecent')
      return count ?? 0
    },

    async countOpenOrders(userId, now) {
      const { count, error } = await supabase.from('payment_orders')
        .select('order_id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('confirm_attempted_at', null)
        .gt('expires_at', now.toISOString())
      if (error) fail(error, 'payment_orders.countOpen')
      return count ?? 0
    },

    async deleteStaleOrders(before) {
      const { data, error } = await supabase.from('payment_orders')
        .delete()
        .is('confirm_attempted_at', null)
        .lt('expires_at', before.toISOString())
        .select('order_id')
      if (error) fail(error, 'payment_orders.deleteStale')
      return (data ?? []).length
    },
  }
}

/** 백엔드(Supabase) 미설정: 모든 호출이 StoreUnavailableError */
export function createUnavailablePaymentOrderRepository(reason = 'Supabase가 설정되지 않았습니다'): PaymentOrderRepository {
  const unavailable = async (): Promise<never> => {
    console.error(`[DB][PAYMENT] 주문 저장소를 사용할 수 없습니다: ${reason}`)
    throw new StoreUnavailableError(reason)
  }
  return {
    createOrder: unavailable,
    findOrder: unavailable,
    markConfirmAttempted: unavailable,
    countOrdersCreatedSince: unavailable,
    countOpenOrders: unavailable,
    deleteStaleOrders: unavailable,
  }
}
