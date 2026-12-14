import { useContext } from 'react'
import { RoomRuntimeContext } from '../../state/roomHooks'
import type { RoomSnapshot } from '../../state/roomSessionStore'
import { useRoomSelector } from '../../state/useRoomSelector'

const selectSignOutRecordings = (s: RoomSnapshot) => ({ recordings: s.recording.recordings, isRecording: s.recording.isRecording })

/**
 * 로그아웃 확인 창: 녹음 목록·녹음 중 여부와, 로그아웃 전에 녹음을 멈추는 명령 (녹음 시간 1s 틱에는 다시 그리지 않는다).
 * 확인 창 묶음(지연 로드)에만 실린다 — 첫 화면 JS 예산(e2e/bundle-budget)
 */
export function useSignOutRecordings() {
  const runtime = useContext(RoomRuntimeContext)
  if (!runtime) throw new Error('합주실 상태 훅은 RoomProvider 안에서만 쓸 수 있습니다')
  const { store, actions } = runtime
  const r = useRoomSelector(store, selectSignOutRecordings)
  return {
    ...r,
    deleteRecording: actions.deleteRecording,
    markRecordingDownloaded: actions.markRecordingDownloaded,
    stopRecording: actions.stopRecording,
  }
}
