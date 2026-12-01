import type { ReactNode } from 'react'
import { Icon } from '../../../../shared/ui/kit'
import styles from './PerformerMarks.module.css'

/** 연주자 아바타 양옆의 표시: 방장(왕관), 관람자에게 믹스를 보내는 방송 담당(안테나 — broadcast가 그 설명) */
export function PerformerMarks({ isHost, broadcast, children }: { isHost: boolean; broadcast: string | null; children: ReactNode }) {
  return (
    <span className={styles.marks}>
      {isHost && (
        <span className={styles.mark} title="방장">
          <Icon name="crown" label="방장" />
        </span>
      )}
      {children}
      {broadcast && (
        <span className={styles.mark} title={broadcast}>
          <Icon name="broadcast" label={broadcast} />
        </span>
      )}
    </span>
  )
}
