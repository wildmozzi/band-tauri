import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Panel, Tag, uiButtonClass } from '../../../shared/ui/kit'
import { formatDate } from '../../payment/account'
import { ALL_PLAN_FEATURES, NO_PAID_ONLY_NOTICE, PLAN_NAMES, PLAN_TERM_LABEL, PLANNED_NOTICE, plannedFeaturesFor, type usePremium } from '../../payment'
import styles from './PlanSection.module.css'

/** 지금 요금제. 서버에서 아직 받지 못했으면 null */
export type PlanId = ReturnType<typeof usePremium>['userPlan']

export interface PlanSectionProps {
  plan: PlanId
  /** 지금 이용권이 끝나는 시각(서버 값, ISO). 아직 모르면 null — '-'로 적는다 */
  endsAt?: string | null
  /** 구독 정보 아래에 놓는 구역(예약된 이용권 — features/payment의 ScheduledPass) */
  extra?: ReactNode
}

/** '요금제' 탭: 지금 요금제와 쓸 수 있는 기능, (유료면) 구독 정보와 예약된 이용권 */
export function PlanSection({ plan, endsAt = null, extra }: PlanSectionProps) {
  const paid = plan !== null && plan !== 'free'
  // 자동결제는 없고 결제 한 번 = 30일 이용이다. 이용 기한은 서버가 답한 날짜만 적는다
  const SUBSCRIPTION = [
    { label: '결제 주기', value: PLAN_TERM_LABEL },
    { label: '이용 기한', value: endsAt ? `${formatDate(endsAt)}까지` : '-' },
    { label: '결제 수단', value: '등록된 결제 수단 없음' },
  ]
  return (
    <div className={styles.sections}>
      <Panel as="section" className={styles.section} aria-labelledby="profile-plan">
        <div className={styles.head}>
          <h2 id="profile-plan" className={styles.title}>
            현재 요금제
          </h2>
          <Tag tone={paid ? 'accent' : 'neutral'}>{plan ? PLAN_NAMES[plan] : '확인 안 됨'}</Tag>
        </div>
        <p className={styles.text}>
          {plan ? `${PLAN_NAMES[plan]}을 이용 중입니다.` : '지금 요금제를 확인하지 못했습니다.'} {NO_PAID_ONLY_NOTICE}
        </p>
        <ul className={styles.features}>
          {ALL_PLAN_FEATURES.map((feature) => (
            <li key={feature}>{feature}</li>
          ))}
        </ul>
        {paid && (
          <p className={styles.text}>
            준비 중: {plannedFeaturesFor(plan).join(', ')} — {PLANNED_NOTICE}
          </p>
        )}
        <Link to="/pricing" className={uiButtonClass({ variant: 'primary', touch: true }, styles.action)}>
          {paid ? '요금제 변경' : plan ? '요금제 업그레이드' : '요금제 보기'}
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

      {extra}
    </div>
  )
}
