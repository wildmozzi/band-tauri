import { useEffect, useRef, useState, type FocusEvent } from 'react'
import { loadUiFonts, Notice, UiButton, uiFocusRing, uiText } from '../../../../shared/ui/kit/core'
import { cx } from '../../../../shared/ui/cx'
import { DESKTOP_DOWNLOAD_URL } from '../../../../shared/lib/brand'
import { useAuth } from '../../../auth'
import { useCopyNotice } from '../../hooks/useCopyNotice'
import { useRoomHostActions } from '../../hooks/useRoomHostActions'
import { useRoomSettingsForm } from '../../hooks/useRoomSettingsForm'
import { useRoomConnection, useRoomMixer, useRoomPerform, useRoomRecordings, useRoomRequests } from '../../state/roomHooks'
import { instrumentInfo, instrumentUsage, type DetailRoom } from '../../roomDetailModel'
import { ReconnectBanner } from '../ReconnectBanner'
import { RoomChat } from '../RoomChat'
import { BroadcastCard } from './BroadcastCard'
import { preloadDialogs, RecordingsModal, RequestsPopover, RoomInfoModal, RoomSettingsModal } from './lazyParts'
import { PerformerCards } from './PerformerCards'
import { roomMetaLine } from './spectatorModel'
import styles from './SpectatorRoom.module.css'

type Dialog = 'info' | 'recordings'
/** 방장의 새 참여 요청 알림(쌓는 배치에서 화면 위에 뜬다)을 보여 주는 시간. 요청 자체는 머리글의 요청 버튼에 남는다 */
export const REQUEST_NOTICE_MS = 6000
/** 첫 화면 그리기·방송 연결과 겹치지 않게 조금 뒤에 받는다 */
export const DIALOG_PRELOAD_DELAY_MS = 2000

/**
 * 웹 관람 화면(연주는 데스크톱 앱에서만 한다). PC는 왼쪽에 방 제목·방송 카드·연주자·방 소개, 오른쪽에 채팅.
 * 휴대폰(폭 768px 이하)은 같은 조각을 세로로 쌓고 채팅이 남은 높이를 채운다.
 * 방장은 웹에서도 참여 요청·악기 변경 요청을 처리하고(머리글의 요청 버튼) 연주자를 관람자로 내리고(연주자 카드 메뉴) 방 설정을 바꾼다.
 * 세션 상태는 state/roomHooks의 선택 구독 훅으로 읽는다. 사이트 내비게이션·바닥글은 앱 셸이 그린다.
 */
