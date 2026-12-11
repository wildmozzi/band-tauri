import { PLAN_PRICES, PaymentResponse, TossPaymentLookup } from '../types/payment'
import { supabaseAdmin } from '../lib/supabase'
import { ConflictError, PlanStateError, StoreUnavailableError } from '../repositories/errors'
import {
  createSupabaseSubscriptionRepository,
  createUnavailableSubscriptionRepository,
  type PaidPlan,
  type PaymentIntent,
  type PaymentRecord,
  type SubscriptionRecord,
  type SubscriptionRepository,
} from '../repositories/subscriptionRepository'
import { paymentService } from './paymentService'
import { ServiceError } from './errors'
import { FREE_BLOCKED_BY_SCHEDULED_MESSAGE, type PlanState } from './planChange'

/** 구독 기간 (일) */
export const SUBSCRIPTION_PERIOD_DAYS = 30

/** 결제대행(토스) 경계. 테스트에서 교체한다 */
export interface PaymentGateway {
  /** outcome이 없으면 success로 판단 (approved/rejected) */
  confirmPayment(paymentKey: string, orderId: string, amount: number): Promise<PaymentResponse>
  cancelPayment(paymentKey: string, cancelReason: string): Promise<PaymentResponse>
  /** 결제 상태 조회. 조회 자체가 실패하면 throw */
  lookupPayment(paymentKey: string): Promise<TossPaymentLookup>
}

export interface ConfirmOptions {
  /** 결제 금액 (서버 발급 주문의 금액). 없으면 서버 가격표 */
  amount?: number
  /** pending 결제 행이 기록된 직후(토스 승인 전) 호출 */
  onPendingRecorded?: () => Promise<void>
}

export interface SubscriptionServiceOptions {
  /** DB 기록 재시도 간격(ms). 길이 = 재시도 횟수 */
  retryDelaysMs?: number[]
  now?: () => Date
}

/** GET /subscription 응답의 user 객체 (클라이언트 계약 — 형태 변경 금지) */
export interface UserSubscriptionView {
  id: string
  planType: 'free' | PaidPlan
  subscription: {
    id: string
    status: string
    startDate: Date
    endDate: Date
    amount: number
  } | null
}

/** 예약된(아직 시작하지 않은) 이용권 — GET /subscription·/quote 응답의 scheduled */
export interface ScheduledPassView {
  id: string
  planType: PaidPlan
  startDate: Date
  endDate: Date
  amount: number
}

export function userSubscriptionView(userId: string, sub: SubscriptionRecord | null): UserSubscriptionView {
  if (!sub) return { id: userId, planType: 'free', subscription: null }
  return {
    id: userId,
    planType: sub.planType,
    subscription: { id: sub.id, status: sub.status, startDate: sub.startDate, endDate: sub.endDate, amount: sub.amount },
  }
}

export function scheduledPassView(sub: SubscriptionRecord | null): ScheduledPassView | null {
  return sub ? { id: sub.id, planType: sub.planType, startDate: sub.startDate, endDate: sub.endDate, amount: sub.amount } : null
}

export interface ReconcileResult {
  recorded: number
  discarded: number
  /** 이번 회차에 판정 못 한 행 (manualReview 포함) */
  unresolved: number
  /** 그중 24h가 지나 manual_review로 뺀 행 */
  manualReview: number
}

/** 토스 조회 결과 판정: approved(DONE) / not-approved(확정 실패·없음) / unknown(진행 중·조회 실패) */
type Verdict = 'approved' | 'not-approved' | 'unknown'

const NOT_APPROVED_STATUSES = new Set(['CANCELED', 'PARTIAL_CANCELED', 'ABORTED', 'EXPIRED'])

/** 이 시간보다 오래된 pending만 재조정한다 (진행 중인 요청과 겹치지 않게: 토스 타임아웃 + 재시도보다 길게) */
export const RECONCILE_MIN_AGE_MS = 2 * 60_000
/** 이보다 오래 미해결이면 경고 로그 */
const RECONCILE_ALERT_AGE_MS = 60 * 60_000
/** 이보다 오래 미해결이면 manual_review로 빼고 CRITICAL 1회 */
export const RECONCILE_GIVE_UP_AGE_MS = 24 * 60 * 60_000
/** 주문 상태 조회가 트리거하는 재조정의 최소 간격 (같은 결제를 토스에 너무 자주 묻지 않게) */
export const ORDER_RECHECK_INTERVAL_MS = 30_000

