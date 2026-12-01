import { useEffect, useId, type MouseEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon, IconButton, loadUiFonts, StatusDot, uiFocusRing, uiText } from '../../../shared/ui/kit/core'
import { cx } from '../../../shared/ui/cx'
import { useRoomConnection, useRoomPerform, useRoomMixer, useMiniPlayer, useReconnectBanner, type ReconnectBannerKind, type RtcStatus } from '../state/roomHooks'
import { describeJoinError, useRoomTitle, type JoinError } from '../../rooms'
import { RTC_STATUS_TEXT } from '../roomDetailModel'
import styles from './FloatingMiniPlayer.module.css'

const RTC_DOT = { idle: 'warn', connecting: 'warn', live: 'ok', error: 'bad' } satisfies Record<RtcStatus, 'ok' | 'warn' | 'bad'>

type ShownSignalKind = Exclude<ReconnectBannerKind, 'none'>
/** 상태 점 문구·툴팁. 미니 플레이어를 누르면 합주실로 돌아갈 뿐이고, 다시 입장은 합주실 상단 띠에서 한다 */
const MINI_SIGNAL_LABEL: Record<ShownSignalKind, string> = {
  reconnecting: '재연결 중',
  'gave-up': '연결 끊김',
  replaced: '다른 곳에서 입장',
}
const MINI_SIGNAL_TITLE: Record<ShownSignalKind, string> = {
  reconnecting: '서버에 다시 연결하는 중 — 눌러서 합주실로 돌아가기',
  'gave-up': '서버 연결이 끊겼습니다 — 눌러서 합주실로 돌아가기',
  replaced: '다른 창이나 기기에서 이 합주실에 들어왔습니다 — 눌러서 합주실로 돌아가기',
}

interface MiniSignal {
  kind: ShownSignalKind
  role: 'status' | 'alert'
  label: string
  title: string
}

/** 재연결은 됐지만 다시 입장하지 못했다(방 종료·정원·비밀번호): 세션이 없는데 있는 것처럼 보이지 않게 알린다 */
function joinErrorSignal(e: JoinError): MiniSignal {
  const title = `${describeJoinError(e)} — 눌러서 합주실로 돌아가기`
  if (e.autoRetry) return { kind: 'reconnecting', role: 'status', label: '다시 입장 중', title }
  return { kind: 'gave-up', role: 'alert', label: e.code === 'room-not-found' ? '합주실 종료됨' : '입장하지 못함', title }
}

/**
 * 미니 플레이어: 합주실에서 다른 화면으로 나가 있는 동안 화면 오른쪽 아래에 떠서 어느 방의 세션이 이어지고 있는지 보이고(방 이름·수신 상태·인원),
 * 음소거·모니터(연주 중)·나가기를 할 수 있다. 빈 곳을 누르거나 "합주실로 돌아가기"로 돌아간다.
 * 휴대폰(폭 480px 이하)에서는 화면 아래에 가로로 꽉 차고 버튼이 44px이다. 업데이트 알림이 떠 있으면 그 위로 올라간다(--ui-bottom-notice).
 */
