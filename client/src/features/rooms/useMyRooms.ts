import { useEffect } from 'react'
import { isSupabaseConfigured } from '../../shared/lib/supabaseClient'
import { useDeleteRoomMutation, useMyRoomsQuery } from './queries'
import type { MyRoom } from './roomModel'
import { showNotice, useAskConfirm } from '../../shared/ui/notify'

/** 내 합주실 대화상자가 그릴 것: 불러오는 중 · 실패(받은 목록 없음) · 받은 목록 */
export type MyRoomsState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rooms: MyRoom[] }

/** 내가 만든 합주실 목록 조회·삭제. 대화상자를 열 때마다(마운트) 서버에서 다시 읽는다 */
export function useMyRooms(userId: string | undefined) {
  const { data, error, isFetching, refetch } = useMyRoomsQuery(userId)
  const deleteRoom = useDeleteRoomMutation()
  // 내 합주실 창이 닫히면 열린 삭제 확인도 취소로 닫힌다
  const askConfirm = useAskConfirm()

  useEffect(() => {
    if (error) console.error('Failed to fetch my rooms:', error)
  }, [error])

  const deleteMyRoom = async (roomId: string) => {
    if (!isSupabaseConfigured() || !userId) return
    if (!(await askConfirm({ title: '이 합주실을 삭제할까요?', message: '삭제하면 되돌릴 수 없습니다.', confirmLabel: '삭제', danger: true }))) return

    try {
      // 성공하면 캐시에서 제거된다
      await deleteRoom.mutateAsync({ roomId, userId })
    } catch (err) {
      console.error('Failed to delete room:', err)
      showNotice('삭제에 실패했습니다.', 'bad')
    }
  }

  // 한 번도 못 받고 실패한 것은 빈 목록("아직 만든 합주실이 없습니다")과 구분한다. 설정이 없거나 로그인 전이면(쿼리 비활성) 빈 목록
  const list: MyRoomsState = isFetching
    ? { status: 'loading' }
    : error && !data
      ? { status: 'error' }
      : { status: 'ready', rooms: data ?? [] }

  return { list, retry: () => void refetch(), deleteMyRoom }
}
