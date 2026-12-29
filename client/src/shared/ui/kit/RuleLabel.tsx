import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './RuleLabel.module.css'

export interface RuleLabelProps extends HTMLAttributes<HTMLElement> {
  /** 제목 요소로 그릴 때(구획의 이름) */
  as?: 'div' | 'h2' | 'h3'
  /** 줄 뒤에 놓는 작은 조작(아이콘 단추) */
  tools?: ReactNode
}

/** 새긴 구획 이름 + 가는 줄(장비 패널의 구획 표시). 옆 칸의 구획 머리에 쓴다 */
export function RuleLabel({ as: Tag = 'div', tools, className, children, ...rest }: RuleLabelProps) {
  return (
    <Tag className={cx(base.text, styles.label, className)} {...rest}>
      <span className={styles.text}>{children}</span>
      <span className={styles.rule} aria-hidden="true" />
      {tools}
    </Tag>
  )
}
