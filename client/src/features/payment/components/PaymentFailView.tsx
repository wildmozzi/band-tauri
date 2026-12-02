import { ResultLayout, ResultLink, ResultList, ResultText } from './ResultLayout'
import { SupportContact } from './SupportContact'

/** 토스 failUrl이 알려 준 실패 — 없으면(null) 직접 진입 */
export interface PaymentFailure {
  /** 보일 이유(코드별 문구 또는 토스 문구) */
  message: string
  orderId: string | null
}

const FIXES = ['카드 정보를 다시 확인해주세요', '카드 한도나 잔액을 확인해주세요', '다른 결제 방법을 시도해보세요', '문제가 지속되면 고객센터로 문의해주세요']

/** 결제 실패 화면의 모양. 그리기만 한다 — 실패 코드의 문구는 PaymentFail이 고른다 */
export function PaymentFailView({ failure }: { failure: PaymentFailure | null }) {
  if (!failure) {
    return (
      <ResultLayout
        tone="info"
        title="표시할 결제 실패 정보가 없습니다"
        actions={
          <>
            <ResultLink to="/pricing" primary>
              요금제 보기
            </ResultLink>
            <ResultLink to="/">홈으로 가기</ResultLink>
          </>
        }
      >
        <ResultText tone="sub">이 화면은 결제가 실패하거나 취소됐을 때 자동으로 열립니다. 요금제를 다시 보려면 아래 버튼을 눌러 주세요.</ResultText>
      </ResultLayout>
    )
  }

  return (
    <ResultLayout
      tone="bad"
      title="결제에 실패했습니다"
      actions={
        <>
          <ResultLink to="/pricing" primary>
            다시 시도하기
          </ResultLink>
          <ResultLink to="/">홈으로 가기</ResultLink>
        </>
      }
      footer={<SupportContact />}
    >
      <ResultText>{failure.message}</ResultText>
      {failure.orderId && <ResultText tone="sub">주문번호: {failure.orderId}</ResultText>}
      <ResultList title="해결 방법" items={FIXES} />
    </ResultLayout>
  )
}
