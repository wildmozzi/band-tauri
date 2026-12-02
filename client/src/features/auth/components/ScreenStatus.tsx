import type { ReactNode } from 'react'
import { uiText } from '../../../shared/ui/kit/core'
import { cx } from '../../../shared/ui/cx'
import styles from './ScreenStatus.module.css'

/** 화면 자리에서 기다리는 동안의 한 줄. delayed면 금방 끝날 때는 보이지 않는다(깜박임 방지) */
export function ScreenStatus({ delayed, children }: { delayed?: boolean; children: ReactNode }) {
  return (
    <p className={cx(uiText, styles.status, delayed && styles.delayed)} role="status">
      {children}
    </p>
  )
}
