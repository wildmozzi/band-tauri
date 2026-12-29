import { useRef, useState } from 'react'
import { Icon, KeyLed, Panel, Slider, StatusDot, UiButton } from '../../../../shared/ui/kit/core'
import { useRoomMixer, useRoomRecording, useRoomTelemetry } from '../../state/roomHooks'
import { formatDuration } from '../../roomDetailModel'
import { LevelMeter, type LevelFollower } from '../LevelMeter'
import { VuMeter } from './lazyParts'
import { broadcastStatus } from './spectatorModel'
import styles from './BroadcastCard.module.css'

/**
 * 방송 카드: 합주 방송을 듣는 상태, 소리 레벨(VU 바늘과 레벨 막대), 음소거·음량(내 귀로 나가는 전체 소리 — 미니 플레이어의 음소거와 같은 값), 방송 녹음.
 * 방송은 방송 담당 연주자가 보내는 믹스 하나라 연주자별 조절은 없다.
 * VU 바늘은 장식이고 나중에 받는 조각이다 — 표시창(유리) 자리는 이 카드가 처음부터 그려 두고, 바늘은 레벨 막대가 그릴 때 같이 움직인다(구독 하나).
 */
export function BroadcastCard({ hasAnyPerformer, onOpenRecordings }: { hasAnyPerformer: boolean; onOpenRecordings: () => void }) {
  const { rtcStatus, rtcError, remoteAudioMap, masterVolume, setMasterVolume, masterMuted, toggleMasterMute } = useRoomMixer()
  const { peerNetworkStats } = useRoomTelemetry('peerNetworkStats')
  const { isRecording, recordings, recordingDuration, startRecording, stopRecording } = useRoomRecording()
  const vu = useRef<LevelFollower | null>(null)
  // 낮은 휴대폰에서는 표시창을 숨긴다(BroadcastCard.module.css의 .vu와 같은 조건) — 거기서는 바늘 조각을 받지도, 값마다 움직임을 걸지도 않는다(리뷰 #378 L2).
  // 들어올 때 한 번만 본다(첫 화면 JS 예산 — 구독하는 훅을 둘 자리가 없다): 그 뒤 창이 커지면 표시창 없이 그대로 있다
  const [vuShown] = useState(() => !window.matchMedia?.('(max-width: 768px) and (max-height: 899px)').matches)
  // 방송 스트림은 하나(방송 담당 연주자)
  const [senderId] = Object.keys(remoteAudioMap)
  const status = broadcastStatus({ rtcStatus, rtcError, hasAnyPerformer, network: senderId ? peerNetworkStats[senderId] : undefined })
  const percent = `${Math.round(masterVolume * 100)}%`

  return (
    <Panel as="section" tone="raised" padding="none" className={styles.card} aria-label="합주 방송">
      {vuShown && <div className={styles.vu} aria-hidden="true">
        <VuMeter sinkRef={vu} />
      </div>}

      <div className={styles.body}>
        <div className={styles.head}>
          <span className={styles.status} role="status" data-testid="broadcast-status" data-status={status.state}>
            {status.dot ? <StatusDot status={status.dot}>{status.text}</StatusDot> : status.text}
          </span>
          {status.hint && <span className={styles.hint}>{status.hint}</span>}
        </div>

        <LevelMeter peerId={null} label="방송 소리 레벨" orientation="horizontal" followerRef={vu} />

        <div className={styles.controls}>
          <UiButton touch icon={<KeyLed />} pressed={masterMuted} onClick={toggleMasterMute}>
            음소거
          </UiButton>
          <Slider touch className={styles.volume} label="음량" value={masterVolume} onChange={setMasterVolume} valueText={percent} />
          <span className={styles.percent}>{masterMuted ? '꺼짐' : percent}</span>
          <UiButton touch icon={isRecording ? <Icon name="stop" /> : <KeyLed tone="rec" lit />} onClick={isRecording ? stopRecording : startRecording}>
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
      </div>
    </Panel>
  )
}
