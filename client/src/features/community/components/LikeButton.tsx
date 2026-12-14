import type { MouseEvent } from 'react'
import { Icon, UiButton } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import styles from './LikeButton.module.css'

export interface LikeButtonProps {
  liked: boolean
  count: number
  onClick: (e: MouseEvent) => void
  /** sm = 목록의 줄, md = 글 상세 */
  size?: 'sm' | 'md'
  'data-testid'?: string
}

/** 좋아요 토글: 하트(누르면 채워진다)와 수. 이름은 "좋아요 N", 누른 상태는 aria-pressed로 읽힌다 */
export function LikeButton({ liked, count, onClick, size = 'sm', 'data-testid': testId }: LikeButtonProps) {
  return (
    <UiButton
      touch
      size={size}
      variant={size === 'md' ? 'secondary' : 'ghost'}
      pressed={liked}
      aria-label={`좋아요 ${count}`}
      icon={<Icon name="heart" size={size === 'md' ? 20 : 16} className={cx(styles.heart, liked && styles.filled)} />}
      onClick={onClick}
      data-testid={testId}
    >
      {count}
    </UiButton>
  )
}
