import type { MutableRefObject } from 'react'
import { useRoomPerform, useRoomRequests, type PeerInstrument } from '../state/roomHooks'
import { ParticipationToggle } from './ParticipationToggle'
import { RemotePerformerItem } from './RemotePerformerItem'
import './PerformersPanel.css'

/** 웹 합주실 왼쪽: 연주자 목록, (방장) 참여 요청 알림·내리기 거절 안내, 데스크톱 앱 안내 */
export function PerformersPanel({
  isHost,
  performers,
  performerRefs,
  performersListRef,
  onOpenPendingRequests,
}: {
  isHost: boolean
  performers: [string, PeerInstrument][]
  performerRefs: MutableRefObject<Record<string, HTMLDivElement | null>>
  performersListRef: MutableRefObject<HTMLDivElement | null>
  onOpenPendingRequests: () => void
}) {
  const { broadcasterId } = useRoomPerform()
  const { pendingRequests, demotePerformer, hostActionError, dismissHostActionError } = useRoomRequests()

  return (
    <aside className="performers-panel">
      <div className="panel-header">
        <h2>🎸 연주자</h2>
        <span className="performer-count">{performers.length}명</span>
      </div>

      <div className="performers-list" ref={performersListRef}>
        {performers.map(([oderId, peerInfo]) => (
          <RemotePerformerItem
            key={oderId}
            oderId={oderId}
            peerInfo={peerInfo}
            isBroadcaster={broadcasterId === oderId}
            onDemote={isHost && !peerInfo.isHost ? () => demotePerformer(oderId) : undefined}
            rowRef={(el) => { performerRefs.current[oderId] = el }}
          />
        ))}

        {performers.length === 0 && (
          <div className="no-performers">
            <p>아직 연주자가 없습니다</p>
            <small>연주가 시작되면 여기에 표시됩니다</small>
          </div>
        )}
      </div>

      {/* 방장: 내리기 거절 안내 (#180 리뷰 L-4) */}
      {isHost && hostActionError && (
        <div className="host-action-error" role="alert">
          <span>{hostActionError}</span>
          <button onClick={dismissHostActionError} aria-label="안내 닫기">✕</button>
        </div>
      )}

      {/* 방장: 승인 요청 알림 */}
      {isHost && pendingRequests.length > 0 && (
        <div className="pending-requests-alert" onClick={onOpenPendingRequests}>
          <span className="alert-badge">{pendingRequests.length}</span>
          <span>연주 참여 요청</span>
        </div>
      )}

      {/* 웹: 연주는 데스크톱 앱 전용 */}
      <ParticipationToggle />
    </aside>
  )
}
