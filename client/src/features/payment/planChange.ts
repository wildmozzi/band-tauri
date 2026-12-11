/**
 * 요금제 변경 견적 — 서버가 계산한 값(GET /api/payment/quote)을 받아 그대로 보인다.
 * 화면은 금액·크레딧·시작일을 스스로 계산하지 않는다(서버의 services/planChange.ts가 기준이고, 주문을 만들 때 서버가 다시 계산한다).
 *
 * 규칙(결제 한 번 = 30일 이용권, 자동결제 없음):
 *  new = 지금부터 30일 · upgrade = 지금부터 새 30일(남은 기간 크레딧 차감) · extend = 지금 기간이 끝난 뒤 30일 ·
 *  downgrade = 지금 기간이 끝난 뒤 시작하는 하위 요금제 예약 · replace = (서버 DB가 새 규칙 전일 때) 가격표 금액으로 바로 변경
 */
import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isApiUrlConfigured } from '../../shared/lib/apiUrl'
import { paymentApi } from './paymentApi'
import { formatWon } from './planPrices'
import { isPaidPlan, isUserPlan, PAID_PLANS, PLAN_NAMES, PLAN_TERM_DAYS, type PaidPlan, type UserPlan } from './plans'

export const PLAN_CHANGE_KINDS = ['new', 'upgrade', 'extend', 'downgrade', 'replace'] as const
export type PlanChangeKind = (typeof PLAN_CHANGE_KINDS)[number]

/** 한 유료 요금제를 지금 고르면 일어나는 일 (서버 계산) */
export interface PlanQuote {
  planType: PaidPlan
  kind: PlanChangeKind
  /** false면 지금은 고를 수 없다 — reason이 이유 */
  available: boolean
  reason: string | null
  /** 가격표 금액 */
  price: number
  /** 결제 금액 = price − credit */
  amount: number
  /** 남은 기간 크레딧(업그레이드만, 그 밖은 0) */
  credit: number
  /** 새 이용권의 기간 (ISO 시각) */
  startsAt: string
  endsAt: string
  /** 업그레이드하면 예약된 이용권이 옮겨 가는 새 시작 시각(예약이 있을 때만) */
  scheduledMovesTo: string | null
}

/** 예약된(결제는 됐고 아직 시작하지 않은) 이용권 */
export interface ScheduledPass {
  id: string
  planType: PaidPlan
  startDate: string
  endDate: string
  amount: number
}

export interface PlanChangeInfo {
  currentPlan: UserPlan
  /** 지금 이용권이 끝나는 시각. 무료면 null */
  currentEndsAt: string | null
  scheduled: ScheduledPass | null
  quotes: Record<PaidPlan, PlanQuote>
  /** 무료로 내리기를 받을 수 있는지 (예약이 있으면 false) */
  freeDowngradeAvailable: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
const isTime = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value))

function parseQuote(plan: PaidPlan, value: unknown): PlanQuote | null {
  if (!isRecord(value)) return null
  const { kind, available, reason, price, amount, credit, startsAt, endsAt, scheduledMovesTo } = value
  if (!(PLAN_CHANGE_KINDS as readonly unknown[]).includes(kind) || typeof available !== 'boolean') return null
  if (!isAmount(price) || !isAmount(amount) || !isAmount(credit) || !isTime(startsAt) || !isTime(endsAt)) return null
  // 결제할 수 있는 견적은 1원 이상이고 "가격 − 크레딧 = 결제 금액"이어야 한다 — 어긋난 견적은 보이지 않는다
  if (available && (amount <= 0 || amount + credit !== price)) return null
  return {
    planType: plan,
    kind: kind as PlanChangeKind,
    available,
    reason: typeof reason === 'string' ? reason : null,
    price,
    amount,
    credit,
    startsAt,
    endsAt,
    scheduledMovesTo: isTime(scheduledMovesTo) ? scheduledMovesTo : null,
  }
}

function parseScheduled(value: unknown): ScheduledPass | null | undefined {
  if (value === null || value === undefined) return null
  if (!isRecord(value)) return undefined
  const { id, planType, startDate, endDate, amount } = value
  if (typeof id !== 'string' || !isPaidPlan(planType) || !isTime(startDate) || !isTime(endDate) || !isAmount(amount)) return undefined
  return { id, planType, startDate, endDate, amount }
}

