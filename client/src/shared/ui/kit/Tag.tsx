import type { HTMLAttributes } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './Tag.module.css'

export interface TagProps extends HTMLAttributes<HTMLSpanElement> {
  /** neutral = 분류·속성(기본), accent = 눈에 띄어야 하는 것 하나 */
  tone?: 'neutral' | 'accent'
}

const TONE = { neutral: undefined, accent: styles.accent } satisfies Record<NonNullable<TagProps['tone']>, string | undefined>

/** 짧은 꼬리표(태그·분류·요금제 이름). 누르는 것이 아니다 — 누르는 것은 UiButton */
export function Tag({ tone = 'neutral', className, ...rest }: TagProps) {
  return <span className={cx(base.text, styles.tag, TONE[tone], className)} {...rest} />
}