/** 015 전 DB에서 무료로 내릴 때 하나씩 해지하는 횟수 상한 */
const MAX_LEGACY_CANCELS = 20

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const PENDING_MESSAGE = '결제 결과를 확인하고 있습니다. 잠시 후 구독 정보를 다시 확인해 주세요.'
/** 승인 뒤 기록하려는데 요금제 상태가 주문 때와 달라져 결제를 자동 취소했을 때 */
export const PLAN_STATE_REFUNDED_MESSAGE = '결제하는 사이 요금제 상태가 바뀌어 결제를 자동 취소했습니다. 요금제를 확인한 뒤 다시 시도해 주세요.'

/**
 * 결제/구독 업무 로직.
 * - 금액은 서버 가격표(PLAN_PRICES)로만 결정한다.
 * - 토스 승인 요청 전에 payments에 pending 행을 남긴다 → 승인 결과를 모르는 채 끊겨도 재조정 작업이 복구한다.
 * - 승인 결과가 불명(타임아웃·응답 유실·ALREADY_PROCESSED 등)이면 토스 조회로 실제 상태를 확인한다.
 * - 승인 후 DB 기록은 재시도하고, 기록 여부를 다시 확인한 뒤에만 보상 취소한다.
 * - paymentKey/orderId는 DB 유니크 키 → 같은 요청 재전송은 기존 구독을 돌려준다(멱등).
 * - 저장소를 쓸 수 없으면(StoreUnavailableError) 결제를 승인하지 않는다.
 * - 사용자당 활성 구독은 하나다: 새 결제 기록이 앞 구독을 대체한다(DB 함수, 015). 무료로 내리면 전부 해지한다.
 * - 요금제 변경 규칙(016): 업그레이드는 바로 대체, 같은 요금제·하위 요금제는 지금 기간이 끝난 뒤 시작하는 예약(하나).
 *   기록은 DB 함수가 주문대로 하고, 주문 때와 요금제 상태가 달라졌으면 받지 않는다(PlanStateError → 결제 자동 취소).
 *   요금제 읽기는 getPlanState 하나로 한다(DB가 읽으면서 예약을 활성으로 올린다).
 */
export class SubscriptionService {
  private readonly retryDelaysMs: number[]
  private readonly now: () => Date
  /** 주문 조회가 촉발한 재조정의 마지막 시각 (orderId → ms) */
  private readonly orderRechecks = new Map<string, number>()

  constructor(
    private readonly repo: SubscriptionRepository,
    private readonly gateway: PaymentGateway,
    opts: SubscriptionServiceOptions = {},
  ) {
    this.retryDelaysMs = opts.retryDelaysMs ?? [200, 1000]
    this.now = opts.now ?? (() => new Date())
  }

  /** 결제 승인 → 구독 기록. 실패는 ServiceError / StoreUnavailableError로 throw */
  async confirmPayment(
    userId: string,
    paymentKey: string,
    orderId: string,
    planType: PaidPlan,
    opts: ConfirmOptions = {},
  ): Promise<SubscriptionRecord> {
    const intent: PaymentIntent = { userId, paymentKey, orderId, planType, amount: opts.amount ?? PLAN_PRICES[planType] }

    // 1) 멱등성 확인 + pending 행 (겸 저장소 확인: 테이블이 없으면 여기서 503 — 승인 전에 막는다)
    let existing = await this.findRecorded(intent)
    if (existing.kind === 'none') {
      try {
        await this.repo.createPendingPayment(intent)
      } catch (err) {
        if (!(err instanceof ConflictError)) throw err
        existing = await this.findRecorded(intent) // 동시 요청이 먼저 만들었다
      }
    }
    if (existing.kind === 'same') {
      console.log(`[PAYMENT] 중복 승인 요청 — 기존 구독 반환 (orderId=${orderId})`)
      return this.activeOrConflict(existing.subscription)
    }
    if (existing.kind === 'conflict') {
      throw new ServiceError(409, { success: false, error: '이미 처리된 결제입니다.' })
    }
    // none(방금 pending 생성) 또는 pending(이전 요청의 응답 유실 후 재시도)

    // pending 행이 생긴 "뒤에" 호출자에게 알린다 (주문의 confirm 시도 표시 — 리뷰 #8 M2).
    // 실패해도 승인 흐름은 막지 않는다: 표시가 없으면 주문 상태가 created로 보여 클라이언트가 confirm을 다시 보낼 뿐이다(멱등)
    if (opts.onPendingRecorded) {
      try {
        await opts.onPendingRecorded()
      } catch (err) {
        console.error(`[PAYMENT] confirm 시도 표시 실패 — 승인은 계속 (orderId=${orderId}):`, errMessage(err))
      }
    }

    // 2) 토스 승인 (토스가 실제 주문 금액과 대조하므로 불일치하면 승인 실패)
    const result = await this.gateway.confirmPayment(paymentKey, orderId, intent.amount)
    const outcome = result.outcome ?? (result.success ? 'approved' : 'rejected')

    if (outcome === 'rejected') {
      // pending은 여기서 지우지 않는다: 분류가 틀렸거나 같은 주문의 다른 요청이 진행 중일 수 있으므로
      // 토스 조회로 미승인이 확인될 때 재조정 작업이 지운다 (리뷰 M3)
      throw new ServiceError(400, { success: false, error: result.error ?? '결제 승인에 실패했습니다.' })
    }
    if (outcome === 'unknown') {
      // 응답 유실·타임아웃·ALREADY_PROCESSED: 실제 상태를 조회로 확인
      const verdict = await this.verifyWithToss(intent)
      if (verdict === 'not-approved') {
        await this.discardPending(orderId)
        throw new ServiceError(400, { success: false, error: result.error ?? '결제 승인에 실패했습니다.' })
      }
      if (verdict === 'unknown') {
        // pending 행이 남아 있으므로 재조정 작업이 마무리한다. 400을 주면 클라이언트가 실패로 확정하므로 503
        console.error(`[PAYMENT][CRITICAL] 승인 결과 불명 — 재조정 대기 (${ctxOf(intent)}): ${result.code ?? ''} ${result.error ?? ''}`)
        throw new ServiceError(503, { success: false, error: PENDING_MESSAGE })
      }
      console.warn(`[PAYMENT] 승인 응답 불명(${result.code ?? 'no-response'}) → 조회 결과 DONE, 기록 진행 (orderId=${orderId})`)
    }

    // 3) DB 기록
    return this.recordApproved(intent)
  }

