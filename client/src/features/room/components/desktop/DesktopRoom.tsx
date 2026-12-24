import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { IconButton, Notice, UiButton, uiText } from '../../../../shared/ui/kit'
import { cx } from '../../../../shared/ui/cx'
import { useHideAppChrome } from '../../../../shared/lib/appChrome'
import { PieceBoundary } from '../../../../shared/lib/PieceBoundary'
import { useNoticeAnchor } from '../../../../shared/ui/notify'
import { OPEN_AUDIO_SETTINGS_EVENT } from '../../../../native/audioSettingsEvents'
import { MAX_PERFORMERS } from '../../../../native/engineEnv'
import { useAuth } from '../../../auth'
import { useCopyNotice } from '../../hooks/useCopyNotice'
import { usePerformControls } from '../../hooks/usePerformControls'
import { useRoomHostActions } from '../../hooks/useRoomHostActions'
import { useRoomSettingsForm } from '../../hooks/useRoomSettingsForm'
import { useRoomConnection, useRoomMixer, useRoomPa, useRoomPerform, useRoomRecordings, useRoomRequests } from '../../state/roomHooks'
import { instrumentUsage, performerName, type DetailRoom } from '../../roomDetailModel'
import { AudioFallbackBanner } from '../AudioFallbackBanner'
import { DeviceNoticeBanner } from '../DeviceNoticeBanner'
import { InstrumentChangeModal, InstrumentSelectModal } from '../InstrumentModals'
import { BackingSection, EngineRecording, MetronomeSection } from './performerUiLoader'
import { ReconnectBanner } from '../ReconnectBanner'
import { RecordingsModal } from '../RecordingsModal'
import { RoomChat } from '../RoomChat'
import { RoomInfoModal } from '../RoomInfoModal'
import { RoomSettingsModal } from '../RoomSettingsModal'
import { AudioStatusBar } from './AudioStatusBar'
import { BroadcastRecording } from './BroadcastRecording'
import { EchoRequests, MixerHead, MixerStrips } from './Mixer'
import { PaBar, PaAwayNotice, PaStrips } from './PaMixer'
import { mixerPanelId, type MixerTab } from './paMixerModel'
import { useMixerTab } from './usePaMixer'
import { ParticipationControl, ParticipationNotices } from './Participation'
import { RequestsPopover } from '../RequestsPopover'
import { RoomHeader } from './RoomHeader'
import floating from '../floatingLoadFailed.module.css'
import styles from './DesktopRoom.module.css'

type Dialog = 'info' | 'recordings' | 'instrumentChange'

/**
 * 데스크톱 앱 합주실 화면(B8): 창 하나에 머리글 / 왼쪽 메트로놈·녹음 / 가운데 세로 믹서 + 방 소개 + 상태 줄 / 오른쪽 채팅.
 * 창 전체를 쓰므로 앱 내비게이션·바닥글은 숨긴다. 세션 상태는 state/roomHooks의 선택 구독 훅으로 읽고, 입장·연주 전환 흐름은 hooks/가 갖는다.
 * 연주 중에만 그리는 조각(내 채널·메트로놈·엔진 녹음·엔진 진단)은 performerUi 지연 묶음에서 온다.
 * 조각마다 오류 경계(PieceBoundary)를 둔다 — 채팅·믹서·상태 줄·창 하나가 그리다가 던져도 그 자리만 안내로 바뀌고 나머지 조작(음소거·나가기)은 남는다.
 * 머리글이 멈추면 그 자리에 다시 시도와 나가기를 둔다. 이 화면 자체(훅·배치)의 오류만 화면 경계로 올라간다(#343 재리뷰 L-a).
 */
