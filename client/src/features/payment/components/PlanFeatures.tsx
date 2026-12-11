import { useId } from 'react'
import { Icon } from '../../../shared/ui/kit'
import { PLANNED_NOTICE, plannedFeaturesFor } from '../planFeatures'
import type { PaidPlan } from '../plans'
import styles from './PlanFeatures.module.css'

type HeadingLevel = 'h2' | 'h3'

/**
 * 지금 쓸 수 있는 기능 목록(체크 아이콘). 목록 이름은 제목이다 — 시험·보조기기가 "주요 기능" 목록으로 찾는다.
 * notice는 제목 아래 한 줄(유료 전용 기능이 없다는 안내 등)
 */
export function IncludedFeatures({ title, items, notice, as: Heading = 'h3' }: { title: string; items: readonly string[]; notice?: string; as?: HeadingLevel }) {
  const id = useId()
  return (
    <div className={styles.group}>
      <Heading id={id} className={styles.title}>
        {title}
      </Heading>
      {notice && <p className={styles.notice}>{notice}</p>}
      <ul className={styles.list} aria-labelledby={id}>
        {items.map((item) => (
          <li key={item} className={styles.item}>
            <Icon name="check" className={styles.check} />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * 준비 중(아직 없는) 기능 목록 — 판매 중인 혜택과 나눠 흐린 글자로 보인다(P3-12a).
 * 지금 결제해도 바로 쓸 수 없다는 안내(PLANNED_NOTICE)를 늘 같이 보인다
 */
export function PlannedFeatures({ plan, title = '준비 중', as: Heading = 'h3' }: { plan: PaidPlan; title?: string; as?: HeadingLevel }) {
  const id = useId()
  return (
    <div className={styles.group}>
      <Heading id={id} className={styles.title}>
        {title}
      </Heading>
      <p className={styles.notice}>{PLANNED_NOTICE}</p>
      <ul className={styles.list} aria-labelledby={id}>
        {plannedFeaturesFor(plan).map((item) => (
          <li key={item} className={styles.planned}>
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}
