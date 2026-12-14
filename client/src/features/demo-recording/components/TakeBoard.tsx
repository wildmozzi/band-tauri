import { useId } from 'react'
import { Icon, Panel, Tag, UiButton, uiButtonClass } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { formatRelativeTime, MAX_TAKES, type RecordingTake } from '../recordingLogic'
import styles from './TakeBoard.module.css'

/** 테이크 보관함(옆 칸): 새 것부터 MAX_TAKES개, 테이크마다 듣기·다운로드·공유 */
export function TakeBoard({ takes, onShare, className }: { takes: RecordingTake[]; onShare: (take: RecordingTake) => void; className?: string }) {
  const titleId = useId()
  return (
    <Panel as="section" className={cx(styles.board, className)} aria-labelledby={titleId}>
      <div className={styles.head}>
        <h2 id={titleId} className={styles.title}>
          테이크 보관함
        </h2>
        <Tag title={`테이크 ${takes.length}개, 최대 ${MAX_TAKES}개`}>
          {takes.length}/{MAX_TAKES}
        </Tag>
      </div>
      {takes.length === 0 ? (
        <p className={styles.empty}>첫 테이크를 기록하면 바로 공유 목록에 추가됩니다.</p>
      ) : (
        <ul className={styles.list}>
          {takes.map((take) => (
            <li key={take.id} className={styles.take}>
              <div className={styles.takeHead}>
                <strong className={styles.label}>{take.label}</strong>
                <small className={styles.meta}>
                  {formatRelativeTime(take.createdAt)} · {take.duration}초
                </small>
              </div>
              <audio className={styles.audio} controls src={take.url} aria-label={`${take.label} 듣기`} />
              <div className={styles.actions}>
                <a download={`${take.label}.webm`} href={take.url} className={uiButtonClass({ size: 'sm', touch: true })} aria-label={`${take.label} 다운로드`}>
                  <Icon name="download" />
                  다운로드
                </a>
                <UiButton size="sm" touch variant="ghost" icon={<Icon name="send" />} onClick={() => onShare(take)} aria-label={`${take.label} 공유`}>
                  공유
                </UiButton>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
