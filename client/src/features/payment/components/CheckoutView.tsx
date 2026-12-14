import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Checkbox, Icon, Notice, Panel, UiButton, uiButtonClass, uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { NO_PAID_ONLY_NOTICE } from '../planFeatures'
import { quotePeriod, quoteSummary, type PlanQuote } from '../planChange'
import { formatWon } from '../planPrices'
import { PLAN_PERIOD_SUFFIX, PLAN_TERM_DAYS, PLAN_TERM_LABEL, type PaidPlan } from '../plans'
import { IncludedFeatures, PlannedFeatures } from './PlanFeatures'
import styles from './CheckoutView.module.css'

/**
 * 결제할 요금제 — 가격은 서버 가격표에서 받은 값(planPrices.ts).
 * quote = 서버가 계산한 이번 결제(업그레이드 크레딧·연장·예약의 금액과 기간). 없으면 가격표 금액의 새 결제로 그린다
 */
export interface CheckoutPlan {
  id: PaidPlan
  name: string
  price: number
  quote?: PlanQuote
}

export interface CheckoutViewProps {
  plan: CheckoutPlan
  agreed: boolean
  onAgreedChange: (agreed: boolean) => void
  /** 주문을 만들고 결제창을 여는 중 — 버튼이 꺼진다 */
  processing: boolean
  onPay: () => void
}

const NOTES = [
  '결제 버튼을 클릭하면 토스페이먼츠 결제 화면으로 이동합니다.',
  '다양한 결제 방법(카드, 계좌이체, 간편결제 등)을 선택할 수 있습니다.',
  `한 번 결제하면 ${PLAN_TERM_DAYS}일 동안 이용할 수 있습니다. 자동결제(정기 결제)는 없습니다.`,
  // TODO(P2-43): 환불 정책이 정해지면 여기서 안내하고 그 문서로 잇는다 — 지금은 환불을 약속하지 않는다
  '결제한 요금제와 이용 상태는 프로필의 요금제 탭에서 확인할 수 있습니다.',
]

/** 결제 화면의 바깥 틀 — 로그인 확인 중 표시도 같은 틀 안에 놓는다(배치가 튀지 않게) */
export function CheckoutFrame({ children }: { children: ReactNode }) {
  return <div className={cx(uiText, styles.page)}>{children}</div>
}

/**
 * 결제를 시작할 수 없을 때 결제 화면 자리에 놓는 안내 — 가격표나 내 요금제를 받는 중이거나(onRetry 없음), 받지 못했다(onRetry).
 * 금액·요금제를 모르는 채로는 결제 버튼을 보이지 않는다. 어느 경우든 요금제 화면으로 나갈 수 있다(받는 중이 길어져도 갇히지 않게).
 */
export function CheckoutUnavailable({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <CheckoutFrame>
      <div className={styles.unavailable}>
        <Notice tone={onRetry ? 'bad' : 'info'} role={onRetry ? 'alert' : 'status'}>
          {children}
        </Notice>
        <div className={styles.unavailableActions}>
          {onRetry && (
            <UiButton touch variant="primary" onClick={onRetry}>
              다시 시도
            </UiButton>
          )}
          <Link to="/pricing" className={uiButtonClass({ touch: true })}>
            요금제로 돌아가기
          </Link>
        </div>
      </div>
    </CheckoutFrame>
  )
}

/**
 * 결제 화면의 모양: 돌아가기 · 제목, 고른 요금제(가격·포함된 기능·준비 중) | 결제 정보·약관 동의·결제 버튼·안내.
 * 그리기만 한다 — 주문 발급과 결제창 호출은 Payment가 한다.
 */
export function CheckoutView({ plan, agreed, onAgreedChange, processing, onPay }: CheckoutViewProps) {
  const price = formatWon(plan.price)
  const quote = plan.quote
  // 결제 금액은 서버 견적의 금액이다(업그레이드는 가격표보다 낮다)
  const total = formatWon(quote ? quote.amount : plan.price)
  const summary = quote ? quoteSummary(quote) : null
  return (
    <CheckoutFrame>
      <div className={styles.head}>
        <Link to="/pricing" className={uiButtonClass({ variant: 'ghost', touch: true }, styles.back)}>
          <Icon name="back" />
          뒤로가기
        </Link>
        <h1 className={styles.title}>결제하기</h1>
      </div>

      <div className={styles.layout}>
        <Panel as="section" className={styles.summary} aria-labelledby="checkout-plan">
          <p className={styles.label}>선택한 플랜</p>
          <h2 id="checkout-plan" className={styles.planName}>
            {plan.name}
          </h2>
          <p className={styles.price}>
            <span className={styles.amount}>{price}</span>
            <span className={styles.period}>{PLAN_PERIOD_SUFFIX}</span>
          </p>
          <div className={styles.features}>
            <IncludedFeatures title="포함된 기능" items={['무료 플랜의 모든 기능']} notice={NO_PAID_ONLY_NOTICE} />
            <PlannedFeatures plan={plan.id} />
          </div>
        </Panel>

        <Panel as="section" className={styles.checkout} aria-labelledby="checkout-details">
          <h2 id="checkout-details" className={styles.sectionTitle}>
            결제 정보
          </h2>
          {summary && (
            <Notice className={styles.change} data-testid="checkout-change">
              {summary}
            </Notice>
          )}
          <dl className={styles.rows}>
            <Row label="플랜">{plan.name}</Row>
            <Row label="요금제 가격">{price}</Row>
            {quote && quote.credit > 0 && <Row label="남은 기간 크레딧">−{formatWon(quote.credit)}</Row>}
            <Row label="결제 주기">{PLAN_TERM_LABEL}</Row>
            {quote && <Row label="이용 기간">{quotePeriod(quote)}</Row>}
            <Row label="총 결제 금액" total>
              {total}
            </Row>
          </dl>

          {/* TODO(P2-43): 이용약관·개인정보처리방침 문서가 아직 없다 — 문서를 만들면 두 낱말을 그 문서로 잇는다 */}
          <Checkbox touch checked={agreed} onChange={onAgreedChange} className={styles.agree}>
            이용약관 및 개인정보처리방침에 동의합니다.
          </Checkbox>

          <UiButton touch variant="primary" className={styles.pay} onClick={onPay} disabled={!agreed || processing}>
            {processing ? '결제 처리 중...' : `${total} 결제하기`}
          </UiButton>

          <div className={styles.notes}>
            <h3 className={styles.notesTitle}>결제 안내</h3>
            <ul className={styles.noteList}>
              {NOTES.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        </Panel>
      </div>
    </CheckoutFrame>
  )
}

function Row({ label, total, children }: { label: string; total?: boolean; children: ReactNode }) {
  return (
    <div className={cx(styles.row, total && styles.total)}>
      <dt className={styles.rowLabel}>{label}</dt>
      <dd className={styles.rowValue}>{children}</dd>
    </div>
  )
}