export function FloatingMiniPlayer() {
  const navigate = useNavigate()
  const { currentRoomId, peers, clientId, joinError } = useRoomConnection()
  const { peerInstruments, myInstrument, isPerforming, isMonitoringEnabled, monitorGain, setMonitor } = useRoomPerform()
  const { rtcStatus, rtcError, masterMuted, toggleMasterMute } = useRoomMixer()
  const { isMiniPlayerMode, returnToRoom, exitMiniPlayerMode } = useMiniPlayer()
  // 시그널링 재연결 중·포기·밀려남 (P1-15b). 클릭하면 합주실로 돌아가 띠에서 자세한 안내와 "다시 입장"을 본다
  const { kind: signalBanner } = useReconnectBanner()
  const shown = isMiniPlayerMode && !!currentRoomId
  // 세션 저장소가 아니라 방 화면과 같은 방 상세 캐시에서 읽는다(방 화면이 받아 둔 값, 이름 변경이 그대로 온다)
  const roomTitle = useRoomTitle(shown ? currentRoomId : undefined)
  const titleId = useId()
  // 새 부품 글꼴은 처음 보일 때 받기 시작한다(kit/core는 스스로 받지 않는다)
  useEffect(() => {
    if (shown) void loadUiFonts()
  }, [shown])

  if (!shown) return null

  const remotePerformers = Object.keys(peerInstruments).filter((peerId) => peerId !== clientId).length
  const performerCount = (isPerforming && myInstrument ? 1 : 0) + remotePerformers

  const signal: MiniSignal | null =
    signalBanner !== 'none'
      ? {
          kind: signalBanner,
          role: signalBanner === 'reconnecting' ? 'status' : 'alert',
          label: MINI_SIGNAL_LABEL[signalBanner],
          title: MINI_SIGNAL_TITLE[signalBanner],
        }
      : joinError
        ? joinErrorSignal(joinError)
        : null

  const handleReturnToRoom = () => {
    const roomId = returnToRoom()
    if (!roomId) return
    const path = `/rooms/${roomId}`
    // 화면은 전환(transition)이 끝나야 바뀌므로 그 사이 또 누를 수 있다: 이미 그리로 가는 중이면 기록을 겹쳐 쌓지 않는다
    if (window.location.pathname !== path) navigate(path)
  }
  /** 버튼은 돌아가기(바깥 영역의 클릭)를 일으키지 않는다 */
  const only = (action: () => void) => (e: MouseEvent) => {
    e.stopPropagation()
    action()
  }

  return (
    // 이름 있는 영역. 빈 곳 클릭은 마우스용 지름길이고, 키보드·스크린리더는 아래 "합주실로 돌아가기" 버튼을 쓴다
    <section className={cx(uiText, styles.mini)} aria-label="미니 플레이어" onClick={handleReturnToRoom}>
      {/* 방 이름·상태·인원은 한 덩이다 — 좁으면 이 안에서 줄을 바꾸고, 버튼은 늘 오른쪽 한 줄에 있다 */}
      <div className={styles.info}>
        {/* 길면 화면에서만 말줄임한다 — 글 자체와 도움말은 전체 이름이다 */}
        {roomTitle && (
          <div id={titleId} className={styles.title} title={roomTitle}>
            {roomTitle}
          </div>
        )}
        <div className={styles.line}>
          <div className={styles.status}>
            <span data-status={rtcStatus} title={rtcStatus === 'error' ? (rtcError ?? undefined) : undefined}>
              <StatusDot status={RTC_DOT[rtcStatus]}>{RTC_STATUS_TEXT[rtcStatus]}</StatusDot>
            </span>
            {signal && (
              <span className={styles.signal} role={signal.role} title={signal.title} data-kind={signal.kind}>
                <StatusDot status={signal.kind === 'reconnecting' ? 'warn' : 'bad'}>{signal.label}</StatusDot>
              </span>
            )}
          </div>

          <div className={styles.counts}>
            <span className={styles.count} title={`연주자 ${performerCount}명`}>
              <Icon name="mic" label="연주자" />
              {performerCount}
            </span>
            <span className={styles.count} title={`방에 있는 사람 ${peers.length + 1}명`}>
              <Icon name="users" label="방에 있는 사람" />
              {peers.length + 1}
            </span>
          </div>
        </div>
      </div>

      <div className={styles.controls}>
        {/* 모니터링(내 소리 듣기) — 앱에서 연주 중일 때만 */}
        {isPerforming && (
          <IconButton
            touch
            icon="headphones"
            variant={isMonitoringEnabled ? 'secondary' : 'ghost'}
            className={isMonitoringEnabled ? undefined : styles.off}
            aria-label={isMonitoringEnabled ? '모니터링 끄기' : '모니터링 켜기'}
            onClick={only(() => setMonitor(!isMonitoringEnabled, monitorGain))}
          />
        )}
        <IconButton touch icon={masterMuted ? 'mute' : 'volume'} aria-label={masterMuted ? '음소거 해제' : '음소거'} onClick={only(toggleMasterMute)} />
        <IconButton touch icon="leave" aria-label="합주실 나가기" onClick={only(exitMiniPlayerMode)} />
      </div>

      {/* 돌아가기: 마우스를 올리거나 포커스가 오면 보인다 (클릭은 바깥 영역으로 올라가 한 번만 처리된다) */}
      <button type="button" className={cx(uiFocusRing, styles.hint)} aria-describedby={roomTitle ? titleId : undefined}>
        합주실로 돌아가기
      </button>
    </section>
  )
}
