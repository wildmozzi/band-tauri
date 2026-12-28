import type { ReactNode, Ref } from 'react'
import { cx } from '../cx'
import styles from './LevelRing.module.css'

export interface LevelRingProps {
  /** 켜지는 겹 — paintLevelRing()(paintLevelRing.ts)에 넘긴다 */
  litRef?: Ref<HTMLSpanElement>
  /** sm: 채널 스트립의 작은 사진(고리 2px) · lg: 웹 연주자 카드(고리 3px, 다크에서 빛이 번진다) */
  size?: 'sm' | 'lg'
  className?: string
  /** 사진(Avatar) */
  children: ReactNode
}

const SIZE = { sm: undefined, lg: styles.lg } satisfies Record<NonNullable<LevelRingProps['size']>, string | undefined>

/**
 * 소리에 반응하는 사진 고리. 사진 뒤에 미리 그려 둔 신호색 원판(다크는 빛 번짐까지)이 있고, 소리 크기는 그 겹의 opacity 하나만 바꾼다 —
 * 배치도 그리기도 다시 하지 않는다(겹 합치기만). 장식이다: 레벨은 옆의 레벨 막대(role=meter)가 알린다
 */
export function LevelRing({ litRef, size = 'sm', className, children }: LevelRingProps) {
  return (
    <span className={cx(styles.ring, SIZE[size], className)}>
      {children}
      <span ref={litRef} className={styles.lit} data-part="ring" aria-hidden="true" />
    </span>
  )
}
