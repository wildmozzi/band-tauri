import { Link } from 'react-router-dom'
import { Panel, Tag, uiButtonClass } from '../../../shared/ui/kit'
import { ALL_PLAN_FEATURES, NO_PAID_ONLY_NOTICE, PLANNED_NOTICE, plannedFeaturesFor, type usePremium } from '../../payment'
import styles from './PlanSection.module.css'

export type PlanId = ReturnType<typeof usePremium>['userPlan']

const PLAN_NAME = { free: '무료 플랜', standard: 'Standard 플랜', pro: 'Pro 플랜' } satisfies Record<PlanId, string>

/** 구독 정보 — 아직 서버에서 받지 않는 고정 값이다 */
const SUBSCRIPTION = [
  { label: '결제 주기', value: '월간 구독' },
  { label: '다음 결제일', value: '-' },
  { label: '결제 수단', value: '등록된 결제 수단 없음' },
]

/** '요금제' 탭: 지금 요금제와 쓸 수 있는 기능, (유료면) 구독 정보 */
export function PlanSection({ plan }: { plan: PlanId }) {
  const paid = plan !== 'free'
  return (
    <div className={styles.sections}>
      <Panel as="section" className={styles.section} aria-labelledby="profile-plan">
        <div className={styles.head}>
          <h2 id="profile-plan" className={styles.title}>
            현재 요금제
          </h2>
          <Tag tone={paid ? 'accent' : 'neutral'}>{PLAN_NAME[plan]}</Tag>
        </div>
        <p className={styles.text}>
          {PLAN_NAME[plan]}을 이용 중입니다. {NO_PAID_ONLY_NOTICE}
        </p>
        <ul className={styles.features}>
          {ALL_PLAN_FEATURES.map((feature) => (
            <li key={feature}>{feature}</li>
          ))}
        </ul>
        {plan !== 'free' && (
          <p className={styles.text}>
            준비 중: {plannedFeaturesFor(plan).join(', ')} — {PLANNED_NOTICE}
          </p>
        )}
        <Link to="/pricing" className={uiButtonClass({ variant: 'primary', touch: true }, styles.action)}>
          {paid ? '요금제 변경' : '요금제 업그레이드'}
        </Link>
      </Panel>

      {paid && (
        <Panel as="section" className={styles.section} aria-labelledby="profile-subscription">
          <h2 id="profile-subscription" className={styles.title}>
            구독 정보
          </h2>
          <dl className={styles.rows}>
            {SUBSCRIPTION.map(({ label, value }) => (
              <div key={label} className={styles.row}>
                <dt className={styles.label}>{label}</dt>
                <dd className={styles.value}>{value}</dd>
              </div>
            ))}
          </dl>
          <Link to="/pricing" className={uiButtonClass({ touch: true }, styles.action)}>
            결제 수단 관리
          </Link>
        </Panel>
      )}
    </div>
  )
}
