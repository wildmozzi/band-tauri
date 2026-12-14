import { useState } from 'react'
import { MyRoomsDialog } from './components/MyRoomsDialog'
import { RoomEditDialog } from './components/RoomEditDialog'
import type { MyRoom } from './roomModel'
import { useSavingRoomIds } from './queries'
import { useMyRooms } from './useMyRooms'

export interface MyRoomsProps {
  userId: string | undefined
  onClose: () => void
  onCreateRoom: () => void
}

/** 내 합주실 대화상자와 그 위에 뜨는 방 설정: 내 방 목록·삭제·편집 중인 방을 잇는다(목록 화면이 누를 때 받는 지연 묶음) */
export function MyRooms({ userId, onClose, onCreateRoom }: MyRoomsProps) {
  const { list, retry, deleteMyRoom } = useMyRooms(userId)
  const savingRoomIds = useSavingRoomIds()
  const [editingRoom, setEditingRoom] = useState<MyRoom | null>(null)

  return (
    <>
      <MyRoomsDialog list={list} savingRoomIds={savingRoomIds} onRetry={retry} onClose={onClose} onCreateRoom={onCreateRoom} onEdit={setEditingRoom} onDelete={deleteMyRoom} />
      {editingRoom && <RoomEditDialog room={editingRoom} userId={userId} onClose={() => setEditingRoom(null)} />}
    </>
  )
}
