import type { ReactNode } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './StatusDot.module.css'

interface Base {
  status: 'ok' | 'warn' | 'bad'
  className?: string
}
/** 색만으로 뜻을 전하지 않게 글자(children)나 이름(label) 중 하나가 꼭 있어야 한다 */
export type StatusDotProps = Base & ({ children: ReactNode; label?: undefined } | { children?: undefined; label: string })

const STATUS = { ok: undefined, warn: styles.warn, bad: styles.bad } satisfies Record<StatusDotProps['status'], string | undefined>

export function StatusDot({ status, children, label, className }: StatusDotProps) {
  return (
    <span className={cx(base.text, styles.status, className)} role={label ? 'img' : undefined} aria-label={label}>
      <span className={cx(styles.dot, STATUS[status])} data-status={status} aria-hidden="true" />
      {children}
    </span>
  )
}
