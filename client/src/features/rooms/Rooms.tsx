import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { RoomListView } from './components/RoomListView'
import { MyRooms, preloadRoomScreens } from './lazyScreens'
import { useExpandedTags } from './useExpandedTags'
import { useRoomList } from './useRoomList'

/** 목록을 처음 그리는 것과 겹치지 않게 조금 뒤에 받는다 */
export const SCREEN_PRELOAD_DELAY_MS = 2000

/** 합주실 목록 화면: 목록 데이터·화면 이동·내 합주실 대화상자를 잇는다(모양은 components/RoomListView) */
export function Rooms() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const { list, filter, setFilter, retry } = useRoomList()
  const { expandedTags, toggleTagsExpanded } = useExpandedTags()
  const [showMyRooms, setShowMyRooms] = useState(false)
  const signedIn = user != null

  // 내 합주실·방 만들기(로그인해야 쓴다)는 한가할 때 미리 받는다 — 누르면 바로 열리게
  useEffect(() => {
    if (!signedIn) return
    const timer = setTimeout(preloadRoomScreens, SCREEN_PRELOAD_DELAY_MS)
    return () => clearTimeout(timer)
  }, [signedIn])

  // 내 합주실·방 만들기는 로그인해야 쓴다 — 로그인 화면으로 보내고 돌아올 곳을 넘긴다
  const handleOpenMyRooms = () => {
    if (!signedIn) {
      navigate('/auth', { state: { from: '/rooms' } })
      return
    }
    setShowMyRooms(true)
  }

  const handleCreateRoom = () => {
    if (!signedIn) {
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
        signedIn={signedIn}
        onOpenMyRooms={handleOpenMyRooms}
        onCreateRoom={handleCreateRoom}
        onJoinByCode={(roomId) => navigate(`/rooms/${roomId}`)}
        expandedTags={expandedTags}
        onToggleTags={toggleTagsExpanded}
      />
      {showMyRooms && <MyRooms userId={user?.id} onClose={() => setShowMyRooms(false)} onCreateRoom={handleCreateRoom} />}
    </>
  )
}
