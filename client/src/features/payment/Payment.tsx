import { useState, type ReactElement } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { useRequireAuth } from '../auth'
import { tossPaymentsService } from './tossPayments'
import { paymentApi } from './paymentApi'
import { SERVICE_NAME } from '../../shared/lib/brand'
import { CheckoutFrame, CheckoutView, type CheckoutPlan } from './components/CheckoutView'

/** 가격은 서버 PLAN_PRICES와 같다. 기능 문구는 planFeatures.ts (P3-12a: 유료 전용 기능은 아직 없다) */
const PLAN_INFO: Record<string, CheckoutPlan> = {
  standard: {
    id: 'standard',
    name: 'Standard 플랜',
    price: 2900,
    period: '월'
  },
  pro: {
    id: 'pro',
    name: 'Pro 플랜',
    price: 6900,
    period: '월'
  }
}

/** 로그인 확인 중에도 결제 화면 배치를 유지한다 */
const inPaymentPage = (checking: ReactElement) => <CheckoutFrame>{checking}</CheckoutFrame>

export function Payment() {
  const { user, gate } = useRequireAuth({ wrapChecking: inPaymentPage })
  const [searchParams] = useSearchParams()

  const planType = searchParams.get('plan') as 'standard' | 'pro'
  const [isProcessing, setIsProcessing] = useState(false)
  const [agreementChecked, setAgreementChecked] = useState(false)

  // 유효한 플랜인지 체크 (렌더 중 navigate() 대신 <Navigate> — P3-12 ⑥)
  if (!planType || !PLAN_INFO[planType]) {
    return <Navigate to="/pricing" replace />
  }

  // 로그인 체크: 세션 복원이 끝난 뒤에만 판단한다. 복원 전(user=null)에 /auth로 보내면
  // 로그인 상태로 결제 URL을 직접 열었을 때 결제 화면에 도달하지 못한다 (P3-12 ⑩, 공통 가드 P3-10f)
  if (gate) return gate

  const plan = PLAN_INFO[planType]

  const handlePayment = async () => {
    if (!agreementChecked) {
      alert('이용약관에 동의해주세요.')
      return
    }

    if (!user || !user.email) {
      alert('로그인이 필요합니다.')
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
      alert(errorMessage)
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