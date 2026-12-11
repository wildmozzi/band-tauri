import { Notice, UiButton } from '../../../shared/ui/kit'
import { ALL_PLAN_FEATURES, NO_PAID_ONLY_NOTICE } from '../planFeatures'
import type { PaidPass } from '../paymentFlow'
import { formatDate } from '../planChange'
import { formatWon } from '../planPrices'
import { PLAN_PERIOD_SUFFIX, PLAN_TERM_DAYS, PLAN_TERM_LABEL, type PaidPlan } from '../plans'
import { IncludedFeatures, PlannedFeatures } from './PlanFeatures'
import { ResultButton, ResultEmphasis, ResultLayout, ResultLink, ResultRows, ResultText } from './ResultLayout'
import { SupportContact } from './SupportContact'

/**
 * 결제 완료 화면이 보이는 상태(PaymentSuccess가 승인·조회 흐름에서 정한다).
 * no-params = 확인할 결제 정보 없음(직접 진입), login = 결제 정보는 있는데 로그인 전(from = 로그인 뒤 돌아올 주소),
 * confirming = 승인 요청 중, checking = 결과 미확정 → 주문 상태 조회 중, unauthorized = 확인 중 로그인 만료,
 * timeout = 확인 지연, failed = 실패, paid = 완료
 */
export type PaymentSuccessViewState =
  | { kind: 'no-params' }
  | { kind: 'login'; from: string }
  | { kind: 'confirming' }
  | { kind: 'checking' }
  | { kind: 'unauthorized' }
  | { kind: 'timeout' }
  | { kind: 'failed'; error: string }
  /**
   * price = 서버가 확인한 결제 금액(모르면 null — 그 줄을 보이지 않는다), planRefreshFailed = 결제는 됐지만 요금제 표시를 서버에서 다시 받지 못함,
   * pass = 서버가 답한 이용권 기간. 예약(scheduled)이면 "지금 기간이 끝난 뒤 시작"이라고 알린다. 모르면 기간을 날짜로 적지 않는다
   */
  | { kind: 'paid'; planType: PaidPlan; planName: string; price: number | null; pass?: PaidPass | null; planRefreshFailed?: boolean }

const NO_DOUBLE_PAY = '중복 결제되지 않으니 다시 결제하지 마세요.'

export interface PaymentSuccessViewProps {
  state: PaymentSuccessViewState
  onRecheck: () => void
  /** 결제 완료 뒤 요금제 표시를 다시 받는다(planRefreshFailed일 때의 버튼) */
  onRetryPlan?: () => void
}

