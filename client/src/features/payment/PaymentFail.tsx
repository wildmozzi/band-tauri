import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PaymentFailView } from './components/PaymentFailView'

export function PaymentFail() {
  const [searchParams] = useSearchParams()

  const code = searchParams.get('code')
  const message = searchParams.get('message')
  const orderId = searchParams.get('orderId')

  // 토스 failUrl이 붙이는 정보가 하나도 없으면 직접 진입이다 (P3-12d)
  const hasFailInfo = Boolean(code || message || orderId)

  useEffect(() => {
    // 결제 실패 기록 — 사용자 취소·카드 거절 같은 예상된 결과라 error가 아닌 warn (P3-12d)
    if (hasFailInfo) console.warn('Payment failed:', { code, message, orderId })
  }, [hasFailInfo, code, message, orderId])

  const getErrorMessage = () => {
    switch (code) {
      case 'PAY_PROCESS_CANCELED':
        return '사용자가 결제를 취소했습니다.'
      case 'PAY_PROCESS_ABORTED':
        return '결제 진행 중 오류가 발생했습니다.'
      case 'REJECT_CARD_COMPANY':
        return '카드사에서 결제를 거절했습니다.'
      case 'INVALID_CARD_COMPANY':
        return '유효하지 않은 카드입니다.'
      case 'NOT_SUPPORTED_INSTALLMENT':
        return '지원하지 않는 할부 개월수입니다.'
      case 'EXCEED_MAX_DAILY_PAYMENT_COUNT':
        return '일일 결제 한도를 초과했습니다.'
      case 'NOT_AVAILABLE_BANK':
        return '은행 서비스 시간이 아닙니다.'
      case 'EXCEED_MAX_ONE_DAY_WITHDRAW_AMOUNT':
        return '일일 출금 한도를 초과했습니다.'
      default:
        return message || '결제 처리 중 오류가 발생했습니다.'
    }
  }

  return <PaymentFailView failure={hasFailInfo ? { message: getErrorMessage(), orderId } : null} />
}
