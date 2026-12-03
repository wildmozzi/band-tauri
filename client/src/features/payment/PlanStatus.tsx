import { Link } from 'react-router-dom'
import { Panel, Tag, uiFocusRing } from '../../shared/ui/kit/core'
import { cx } from '../../shared/ui/cx'
import { PLAN_NAMES, type UserPlan } from './plans'
import { usePremium } from './usePremium'
import styles from './PlanStatus.module.css'

const PLAN_INFO = {
  free: { name: PLAN_NAMES.free, badge: '체험용' },
  standard: { name: 'Standard', badge: '추천' },
  pro: { name: 'Pro', badge: '프리미엄' },
} satisfies Record<UserPlan, { name: string; badge: string }>

/** 요금제를 모를 때(서버 답 전·답을 받지 못함) 요금제 이름 자리에 적는 글 — 무료로 적지 않는다 */
const UNKNOWN = { loading: '요금제 확인 중', failed: '요금제 확인 안 됨' }

/** 유료 요금제만 강조색으로 보인다 */
const toneOf = (plan: UserPlan | null) => (plan === null || plan === 'free' ? 'neutral' : 'accent')

/**
 * 내 요금제 표시. compact는 머리글에 놓는 이름표(요금제 화면으로 가는 링크),
 * 기본은 요금제 이름과 한도를 적은 카드(홈).
 */
export function PlanStatus({ compact = false }: { compact?: boolean }) {
  const { userPlan, planStatus, planLimits } = usePremium()
  const unknown = UNKNOWN[planStatus === 'failed' ? 'failed' : 'loading']
  const plan = userPlan ? PLAN_INFO[userPlan] : { name: unknown, badge: '확인 필요' }

  if (compact) {
    return (
      <Link to="/pricing" className={cx(uiFocusRing, styles.badgeLink)}>
        <Tag tone={toneOf(userPlan)}>{plan.name}</Tag>
      </Link>
    )
  }

  return (
    <Panel className={styles.card}>
      <div className={styles.head}>
        <Tag tone={toneOf(userPlan)}>{plan.badge}</Tag>
        <h3 className={styles.name}>{plan.name}</h3>
        {userPlan !== null && userPlan !== 'pro' && (
          <Link to="/pricing" className={cx(uiFocusRing, styles.upgrade)}>
            업그레이드
          </Link>
        )}
      </div>

      {/* 실제 규칙 (P3-12a): 인원·비공개 방은 요금제와 무관 */}
      <dl className={styles.limits}>
        <div className={styles.limit}>
          <dt className={styles.limitLabel}>동시 연주</dt>
          <dd className={styles.limitValue}>최대 {planLimits.maxPerformers}명</dd>
        </div>
        <div className={styles.limit}>
          <dt className={styles.limitLabel}>합주실 정원 (관람 포함)</dt>
          <dd className={styles.limitValue}>최대 {planLimits.maxRoomCapacity}명</dd>
        </div>
        <div className={styles.limit}>
          <dt className={styles.limitLabel}>비공개 방</dt>
          <dd className={styles.limitValue}>{planLimits.canCreatePrivateRooms ? '가능' : '불가'}</dd>
        </div>
      </dl>
    </Panel>
  )
}
