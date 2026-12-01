import { Icon, Panel, Slider, StatusDot, UiButton } from '../../../../shared/ui/kit/core'
import { useRoomMixer, useRoomRecording, useRoomTelemetry } from '../../state/roomHooks'
import { formatDuration } from '../../roomDetailModel'
import { LevelMeter } from '../LevelMeter'
import { broadcastStatus } from './spectatorModel'
import styles from './BroadcastCard.module.css'

/**
 * 방송 카드: 합주 방송을 듣는 상태, 소리 레벨, 음소거·음량(내 귀로 나가는 전체 소리 — 미니 플레이어의 음소거와 같은 값), 방송 녹음.
 * 방송은 방송 담당 연주자가 보내는 믹스 하나라 연주자별 조절은 없다.
 */
export function BroadcastCard({ hasAnyPerformer, onOpenRecordings }: { hasAnyPerformer: boolean; onOpenRecordings: () => void }) {
  const { rtcStatus, rtcError, remoteAudioMap, masterVolume, setMasterVolume, masterMuted, toggleMasterMute } = useRoomMixer()
  const { peerNetworkStats } = useRoomTelemetry('peerNetworkStats')
  const { isRecording, recordings, recordingDuration, startRecording, stopRecording } = useRoomRecording()
  // 방송 스트림은 하나(방송 담당 연주자)
  const [senderId] = Object.keys(remoteAudioMap)
  const status = broadcastStatus({ rtcStatus, rtcError, hasAnyPerformer, network: senderId ? peerNetworkStats[senderId] : undefined })
  const percent = `${Math.round(masterVolume * 100)}%`

  return (
    <Panel as="section" className={styles.card} aria-label="합주 방송">
      <div className={styles.head}>
        <span className={styles.status} role="status" data-testid="broadcast-status" data-status={status.state}>
          {status.dot ? <StatusDot status={status.dot}>{status.text}</StatusDot> : status.text}
        </span>
        {status.hint && <span className={styles.hint}>{status.hint}</span>}
      </div>

      <LevelMeter peerId={null} label="방송 소리 레벨" orientation="horizontal" />

      <div className={styles.controls}>
        <UiButton touch pressed={masterMuted} onClick={toggleMasterMute}>
          음소거
        </UiButton>
        <Slider touch className={styles.volume} label="음량" value={masterVolume} onChange={setMasterVolume} valueText={percent} />
        <span className={styles.percent}>{masterMuted ? '꺼짐' : percent}</span>
        <UiButton
          touch
          icon={isRecording ? <Icon name="stop" /> : <Icon name="record" className={styles.recordIcon} />}
          onClick={isRecording ? stopRecording : startRecording}
        >
          {isRecording ? '녹음 중지' : '녹음'}
        </UiButton>
      </div>

      {(isRecording || recordings.length > 0) && (
        <div className={styles.recording}>
          {isRecording && (
            <span className={styles.time} role="status">
              <StatusDot status="bad" label="녹음 중" />
              {formatDuration(recordingDuration)}
            </span>
          )}
          {recordings.length > 0 && (
            <UiButton touch size="sm" variant="ghost" icon={<Icon name="folder" />} onClick={onOpenRecordings}>
              녹음 목록 ({recordings.length})
            </UiButton>
          )}
        </div>
      )}
    </Panel>
  )
}
