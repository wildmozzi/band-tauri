import { PLAN_PRICES, type UserPlan } from '../types/payment'
import type { PaidPlan, SubscriptionRecord } from '../repositories/subscriptionRepository'

/**
 * 요금제 변경 규칙 (P2-43 ⑧, docs/migrations/016_plan_change_rules.sql) — 순수 계산. DB·시계·네트워크를 쓰지 않는다.
 *
 * 결제 한 번 = 30일 이용권, 자동결제 없음. cur = 지금 활성 구독(많아야 하나).
 *  - new        cur 없음           → 지금부터 30일, 가격표 금액
 *  - upgrade    요청 > cur         → 지금부터 새 30일, 금액 = 가격(새) − 가격(cur) × 남은 시간 / 30일, 10원 단위로 올림
 *  - extend     요청 = cur         → cur가 끝나는 시각부터 30일(예약), 가격표 금액
 *  - downgrade  요청 < cur (유료)  → cur가 끝나는 시각부터 30일(예약), 하위 요금제 가격표 금액
 *  - 예약은 하나: 예약이 있으면 extend·downgrade는 받지 않는다(먼저 예약을 취소 — 전액 환불)
 *  - replace    016 전 DB(legacy) 전용: 다른 유료 요금제로 가격표 금액에 바로 대체(015 동작). 같은 요금제는 받지 않는다
 *
 * 남은 시간의 단위: 밀리초(연속 시간). 날짜로 끊지 않는다 — 하루 안에서도 쓴 만큼 줄어든다.
 * 크레딧은 가격표의 가격(cur)을 기준으로 한다(cur에 실제로 낸 금액이 아니다 — 사용자 결정의 식 그대로).
 * 견적은 주문을 만드는 순간에 잠긴다: 주문 금액은 주문 유효 시간(30분) 동안 그대로다.
 */

export const PLAN_PERIOD_DAYS = 30
const DAY_MS = 86_400_000

/** 주문에 남기는 변경 종류 (DB payment_orders.change_kind) */
export type OrderChangeKind = 'new' | 'upgrade' | 'extend' | 'downgrade'
/** 화면·응답에 보이는 변경 종류. replace = 016 전 DB에서의 바로 대체 */
export type PlanChangeKind = OrderChangeKind | 'replace'

export type PlanChangeRefusal = 'ALREADY_SUBSCRIBED' | 'SCHEDULED_EXISTS' | 'CANCEL_IN_PROGRESS'

export const SCHEDULED_EXISTS_MESSAGE = '이미 예약된 이용권이 있습니다. 예약을 취소(전액 환불)한 뒤 다시 시도해 주세요.'
export const CANCEL_IN_PROGRESS_MESSAGE = '이용권 환불(결제 취소)이 진행 중이라 요금제를 바꿀 수 없습니다. 잠시 후 다시 확인해 주세요.'
export const FREE_BLOCKED_BY_SCHEDULED_MESSAGE = '예약된 이용권이 있어 무료 플랜으로 바꿀 수 없습니다. 예약을 먼저 취소(전액 환불)해 주세요.'

/** 지금의 구독 상태. legacy = DB에 016이 없다(예약 없음, 예전 방식으로만 동작) */
export interface PlanState {
  current: SubscriptionRecord | null
  scheduled: SubscriptionRecord | null
  legacy: boolean
}

export interface PlanQuote {
  planType: PaidPlan
  kind: PlanChangeKind
  /** false면 주문을 만들 수 없다 — code·reason이 이유 */
  available: boolean
  code?: PlanChangeRefusal
  reason?: string
  /** 가격표 금액 */
  price: number
  /** 결제 금액 = price − credit */
  amount: number
  /** 남은 기간 크레딧 (upgrade만, 그 밖은 0) */
  credit: number
  /** 새 이용권의 기간 */
  startsAt: Date
  endsAt: Date
  /** upgrade인데 예약된 이용권이 있을 때: 예약이 옮겨 가는 새 시작 시각 */
  scheduledMovesTo?: Date
}

const RANK: Record<UserPlan, number> = { free: 0, standard: 1, pro: 2 }

export function planRank(plan: UserPlan): number {
  return RANK[plan]
}

/**
 * 업그레이드 결제 금액 = 새 가격 − 현재 가격 × 남은 시간 / 기간, 10원 단위로 올림.
 * 남은 시간은 0 ~ 기간으로 자른다. 정수(BigInt)로 계산해 경계에서 부동소수 오차로 10원이 달라지지 않게 한다.
 */
export function upgradeCharge(newPrice: number, currentPrice: number, remainingMs: number, periodMs: number = PLAN_PERIOD_DAYS * DAY_MS): number {
  const remaining = BigInt(Math.min(Math.max(Math.floor(remainingMs), 0), periodMs))
  const period = BigInt(periodMs)
  // (새 가격 × 기간 − 현재 가격 × 남은 시간) / (기간 × 10) 을 올림
  const numerator = BigInt(newPrice) * period - BigInt(currentPrice) * remaining
  const unit = period * 10n
  const tens = numerator <= 0n ? 0n : (numerator + unit - 1n) / unit
  return Number(tens * 10n)
}

const addDays = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS)

/** 한 요금제로 바꿀 때의 견적. 금액은 여기서만 정한다(클라이언트 값은 쓰지 않는다) */
export function quotePlanChange(
  state: PlanState,
  planType: PaidPlan,
  now: Date,
  prices: Record<UserPlan, number> = PLAN_PRICES,
): PlanQuote {
  const price = prices[planType]
  const immediate = { startsAt: now, endsAt: addDays(now, PLAN_PERIOD_DAYS) }
  const cur = state.current

  if (!cur) return { planType, kind: 'new', available: true, price, amount: price, credit: 0, ...immediate }

  if (state.legacy) {
    const quote: PlanQuote = { planType, kind: 'replace', available: true, price, amount: price, credit: 0, ...immediate }
    return cur.planType === planType
      ? { ...quote, available: false, code: 'ALREADY_SUBSCRIBED', reason: '이미 이용 중인 요금제입니다.' }
      : quote
  }

  // 지금 이용권이 환불되는 중이면 그 위에 아무것도 쌓지 않는다 (크레딧을 쓰고 환불도 받는 것을 막는다 — DB도 BS017로 막는다)
  if (cur.cancelRequestedAt) {
    return {
      planType, kind: planRank(planType) > planRank(cur.planType) ? 'upgrade' : planType === cur.planType ? 'extend' : 'downgrade',
      available: false, code: 'CANCEL_IN_PROGRESS', reason: CANCEL_IN_PROGRESS_MESSAGE, price, amount: price, credit: 0, ...immediate,
    }
  }

  if (planRank(planType) > planRank(cur.planType)) {
    const amount = upgradeCharge(price, prices[cur.planType], cur.endDate.getTime() - now.getTime())
    return {
      planType, kind: 'upgrade', available: true, price, amount, credit: price - amount, ...immediate,
      ...(state.scheduled ? { scheduledMovesTo: immediate.endsAt } : {}),
    }
  }

  const quote: PlanQuote = {
    planType,
    kind: planType === cur.planType ? 'extend' : 'downgrade',
    available: true,
    price,
    amount: price,
    credit: 0,
    startsAt: cur.endDate,
    endsAt: addDays(cur.endDate, PLAN_PERIOD_DAYS),
  }
  return state.scheduled ? { ...quote, available: false, code: 'SCHEDULED_EXISTS', reason: SCHEDULED_EXISTS_MESSAGE } : quote
}
