import { useEffect, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { useRoomConnection } from './state/roomHooks'
import { isNativeApp } from '../../native/engineApi'
import { reconnectBannerKind } from './state/reconnectBanner'
import { useRoomDetailData } from './hooks/useRoomDetailData'
import { useRoomPresence } from './hooks/useRoomPresence'
import { loadUiFonts, UiButton } from '../../shared/ui/kit/core'
import { EntryState, RoomPasswordGate } from './components/RoomEntry'
import { DesktopRoom } from './components/desktop/desktopRoomLoader'
import { SpectatorRoom } from './components/spectator/SpectatorRoom'

/**
 * 합주실 화면의 입구: 방 정보를 불러오고 입장시킨 뒤(불러오는 중·연결 중·비밀번호·정원 초과 안내 포함) 화면을 고른다.
 * 데스크톱 앱은 연주 화면(components/desktop/DesktopRoom, 지연 묶음), 웹은 관람 화면(components/spectator/SpectatorRoom).
 * 서버 상태(방 상세·방장 닉네임)는 features/rooms·auth의 query 훅, 실시간 상태(시그널링·엔진·믹서·채팅)는
 * state/RoomProvider(RoomSessionStore)가 갖고 화면은 state/roomHooks의 선택 구독 훅으로 읽는다.
 */
export function RoomDetail() {
  const { roomId } = useParams<{ roomId: string }>()
  const { user } = useAuth()
  const navigate = useNavigate()
  const { signalStatus, currentRoomId, joinError, submitRoomPassword, retryJoin, leaveRoom, isRoomHost } = useRoomConnection()

  const { room, loading, hostNickname, loadError, notFound, retry } = useRoomDetailData(roomId)
  useRoomPresence(roomId, room, notFound)

  // 입장 전 안내도 새 부품으로 그린다 — 글꼴은 이 화면이 뜰 때 받기 시작한다(kit/core는 스스로 받지 않는다)
  useEffect(() => void loadUiFonts(), [])

  // 비밀번호 입장
  const [passwordInput, setPasswordInput] = useState('')

  // 방장 여부 (UI 표시용. 실제 권한은 서버가 auth 토큰과 DB로 판정한다)
  const isHost = isRoomHost || !!(user && room?.host_id === user.id)

  // 비밀번호 입력 후 입장
  const handleSubmitPassword = (e: React.FormEvent) => {
    e.preventDefault()
    const pw = passwordInput
    if (!pw) return
    submitRoomPassword(pw)
    setPasswordInput('')
  }

  // 퇴장
  const handleLeave = () => {
    leaveRoom()
    navigate('/rooms')
  }

  if (loading) {
    return <EntryState busy>합주실 정보를 불러오는 중…</EntryState>
  }

  if (!room) {
    if (!loadError) return null
    return (
      <EntryState
        alert
        actions={
          <>
            <UiButton touch onClick={() => navigate('/rooms')}>
              목록으로
            </UiButton>
            <UiButton touch variant="primary" onClick={retry}>
              다시 시도
            </UiButton>
          </>
        }
      >
        합주실 정보를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.
      </EntryState>
    )
  }

  // 방 안에서 끊긴 경우(재연결 중·포기)는 화면을 그대로 두고 상단 띠(ReconnectBanner)로 알린다 (P1-15b).
  // 아래 전체 화면 안내는 방에 들어가기 전의 첫 연결에만 쓴다
  const inRoomDisconnect = reconnectBannerKind({ signalStatus, currentRoomId }) !== 'none'

  if (signalStatus === 'connecting' && !inRoomDisconnect) {
    return <EntryState busy>서버에 연결 중...</EntryState>
  }

  if (signalStatus === 'error' && !inRoomDisconnect) {
    return (
      <EntryState
        alert
        actions={
          <UiButton touch variant="primary" onClick={() => window.location.reload()}>
            다시 시도
          </UiButton>
        }
      >
        시그널링 서버 연결에 실패했습니다.
      </EntryState>
    )
  }

  // 재연결 포기 상태로 방 밖에 있음 (방 안이면 띠의 "다시 입장"이 새로고침 없이 처리한다)
  if (signalStatus === 'gave-up' && !inRoomDisconnect) {
    return (
      <EntryState
        alert
        actions={
          <UiButton touch variant="primary" onClick={() => window.location.reload()}>
            다시 입장
          </UiButton>
        }
      >
        연결이 끊겼습니다. 다시 입장해 주세요.
      </EntryState>
    )
  }

  // 비밀번호 방 입장 (방장은 서버가 묻지 않는다) / 정원 초과 안내
  if (joinError) {
    return (
      <RoomPasswordGate
        title={room.title}
        joinError={joinError}
        passwordInput={passwordInput}
        onPasswordInput={setPasswordInput}
        onSubmit={handleSubmitPassword}
        onRetry={retryJoin}
        onLeave={handleLeave}
      />
    )
  }

  const Screen = isNativeApp() ? DesktopRoom : SpectatorRoom
  return <Screen room={room} hostNickname={hostNickname} isHost={isHost} onLeave={handleLeave} />
}
