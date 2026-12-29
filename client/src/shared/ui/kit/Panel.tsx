import type { HTMLAttributes } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './Panel.module.css'

export interface PanelProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section' | 'aside' | 'article' | 'header' | 'footer'
  /** 면 색: panel(기본) · raised(떠 있는 면) · bg(바탕) · glass(어두운 유리 표시창 — 안의 글자는 --ui-lit·--ui-lit-dim) */
  tone?: 'panel' | 'raised' | 'bg' | 'glass'
  padding?: 'none' | 'sm' | 'md'
  /** 모서리 없는 앱 구획은 square */
  shape?: 'rounded' | 'square'
}

const TONE = { panel: undefined, raised: styles.raised, bg: styles.bg, glass: styles.glass } satisfies Record<NonNullable<PanelProps['tone']>, string | undefined>
const PADDING = { none: undefined, sm: styles.padSm, md: styles.padMd } satisfies Record<NonNullable<PanelProps['padding']>, string | undefined>
const SHAPE = { rounded: styles.rounded, square: undefined } satisfies Record<NonNullable<PanelProps['shape']>, string | undefined>

/** 배경·테두리가 있는 면 */
export function Panel({ as: Tag = 'div', tone = 'panel', padding = 'md', shape = 'rounded', className, ...rest }: PanelProps) {
  return (
    <Tag
      className={cx(base.text, styles.panel, TONE[tone], PADDING[padding], SHAPE[shape], className)}
      {...rest}
    />
  )
}
