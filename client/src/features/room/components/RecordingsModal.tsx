import { Dialog, UiButton } from '../../../shared/ui/kit'
import type { Recording } from '../state/roomHooks'
import { downloadRecording, formatDuration, recordingFormatLabel, recordingTimeLabel } from '../roomDetailModel'
import styles from './RecordingsModal.module.css'

/**
 * 녹음 목록 대화상자: 이번에 녹음한 파일을 들어 보고, 내려받고, 지운다.
 * onDownloaded: 내려받기를 누른 녹음을 알린다(로그아웃 확인이 아직 안 받은 녹음만 센다, P2-34 ③)
 */
export function RecordingsModal({ recordings, onDelete, onDownloaded, onClose }: {
  recordings: Recording[]
  onDelete: (id: string) => void
  onDownloaded?: (id: string) => void
  onClose: () => void
}) {
  return (
    <Dialog title="녹음 목록" onClose={onClose} size="lg">
      {recordings.length === 0 ? (
        <p className={styles.empty}>
          녹음한 파일이 없습니다. <span className={styles.sub}>녹음 버튼을 눌러 합주를 녹음해 보세요.</span>
        </p>
      ) : (
        <ul className={styles.list}>
          {recordings.map((recording) => {
            const when = recordingTimeLabel(recording.timestamp)
            return (
              <li key={recording.id} className={styles.item}>
                <div className={styles.info}>
                  <span className={styles.when}>{when}</span>
                  <span className={styles.sub}>{formatDuration(recording.duration)}</span>
                  <span className={styles.format}>{recordingFormatLabel(recording.mimeType)}</span>
                  {recording.downloaded && <span className={styles.sub}>내려받음</span>}
                </div>
                <audio controls src={recording.url} className={styles.audio} aria-label={`${when} 녹음 듣기`} />
                <div className={styles.actions}>
                  <UiButton
                    touch
                    size="sm"
                    aria-label={`${when} 녹음 내려받기`}
                    onClick={() => {
                      downloadRecording(recording)
                      // 누른 때 표시한다 — 브라우저는 저장 완료·취소를 알려 주지 않는다(#293 리뷰 L-3, 확인 창에서 목록을 다시 볼 수 있다)
                      onDownloaded?.(recording.id)
                    }}
                  >
                    내려받기
                  </UiButton>
                  <UiButton touch size="sm" variant="danger" aria-label={`${when} 녹음 삭제`} onClick={() => onDelete(recording.id)}>
                    삭제
                  </UiButton>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Dialog>
  )
}
