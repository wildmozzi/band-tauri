import { Link } from 'react-router-dom'
import { Dialog, Icon, UiButton, uiButtonClass } from '../../../shared/ui/kit'
import type { PaidPlan } from '../planFeatures'
import { IncludedFeatures, PlannedFeatures } from './PlanFeatures'
import styles from './PremiumDialogView.module.css'

const PLAN_DETAILS = {
  standard: { name: 'Standard', price: '₩2,900', period: '/월' },
  pro: { name: 'Pro', price: '₩6,900', period: '/월' },
} satisfies Record<PaidPlan, { name: string; price: string; period: string }>

const PLANS = ['standard', 'pro'] as const satisfies readonly PaidPlan[]

export interface PremiumDialogViewProps {
  /** 막힌 기능 이름 */
  feature: string
  selectedPlan: PaidPlan
  onSelectPlan: (plan: PaidPlan) => void
  onUpgrade: () => void
  onClose: () => void
}

/**
 * 프리미엄 안내 대화상자의 모양: 플랜 고르기(Standard·Pro), 고른 플랜의 가격·포함된 기능·준비 중, 업그레이드 · 모든 플랜 보기.
 * 그리기만 한다 — 고른 플랜과 업그레이드가 가는 곳은 PremiumModal이 정한다. 첫 화면 묶음에서 빼려고 열 때 받는다(PremiumModal)
 */
export function PremiumDialogView({ feature, selectedPlan, onSelectPlan, onUpgrade, onClose }: PremiumDialogViewProps) {
  const plan = PLAN_DETAILS[selectedPlan]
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
            {selectedPlan === 'standard' ? 'Standard로 업그레이드' : 'Pro로 업그레이드'}
          </UiButton>
        </>
      }
    >
      <div className={styles.tabs} role="group" aria-label="플랜">
        {PLANS.map((id) => (
          <UiButton key={id} touch size="sm" variant="ghost" pressed={selectedPlan === id} onClick={() => onSelectPlan(id)}>
            {PLAN_DETAILS[id].name}
          </UiButton>
        ))}
      </div>

      <div className={styles.plan}>
        <h3 className={styles.planName}>{plan.name} 플랜</h3>
        <p className={styles.price}>
          <span className={styles.amount}>{plan.price}</span>
          <span className={styles.period}>{plan.period}</span>
        </p>
      </div>

      {/* P3-12a: 유료 전용 기능은 아직 없다 — 준비 중 기능을 판매 중인 혜택처럼 보이지 않는다 */}
      <IncludedFeatures title="포함된 기능" items={['무료 플랜의 모든 기능']} />
      <PlannedFeatures plan={selectedPlan} />

      <ul className={styles.benefits}>
        <li className={styles.benefit}>
          <Icon name="swap" className={styles.benefitIcon} />
          <span>
            <strong className={styles.benefitTitle}>언제든 변경 가능</strong>
            <span className={styles.benefitText}>플랜 업그레이드/다운그레이드 자유</span>
          </span>
        </li>
        <li className={styles.benefit}>
          <Icon name="folder" className={styles.benefitIcon} />
          <span>
            <strong className={styles.benefitTitle}>데이터 보장</strong>
            <span className={styles.benefitText}>기존 녹음 파일과 설정 유지</span>
          </span>
        </li>
      </ul>
    </Dialog>
  )
}
