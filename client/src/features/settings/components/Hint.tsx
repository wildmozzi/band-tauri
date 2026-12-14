import type { HTMLAttributes } from 'react'
import { cx } from '../../../shared/ui/cx'
import styles from './Hint.module.css'

export interface HintProps extends HTMLAttributes<HTMLParagraphElement> {
  /** 글자색: 보통 설명(기본) · ok 적용됨 · warn 주의 · bad 실패 */
  tone?: 'sub' | 'ok' | 'warn' | 'bad'
}

const TONE = { sub: undefined, ok: styles.ok, warn: styles.warn, bad: styles.bad } satisfies Record<NonNullable<HintProps['tone']>, string | undefined>

/** 설정 아래의 작은 설명 글 한 문단 */
export function Hint({ tone = 'sub', className, ...rest }: HintProps) {
  return <p className={cx(styles.hint, TONE[tone], className)} data-tone={tone} {...rest} />
}
