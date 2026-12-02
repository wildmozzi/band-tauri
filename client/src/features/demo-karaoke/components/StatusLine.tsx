import { Icon } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import type { KaraokeStatus } from '../karaokeStatus'
import styles from './StatusLine.module.css'

const KIND = { busy: undefined, done: styles.done, error: styles.error } satisfies Record<KaraokeStatus['kind'], string | undefined>

/** 진행 안내 한 줄: 처리 중은 도는 고리, 끝남은 체크, 실패는 경고(바로 읽어 준다) — 색만으로 알리지 않는다 */
export function StatusLine({ status }: { status: KaraokeStatus }) {
  return (
    <p className={cx(styles.status, KIND[status.kind])} role={status.kind === 'error' ? 'alert' : 'status'} data-status={status.kind}>
      {status.kind === 'busy' ? (
        <span className={styles.spinner} data-part="spinner" aria-hidden="true" />
      ) : (
        <Icon name={status.kind === 'done' ? 'check' : 'warning'} className={styles.icon} />
      )}
      <span className={styles.text}>{status.text}</span>
    </p>
  )
}
