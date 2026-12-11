// 요금제 변경 견적의 가짜 값(시험·미리보기용 — 실제 값은 서버가 계산한다). 서버 규칙(services/planChange.ts)과 같은 모양으로 만든다
import type { PlanChangeInfo, PlanQuote, ScheduledPass } from '../planChange'
import type { PaidPlan, UserPlan } from '../plans'

const DAY = 86_400_000
const PRICES: Record<PaidPlan, number> = { standard: 2900, pro: 6900 }
/** 미리보기·시험의 "지금"(고정) — 지금 이용권은 15일 남았다 */
export const FIXTURE_NOW = Date.parse('2026-12-10T03:00:00.000Z')
export const FIXTURE_CURRENT_END = new Date(FIXTURE_NOW + 15 * DAY).toISOString()
const iso = (ms: number) => new Date(ms).toISOString()

export const FIXTURE_SCHEDULED: ScheduledPass = {
  id: 'sub_scheduled_1',
  planType: 'standard',
  startDate: FIXTURE_CURRENT_END,
  endDate: iso(FIXTURE_NOW + 45 * DAY),
  amount: 2900,
}

export const SCHEDULED_EXISTS_REASON = '이미 예약된 이용권이 있습니다. 예약을 취소(전액 환불)한 뒤 다시 시도해 주세요.'

/**
 * current 요금제(15일 남음)의 견적. scheduled를 주면 예약이 이미 있는 상태(연장·하위 예약은 거절, 무료로 내리기도 거절)다.
 * 업그레이드 금액 = 6,900 − 2,900 × 15/30 = 5,450 (크레딧 1,450)
 */
export function planChangeFixture(current: UserPlan, options: { scheduled?: ScheduledPass | null; prices?: Record<PaidPlan, number> } = {}): PlanChangeInfo {
  const scheduled = options.scheduled ?? null
  const prices = options.prices ?? PRICES
  const now = { startsAt: iso(FIXTURE_NOW), endsAt: iso(FIXTURE_NOW + 30 * DAY) }
  const later = { startsAt: FIXTURE_CURRENT_END, endsAt: iso(FIXTURE_NOW + 45 * DAY) }
  const quote = (planType: PaidPlan): PlanQuote => {
    const price = prices[planType]
    const base = { planType, available: true, reason: null, price, amount: price, credit: 0, scheduledMovesTo: null }
    if (current === 'free') return { ...base, kind: 'new', ...now }
    if (current === planType || planType === 'standard') {
      const kind = current === planType ? 'extend' : 'downgrade'
      return scheduled ? { ...base, kind, ...later, available: false, reason: SCHEDULED_EXISTS_REASON } : { ...base, kind, ...later }
    }
    const credit = Math.floor((prices[current] * 15) / 30 / 10) * 10
    return { ...base, kind: 'upgrade', ...now, amount: price - credit, credit, scheduledMovesTo: scheduled ? now.endsAt : null }
  }
  return {
    currentPlan: current,
    currentEndsAt: current === 'free' ? null : FIXTURE_CURRENT_END,
    scheduled,
    quotes: { standard: quote('standard'), pro: quote('pro') },
    freeDowngradeAvailable: scheduled === null,
  }
}
