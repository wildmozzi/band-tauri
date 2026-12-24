import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { uiText } from '../../../../shared/ui/kit'
import { cx } from '../../../../shared/ui/cx'
import { useHideAppChrome } from '../../../../shared/lib/appChrome'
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
import styles from './DesktopRoom.module.css'

type Dialog = 'info' | 'recordings' | 'instrumentChange'

/**
 * 데스크톱 앱 합주실 화면(B8): 창 하나에 머리글 / 왼쪽 메트로놈·녹음 / 가운데 세로 믹서 + 방 소개 + 상태 줄 / 오른쪽 채팅.
 * 창 전체를 쓰므로 앱 내비게이션·바닥글은 숨긴다. 세션 상태는 state/roomHooks의 선택 구독 훅으로 읽고, 입장·연주 전환 흐름은 hooks/가 갖는다.
 * 연주 중에만 그리는 조각(내 채널·메트로놈·엔진 녹음·엔진 진단)은 performerUi 지연 묶음에서 온다.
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
  const chatRef = useRef<HTMLElement>(null)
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
      <ReconnectBanner />
      <DeviceNoticeBanner />
      <AudioFallbackBanner />

      <RoomHeader
        title={room.title}
        performerCount={performerCount}
        viewerCount={Math.max(0, peers.length + 1 - performerCount)}
        requests={isHost && <RequestsPopover />}
        isHost={isHost}
        onBack={() => navigate('/rooms')}
        onOpenInfo={() => setDialog('info')}
        onOpenSettings={settings.openRoomSettings}
        onOpenAudioSettings={() => window.dispatchEvent(new CustomEvent(OPEN_AUDIO_SETTINGS_EVENT))}
        onLeave={onLeave}
      />

      <div className={styles.body}>
        <aside className={styles.side} aria-label="메트로놈과 녹음">
          {isPerforming ? <MetronomeSection isHost={isHost} /> : <p className={styles.sideHint}>연주에 참여하면 메트로놈과 멀티트랙 녹음을 쓸 수 있어요.</p>}
          {/* 음원 함께 재생(P2-38): 연주 중에만 */}
          {isPerforming && <BackingSection />}
          {/* 녹음: 연주 중이면 엔진 멀티트랙(P2-4), 관람 중이면 듣고 있는 방송 믹스 */}
          {isPerforming ? (
            <EngineRecording peers={otherPerformers} roomTitle={room.title} isHost={isHost} userId={user?.id ?? null} />
          ) : (
            <BroadcastRecording onOpenRecordings={() => setDialog('recordings')} />
          )}
        </aside>

        <div className={styles.center}>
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
          <div>
            <ParticipationNotices isPerformer={isPerforming} isHost={isHost} freeJoin={room.free_join} />
            <EchoRequests />
            {mixer.tab === 'pa' ? <PaBar /> : <PaAwayNotice />}
          </div>
          {mixer.tab === 'pa' ? <PaStrips id={mixerPanelId('pa')} /> : <MixerStrips isHost={isHost} id={mixer.canControl ? mixerPanelId('monitor') : undefined} />}
          <section className={styles.intro} aria-label="방 소개">
            <div className={styles.introBody}>
              <p className={styles.introMeta}>
                {room.genre || '기타'}, 방장 {hostNickname || '…'}
              </p>
              {room.description && <p className={styles.introText}>{room.description}</p>}
            </div>
          </section>
          <AudioStatusBar isPerformer={isPerforming} isHost={isHost} hasAnyPerformer={performerCount > 0} peers={otherPerformers} />
        </div>

        <RoomChat rootRef={chatRef} className={styles.chat} draft={chatDraft} onDraftChange={setChatDraft} />
      </div>

      {copyNotice && (
        <p className={styles.toast} role="status">
          {copyNotice}
        </p>
      )}

      {dialog === 'info' && (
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
      )}
      {settings.showRoomSettings && <RoomSettingsModal room={room} form={settings} />}
      {perform.showInstrumentSelect && (
        <InstrumentSelectModal
          slots={room.instrument_slots}
          getInstrumentUsage={getInstrumentUsage}
          onSelect={(id) => void perform.handleSelectInstrument(id)}
          onClose={perform.closeInstrumentSelect}
        />
      )}
      {dialog === 'instrumentChange' && (
        <InstrumentChangeModal
          slots={room.instrument_slots}
          myInstrument={myInstrument}
          getInstrumentUsage={getInstrumentUsage}
          onRequest={requestInstrumentChange}
          onClose={closeDialog}
        />
      )}
      {dialog === 'recordings' && <RecordingsModal recordings={recordings} onDelete={deleteRecording} onDownloaded={markRecordingDownloaded} onClose={closeDialog} />}
    </div>
  )
}
