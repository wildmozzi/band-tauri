import type { HTMLAttributes } from 'react'
import { cx } from '../cx'

export interface PanelProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section' | 'aside' | 'article' | 'header' | 'footer'
  /** 면 색: panel(기본) · raised(떠 있는 면) · bg(바탕) */
  tone?: 'panel' | 'raised' | 'bg'
  padding?: 'none' | 'sm' | 'md'
  /** 모서리 없는 앱 구획은 square */
  shape?: 'rounded' | 'square'
}

/** 배경·테두리가 있는 면 */
export function Panel({ as: Tag = 'div', tone = 'panel', padding = 'md', shape = 'rounded', className, ...rest }: PanelProps) {
  return <Tag className={cx('ui-panel', `ui-panel--${tone}`, `ui-panel--pad-${padding}`, `ui-panel--${shape}`, className)} {...rest} />
}
