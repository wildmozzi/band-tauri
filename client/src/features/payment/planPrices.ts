/**
 * 요금제 가격 — 화면은 가격을 직접 적지 않고 서버 가격표(GET /api/payment/plans, 서버의 PLAN_PRICES)를 받아 보인다.
 * 주문 금액도 같은 가격표로 서버가 정하므로, 보이는 금액과 결제되는 금액이 어긋나지 않는다(오래된 데스크톱 앱 포함).
 */
import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { paymentApi } from './paymentApi'
import { USER_PLANS, type UserPlan } from './plans'

/** 요금제별 월 가격(원) */
export type PlanPrices = Record<UserPlan, number>

/** 화면이 그리는 가격 상태: 받는 중 · 받음 · 못 받음(다시 시도) */
export type PlanPricesState =
  | { status: 'loading' }
  | { status: 'ready'; prices: PlanPrices }
  | { status: 'failed'; retry: () => void }

/** 무료는 0원, 유료는 1원 이상의 정수여야 가격으로 친다 — 유료 요금제의 0원은 잘못된 가격표다("₩0 결제하기"를 내놓지 않는다) */
const isPriceOf = (plan: UserPlan, value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && (plan === 'free' ? value === 0 : value > 0)

/** GET /plans 응답에서 가격만 꺼낸다. 요금제가 하나라도 빠졌거나 값이 그 요금제의 금액이 아니면 null(일부만 믿지 않는다) */
export function parsePlanPrices(body: unknown): PlanPrices | null {
  const plans = (body as { plans?: unknown } | null)?.plans
  if (!plans || typeof plans !== 'object') return null
  const prices = {} as PlanPrices
  for (const plan of USER_PLANS) {
    const entry = Object.prototype.hasOwnProperty.call(plans, plan) ? (plans as Record<UserPlan, unknown>)[plan] : null
    const price = (entry as { price?: unknown } | null)?.price
    if (!isPriceOf(plan, price)) return null
    prices[plan] = price
  }
  return prices
}

/** 2900 → '₩2,900' */
export function formatWon(amount: number): string {
  return `₩${amount.toLocaleString('ko-KR')}`
}

/** 가격 자리에 적는 글: 아직 모르면 줄표 */
export function priceLabel(state: PlanPricesState, plan: UserPlan): string {
  return state.status === 'ready' ? formatWon(state.prices[plan]) : '—'
}

async function fetchPlanPrices(): Promise<PlanPrices> {
  const prices = parsePlanPrices(await paymentApi.getPlans())
  if (!prices) throw new Error('요금제 가격 응답이 올바르지 않습니다.')
  return prices
}

const PLAN_PRICES_QUERY_KEY = ['payment', 'plan-prices'] as const

/** 서버 가격표. 한 번 받으면 5분 동안 다시 묻지 않는다(요금제 → 결제 화면으로 넘어갈 때 깜빡이지 않게) */
export function usePlanPrices(): PlanPricesState {
  const query = useQuery({
    queryKey: PLAN_PRICES_QUERY_KEY,
    queryFn: fetchPlanPrices,
    staleTime: 5 * 60_000,
    // 오프라인이어도 멈춰 두지 않고 바로 시도한다 — 실패로 끝나야 안내와 다시 시도가 보인다(멈춰 두면 끝없이 받는 중)
    networkMode: 'always',
  })
  if (query.data) return { status: 'ready', prices: query.data }
  if (query.isError) return { status: 'failed', retry: () => void query.refetch() }
  return { status: 'loading' }
}

/** 가격표를 다시 받게 한다(보인 금액과 주문 금액이 달랐을 때) */
export function useRefreshPlanPrices(): () => void {
  const queryClient = useQueryClient()
  return useCallback(() => void queryClient.invalidateQueries({ queryKey: PLAN_PRICES_QUERY_KEY }), [queryClient])
}
