import { Icon, RuleLabel, StatusDot, UiButton } from '../../../../shared/ui/kit'
import { useRoomRecording } from '../../state/roomHooks'
import { formatDuration } from '../../roomDetailModel'
import styles from './RecordingSection.module.css'

/** 왼쪽 칸의 방송 녹음(관람 중): 듣고 있는 합주 방송을 브라우저로 녹음하고, 녹음한 것은 목록에서 받는다 */
export function BroadcastRecording({ onOpenRecordings }: { onOpenRecordings: () => void }) {
  const { isRecording, recordings, recordingDuration, startRecording, stopRecording } = useRoomRecording()

  return (
    <section className={styles.recording} aria-label="방송 녹음">
      <RuleLabel className={styles.cap} aria-hidden="true">
        녹음
      </RuleLabel>
      {recordings.length > 0 && (
        <UiButton size="sm" variant="ghost" icon={<Icon name="folder" />} onClick={onOpenRecordings}>
          녹음 목록 ({recordings.length})
        </UiButton>
      )}
      {isRecording && (
        <p className={styles.status} role="status">
          <StatusDot status="bad" label="녹음 중" />
          {formatDuration(recordingDuration)}
        </p>
      )}
      <UiButton
        icon={isRecording ? <Icon name="stop" /> : <Icon name="record" className={styles.recordIcon} />}
        onClick={isRecording ? stopRecording : startRecording}
      >
        {isRecording ? '녹음 중지' : '녹음'}
      </UiButton>
    </section>
  )
}
