// 결제 화면 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버·토스 없이 고정 값으로 그린다 — 버튼은 아무 일도 하지 않는다
import { useState } from 'react'
import { cardOffers, scheduledSummary, type PlanQuote } from '../planChange'
import { formatWon, type PlanPricesState } from '../planPrices'
import { PLAN_NAMES, type PaidPlan, type UserPlan } from '../plans'
import { CheckoutView, type CheckoutPlan } from '../components/CheckoutView'
import { PaymentFailView } from '../components/PaymentFailView'
import { PaymentSuccessView, type PaymentSuccessViewState } from '../components/PaymentSuccessView'
import { PremiumDialogView } from '../components/PremiumDialogView'
import { PricingView } from '../components/PricingView'
import { FIXTURE_CURRENT_END, FIXTURE_SCHEDULED, planChangeFixture } from './planChangeFixtures'

/** 결제 화면: idle = 약관 동의 전, agreed = 동의함(결제 버튼 켜짐), processing = 주문·결제창 여는 중 */
export type PreviewPay = 'idle' | 'agreed' | 'processing'
/** 결제 완료 화면의 상태(PaymentSuccessView의 kind) */
export type PreviewResult = PaymentSuccessViewState['kind']
/** 결제 실패 화면: info = 토스가 알려 준 실패(주문번호 포함), none = 직접 진입 */
export type PreviewFail = 'info' | 'none'

/**
 * 요금제 변경의 모습: none = 요금제 화면은 지금 요금제의 견적대로, 결제는 새 결제 ·
 * upgrade(Standard → Pro, 크레딧 차감) · extend(Pro 연장) · downgrade(Pro → Standard 예약) = 결제·완료 화면의 그 변경 ·
 * scheduled = 예약이 이미 있는 요금제 화면(연장·예약·무료로 내리기 꺼짐)
 */
export type PreviewChange = 'none' | 'upgrade' | 'extend' | 'downgrade' | 'scheduled'

export interface PaymentPreviewProps {
  screen: 'pricing' | 'payment' | 'payment-success' | 'payment-fail' | null
  /** 지금 요금제(요금제 화면). 결제·완료·대화상자는 이것이 pro면 Pro, 아니면 Standard */
  plan: UserPlan
  pay: PreviewPay
  result: PreviewResult
  fail: PreviewFail
  change: PreviewChange
  /** 프리미엄 안내 대화상자를 열어 둔다 */
  premium: boolean
}

const nothing = () => {}

/** 미리보기의 고정 가격표(서버 없이 그린다) */
const PRICES = { free: 0, standard: 2900, pro: 6900 }
const READY_PRICES: PlanPricesState = { status: 'ready', prices: PRICES }
/** 결제·완료 화면에 그릴 변경의 서버 견적(가짜 값 — 지금 이용권은 15일 남았다) */
function changeQuote(change: PreviewChange): PlanQuote | null {
  if (change === 'upgrade') return planChangeFixture('standard').quotes.pro
  if (change === 'extend') return planChangeFixture('pro').quotes.pro
  if (change === 'downgrade') return planChangeFixture('pro').quotes.standard
  return null
}
const checkoutPlan = (plan: PaidPlan, quote: PlanQuote | null): CheckoutPlan =>
  quote ? { id: quote.planType, name: PLAN_NAMES[quote.planType], price: quote.price, quote } : { id: plan, name: PLAN_NAMES[plan], price: PRICES[plan] }

/** 띄어쓰기 없는 50자 주문번호 — 좁은 화면에서 넘치지 않는지 기준 이미지·배치 시험이 본다 */
export const LONG_ORDER_ID = 'order_20261202_standard_7f3a9c1e5b2d4f6a8c0e1b3d5f'

function successState(kind: PreviewResult, plan: PaidPlan, quote: PlanQuote | null): PaymentSuccessViewState {
  if (kind === 'paid' && quote) {
    const later = quote.kind === 'extend' || quote.kind === 'downgrade'
    return { kind, planType: quote.planType, planName: PLAN_NAMES[quote.planType], price: quote.amount, pass: { scheduled: later, startDate: quote.startsAt, endDate: quote.endsAt } }
  }
  switch (kind) {
    case 'login':
      return { kind, from: '/payment/success?paymentKey=pk_preview&orderId=order_preview&amount=2900&planType=standard' }
    case 'failed':
      return { kind, error: '결제 금액이 주문 금액과 다릅니다. 결제를 처음부터 다시 진행해 주세요.' }
    case 'paid':
      return { kind, planType: plan, planName: PLAN_NAMES[plan], price: PRICES[plan] }
    default:
      return { kind }
  }
}

export function PaymentPreview({ screen, plan, pay, result, fail, change, premium }: PaymentPreviewProps) {
  const paid: PaidPlan = plan === 'pro' ? 'pro' : 'standard'
  const quote = changeQuote(change)
  // 요금제 화면: 유료 사용자의 카드는 서버 견적대로(연장·업그레이드·예약). 로그인 전 미리보기(무료)는 기본 모습
  const info = planChangeFixture(plan, { scheduled: change === 'scheduled' && plan !== 'free' ? { ...FIXTURE_SCHEDULED, planType: paid, startDate: FIXTURE_CURRENT_END } : null })
  const [agreed, setAgreed] = useState(pay !== 'idle')
  const [selected, setSelected] = useState<PaidPlan>(paid)

  return (
    <>
      {screen === 'pricing' && (
        <PricingView
          myPlan={{ status: 'ready', current: plan }}
          prices={READY_PRICES}
          onSelect={nothing}
          offers={cardOffers(plan, { status: 'ready', info })}
          scheduled={info.scheduled ? `예약된 이용권이 있습니다: ${scheduledSummary(info.scheduled)}` : null}
        />
      )}
      {screen === 'payment' && (
        <CheckoutView plan={checkoutPlan(paid, quote)} agreed={agreed} onAgreedChange={setAgreed} processing={pay === 'processing'} onPay={nothing} />
      )}
      {screen === 'payment-success' && <PaymentSuccessView state={successState(result, paid, quote)} onRecheck={nothing} />}
      {screen === 'payment-fail' && (
        <PaymentFailView failure={fail === 'none' ? null : { message: '카드사에서 결제를 거절했습니다.', orderId: LONG_ORDER_ID }} />
      )}
      {premium && (
        <PremiumDialogView feature="녹음 클라우드 저장" selectedPlan={selected} price={formatWon(PRICES[selected])} onSelectPlan={setSelected} onUpgrade={nothing} onClose={nothing} />
      )}
    </>
  )
}