export function DesktopRoom({
  room,
  hostNickname,
  isHost,
  onLeave,
  initialMixerTab,
}: {
  room: DetailRoom
  hostNickname: string | null
  /** 방장 여부(표시용 — 권한은 서버가 판정한다) */
  isHost: boolean
  /** 방을 떠나 목록으로 */
  onLeave: () => void
  /** 처음 열어 둘 믹서 탭(미리보기용 — 관객 PA 탭은 권한이 있을 때만 열린다) */
  initialMixerTab?: MixerTab
}) {
  useHideAppChrome()
  // 알림 줄은 채팅 칸 위쪽에 — 화면 아래 가운데에는 상태 줄·믹서(음소거·마이크 끄기)가 있다. 채팅 글은 아래부터 쌓여 위쪽이 비어 있다
  const chatRef = useRef<HTMLDivElement>(null)
  useNoticeAnchor(chatRef)
  const navigate = useNavigate()
  const { user } = useAuth()
  const { clientId, peers, leaveRoom } = useRoomConnection()
  const { isPerforming, myInstrument, peerInstruments } = useRoomPerform()
  const { resumeAllAudioContexts } = useRoomMixer()
  const { requestInstrumentChange } = useRoomRequests()
  const { recordings, deleteRecording, markRecordingDownloaded } = useRoomRecordings()
  const settings = useRoomSettingsForm(room, room.id, user?.id, isHost)
  const { handleSyncParticipants, handleDeleteRoom } = useRoomHostActions({ roomId: room.id, userId: user?.id, isHost, peerCount: peers.length, leaveRoom })
  const perform = usePerformControls(room.id, room.free_join, isHost)
  // 관객 PA(P2-30): 탭은 서버가 준 조절 권한으로만 생긴다(isHost가 아니다)
  const mixer = useMixerTab(initialMixerTab)
  const paListening = useRoomPa().pa.listening
  const { copyNotice, copyText } = useCopyNotice()
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [chatDraft, setChatDraft] = useState('')
  const closeDialog = () => setDialog(null)

  // 연주자 목록에는 연주 중인 나도 들어 있다
  const performerCount = Object.keys(peerInstruments).length
  const otherPerformers = Object.values(peerInstruments)
    .filter((p) => p.peerId !== clientId)
    .map((p) => ({ peerId: p.peerId, name: performerName(p.nickname, p.peerId) }))
  const getInstrumentUsage = (instrumentId: string) => instrumentUsage(peerInstruments, instrumentId)

  return (
    // 화면 어디든 누르면 브라우저가 막아 둔 소리 재생을 푼다(관람 수신)
    <div className={cx(uiText, styles.room)} onClick={resumeAllAudioContexts}>
      {/* 시그널링 재연결·장치 재시작·기본 장치 폴백 안내 띠 (평상시에는 그리지 않는다) */}
      <PieceBoundary name="합주실 안내 띠" className={styles.pieceError}>
        <ReconnectBanner />
        <DeviceNoticeBanner />
        <AudioFallbackBanner />
      </PieceBoundary>

      <PieceBoundary
        name="합주실 머리글"
        fallback={(retry) => (
          <Notice
            tone="bad"
            role="alert"
            className={styles.pieceError}
            actions={
              <>
                <UiButton size="sm" variant="primary" onClick={retry}>
                  다시 시도
                </UiButton>
                <UiButton size="sm" onClick={onLeave}>
                  나가기
                </UiButton>
              </>
            }
          >
            머리글을 그리다가 문제가 생겼습니다. 연주는 이어집니다.
          </Notice>
        )}
      >
        <RoomHeader
          title={room.title}
          performerCount={performerCount}
          viewerCount={Math.max(0, peers.length + 1 - performerCount)}
          requests={
            isHost && (
              <PieceBoundary name="참여 요청" fallback={(retry) => <IconButton size="sm" icon="warning" aria-label="참여 요청을 그리다가 문제가 생겼습니다. 다시 시도" onClick={retry} />}>
                <RequestsPopover />
              </PieceBoundary>
            )
          }
          isHost={isHost}
          onBack={() => navigate('/rooms')}
          onOpenInfo={() => setDialog('info')}
          onOpenSettings={settings.openRoomSettings}
          onOpenAudioSettings={() => window.dispatchEvent(new CustomEvent(OPEN_AUDIO_SETTINGS_EVENT))}
          onLeave={onLeave}
        />
      </PieceBoundary>

      <div className={styles.body}>
        <aside className={styles.side} aria-label="메트로놈과 녹음">
          {isPerforming ? <MetronomeSection isHost={isHost} /> : <p className={styles.sideHint}>연주에 참여하면 메트로놈과 멀티트랙 녹음을 쓸 수 있어요.</p>}
          {/* 음원 함께 재생(P2-38): 연주 중에만 */}
          {isPerforming && <BackingSection />}
          {/* 녹음: 연주 중이면 엔진 멀티트랙(P2-4), 관람 중이면 듣고 있는 방송 믹스 */}
          {isPerforming ? (
            <EngineRecording peers={otherPerformers} roomTitle={room.title} isHost={isHost} userId={user?.id ?? null} />
          ) : (
            <PieceBoundary name="방송 녹음">
              <BroadcastRecording onOpenRecordings={() => setDialog('recordings')} />
            </PieceBoundary>
          )}
        </aside>

        <div className={styles.center}>
          {/* 가운데 칸은 줄 다섯 개짜리 grid다 — 경계의 안내도 그 조각의 줄 하나를 그대로 차지한다 */}
          <PieceBoundary name="믹서 머리줄" className={styles.pieceError}>
            <MixerHead tabs={mixer.canControl ? { tab: mixer.tab, onTab: mixer.setTab, listening: paListening } : null}>
              <ParticipationControl
                isPerformer={isPerforming}
                isHost={isHost}
                roomFull={performerCount >= MAX_PERFORMERS}
                performBusy={perform.performBusy}
                onBecomePerformer={perform.handleBecomePerformer}
                onBecomeViewer={perform.handleBecomeViewer}
                onStartAfterApproval={() => void perform.handleStartAfterApproval()}
                onOpenInstrumentChange={() => setDialog('instrumentChange')}
              />
            </MixerHead>
          </PieceBoundary>
          <div>
            <PieceBoundary name="믹서 안내 줄" className={styles.pieceError}>
              <ParticipationNotices isPerformer={isPerforming} isHost={isHost} freeJoin={room.free_join} />
              <EchoRequests />
              {mixer.tab === 'pa' ? <PaBar /> : <PaAwayNotice />}
            </PieceBoundary>
          </div>
          {/* 탭마다 경계를 따로 둔다 — 한쪽 믹서가 멈춰도 탭을 바꾸면 다른 쪽은 그대로 뜬다 */}
          <PieceBoundary key={mixer.tab} name="믹서" className={styles.pieceError}>
            {mixer.tab === 'pa' ? <PaStrips id={mixerPanelId('pa')} /> : <MixerStrips isHost={isHost} id={mixer.canControl ? mixerPanelId('monitor') : undefined} />}
          </PieceBoundary>
          <section className={styles.intro} aria-label="방 소개">
            <div className={styles.introBody}>
              <p className={styles.introMeta}>
                {room.genre || '기타'}, 방장 {hostNickname || '…'}
              </p>
              {room.description && <p className={styles.introText}>{room.description}</p>}
            </div>
          </section>
          <PieceBoundary name="오디오 상태 줄" className={styles.pieceError}>
            <AudioStatusBar isPerformer={isPerforming} isHost={isHost} hasAnyPerformer={performerCount > 0} peers={otherPerformers} />
          </PieceBoundary>
        </div>

        {/* 채팅 칸 자리(알림 줄이 붙는 곳)는 채팅이 멈춰도 남는다 */}
        <div ref={chatRef} className={styles.chat}>
          <PieceBoundary name="채팅" className={styles.pieceError}>
            <RoomChat className={styles.chatBody} draft={chatDraft} onDraftChange={setChatDraft} />
          </PieceBoundary>
        </div>
      </div>

      {copyNotice && (
        <p className={styles.toast} role="status">
          {copyNotice}
        </p>
      )}

      {dialog === 'info' && (
        <PieceBoundary name="방 정보" className={floating.floating} onClose={closeDialog}>
          <RoomInfoModal
            room={room}
            hostNickname={hostNickname}
            participantCount={peers.length + 1}
            isHost={isHost}
            getInstrumentUsage={getInstrumentUsage}
            onCopy={copyText}
            onSyncParticipants={handleSyncParticipants}
            onDeleteRoom={handleDeleteRoom}
            onClose={closeDialog}
          />
        </PieceBoundary>
      )}
      {settings.showRoomSettings && (
        <PieceBoundary name="방 설정" className={floating.floating} onClose={settings.closeRoomSettings}>
          <RoomSettingsModal room={room} form={settings} />
        </PieceBoundary>
      )}
      {perform.showInstrumentSelect && (
        <PieceBoundary name="악기 고르기" className={floating.floating} onClose={perform.closeInstrumentSelect}>
          <InstrumentSelectModal
            slots={room.instrument_slots}
            getInstrumentUsage={getInstrumentUsage}
            onSelect={(id) => void perform.handleSelectInstrument(id)}
            onClose={perform.closeInstrumentSelect}
          />
        </PieceBoundary>
      )}
      {dialog === 'instrumentChange' && (
        <PieceBoundary name="악기 바꾸기" className={floating.floating} onClose={closeDialog}>
          <InstrumentChangeModal
            slots={room.instrument_slots}
            myInstrument={myInstrument}
            getInstrumentUsage={getInstrumentUsage}
            onRequest={requestInstrumentChange}
            onClose={closeDialog}
          />
        </PieceBoundary>
      )}
      {dialog === 'recordings' && (
        <PieceBoundary name="녹음 목록" className={floating.floating} onClose={closeDialog}>
          <RecordingsModal recordings={recordings} onDelete={deleteRecording} onDownloaded={markRecordingDownloaded} onClose={closeDialog} />
        </PieceBoundary>
      )}
    </div>
  )
}