/** GET /quote 응답 검사. 하나라도 어긋나면 null(일부만 믿지 않는다) */
export function parsePlanChangeInfo(body: unknown): PlanChangeInfo | null {
  if (!isRecord(body) || body.success !== true || !isRecord(body.user) || !isRecord(body.quotes)) return null
  const user = body.user
  if (!isUserPlan(user.planType)) return null
  const scheduled = parseScheduled(body.scheduled)
  if (scheduled === undefined) return null
  const quotes = {} as Record<PaidPlan, PlanQuote>
  for (const plan of PAID_PLANS) {
    const quote = parseQuote(plan, Object.prototype.hasOwnProperty.call(body.quotes, plan) ? body.quotes[plan] : null)
    if (!quote) return null
    quotes[plan] = quote
  }
  const endDate = isRecord(user.subscription) ? user.subscription.endDate : null
  const free = isRecord(body.freeDowngrade) ? body.freeDowngrade.available : undefined
  return {
    currentPlan: user.planType,
    currentEndsAt: isTime(endDate) ? endDate : null,
    scheduled,
    quotes,
    freeDowngradeAvailable: typeof free === 'boolean' ? free : scheduled === null,
  }
}

/** '12/25' — 보는 사람의 시간대 날짜 */
export function formatDay(iso: string): string {
  const date = new Date(iso)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

/** '2026. 12. 25.' — 해가 넘어가도 헷갈리지 않게 */
export function formatDate(iso: string): string {
  const date = new Date(iso)
  return `${date.getFullYear()}. ${date.getMonth() + 1}. ${date.getDate()}.`
}

/** 'Standard 플랜' → 'Standard' */
const shortName = (plan: PaidPlan) => PLAN_NAMES[plan].replace(' 플랜', '')

/** 요금제 카드의 버튼 글. new는 카드의 기본 글("Standard 시작하기")을 쓴다 → null */
export function quoteAction(quote: PlanQuote): string | null {
  switch (quote.kind) {
    case 'new':
      return null
    case 'upgrade':
      return '지금 업그레이드'
    case 'extend':
      return `${PLAN_TERM_DAYS}일 연장`
    case 'downgrade':
      return `${shortName(quote.planType)} 예약`
    case 'replace':
      return `${shortName(quote.planType)}로 변경`
  }
}

/** 이 요금제를 고르면 일어나는 일 한 줄(금액·시작일은 서버 값). 고를 수 없으면 그 이유. new는 덧붙일 말이 없다 → null */
export function quoteSummary(quote: PlanQuote): string | null {
  if (!quote.available) return quote.reason ?? '지금은 이 요금제로 바꿀 수 없습니다.'
  const amount = formatWon(quote.amount)
  switch (quote.kind) {
    case 'new':
      return null
    case 'upgrade': {
      const moved = quote.scheduledMovesTo ? ` 예약된 이용권은 ${formatDay(quote.scheduledMovesTo)}부터로 옮겨집니다.` : ''
      return `지금 업그레이드: ${amount} (남은 기간 크레딧 ${formatWon(quote.credit)} 차감), 오늘부터 ${PLAN_TERM_DAYS}일.${moved}`
    }
    case 'extend':
      return `연장: ${amount}, 지금 기간이 끝나는 ${formatDay(quote.startsAt)}부터 ${PLAN_TERM_DAYS}일.`
    case 'downgrade':
      return `예약: ${amount}, 현재 기간이 끝나는 ${formatDay(quote.startsAt)}부터 ${shortName(quote.planType)} ${PLAN_TERM_DAYS}일.`
    case 'replace':
      return `지금 변경: ${amount}, 오늘부터 ${PLAN_TERM_DAYS}일. 지금 이용권의 남은 기간은 사라집니다.`
  }
}

/** 이용 기간 한 줄: '오늘부터 30일 (1/10까지)' · '12/25부터 30일 (1/24까지)' */
export function quotePeriod(quote: Pick<PlanQuote, 'kind' | 'startsAt' | 'endsAt'>): string {
  const from = quote.kind === 'extend' || quote.kind === 'downgrade' ? formatDay(quote.startsAt) : '오늘'
  return `${from}부터 ${PLAN_TERM_DAYS}일 (${formatDay(quote.endsAt)}까지)`
}

/** 예약된 이용권 한 줄: 'Standard 플랜 · 2026. 12. 25.부터 30일 (2027. 1. 24.까지)' */
export function scheduledSummary(pass: ScheduledPass): string {
  return `${PLAN_NAMES[pass.planType]} · ${formatDate(pass.startDate)}부터 ${PLAN_TERM_DAYS}일 (${formatDate(pass.endDate)}까지)`
}

/**
 * 화면이 그리는 견적 상태: off = 묻지 않음(로그인 전·결제 서버 없음) · 받는 중 · 받음 · 못 받음(다시 시도) ·
 * unsupported = 서버가 견적을 모른다(예전 서버) — 화면은 견적 없이 예전 방식으로 동작한다:
 * 지금 요금제는 다시 사지 못하고, 다른 유료 요금제는 가격표 금액으로 결제한다
 */
export type PlanChangeState =
  | { status: 'off' }
  | { status: 'loading' }
  | { status: 'unsupported' }
  | { status: 'ready'; info: PlanChangeInfo }
  | { status: 'failed'; retry: () => void }

/**
 * 요금제 화면의 한 카드 버튼이 지금 하는 일. 주지 않은 카드는 기본 모습이다
 * (현재 플랜이면 "현재 플랜" 꺼짐, 아니면 "… 시작하기").
 */
export interface CardOffer {
  /** 버튼 글 */
  label: string
  /** 버튼 아래 한 줄: 누르면 일어나는 일(금액·시작일은 서버 값) 또는 누를 수 없는 이유 */
  note: string | null
  disabled: boolean
}

const FREE_START = '무료로 시작하기'

/**
 * 카드별 버튼을 서버 견적으로 정한다. 무료 사용자는 기본 모습 그대로다(모든 유료 요금제가 새 결제).
 * 유료 사용자는 견적을 받기 전·받지 못했을 때 버튼을 켜지 않는다 — 무엇이 얼마에 일어나는지 모르는 채로 누르지 않게.
 */
export function cardOffers(current: UserPlan, change: PlanChangeState): Partial<Record<UserPlan, CardOffer>> | undefined {
  if (current === 'free' || change.status === 'off' || change.status === 'unsupported') return undefined
  if (change.status !== 'ready') {
    const note = change.status === 'loading' ? '요금제 변경 정보를 확인하는 중입니다.' : '요금제 변경 정보를 불러오지 못했습니다.'
    const waiting = (label: string): CardOffer => ({ label, note, disabled: true })
    return { free: waiting(FREE_START), standard: waiting(current === 'standard' ? '현재 플랜' : 'Standard'), pro: waiting(current === 'pro' ? '현재 플랜' : 'Pro') }
  }
  // 받은 견적이 지금 요금제와 어긋나면(막 바뀐 직후) 기본 모습으로 둔다 — 곧 새 견적이 온다
  if (change.info.currentPlan !== current) return undefined
  const offers: Partial<Record<UserPlan, CardOffer>> = {}
  for (const plan of PAID_PLANS) {
    const quote = change.info.quotes[plan]
    offers[plan] = {
      label: quoteAction(quote) ?? `${PLAN_NAMES[plan].replace(' 플랜', '')} 시작하기`,
      note: quoteSummary(quote),
      disabled: !quote.available,
    }
  }
  if (!change.info.freeDowngradeAvailable) {
    offers.free = { label: FREE_START, note: '예약된 이용권을 먼저 취소해야 무료 플랜으로 바꿀 수 있습니다.', disabled: true }
  }
  return offers
}

/** null = 서버에 견적 주소가 없다(예전 서버) */
async function fetchPlanChange(): Promise<PlanChangeInfo | null> {
  const body = await paymentApi.getPlanQuotes()
  if (body === null) return null
  const info = parsePlanChangeInfo(body)
  if (!info) throw new Error('요금제 변경 정보 응답이 올바르지 않습니다.')
  return info
}

const PLAN_CHANGE_QUERY_KEY = ['payment', 'plan-change'] as const

/**
 * 내 요금제 변경 견적. userId가 없으면(로그인 전) 묻지 않는다. plan(지금 요금제)이 바뀌면 새로 묻는다.
 * 금액이 시간에 따라 달라지므로(크레딧) 화면에 들어올 때마다 다시 받는다 — 받는 동안은 앞의 값을 보인다.
 */
export function usePlanChange(userId: string | null, plan: UserPlan | null): PlanChangeState {
  const enabled = userId !== null && plan !== null && isApiUrlConfigured()
  const query = useQuery({
    queryKey: [...PLAN_CHANGE_QUERY_KEY, userId, plan],
    queryFn: fetchPlanChange,
    enabled,
    staleTime: 0,
    gcTime: 60_000,
    retry: 1,
    // 오프라인이어도 멈춰 두지 않고 바로 시도한다 — 실패로 끝나야 안내와 다시 시도가 보인다
    networkMode: 'always',
  })
  if (!enabled) return { status: 'off' }
  if (query.data) return { status: 'ready', info: query.data }
  if (query.data === null) return { status: 'unsupported' }
  if (query.isError) return { status: 'failed', retry: () => void query.refetch() }
  return { status: 'loading' }
}

/** 견적을 다시 받게 한다(결제·예약 취소·무료로 내리기 뒤, 주문 금액이 보인 금액과 달랐을 때) */
export function useRefreshPlanChange(): () => Promise<void> {
  const queryClient = useQueryClient()
  return useCallback(() => queryClient.invalidateQueries({ queryKey: PLAN_CHANGE_QUERY_KEY }), [queryClient])
}