  /** 승인된 결제를 기록. 재시도 → 재확인 → (필요할 때만) 보상 취소 */
  private async recordApproved(intent: PaymentIntent): Promise<SubscriptionRecord> {
    const ctx = ctxOf(intent)
    let lastError: unknown
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.repo.recordConfirmedPayment({ ...intent, periodDays: SUBSCRIPTION_PERIOD_DAYS })
      } catch (err) {
        lastError = err
        const retryable = !(err instanceof ConflictError) && !(err instanceof StoreUnavailableError)
        if (!retryable || attempt >= this.retryDelaysMs.length) break
        console.warn(`[PAYMENT] 결제 기록 실패, 재시도 ${attempt + 1}/${this.retryDelaysMs.length} (orderId=${intent.orderId}):`, errMessage(lastError))
        await sleep(this.retryDelaysMs[attempt])
      }
    }

    // 보상 전에 반드시 다시 확인: 커밋은 됐는데 응답만 유실됐을 수 있다 (M1)
    const again = await this.findRecorded(intent).catch(() => null)
    if (again?.kind === 'same') return again.subscription

    // DB를 확인할 수 없거나, 우리 pending 행이 그대로 있고 일시 오류였다 → 환불하지 않고 재조정 작업에 맡긴다.
    // (승인은 확정이므로 DB가 돌아오면 재조정이 구독을 기록한다)
    if (again === null || (again.kind === 'pending' && !(lastError instanceof ConflictError))) {
      console.error(`[PAYMENT][RECONCILE] 승인됨, DB 기록 실패 — 재조정 작업이 기록 예정 (${ctx}):`, errMessage(lastError))
      throw new ServiceError(503, { success: false, error: PENDING_MESSAGE })
    }

    // 같은 paymentKey가 (다른 주문/사용자로) 이미 기록돼 있으면 취소하면 그 결제가 환불된다 → 절대 취소하지 않음
    if (again.kind === 'conflict' && again.paymentKeyRecorded) {
      console.error(`[PAYMENT][CRITICAL] 결제 키 충돌 — 자동 취소하지 않음, 수동 확인 필요 (${ctx}):`, errMessage(lastError))
      throw new ServiceError(409, { success: false, error: '이미 처리된 결제입니다.' })
    }

    // 보상: 승인을 취소해 "돈은 빠졌는데 구독은 없는" 상태를 막는다
    console.error(`[PAYMENT][COMPENSATE] 승인 후 DB 기록 실패 → 결제 취소 시도 (${ctx}):`, errMessage(lastError))
    const cancel = await this.gateway.cancelPayment(intent.paymentKey, '결제 기록 실패로 자동 취소').catch(
      (e): PaymentResponse => ({ success: false, error: errMessage(e) }),
    )
    if (!cancel.success) {
      console.error(`[PAYMENT][CRITICAL] 자동 취소 실패 — 수동 조치 필요 (${ctx}): ${cancel.error}`)
      throw new ServiceError(500, { success: false, error: '결제 처리 중 오류가 발생했습니다. 고객센터에 문의해 주세요.' })
    }
    console.error(`[PAYMENT][COMPENSATE] 자동 취소 완료 (${ctx})`)
    await this.discardPending(intent.orderId)
    if (lastError instanceof PlanStateError) {
      throw new ServiceError(409, { success: false, error: PLAN_STATE_REFUNDED_MESSAGE, code: 'PLAN_STATE_CHANGED' })
    }
    throw new ServiceError(lastError instanceof StoreUnavailableError ? 503 : 500, {
      success: false,
      error: '결제 기록에 실패해 결제를 자동 취소했습니다. 잠시 후 다시 시도해 주세요.',
    })
  }

  /** 토스 조회로 승인 여부 판정 */
  private async verifyWithToss(intent: PaymentIntent): Promise<Verdict> {
    let look: TossPaymentLookup
    try {
      look = await this.gateway.lookupPayment(intent.paymentKey)
    } catch (err) {
      console.error(`[PAYMENT] 결제 조회 실패 (orderId=${intent.orderId}):`, errMessage(err))
      return 'unknown'
    }
    if (!look.found) return 'not-approved'
    const p = look.payment
    if (p.orderId !== intent.orderId || p.totalAmount !== intent.amount) {
      // 다른 주문의 결제이거나 금액이 다르다 → 이 주문의 승인으로 인정하지 않음
      console.error(`[PAYMENT][CRITICAL] 조회 결과 불일치 (${ctxOf(intent)}): toss orderId=${p.orderId} amount=${p.totalAmount} status=${p.status}`)
      return 'not-approved'
    }
    if (p.status === 'DONE') return 'approved'
    if (NOT_APPROVED_STATUSES.has(p.status)) return 'not-approved'
    return 'unknown' // READY / IN_PROGRESS / WAITING_FOR_DEPOSIT
  }

  /** pending 행 정리 (실패는 로그만 — 재조정 작업이 다시 판정한다) */
  private async discardPending(orderId: string) {
    try {
      await this.repo.deletePendingPayment(orderId)
    } catch (err) {
      console.error(`[PAYMENT] pending 정리 실패 (orderId=${orderId}):`, errMessage(err))
    }
  }

  /**
   * 미확정(pending) 결제 재조정: 서버 기동 시·주기적으로 실행.
   * 토스 조회 → DONE이면 구독 기록, 확정 실패면 pending 삭제, 모르면 다음 회차.
   */
  async reconcilePendingPayments(minAgeMs = RECONCILE_MIN_AGE_MS): Promise<ReconcileResult> {
    const now = this.now()
    const rows = await this.repo.listPendingPayments(new Date(now.getTime() - minAgeMs), 100)
    const res: ReconcileResult = { recorded: 0, discarded: 0, unresolved: 0, manualReview: 0 }
    for (const row of rows) {
      const r = await this.reconcileRow(row, now)
      if (r === 'recorded') res.recorded++
      else if (r === 'discarded') res.discarded++
      else {
        res.unresolved++
        if (r === 'manual_review') res.manualReview++
      }
    }
    return res
  }

  /** pending 행 하나 재조정 (주기 작업과 주문 상태 조회가 공유) */
  private async reconcileRow(row: PaymentRecord, now: Date): Promise<'recorded' | 'discarded' | 'unresolved' | 'manual_review'> {
    const intent: PaymentIntent = { userId: row.userId, paymentKey: row.paymentKey, orderId: row.orderId, planType: row.planType, amount: row.amount }
    const verdict = await this.verifyWithToss(intent)
    try {
      if (verdict === 'approved') {
        await this.repo.recordConfirmedPayment({ ...intent, periodDays: SUBSCRIPTION_PERIOD_DAYS })
        console.log(`[PAYMENT][RECONCILE] 승인 확인 → 구독 기록 (${ctxOf(intent)})`)
        return 'recorded'
      }
      if (verdict === 'not-approved') {
        await this.repo.deletePendingPayment(row.orderId)
        console.log(`[PAYMENT][RECONCILE] 미승인 → pending 삭제 (orderId=${row.orderId})`)
        return 'discarded'
      }
    } catch (err) {
      console.error(`[PAYMENT][RECONCILE] 처리 실패 (${ctxOf(intent)}):`, errMessage(err))
      // 승인은 됐지만 요금제 상태가 주문 때와 달라 기록할 수 없다 → 다시 해도 같다. 결제를 취소(환불)하고 정리한다
      if (err instanceof PlanStateError && await this.refundUnrecordable(intent)) return 'discarded'
    }
    const age = now.getTime() - row.createdAt.getTime()
    try {
      if (age > RECONCILE_GIVE_UP_AGE_MS) {
        await this.repo.markPaymentForManualReview(row.orderId, now)
        console.error(`[PAYMENT][CRITICAL] pending 결제 24h 미해결 → manual_review, 수동 확인 필요 (${ctxOf(intent)}, since ${row.createdAt.toISOString()})`)
        return 'manual_review'
      }
      // 순서를 뒤로 미뤄 다른 pending이 처리되게 한다 (limit에 막히지 않게)
      await this.repo.touchPendingPayment(row.orderId, now)
      if (age > RECONCILE_ALERT_AGE_MS) {
        console.warn(`[PAYMENT][RECONCILE] pending 결제 1h+ 미해결 (${ctxOf(intent)}, since ${row.createdAt.toISOString()})`)
      }
    } catch (err) {
      console.error(`[PAYMENT][RECONCILE] 보류 처리 실패 (${ctxOf(intent)}):`, errMessage(err))
    }
    return 'unresolved'
  }

  /** 기록할 수 없는 승인 결제를 취소(환불)하고 pending 행을 지운다. 취소가 안 되면 false(다음 회차·수동 확인으로 남는다) */
  private async refundUnrecordable(intent: PaymentIntent): Promise<boolean> {
    const cancel = await this.gateway.cancelPayment(intent.paymentKey, '요금제 상태 변경으로 자동 취소').catch(
      (e): PaymentResponse => ({ success: false, error: errMessage(e) }),
    )
    if (!cancel.success) {
      console.error(`[PAYMENT][CRITICAL] 기록할 수 없는 결제의 자동 취소 실패 — 수동 조치 필요 (${ctxOf(intent)}): ${cancel.error}`)
      return false
    }
    console.error(`[PAYMENT][COMPENSATE] 요금제 상태 변경으로 자동 취소 완료 (${ctxOf(intent)})`)
    await this.discardPending(intent.orderId)
    return true
  }

  async findSubscription(id: string): Promise<SubscriptionRecord | null> {
    return this.repo.findSubscriptionById(id)
  }

  /** 주문의 결제 기록 (없으면 null) */
  async findPaymentForOrder(orderId: string): Promise<PaymentRecord | null> {
    return this.repo.findPaymentByOrderId(orderId)
  }

  /**
   * 주문 상태 조회 시 앞당겨 재조정 (주기 작업을 기다리지 않게).
   * 진행 중인 confirm과 겹치지 않게 RECONCILE_MIN_AGE_MS보다 오래된 pending만,
   * 토스 조회 폭주를 막기 위해 마지막 확인(updated_at)에서 ORDER_RECHECK_INTERVAL_MS가 지난 것만.
   */
  async reconcileOrderPayment(orderId: string): Promise<PaymentRecord | null> {
    const row = await this.repo.findPaymentByOrderId(orderId)
    if (!row || row.status !== 'pending') return row
    const now = this.now().getTime()
    if (now - row.createdAt.getTime() < RECONCILE_MIN_AGE_MS) return row
    if (row.updatedAt.getTime() > row.createdAt.getTime() && now - row.updatedAt.getTime() < ORDER_RECHECK_INTERVAL_MS) return row
    // touch가 실패해도 간격이 지켜지도록 프로세스 메모리에도 기록 (리뷰 #8 L4)
    const last = this.orderRechecks.get(orderId)
    if (last !== undefined && now - last < ORDER_RECHECK_INTERVAL_MS) return row
    this.orderRechecks.set(orderId, now)
    if (this.orderRechecks.size > 1000) {
      for (const [k, t] of this.orderRechecks) if (now - t >= ORDER_RECHECK_INTERVAL_MS) this.orderRechecks.delete(k)
    }
    await this.reconcileRow(row, this.now())
    return this.repo.findPaymentByOrderId(orderId)
  }

  /**
   * 이미 기록된 결제 확인 (orderId·paymentKey 기준).
   * - same: 같은 사용자·paymentKey·orderId·플랜의 확정 결제 → 기존 구독
   * - pending: 같은 조합의 미확정 결제 (이전 요청이 결과를 모른 채 끝남)
   * - conflict: 키가 겹치지만 다른 결제 (paymentKeyRecorded: 같은 paymentKey가 기록돼 있음)
   * - none
   */
  private async findRecorded(intent: PaymentIntent): Promise<
    | { kind: 'none' }
    | { kind: 'same'; subscription: SubscriptionRecord }
    | { kind: 'pending' }
    | { kind: 'conflict'; paymentKeyRecorded: boolean }
  > {
    const existing = await this.repo.findPaymentsByKeyOrOrder(intent.paymentKey, intent.orderId)
    if (existing.length === 0) return { kind: 'none' }
    const one = existing.length === 1 ? existing[0] : null
    const sameTuple = !!one && one.userId === intent.userId && one.paymentKey === intent.paymentKey &&
      one.orderId === intent.orderId && one.planType === intent.planType && one.amount === intent.amount
    if (sameTuple && one!.status === 'pending') return { kind: 'pending' }
    if (sameTuple && one!.status === 'confirmed' && one!.subscriptionId) {
      const sub = await this.repo.findSubscriptionById(one!.subscriptionId)
      if (sub) return { kind: 'same', subscription: sub }
    }
    return { kind: 'conflict', paymentKeyRecorded: existing.some(p => p.paymentKey === intent.paymentKey) }
  }

  /** 멱등 재요청인데 구독이 이미 해지/만료됐으면 성공으로 보이지 않게 409 (L2) */
  private activeOrConflict(sub: SubscriptionRecord): SubscriptionRecord {
    // 예약된 이용권(아직 시작 전)도 유효한 결과다
    if ((sub.status === 'active' || sub.status === 'scheduled') && sub.endDate > this.now()) return sub
    throw new ServiceError(409, { success: false, error: '이미 처리된 결제입니다. 해당 구독은 현재 활성 상태가 아닙니다.' })
  }

  /** 본인의 활성 구독 결제 취소 */
  async cancelPayment(userId: string, paymentKey: string | undefined, reason: string): Promise<void> {
    const subscription = (await this.getPlanState(userId)).current
    if (!subscription || !subscription.paymentKey) {
      throw new ServiceError(404, { success: false, error: '활성 구독을 찾을 수 없습니다.' })
    }
    if (paymentKey !== undefined && paymentKey !== subscription.paymentKey) {
      throw new ServiceError(403, { success: false, error: '본인의 결제만 취소할 수 있습니다.' })
    }
    await this.refundAndCancel(userId, subscription, reason)
  }

  /**
   * 예약된(아직 시작하지 않은) 이용권 취소 = 전액 환불(토스 취소) + 예약 행 취소.
   * 시작한 이용권은 여기서 취소하지 않는다(조회와 취소 사이에 시작됐으면 409).
   */
  async cancelScheduled(userId: string, reason: string): Promise<void> {
    const scheduled = (await this.getPlanState(userId)).scheduled
    if (!scheduled || !scheduled.paymentKey) {
      throw new ServiceError(404, { success: false, error: '예약된 이용권이 없습니다.', code: 'NO_SCHEDULED' })
    }
    if (scheduled.startDate <= this.now()) {
      throw new ServiceError(409, { success: false, error: '예약된 이용권이 이미 시작됐습니다. 요금제를 다시 확인해 주세요.', code: 'ALREADY_STARTED' })
    }
    await this.refundAndCancel(userId, scheduled, reason)
  }

  /**
   * 환불 진행 표시(DB) → 토스 취소(환불) → 구독·결제 행 취소.
   *
   * 표시를 먼저 남기는 이유(PR #291 리뷰 H1): 환불과 업그레이드 승인이 겹치면 업그레이드는 이 구독의 남은 기간을
   * 크레딧으로 쓰고, 환불은 그 구독의 결제를 돌려준다 — 둘 다 되면 돈이 두 번 나간다. 표시는 사용자 잠금 안에서 남고
   * record_confirmed_payment가 표시된 구독 위의 변경을 거절(BS017 → 그 결제 자동 환불)하므로 둘 중 하나만 된다:
   *  - 업그레이드가 먼저 기록됐으면 이 구독은 이미 끝났다 → 표시 실패 → 환불하지 않는다(409).
   *  - 표시가 먼저면 업그레이드는 승인 전 검사(409) 또는 기록 단계(자동 환불)에서 막힌다.
   * 토스가 환불을 거절하면 표시를 지운다. 결과를 모르면(타임아웃 뒤 조회도 실패) 표시를 남긴 채 503 — 구독은 그대로이고
   * 요금제 변경만 막힌다. 다시 요청하면 토스 취소가 멱등이라 마저 끝난다(서버가 표시 뒤에 죽었을 때도 같다).
   * 016 전 DB에는 표시가 없다(markSubscriptionCancel = null) — 크레딧도 없으므로 예전 순서 그대로 진행한다.
   */
  private async refundAndCancel(userId: string, subscription: SubscriptionRecord, reason: string): Promise<void> {
    const paymentKey = subscription.paymentKey as string
    const marked = await this.repo.markSubscriptionCancel(subscription.id, true)
    if (marked === false) {
      // 조회와 표시 사이에 이 구독이 끝났다(겹친 업그레이드·해지·만료) → 환불하지 않는다
      throw new ServiceError(409, { success: false, error: '요금제 상태가 바뀌어 취소할 수 없습니다. 요금제를 다시 확인해 주세요.', code: 'PLAN_STATE_CHANGED' })
    }
    const cancelResult = await this.gateway.cancelPayment(paymentKey, reason)
    if (!cancelResult.success && !(marked && (await this.refundedAtGateway(userId, subscription, paymentKey)))) {
      throw new ServiceError(400, { ...cancelResult, success: false })
    }

    let lastError: unknown
    for (let attempt = 0; ; attempt++) {
      try {
        if (await this.repo.cancelSubscription(subscription.id, { paymentCancelled: true, reason })) return
        // 재시도 회차에서 false: 앞선 시도가 커밋됐는데 응답만 유실됐을 수 있다 (L1)
        if (attempt > 0) {
          const now = await this.repo.findSubscriptionById(subscription.id)
          if (now?.status === 'cancelled') return
        }
        throw new ServiceError(400, { success: false, error: '구독 취소에 실패했습니다.' })
      } catch (err) {
        if (err instanceof ServiceError) throw err
        lastError = err
        if (err instanceof StoreUnavailableError || attempt >= this.retryDelaysMs.length) break
        await sleep(this.retryDelaysMs[attempt])
      }
    }
    // 토스 취소는 이미 됐다 → 환불은 정상. DB만 수동 반영하면 된다
    console.error(
      `[PAYMENT][RECONCILE] 토스 취소 성공, DB 반영 실패 — 수동 반영 필요 (userId=${userId} subscriptionId=${subscription.id} paymentKey=${paymentKey}):`,
      errMessage(lastError),
    )
    throw new ServiceError(500, { success: false, error: '구독 취소에 실패했습니다.' })
  }

  /**
   * 토스 취소가 실패로 돌아왔을 때(표시를 남긴 뒤): 실제로 환불됐는지 조회해 정한다.
   *  - 환불됨(CANCELED) → true (호출자가 DB 반영을 마저 한다)
   *  - 환불 안 됨 → 표시를 지우고 false (호출자가 400)
   *  - 모름(조회 실패) → 표시를 남긴 채 503. 표시를 지우면 "환불된 구독의 크레딧"을 쓸 수 있게 된다
   */
  private async refundedAtGateway(userId: string, subscription: SubscriptionRecord, paymentKey: string): Promise<boolean> {
    let look: TossPaymentLookup
    try {
      look = await this.gateway.lookupPayment(paymentKey)
    } catch (err) {
      console.error(`[PAYMENT][RECONCILE] 환불 결과 미확정 — 환불 진행 표시 유지 (userId=${userId} subscriptionId=${subscription.id} paymentKey=${paymentKey}):`, errMessage(err))
      throw new ServiceError(503, { success: false, error: '결제 취소 결과를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.', code: 'CANCEL_UNCERTAIN' })
    }
    if (look.found && (look.payment.status === 'CANCELED' || look.payment.status === 'PARTIAL_CANCELED')) return true
    await this.repo.markSubscriptionCancel(subscription.id, false)
    return false
  }

  /**
   * 지금의 구독 상태(활성·예약). 요금제를 읽는 모든 곳이 이것을 쓴다 — DB가 읽으면서 기간이 지난 구독을 정리하고
   * 시작할 예약을 활성으로 올린다(016). 016 전 DB면 legacy: 활성 구독만 읽고 예약은 없다.
   */
  async getPlanState(userId: string): Promise<PlanState> {
    const state = await this.repo.getSubscriptionState(userId)
    if (state) return { ...state, legacy: false }
    return { current: await this.repo.findActiveSubscription(userId, this.now()), scheduled: null, legacy: true }
  }

  /** 현재 플랜과 활성 구독 */
  async getUserSubscription(userId: string): Promise<UserSubscriptionView> {
    return userSubscriptionView(userId, (await this.getPlanState(userId)).current)
  }

  /**
   * 무료 플랜으로 변경 = 활성 구독을 전부 해지 (환불 없음 — 기존 동작).
   * 해지 뒤의 실제 상태를 다시 읽어 돌려준다 — 호출자는 이 값으로 답한다(고정 값 'free'로 답하지 않는다).
   * 015 전 DB(전부 해지 함수 없음)에서는 활성 구독이 없어질 때까지 하나씩 해지한다 — 그 DB에는 중복 활성 구독이 있을 수 있다.
   * 예약된 이용권이 있으면 받지 않는다(409 SCHEDULED_EXISTS) — 돈이 걸린 예약을 조용히 버리거나 몰래 환불하지 않는다.
   * 사용자가 예약을 먼저 취소(전액 환불)한 뒤 내린다. DB 함수도 같은 검사를 잠금 안에서 한다(016).
   */
  async downgradeToFree(userId: string): Promise<UserSubscriptionView> {
    const blocked = () => new ServiceError(409, { success: false, error: FREE_BLOCKED_BY_SCHEDULED_MESSAGE, code: 'SCHEDULED_EXISTS' })
    if ((await this.getPlanState(userId)).scheduled) throw blocked()
    const result = await this.repo.cancelActiveSubscriptions(userId).catch((err) => {
      // 검사와 해지 사이에 예약이 생겼다(연장 결제가 겹침)
      if (err instanceof PlanStateError) throw blocked()
      throw err
    })
    if (result === null) {
      await this.cancelActiveOneByOne(userId)
    } else if (result.remaining > 0) {
      console.error(`[PAYMENT][CRITICAL] 전부 해지 뒤에도 활성 구독이 남음 (userId=${userId} remaining=${result.remaining})`)
    }
    return this.getUserSubscription(userId)
  }

  /** 015 전 DB용: 최신 활성 구독부터 하나씩 해지. 한 사용자의 중복은 많아야 몇 개이므로 상한을 둔다 */
  private async cancelActiveOneByOne(userId: string): Promise<void> {
    for (let i = 0; i < MAX_LEGACY_CANCELS; i++) {
      const sub = await this.repo.findActiveSubscription(userId, this.now())
      if (!sub) return
      // false = 그 사이 다른 요청이 해지했다 → 다음 것을 본다
      await this.repo.cancelSubscription(sub.id, { paymentCancelled: false, reason: '무료 플랜으로 변경' })
    }
    console.error(`[PAYMENT][CRITICAL] 활성 구독을 ${MAX_LEGACY_CANCELS}번 해지해도 남아 있음 (userId=${userId})`)
  }

  /** 기간이 지난 구독을 expired로 (조회는 end_date로 거르므로 표시용 정리) */
  async expireDueSubscriptions(): Promise<number> {
    return this.repo.expireDueSubscriptions(this.now())
  }
}

