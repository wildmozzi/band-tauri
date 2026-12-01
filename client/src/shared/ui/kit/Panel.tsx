import type { HTMLAttributes } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './Panel.module.css'

export interface PanelProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section' | 'aside' | 'article' | 'header' | 'footer'
  /** 면 색: panel(기본) · raised(떠 있는 면) · bg(바탕) */
  tone?: 'panel' | 'raised' | 'bg'
  padding?: 'none' | 'sm' | 'md'
  /** 모서리 없는 앱 구획은 square */
  shape?: 'rounded' | 'square'
}

const PADDING = { none: undefined, sm: styles.padSm, md: styles.padMd }

/** 배경·테두리가 있는 면 */
export function Panel({ as: Tag = 'div', tone = 'panel', padding = 'md', shape = 'rounded', className, ...rest }: PanelProps) {
  return (
    <Tag
      className={cx(base.text, styles.panel, tone !== 'panel' && styles[tone], PADDING[padding], shape === 'rounded' && styles.rounded, className)}
      {...rest}
    />
  )
}
