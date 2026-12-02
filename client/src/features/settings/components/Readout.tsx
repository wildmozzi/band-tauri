import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../../../shared/ui/cx'
import styles from './Readout.module.css'

/** 계기판의 값 묶음(이름 — 값). 안에 ReadoutItem을 둔다 */
export function Readout({ className, ...rest }: HTMLAttributes<HTMLDListElement>) {
  return <dl className={cx(styles.readout, className)} {...rest} />
}

export interface ReadoutItemProps {
  label: ReactNode
  /** 값의 뜻: ok 정상 · bad 문제 */
  tone?: 'plain' | 'ok' | 'bad'
  children: ReactNode
}

const TONE = { plain: undefined, ok: styles.ok, bad: styles.bad } satisfies Record<NonNullable<ReadoutItemProps['tone']>, string | undefined>

export function ReadoutItem({ label, tone = 'plain', children }: ReadoutItemProps) {
  return (
    <div className={styles.item}>
      <dt className={styles.label}>{label}</dt>
      <dd className={cx(styles.value, TONE[tone])}>{children}</dd>
    </div>
  )
}
