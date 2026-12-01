import { useState } from 'react'
import { useAuth } from '../../auth'
import { useRoomConnection, useRoomPerform, useRoomMixer, useRoomRequests, useRoomRecordings } from '../state/roomHooks'
import { instrumentUsage, type DetailRoom } from '../roomDetailModel'
import { useBubblePositions } from '../hooks/useBubblePositions'
import { useCopyNotice } from '../hooks/useCopyNotice'
import { useRejectPicker } from '../hooks/useRejectPicker'
import { useRoomHostActions } from '../hooks/useRoomHostActions'
import { useRoomSettingsForm } from '../hooks/useRoomSettingsForm'
import { RoomInfoModal } from './RoomInfoModal'
import { PendingRequestsModal, RequestNoticeToast } from './PendingRequestsModal'
import { RoomSettingsModal } from './RoomSettingsModal'
import { RecordingsModal } from './RecordingsModal'
import { InstrumentChangeBubbles, LiveHeader } from './RoomChrome'
import { PerformersPanel } from './PerformersPanel'
import { MixerPanel } from './MixerPanel'
import { ChatPanel } from './ChatPanel'
import { ReconnectBanner } from './ReconnectBanner'

/**
 * 웹 합주실 화면(관람 전용 — 연주는 데스크톱 앱에서만 한다): 연주자 목록 / 방송 믹서 / 채팅.
 * 방장은 웹에서도 참여 요청·악기 변경 요청을 처리하고 연주자를 관람자로 내릴 수 있다.
 * 아직 옛 디자인이다 — UI 개편 2단계의 웹 관람 화면으로 바뀐다.
 */
export function WebRoom({
  room,
  hostNickname,
  isHost,
  onLeave,
}: {
  room: DetailRoom
  hostNickname: string | null
  /** 방장 여부(표시용 — 권한은 서버가 판정한다) */
  isHost: boolean
  /** 방을 떠나 목록으로 */
  onLeave: () => void
}) {
  const { user } = useAuth()
  const { peers, leaveRoom } = useRoomConnection()
  const { peerInstruments, broadcasterId } = useRoomPerform()
  const { rtcStatus, resumeAllAudioContexts } = useRoomMixer()
  const { pendingRequests, requestNotice, dismissRequestNotice, approveRequest, rejectRequest, pendingInstrumentChanges, approveInstrumentChange, rejectInstrumentChange } = useRoomRequests()
  const { recordings, deleteRecording } = useRoomRecordings()

  const [showPendingRequests, setShowPendingRequests] = useState(false)
  const [showRoomInfo, setShowRoomInfo] = useState(false)
  const [showRecordings, setShowRecordings] = useState(false)
  const [chatInput, setChatInput] = useState('')
  const { copyNotice, copyText } = useCopyNotice()
  const rejectPicker = useRejectPicker(rejectRequest)
  // 악기 변경 말풍선 위치 계산
  const { performerRefs, performersListRef, bubblePositions } = useBubblePositions(pendingInstrumentChanges)

  const settings = useRoomSettingsForm(room, room.id, user?.id, isHost)
  const { handleSyncParticipants, handleDeleteRoom } = useRoomHostActions({ roomId: room.id, userId: user?.id, isHost, peerCount: peers.length, leaveRoom })

  // 각 악기별 사용 중인 슬롯 수 계산
  const getInstrumentUsage = (instrumentId: string) => instrumentUsage(peerInstruments, instrumentId)

  // 현재 연주 중인 사람들 (웹은 연주하지 않으므로 모두 다른 사람)
  const performers = Object.entries(peerInstruments)

  // 연주자가 없으면 항상 '대기', 있으면 실제 수신 상태 표시
  const hasAnyPerformer = performers.length > 0
  const displayStatus = hasAnyPerformer ? rtcStatus : 'idle'
  const broadcasterName = broadcasterId ? (peerInstruments[broadcasterId]?.nickname ?? broadcasterId.slice(0, 4)) : null

  // web-room: 웹(관람 전용) 화면에 거는 배치 규칙(769~1024px 채팅 3칸, P3-24)
  return (
    <div className="live-room web-room" onClick={resumeAllAudioContexts}>
      {/* 시그널링 재연결 중·포기 안내 (평상시에는 그리지 않는다) */}
      <ReconnectBanner />
      {/* 방장: 새 연주 참여 요청 알림 */}
      {isHost && requestNotice && !showPendingRequests && (
        <RequestNoticeToast
          notice={requestNotice}
          onConfirm={() => { dismissRequestNotice(); setShowPendingRequests(true) }}
          onDismiss={dismissRequestNotice}
        />
      )}
      {copyNotice && <div className="copy-notice-toast" role="status">{copyNotice}</div>}
      {/* 방 정보 모달 */}
      {showRoomInfo && (
        <RoomInfoModal
          room={room}
          hostNickname={hostNickname}
          participantCount={peers.length + 1}
          isHost={isHost}
          getInstrumentUsage={getInstrumentUsage}
          onCopy={copyText}
          onSyncParticipants={handleSyncParticipants}
          onDeleteRoom={handleDeleteRoom}
          onClose={() => setShowRoomInfo(false)}
        />
      )}

      {/* 승인 요청 관리 모달 (방장용) */}
      {showPendingRequests && (
        <PendingRequestsModal
          requests={pendingRequests}
          picker={rejectPicker}
          onApprove={approveRequest}
          onClose={() => setShowPendingRequests(false)}
        />
      )}

      {/* 방 설정 모달 (방장용) */}
      {settings.showRoomSettings && <RoomSettingsModal room={room} form={settings} />}

      {/* 녹음 목록 모달 */}
      {showRecordings && (
        <RecordingsModal recordings={recordings} onDelete={deleteRecording} onClose={() => setShowRecordings(false)} />
      )}

      {/* 상단 헤더 */}
      <LiveHeader
        room={room}
        displayStatus={displayStatus}
        participantCount={peers.length + 1}
        hostNickname={hostNickname}
        isHost={isHost}
        onOpenInfo={() => setShowRoomInfo(true)}
        onOpenSettings={settings.openRoomSettings}
        onLeave={onLeave}
      />

      <div className="live-body">
        {/* 왼쪽: 연주자 패널 */}
        <PerformersPanel
          isHost={isHost}
          performers={performers}
          performerRefs={performerRefs}
          performersListRef={performersListRef}
          onOpenPendingRequests={() => setShowPendingRequests(true)}
        />

        {/* 가운데: 믹서 */}
        <MixerPanel hasAnyPerformer={hasAnyPerformer} broadcasterName={broadcasterName} onOpenRecordings={() => setShowRecordings(true)} />

        {/* 오른쪽: 채팅 */}
        <ChatPanel chatInput={chatInput} onChatInputChange={setChatInput} />
      </div>

      {/* 악기 변경 요청 말풍선들 (fixed position으로 믹서 위에 표시) */}
      {isHost && (
        <InstrumentChangeBubbles
          requests={pendingInstrumentChanges}
          positions={bubblePositions}
          onApprove={approveInstrumentChange}
          onReject={(id) => rejectInstrumentChange(id)}
        />
      )}
    </div>
  )
}
