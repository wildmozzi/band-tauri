import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { RoomListView } from './components/RoomListView'
import { MyRoomsModal } from './MyRoomsModal'
import { RoomEditModal } from './RoomEditModal'
import { useExpandedTags } from './useExpandedTags'
import { useMyRooms } from './useMyRooms'
import { useRoomEditor } from './useRoomEditor'
import { useRoomList } from './useRoomList'

/** 합주실 목록 화면: 목록 데이터·화면 이동·내 합주실 대화상자를 잇는다(모양은 components/RoomListView) */
export function Rooms() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { list, filter, setFilter, retry } = useRoomList()
  const { myRooms, myRoomsLoading, myRoomsError, fetchMyRooms, deleteMyRoom, patchMyRoom } = useMyRooms(user?.id)
  const editor = useRoomEditor(user?.id, patchMyRoom)
  const { expandedTags, toggleTagsExpanded } = useExpandedTags()
  const [showMyRooms, setShowMyRooms] = useState(false)

  // 내 합주실·방 만들기는 로그인해야 쓴다 — 로그인 화면으로 보내고 돌아올 곳을 넘긴다
  const handleOpenMyRooms = () => {
    if (!user) {
      navigate('/auth', { state: { from: '/rooms' } })
      return
    }
    setShowMyRooms(true)
    fetchMyRooms()
  }

  const handleCreateRoom = () => {
    if (!user) {
      navigate('/auth', { state: { from: '/rooms/create' } })
      return
    }
    navigate('/rooms/create')
  }

  return (
    <>
      <RoomListView
        list={list}
        filter={filter}
        onFilterChange={setFilter}
        onRetry={retry}
        signedIn={user != null}
        onOpenMyRooms={handleOpenMyRooms}
        onCreateRoom={handleCreateRoom}
        onJoinByCode={(roomId) => navigate(`/rooms/${roomId}`)}
        expandedTags={expandedTags}
        onToggleTags={toggleTagsExpanded}
      />

      {/* 대화상자는 아직 옛 모양이다 — 새 화면의 글꼴·글자색을 물려받지 않게 화면 바깥에 그린다(다음 단계에서 옮긴다) */}
      {showMyRooms && (
        <MyRoomsModal
          myRooms={myRooms}
          loading={myRoomsLoading}
          loadError={myRoomsError}
          onRetry={() => { void fetchMyRooms() }}
          expandedTags={expandedTags}
          onToggleTags={toggleTagsExpanded}
          onClose={() => setShowMyRooms(false)}
          onCreateRoom={handleCreateRoom}
          onEnter={(roomId) => navigate(`/rooms/${roomId}`)}
          onEdit={editor.openEditor}
          onDelete={deleteMyRoom}
        />
      )}
      {editor.editingRoom && <RoomEditModal editor={editor} />}
    </>
  )
}