export function SpectatorRoom({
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
  const { peerInstruments } = useRoomPerform()
  const { resumeAllAudioContexts } = useRoomMixer()
  const { hostActionError, dismissHostActionError, requestNotice, dismissRequestNotice } = useRoomRequests()
  const { recordings, deleteRecording, markRecordingDownloaded } = useRoomRecordings()
  const settings = useRoomSettingsForm(room, room.id, user?.id, isHost)
  const { handleSyncParticipants, handleDeleteRoom } = useRoomHostActions({ roomId: room.id, userId: user?.id, isHost, peerCount: peers.length, leaveRoom })
  const { copyNotice, copyText } = useCopyNotice()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [chatDraft, setChatDraft] = useState('')
  // 새 부품 글꼴은 이 화면이 뜰 때 받기 시작한다(kit/core는 첫 화면 묶음이라 스스로 받지 않는다)
  useEffect(() => void loadUiFonts(), [])
  // 대화상자 조각은 방에 들어온 뒤 한가할 때 미리 받는다(누르면 바로 열리게)
  useEffect(() => {
    const timer = setTimeout(() => preloadDialogs(isHost), DIALOG_PRELOAD_DELAY_MS)
    return () => clearTimeout(timer)
  }, [isHost])
  const closeDialog = () => setDialog(null)
  // 알림은 화면 위쪽 한 줄을 덮으므로 오래 두지 않는다(#272 재리뷰 R-1): 새 요청이 올 때마다 다시 센다.
  // 마우스나 포커스가 알림에 있는 동안(읽거나 누르려는 중), 대화상자에 가려 보이지 않는 동안은 세지 않고 — 끝나면 처음부터 다시 센다(#273 리뷰 L-1)
  const [noticeHeld, setNoticeHeld] = useState(false)
  const dialogOpen = dialog !== null || settings.showRoomSettings
  const noticeShown = isHost && !!requestNotice
  if (!noticeShown && noticeHeld) setNoticeHeld(false) // 알림이 사라지면 잡고 있던 것도 풀린다(다음 알림은 새로 센다)
  useEffect(() => {
    if (!isHost || !requestNotice || noticeHeld || dialogOpen) return
    const timer = setTimeout(dismissRequestNotice, REQUEST_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [isHost, requestNotice, noticeHeld, dialogOpen, dismissRequestNotice])
  const releaseNotice = (e: FocusEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setNoticeHeld(false)
  }
  const headerRef = useRef<HTMLElement | null>(null)
  // 알림의 "요청 보기": 요청 버튼이 있는 머리글로 올라간다
  const showRequests = () => {
    headerRef.current?.scrollIntoView({ block: 'start' })
    dismissRequestNotice()
  }

  const performerCount = Object.keys(peerInstruments).length
  // 방에 있는 사람(나 포함) 가운데 연주자가 아닌 사람
  const viewerCount = Math.max(0, peers.length + 1 - performerCount)

  return (
    <>
      {/* 화면 어디든 누르면 브라우저가 막아 둔 소리 재생을 푼다(자동 재생 정책) */}
      <div className={cx(uiText, styles.room)} onClick={resumeAllAudioContexts}>
        {/* 시그널링 재연결 중·포기 안내 (평상시에는 그리지 않는다) */}
        <ReconnectBanner />

        <div className={styles.layout}>
          <div className={styles.main}>
            <header ref={headerRef} className={styles.header}>
              <div className={styles.heading}>
                <h1 className={styles.title}>{room.title}</h1>
                <p className={styles.meta}>{roomMetaLine(room.genre, hostNickname, viewerCount)}</p>
              </div>
              <div className={styles.actions}>
                {isHost && <RequestsPopover touch />}
                <UiButton touch size="sm" variant="ghost" onClick={() => setDialog('info')}>
                  방 정보
                </UiButton>
                {isHost && (
                  <UiButton touch size="sm" variant="ghost" onClick={settings.openRoomSettings}>
                    방 설정
                  </UiButton>
                )}
                <UiButton touch size="sm" onClick={onLeave}>
                  나가기
                </UiButton>
              </div>
            </header>

            {/* 방장: 관람자로 내리기가 거절된 안내 (#180 리뷰 L-4) */}
            {isHost && hostActionError && (
              <Notice
                tone="bad"
                role="alert"
                className={styles.notice}
                actions={
                  <UiButton touch size="sm" onClick={dismissHostActionError}>
                    안내 닫기
                  </UiButton>
                }
              >
                {hostActionError}
              </Notice>
            )}

            <BroadcastCard hasAnyPerformer={performerCount > 0} onOpenRecordings={() => setDialog('recordings')} />
            <PerformerCards isHost={isHost} />

            <p className={styles.app}>
              연주는 데스크톱 앱에서 할 수 있어요.{' '}
              {DESKTOP_DOWNLOAD_URL ? (
                <a className={cx(uiFocusRing, styles.appLink)} href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
                  앱 받아서 연주하기
                </a>
              ) : (
                '앱 다운로드는 준비 중이에요.'
              )}
            </p>

            {room.description && <p className={styles.intro}>{room.description}</p>}
          </div>

          <RoomChat className={styles.chat} draft={chatDraft} onDraftChange={setChatDraft} touch />
        </div>

        {/* 방장: 새 참여 요청이 왔다는 눈에 보이는 알림(쌓는 배치에서만 — CSS). 화면 낭독기 알림은 RequestsPopover가 한다 */}
        {isHost && requestNotice && (
          <div
            className={styles.requestToast}
            data-testid="request-notice"
            onMouseEnter={() => setNoticeHeld(true)}
            onMouseLeave={() => setNoticeHeld(false)}
            onFocus={() => setNoticeHeld(true)}
            onBlur={releaseNotice}
          >
            <Notice
              actions={
                <>
                  <UiButton touch size="sm" variant="primary" onClick={showRequests}>
                    요청 보기
                  </UiButton>
                  <UiButton touch size="sm" onClick={dismissRequestNotice}>
                    알림 닫기
                  </UiButton>
                </>
              }
            >
              {requestNotice.nickname}님이 {instrumentInfo(requestNotice.instrument).name} 연주를 요청했어요
            </Notice>
          </div>
        )}

        {copyNotice && (
          <p className={styles.toast} role="status">
            {copyNotice}
          </p>
        )}
      </div>

      {/* 대화상자는 쓸 때 받는 조각이다(lazyParts). 화면의 배치에 끼지 않게 화면 바깥에 그린다 */}
      {dialog === 'info' && (
        <RoomInfoModal
          room={room}
          hostNickname={hostNickname}
          participantCount={peers.length + 1}
          isHost={isHost}
          getInstrumentUsage={(instrumentId) => instrumentUsage(peerInstruments, instrumentId)}
          onCopy={copyText}
          onSyncParticipants={handleSyncParticipants}
          onDeleteRoom={handleDeleteRoom}
          onClose={closeDialog}
        />
      )}
      {settings.showRoomSettings && <RoomSettingsModal room={room} form={settings} />}
      {dialog === 'recordings' && <RecordingsModal recordings={recordings} onDelete={deleteRecording} onDownloaded={markRecordingDownloaded} onClose={closeDialog} />}
    </>
  )
}
