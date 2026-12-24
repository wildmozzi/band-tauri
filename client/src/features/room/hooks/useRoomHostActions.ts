import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { isSupabaseConfigured } from '../../../shared/lib/supabaseClient'
import { forgetRoomDetail, useDeleteRoomMutation, useSyncParticipantsMutation } from '../../rooms'
import { showNotice, useAskConfirm } from '../../../shared/ui/notify'

/** 방장 전용: 참여자 수 새로고침(서버 기준 값 다시 읽기), 합주실 삭제 */
export function useRoomHostActions(opts: {
  roomId: string | undefined
  userId: string | undefined
  isHost: boolean
  peerCount: number
  leaveRoom: () => void
}) {
  const { roomId, userId, isHost, peerCount, leaveRoom } = opts
  // 합주실 화면이 내려가면(강퇴·세션 종료로 이동) 열린 삭제 확인은 취소로 닫힌다 — 내려간 화면의 삭제·이동이 나중에 실행되지 않는다
  const askConfirm = useAskConfirm()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const syncParticipants = useSyncParticipantsMutation()
  const deleteRoom = useDeleteRoomMutation()

  // 참여자 수 새로고침 (방장만 가능). 참여자 수는 서버가 WebSocket 접속 수로 기록한다 — 그 값을 다시 읽는다
  const handleSyncParticipants = async () => {
    if (!isHost || !roomId || !isSupabaseConfigured()) return

    try {
      const count = await syncParticipants.mutateAsync({ roomId })
      console.log(`[SYNC] Participant count from server: ${count} (connected peers + me: ${peerCount + 1})`)
      showNotice(`서버 기준 참여자 수: ${count}명`, 'info')
    } catch (err) {
      console.error('[SYNC] Failed to sync participants:', err)
      showNotice('참여자 수를 불러오지 못했습니다.', 'bad')
    }
  }

  // 방 삭제 (방장만 가능)
  const handleDeleteRoom = async () => {
    if (!isHost || !roomId || !isSupabaseConfigured()) return

    const confirmed = await askConfirm({ title: '이 합주실을 삭제할까요?', message: '삭제하면 되돌릴 수 없습니다.', confirmLabel: '삭제', danger: true })
    if (!confirmed) return

    try {
      // 방장 본인만 삭제 가능 (host_id 조건)
      await deleteRoom.mutateAsync({ roomId, userId: userId! })

      leaveRoom()
      navigate('/rooms')
      // 상세 캐시 제거 — 이 화면이 내려간 뒤에 지운다 (마운트 중에 지우면 지운 방을 다시 조회한다)
      forgetRoomDetail(qc, roomId)
    } catch (err) {
      console.error('Failed to delete room:', err)
      showNotice('합주실 삭제에 실패했습니다.', 'bad')
    }
  }

  return { handleSyncParticipants, handleDeleteRoom }
}
