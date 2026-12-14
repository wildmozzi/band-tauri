import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../cx'
import { Icon } from './Icon'
import type { IconName } from './iconPaths'
import base from './base.module.css'
import styles from './Notice.module.css'

export interface NoticeProps extends Omit<HTMLAttributes<HTMLDivElement>, 'role'> {
  /** info = 안내, warn = 주의, bad = 실패 */
  tone?: 'info' | 'warn' | 'bad'
  /** alert는 바로 읽어 준다(실패), status는 차례가 오면 읽는다, alertdialog는 답을 기다리는 확인(aria-label로 이름을 준다). 읽어 줄 필요가 없으면 뺀다 */
  role?: 'alert' | 'status' | 'alertdialog'
  /** 글 뒤에 붙는 버튼들 */
  actions?: ReactNode
}

const TONE = { info: undefined, warn: styles.warn, bad: styles.bad } satisfies Record<NonNullable<NoticeProps['tone']>, string | undefined>
const ICON = { info: 'info', warn: 'warning', bad: 'warning' } satisfies Record<NonNullable<NoticeProps['tone']>, IconName>

/** 화면 안에 끼워 넣는 안내 줄(아이콘 + 글 + 버튼). 색만으로 뜻을 전하지 않게 아이콘 모양도 같이 바뀐다 */
export function Notice({ tone = 'info', actions, className, children, ...rest }: NoticeProps) {
  return (
    <div className={cx(base.text, styles.notice, TONE[tone], className)} data-tone={tone} {...rest}>
      <Icon name={ICON[tone]} className={styles.icon} />
      <span className={styles.body}>{children}</span>
      {actions != null && <span className={styles.actions}>{actions}</span>}
    </div>
  )
}
