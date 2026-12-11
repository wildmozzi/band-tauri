import { Link } from 'react-router-dom'
import { Dialog, Icon, UiButton, uiButtonClass } from '../../../shared/ui/kit'
import { PAID_PLANS, PLAN_NAMES, PLAN_PERIOD_SUFFIX, PLAN_TERM_DAYS, type PaidPlan } from '../plans'
import { IncludedFeatures, PlannedFeatures } from './PlanFeatures'
import styles from './PremiumDialogView.module.css'

/** 플랜 고르기 버튼에 적는 짧은 이름 */
const SHORT_NAMES = { standard: 'Standard', pro: 'Pro' } satisfies Record<PaidPlan, string>

export interface PremiumDialogViewProps {
  /** 막힌 기능 이름 */
  feature: string
  selectedPlan: PaidPlan
  /** 고른 플랜의 보이는 가격(결제 한 번 = 30일, 서버 가격표 — 아직 모르면 줄표) */
  price: string
  onSelectPlan: (plan: PaidPlan) => void
  onUpgrade: () => void
  onClose: () => void
}

/**
 * 프리미엄 안내 대화상자의 모양: 플랜 고르기(Standard·Pro), 고른 플랜의 가격·포함된 기능·준비 중, 업그레이드 · 모든 플랜 보기.
 * 그리기만 한다 — 고른 플랜과 업그레이드가 가는 곳은 PremiumDialog가 정한다. 첫 화면 묶음에서 빼려고 열 때 받는다(PremiumModal)
 */
export function PremiumDialogView({ feature, selectedPlan, price, onSelectPlan, onUpgrade, onClose }: PremiumDialogViewProps) {
  return (
    <Dialog
      title="프리미엄 기능입니다"
      description={
        <>
          <strong className={styles.feature}>&quot;{feature}&quot;</strong> 기능을 사용하려면 플랜 업그레이드가 필요합니다.
        </>
      }
      onClose={onClose}
      className={styles.body}
      footer={
        <>
          <Link to="/pricing" className={uiButtonClass({ variant: 'ghost', touch: true })} onClick={onClose}>
            모든 플랜 보기
          </Link>
          <UiButton touch variant="primary" onClick={onUpgrade}>
            {SHORT_NAMES[selectedPlan]}로 업그레이드
          </UiButton>
        </>
      }
    >
      <div className={styles.tabs} role="group" aria-label="플랜">
        {PAID_PLANS.map((id) => (
          <UiButton key={id} touch size="sm" variant="ghost" pressed={selectedPlan === id} onClick={() => onSelectPlan(id)}>
            {SHORT_NAMES[id]}
          </UiButton>
        ))}
      </div>

      <div className={styles.plan}>
        <h3 className={styles.planName}>{PLAN_NAMES[selectedPlan]}</h3>
        <p className={styles.price}>
          <span className={styles.amount}>{price}</span>
          <span className={styles.period}>{PLAN_PERIOD_SUFFIX}</span>
        </p>
      </div>

      {/* P3-12a: 유료 전용 기능은 아직 없다 — 준비 중 기능을 판매 중인 혜택처럼 보이지 않는다 */}
      <IncludedFeatures title="포함된 기능" items={['무료 플랜의 모든 기능']} />
      <PlannedFeatures plan={selectedPlan} />

      <ul className={styles.benefits}>
        <li className={styles.benefit}>
          <Icon name="swap" className={styles.benefitIcon} />
          <span>
            <strong className={styles.benefitTitle}>자동결제 없음</strong>
            <span className={styles.benefitText}>한 번 결제하면 {PLAN_TERM_DAYS}일 동안 이용</span>
          </span>
        </li>
        <li className={styles.benefit}>
          <Icon name="folder" className={styles.benefitIcon} />
          <span>
            <strong className={styles.benefitTitle}>녹음은 내 기기에</strong>
            <span className={styles.benefitText}>요금제와 상관없이 녹음 파일은 내 기기에 저장</span>
          </span>
        </li>
      </ul>
    </Dialog>
  )
}