/** 결제 완료 화면의 모양. 그리기만 한다 — "다시 확인하기"·"다시 시도"가 무엇을 하는지는 PaymentSuccess가 정한다 */
export function PaymentSuccessView({ state, onRecheck, onRetryPlan }: PaymentSuccessViewProps) {
  const recheck = (primary: boolean) => (
    <ResultButton primary={primary} onClick={onRecheck}>
      다시 확인하기
    </ResultButton>
  )

  switch (state.kind) {
    case 'no-params':
      return (
        <ResultLayout
          tone="info"
          title="확인할 결제 정보가 없습니다"
          actions={
            <>
              <ResultLink to="/pricing" primary>
                요금제 보기
              </ResultLink>
              <ResultLink to="/profile">내 구독 확인</ResultLink>
            </>
          }
        >
          <ResultText tone="sub">이 화면은 결제를 마친 뒤 자동으로 열립니다. 구독 상태는 내 프로필에서 확인할 수 있습니다.</ResultText>
        </ResultLayout>
      )

    case 'login':
      return (
        <ResultLayout
          tone="info"
          title="로그인이 필요합니다"
          actions={
            <>
              <ResultLink to="/auth" state={{ from: state.from }} primary>
                로그인하기
              </ResultLink>
              <ResultLink to="/">홈으로 가기</ResultLink>
            </>
          }
        >
          <ResultText tone="sub">결제 결과를 확인하려면 로그인해 주세요. {NO_DOUBLE_PAY}</ResultText>
        </ResultLayout>
      )

    case 'confirming':
      return (
        <ResultLayout tone="wait" title="결제를 처리하고 있습니다..." role="status">
          <ResultText tone="sub">잠시만 기다려주세요.</ResultText>
        </ResultLayout>
      )

    case 'checking':
      return (
        <ResultLayout tone="wait" title="결제 확인 중" role="status">
          <ResultText tone="sub">결제 결과를 확인하고 있습니다. 최대 몇 분 걸릴 수 있습니다.</ResultText>
          <ResultText tone="sub">이 화면을 새로고침하거나 닫아도 결제는 안전하게 처리되며, 중복 결제되지 않습니다.</ResultText>
        </ResultLayout>
      )

    case 'unauthorized':
      return (
        <ResultLayout
          tone="info"
          title="로그인이 필요합니다"
          actions={
            <>
              <ResultLink to="/auth" state={{ from: '/payment/success' }} primary>
                로그인하기
              </ResultLink>
              {recheck(false)}
            </>
          }
        >
          <ResultText tone="sub">결제 확인 중 로그인이 만료되었습니다. 다시 로그인한 뒤 결제 결과를 확인해 주세요. {NO_DOUBLE_PAY}</ResultText>
        </ResultLayout>
      )

    case 'timeout':
      return (
        <ResultLayout
          tone="info"
          title="결제 확인이 지연되고 있습니다"
          actions={
            <>
              {recheck(true)}
              <ResultLink to="/profile">내 구독 확인</ResultLink>
            </>
          }
        >
          <ResultText tone="sub">결제가 완료됐다면 잠시 후 구독에 자동으로 반영됩니다. {NO_DOUBLE_PAY}</ResultText>
        </ResultLayout>
      )

    case 'failed':
      return (
        <ResultLayout
          tone="bad"
          title="결제 처리에 실패했습니다"
          actions={
            <>
              <ResultLink to="/pricing" primary>
                다시 시도하기
              </ResultLink>
              <ResultLink to="/">홈으로 가기</ResultLink>
            </>
          }
        >
          <ResultText>{state.error}</ResultText>
        </ResultLayout>
      )

    case 'paid':
      return (
        <ResultLayout
          tone="ok"
          title="결제가 완료되었습니다!"
          actions={
            <>
              <ResultLink to="/rooms" primary>
                합주실 만들기
              </ResultLink>
              <ResultLink to="/">홈으로 가기</ResultLink>
            </>
          }
          footer={<SupportContact />}
        >
          {state.pass?.scheduled ? (
            <ResultText>
              <ResultEmphasis>{state.planName}</ResultEmphasis>을 예약했습니다. 지금 이용 기간이 끝나는 {formatDate(state.pass.startDate)}부터 {PLAN_TERM_DAYS}일
              동안 이용할 수 있습니다. 시작 전에는 프로필의 요금제 탭에서 예약을 취소(전액 환불)할 수 있습니다.
            </ResultText>
          ) : (
            <ResultText>
              <ResultEmphasis>{state.planName}</ResultEmphasis>을 결제하셨습니다. 결제일부터 {PLAN_TERM_DAYS}일 동안 이용할 수 있습니다.
            </ResultText>
          )}
          {state.planRefreshFailed && (
            <Notice
              tone="warn"
              role="alert"
              actions={
                <UiButton touch size="sm" onClick={onRetryPlan}>
                  다시 시도
                </UiButton>
              }
            >
              결제는 완료됐습니다. 화면의 요금제 표시를 새로 고치지 못했습니다.
            </Notice>
          )}
          <ResultRows
            label="결제 내역"
            rows={[
              { label: '요금제', value: state.planName },
              ...(state.price === null ? [] : [{ label: '결제 금액', value: `${formatWon(state.price)}${PLAN_PERIOD_SUFFIX}` }]),
              {
                label: '이용 기간',
                value: state.pass?.scheduled
                  ? `${formatDate(state.pass.startDate)} ~ ${formatDate(state.pass.endDate)} (자동결제 없음)`
                  : `결제일부터 ${PLAN_TERM_LABEL}`,
              },
            ]}
          />
          {/* P3-12a: 요금제로 열리는 기능이 아직 없다 — 실제와 다른 혜택(인원·클라우드·자동 믹싱 등)을 보이지 않는다 */}
          <IncludedFeatures as="h2" title="지금 쓸 수 있는 기능" items={ALL_PLAN_FEATURES} notice={NO_PAID_ONLY_NOTICE} />
          <PlannedFeatures as="h2" plan={state.planType} />
        </ResultLayout>
      )
  }
}
