import type { ReactNode } from 'react'
import { uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import styles from './PageState.module.css'

/** 화면 대신 놓는 안내(글을 불러오는 중·못 불러옴·없음). 실패는 role="alert", 기다림은 role="status" */
export function PageState({ role, actions, children }: { role?: 'status' | 'alert'; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className={cx(uiText, styles.state)} role={role}>
      <p className={styles.text}>{children}</p>
      {actions != null && <div className={styles.actions}>{actions}</div>}
    </div>
  )
}