function ctxOf(i: PaymentIntent): string {
  return `userId=${i.userId} orderId=${i.orderId} paymentKey=${i.paymentKey} amount=${i.amount} plan=${i.planType}`
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

let defaultService: SubscriptionService | null = null

/** 운영 기본 인스턴스: Supabase 미설정이면 모든 결제 API가 503 (메모리 폴백 없음) */
export function getDefaultSubscriptionService(): SubscriptionService {
  if (!defaultService) {
    const repo = supabaseAdmin
      ? createSupabaseSubscriptionRepository(supabaseAdmin)
      : createUnavailableSubscriptionRepository()
    defaultService = new SubscriptionService(repo, paymentService)
  }
  return defaultService
}

const RECONCILE_INTERVAL_MS = 5 * 60_000
const EXPIRY_INTERVAL_MS = 60 * 60_000

/**
 * 주기 작업 (index.ts에서 호출):
 * - 미확정 결제 재조정: 기동 직후 1회 + 5분마다 (서버 재시작으로 끊긴 승인 복구)
 * - 만료 구독 정리: 1시간마다
 */
export function scheduleSubscriptionJobs(service: SubscriptionService = getDefaultSubscriptionService()) {
  const reconcile = () => service.reconcilePendingPayments().then(
    (r) => { if (r.recorded || r.discarded || r.unresolved) console.log(`[PAYMENT][RECONCILE] recorded=${r.recorded} discarded=${r.discarded} unresolved=${r.unresolved} manualReview=${r.manualReview}`) },
    (err) => console.error('[PAYMENT][RECONCILE] 실행 실패:', errMessage(err)),
  )
  setTimeout(reconcile, 10_000).unref()
  setInterval(reconcile, RECONCILE_INTERVAL_MS).unref()
  setInterval(() => {
    service.expireDueSubscriptions().then(
      (n) => { if (n > 0) console.log(`[PAYMENT] 만료 구독 ${n}건 처리`) },
      (err) => console.error('[PAYMENT] 만료 구독 처리 실패:', errMessage(err)),
    )
  }, EXPIRY_INTERVAL_MS).unref()
}
