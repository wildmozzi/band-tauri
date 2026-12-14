import type { ReactNode } from 'react'
import { Icon } from '../../../../shared/ui/kit'
import { cx } from '../../../../shared/ui/cx'
import styles from './PerformerMarks.module.css'

/**
 * 연주자 아바타 양옆의 표시: 방장(왕관), 관람자에게 믹스를 보내는 방송 담당(안테나 — broadcast가 그 설명).
 * 자리를 차지하지 않게 아바타 옆에 작게 띄운다 — 가장 좁은 스트립(54px)에서도 스트립 안에 들어온다.
 */
export function PerformerMarks({ isHost, broadcast, children }: { isHost: boolean; broadcast: string | null; children: ReactNode }) {
  return (
    <span className={styles.marks}>
      {isHost && (
        <span className={cx(styles.mark, styles.before)} title="방장">
          <Icon name="crown" label="방장" className={styles.icon} />
        </span>
      )}
      {children}
      {broadcast && (
        <span className={cx(styles.mark, styles.after)} title={broadcast}>
          <Icon name="broadcast" label={broadcast} className={styles.icon} />
        </span>
      )}
    </span>
  )
}
