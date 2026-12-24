import { useState, type ReactElement } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { useRequireAuth } from '../auth'
import { tossPaymentsService } from './tossPayments'
import { paymentApi } from './paymentApi'
import { SERVICE_NAME } from '../../shared/lib/brand'
import { isPaidPlan, PLAN_NAMES } from './plans'
import { usePlanPrices, useRefreshPlanPrices } from './planPrices'
import { usePlanChange, useRefreshPlanChange } from './planChange'
import { usePremium } from './usePremium'
import { CheckoutFrame, CheckoutUnavailable, CheckoutView, type CheckoutPlan } from './components/CheckoutView'
import { showNotice } from '../../shared/ui/notify'

/** 로그인 확인 중에도 결제 화면 배치를 유지한다 */
const inPaymentPage = (checking: ReactElement) => <CheckoutFrame>{checking}</CheckoutFrame>

export function Payment() {
  const { user, gate } = useRequireAuth({ wrapChecking: inPaymentPage })
  const [searchParams] = useSearchParams()

  const { userPlan, planStatus, refreshPlan } = usePremium()
  const prices = usePlanPrices()
  const refreshPrices = useRefreshPlanPrices()
  // 이번 결제가 하는 일과 금액(업그레이드 크레딧·연장·예약)은 서버 견적으로만 보인다
  const change = usePlanChange(user && planStatus === 'ready' ? user.id : null, userPlan)
  const refreshChange = useRefreshPlanChange()

  const planType = searchParams.get('plan')
  const [isProcessing, setIsProcessing] = useState(false)
  const [agreementChecked, setAgreementChecked] = useState(false)

  // 유효한 플랜인지 체크 (렌더 중 navigate() 대신 <Navigate> — P3-12 ⑥). 주소의 값은 요금제 목록과 대조한다 —
  // 객체에서 바로 찾으면 ?plan=constructor 같은 물려받은 키가 통과해 화면이 깨진다
  if (!isPaidPlan(planType)) {
    return <Navigate to="/pricing" replace />
  }

  // 로그인 체크: 세션 복원이 끝난 뒤에만 판단한다. 복원 전(user=null)에 /auth로 보내면
  // 로그인 상태로 결제 URL을 직접 열었을 때 결제 화면에 도달하지 못한다 (P3-12 ⑩, 공통 가드 P3-10f)
  if (gate) return gate

  // 내 요금제를 서버에서 받기 전에는 결제를 시작하지 않는다 — 이미 유료인 사용자가 답을 기다리는 사이 또 결제하지 않게
  if (planStatus === 'loading') return <CheckoutUnavailable>내 요금제를 확인하는 중...</CheckoutUnavailable>
  if (planStatus === 'failed') {
    return <CheckoutUnavailable onRetry={() => void refreshPlan()}>내 요금제를 확인하지 못해 결제를 진행할 수 없습니다.</CheckoutUnavailable>
  }

  // 금액은 서버 가격표로만 보인다 — 받기 전에는 결제 버튼을 내놓지 않는다
  if (prices.status === 'loading') return <CheckoutUnavailable>요금제 정보를 불러오는 중...</CheckoutUnavailable>
  if (prices.status === 'failed') {
    return <CheckoutUnavailable onRetry={prices.retry}>요금제 가격을 불러오지 못해 결제를 진행할 수 없습니다.</CheckoutUnavailable>
  }

  // 견적을 받기 전에는 결제 버튼을 내놓지 않는다 — 같은 요금제는 연장, 하위 요금제는 예약, 상위는 크레딧 차감이라 금액과 시작일이 달라진다
  if (change.status === 'off' || change.status === 'loading') return <CheckoutUnavailable>요금제 변경 정보를 확인하는 중...</CheckoutUnavailable>
  if (change.status === 'failed') {
    return <CheckoutUnavailable onRetry={change.retry}>요금제 변경 정보를 불러오지 못해 결제를 진행할 수 없습니다.</CheckoutUnavailable>
  }
  // 서버가 견적을 모르면(예전 서버 — 웹이 먼저 배포된 동안) 예전 방식: 지금 요금제는 또 결제하지 않고, 그 밖에는 가격표 금액의 새 결제
  const quote = change.status === 'ready' ? change.info.quotes[planType] : null
  if (!quote && userPlan === planType) return <CheckoutUnavailable>이미 이용 중인 요금제입니다.</CheckoutUnavailable>
  // 서버가 받지 않는 변경(예약이 이미 있음 등)은 이유를 그대로 보인다
  if (quote && !quote.available) return <CheckoutUnavailable>{quote.reason ?? '지금은 이 요금제로 바꿀 수 없습니다.'}</CheckoutUnavailable>

  const plan: CheckoutPlan = { id: planType, name: PLAN_NAMES[planType], price: prices.prices[planType], ...(quote ? { quote } : {}) }
  /** 화면에 보인 결제 금액 */
  const shownAmount = quote ? quote.amount : plan.price

  const handlePayment = async () => {
    if (!agreementChecked) {
      showNotice('이용약관에 동의해주세요.', 'warn')
      return
    }

    if (!user || !user.email) {
      showNotice('로그인이 필요합니다.', 'info')
      return
    }

    setIsProcessing(true)

    try {
      // 주문은 서버가 발급한다 (orderId·금액 = 서버 가격표, 30분 유효)
      const created = await paymentApi.createOrder(planType)
      if (!created.success || !created.order) {
        throw new Error(created.error || '주문 생성에 실패했습니다. 다시 시도해주세요.')
      }
      const { orderId, amount } = created.order
      // 화면에 보인 금액과 주문 금액이 다르면 결제창을 열지 않고 새 금액을 다시 받는다. 주문 금액은 서버가 주문을 만들 때 다시 계산한다 —
      // 가격표가 바뀌었거나, 업그레이드 크레딧이 그 사이 줄었거나, 요금제 상태가 바뀐 경우다
      if (amount !== shownAmount) {
        refreshPrices()
        void refreshChange()
        throw new Error(
          amount + (created.order.credit ?? 0) !== plan.price
            ? '요금제 가격이 변경되었습니다. 새 가격을 확인한 뒤 다시 결제해 주세요.'
            : '결제 금액이 변경되었습니다. 새 금액을 확인한 뒤 다시 결제해 주세요.',
        )
      }

      // 결제 요청 데이터 (토스가 successUrl에 paymentKey·orderId·amount를 붙여 돌려준다)
      const paymentRequest = {
        amount,
        orderId,
        orderName: `${SERVICE_NAME} ${planType} Plan`,
        customerName: user.email?.split('@')[0] || 'user', // 이메일의 @ 앞부분 사용
        customerEmail: user.email || '',
        successUrl: `${window.location.origin}/payment/success?planType=${planType}`,
        failUrl: `${window.location.origin}/payment/fail`
      }

      // 토스페이먼츠 결제 화면으로 이동 (결제 방법 선택 포함)
      await tossPaymentsService.requestPayment(paymentRequest)
    } catch (error) {
      console.error('Payment request failed:', error)
      const errorMessage = error instanceof Error ? error.message : '결제 요청 중 오류가 발생했습니다. 다시 시도해주세요.'
      showNotice(errorMessage, 'bad')
    } finally {
      setIsProcessing(false)
    }
  }

  return (
    <CheckoutView
      plan={plan}
      agreed={agreementChecked}
      onAgreedChange={setAgreementChecked}
      processing={isProcessing}
      onPay={handlePayment}
    />
  )
}