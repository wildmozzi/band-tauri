import { useState } from 'react'
import { Popover, StatusDot, UiButton } from '../../../../shared/ui/kit'
import type { EngineStats, PeerState } from '../../../../native/engineApi'
import { useRoomEngineStats, useRoomMixer, useRoomPerform } from '../../state/roomHooks'
import { EngineDiagnostics } from './performerUiLoader'
import { audioStatus } from './mixerModel'
import styles from './AudioStatusBar.module.css'

/** 상태 줄이 쓰는 엔진 값만 고른다 — 표시가 그대로면 통계 틱(500ms)에 다시 그리지 않는다 */
const pickStatus = (stats: EngineStats | null) => ({
  latency: stats ? stats.estLatencyMs.toFixed(1) : null,
  xruns: stats?.xruns ?? 0,
  peerStates: (stats?.peers ?? []).map((p) => p.state).join(','),
})

/**
 * 믹서 아래 한 줄 상태: "오디오 정상 · 처리 2.1 ms" + "자세히"(엔진 진단과 진단 내보내기 — 연주 중이 아니어도 열린다).
 * 관람 중이면 합주 방송 수신 상태를 보인다.
 */
export function AudioStatusBar({
  isPerformer,
  isHost,
  hasAnyPerformer,
  peers,
}: {
  isPerformer: boolean
  isHost: boolean
  hasAnyPerformer: boolean
  /** 다른 연주자(엔진 진단의 연결 줄 이름) */
  peers: { peerId: string; name: string }[]
}) {
  const { relayError } = useRoomPerform()
  const { rtcStatus, rtcError } = useRoomMixer()
  const { latency, xruns, peerStates } = useRoomEngineStats(pickStatus)
  const [open, setOpen] = useState(false)
  const view = audioStatus({
    isPerforming: isPerformer,
    rtcStatus,
    rtcError,
    relayError,
    peerStates: peerStates ? (peerStates.split(',') as PeerState[]) : [],
    hasAnyPerformer,
  })

  return (
    <footer className={styles.bar}>
      <span className={styles.summary} role="status">
        {view.status ? <StatusDot status={view.status}>{view.text}</StatusDot> : view.text}
      </span>
      {isPerformer && latency !== null && <span className={styles.item}>처리 {latency} ms</span>}
      {isPerformer && xruns > 0 && (
        <span className={styles.warn} title="오디오 콜백이 제때 돌지 못한 횟수(소리가 튈 수 있습니다)">
          xrun {xruns}
        </span>
      )}
      {/* 연주 중이 아니어도 연다 — 엔진을 시작하지 못했거나 연주가 풀린 직후에 진단 내보내기가 가장 필요하다 */}
      <span className={styles.details}>
        <Popover
          open={open}
          onOpenChange={setOpen}
          label="엔진 진단"
          side="top"
          align="end"
          trigger={(p) => (
            <UiButton {...p} size="sm" variant="ghost">
              자세히
            </UiButton>
          )}
        >
          <EngineDiagnostics peers={peers} isHost={isHost} />
        </Popover>
      </span>
    </footer>
  )
}
