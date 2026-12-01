import type { ReactNode } from 'react'
import { cx } from '../cx'

interface Base {
  status: 'ok' | 'warn' | 'bad'
  className?: string
}
/** 색만으로 뜻을 전하지 않게 글자(children)나 이름(label) 중 하나가 꼭 있어야 한다 */
export type StatusDotProps = Base & ({ children: ReactNode; label?: undefined } | { children?: undefined; label: string })

export function StatusDot({ status, children, label, className }: StatusDotProps) {
  return (
    <span className={cx('ui-status', className)} role={label ? 'img' : undefined} aria-label={label}>
      <span className={cx('ui-status__dot', `ui-status__dot--${status}`)} aria-hidden="true" />
      {children}
    </span>
  )
}
