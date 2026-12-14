import { useEffect, useLayoutEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../auth'
import { useRoomConnection, useMiniPlayer } from '../state/roomHooks'
import { recallRoomPassword } from '../../rooms'
import type { DetailRoom } from '../roomDetailModel'

/**
 * 방 입장/이탈 수명주기.
 * - 시그널링 연결 후 자동 joinRoom (같은 방에 이미 연결돼 있으면 미니 플레이어만 해제)
 * - 페이지를 떠나면: 입장 완료 전이면 퇴장, 입장했으면 미니 플레이어로 전환
 * - 이 화면이 떠 있는 동안 미니 플레이어는 없다: 그리기 전(layout effect)에 끈다
 * - 로그아웃·계정 전환(다른 탭 포함)이면 세션은 이미 끝났으므로(useSignaling onIdentityLost) 홈으로 나간다
 * - 방이 없어졌다고 조회되면(notFound — 화면은 목록으로 이동): 서버에 다시 물어(confirmRoomGone — join) 없다고 하면 퇴장한다.
 *   돌아갈 화면이 없는 세션을 미니 플레이어로 남기지 않되, 조회만 보고 살아 있는 합주를 끊지 않는다(P2-34 ①)
 */
export function useRoomPresence(roomId: string | undefined, room: DetailRoom | null, notFound = false) {
  const { user, loading: authLoading } = useAuth()
  const { signalStatus, joinRoom, roomJoined, leaveRoom, confirmRoomGone, ensureSignaling, currentRoomId: contextRoomId } = useRoomConnection()
  const { enterMiniPlayerMode, clearMiniPlayerMode } = useMiniPlayer()
  const navigate = useNavigate()
  const hasJoinedRef = useRef(false)

  // clearMiniPlayerMode를 ref로 저장 (의존성 문제 방지)
  const clearMiniPlayerModeRef = useRef(clearMiniPlayerMode)
  useEffect(() => {
    clearMiniPlayerModeRef.current = clearMiniPlayerMode
  }, [clearMiniPlayerMode])

  // 그린 뒤(passive effect)에 끄면 합주실 위에 미니 플레이어가 잠깐 겹쳐 보인다 (느린 기기에서는 눈에 띈다)
  useLayoutEffect(() => {
    clearMiniPlayerModeRef.current()
  }, [roomId])

  const prevUserIdRef = useRef<string | null>(null)
  const userId = user?.id ?? null
  useEffect(() => {
    const prev = prevUserIdRef.current
    prevUserIdRef.current = userId
    if (prev !== null && prev !== userId) navigate('/', { replace: true })
  }, [userId, navigate])

  // 방 입장 시 자동으로 joinRoom 호출
  useEffect(() => {
    // 이미 같은 방에 연결되어 있으면 (미니 플레이어에서 돌아온 경우 등) joinRoom 불필요. 이 화면이 떠 있는 동안 미니 플레이어는 없다
    // (StrictMode의 정리→재실행으로 켜진 것도 여기서 다시 끈다)
    if (contextRoomId === roomId) {
      hasJoinedRef.current = true
      clearMiniPlayerModeRef.current()
      return
    }

    // 다른 방에 연결되어 있으면 먼저 나가기 (미니 플레이어 모드도 해제됨)
    if (contextRoomId && contextRoomId !== roomId) {
      console.log('[ROOM] Connected to different room, leaving first:', contextRoomId.slice(0, 8))
      leaveRoom()
      hasJoinedRef.current = false
    }

    // 입장은 인증 로딩이 끝날 때까지 대기 (isHost 정확히 계산하기 위해). 위의 퇴장·미니 플레이어 해제는 기다리지 않는다
    if (authLoading) return

    // 방 밖에서 끊긴 채(방 밖 닫힘은 자동 재연결하지 않음) 들어왔으면 다시 연다. 연결되면 이 effect가 다시 돌아 입장한다
    if (room && roomId && !hasJoinedRef.current && (signalStatus === 'idle' || signalStatus === 'gave-up' || signalStatus === 'replaced')) {
      ensureSignaling()
      return
    }

    if (room && roomId && signalStatus === 'connected' && !hasJoinedRef.current) {
      hasJoinedRef.current = true
      // isHost를 여기서 다시 계산 (최신 user 상태 반영)
      const hostFlag = user && room.host_id === user.id
      // 비밀번호 방: 이번 세션에서 입력했던 비밀번호로 먼저 시도 (틀리면 서버가 다시 묻는다)
      joinRoom(roomId, hostFlag || false, hostFlag ? null : recallRoomPassword(roomId))
      console.log('[ROOM] Joining room with isHost:', hostFlag, 'user:', user?.id, 'host_id:', room.host_id)
      // 참여자 수 동기화는 room-state 수신 후 peers 변경 시 자동으로 처리됨
    }
  }, [room, roomId, signalStatus, authLoading, user, joinRoom, leaveRoom, ensureSignaling, contextRoomId])

  // 방이 없어졌다고 조회됨(삭제): 서버는 방 안 연결에 알리지 않으므로 여기서 서버에 다시 묻고, 서버도 없다고 하면 떠난다
  useEffect(() => {
    if (notFound && roomId && contextRoomId === roomId) confirmRoomGone(roomId)
  }, [notFound, roomId, contextRoomId, confirmRoomGone])

  // 함수들을 ref로 저장 (의존성 문제 방지)
  const leaveRoomRef = useRef(leaveRoom)
  const enterMiniPlayerModeRef = useRef(enterMiniPlayerMode)
  const roomJoinedRef = useRef(roomJoined)
  roomJoinedRef.current = roomJoined
  useEffect(() => {
    leaveRoomRef.current = leaveRoom
    enterMiniPlayerModeRef.current = enterMiniPlayerMode
  }, [leaveRoom, enterMiniPlayerMode])

  // 페이지 이탈 시 cleanup - 미니 플레이어 모드로 전환 (방에서 완전히 나가지 않음)
  useEffect(() => {
    if (!roomId) return

    // cleanup: 컴포넌트 언마운트 시
    return () => {
      if (hasJoinedRef.current && !roomJoinedRef.current) {
        // 서버가 아직 입장시키지 않음(비밀번호 화면 등): 미니 플레이어 대신 퇴장
        console.log('[CLEANUP] Page leaving before join completed, leaving:', roomId.slice(0, 8))
        hasJoinedRef.current = false
        leaveRoomRef.current()
      } else if (hasJoinedRef.current) {
        // hasJoinedRef는 유지 (미니 플레이어에서 돌아올 때 재사용)
        console.log('[CLEANUP] Page leaving, entering mini player mode:', roomId.slice(0, 8))
        // leaveRoom 대신 미니 플레이어 모드로 전환
        enterMiniPlayerModeRef.current()
      }
    }
  }, [roomId])
}
