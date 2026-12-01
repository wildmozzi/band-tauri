// 합주실 목록·방 만들기·내 합주실의 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버 없이 가짜 방으로 그린다
import { useState } from 'react'
import { CreateRoomView } from '../components/CreateRoomView'
import { MyRoomsDialog } from '../components/MyRoomsDialog'
import { RoomEditDialog } from '../components/RoomEditDialog'
import { RoomListView } from '../components/RoomListView'
import { filterRooms } from '../roomFilters'
import { useCreateRoomForm } from '../useCreateRoomForm'
import { useExpandedTags } from '../useExpandedTags'
import type { RoomListState } from '../useRoomList'
import { PREVIEW_MY_ROOMS, PREVIEW_ROOMS } from './previewRooms'

/** 목록의 상태 */
export type PreviewList = 'ready' | 'empty' | 'loading' | 'error'

const nothing = () => {}

/** 합주실 목록 화면. 장르 고르기와 태그 펼치기는 실제처럼 움직이고, 화면을 옮기는 버튼(내 합주실·새 합주실·방 코드 입장)은 아무 일도 하지 않는다 */
export function RoomListPreview({ list, signedIn }: { list: PreviewList; signedIn: boolean }) {
  const [filter, setFilter] = useState('all')
  const { expandedTags, toggleTagsExpanded } = useExpandedTags()
  const shown = list === 'empty' ? [] : PREVIEW_ROOMS
  const state: RoomListState = list === 'loading' || list === 'error' ? { status: list } : { status: 'ready', rooms: filterRooms(shown, filter), total: shown.length }
  return (
    <RoomListView
      list={state}
      filter={filter}
      onFilterChange={setFilter}
      onRetry={nothing}
      signedIn={signedIn}
      onOpenMyRooms={nothing}
      onCreateRoom={nothing}
      onJoinByCode={nothing}
      expandedTags={expandedTags}
      onToggleTags={toggleTagsExpanded}
    />
  )
}

/** 보내지 않고 기다리기만 한다('생성 중...' 모습) */
const neverCreated = () => new Promise<never>(nothing)
/** 서버가 거부한 모습 */
const rejected = () => Promise.reject(new Error('서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.'))

/** 방 만들기 화면. 입력과 검사는 실제 그대로이고, 제출은 서버로 가지 않는다 — 기다리거나(기본) 실패한다(fails) */
export function CreateRoomPreview({ fails }: { fails: boolean }) {
  const form = useCreateRoomForm(fails ? rejected : neverCreated)
  return <CreateRoomView form={{ ...form, cancel: nothing }} />
}

/** 내 합주실 대화상자. 설정·삭제·닫기는 아무 일도 하지 않는다 */
export function MyRoomsPreview({ list }: { list: PreviewList }) {
  const state = list === 'loading' || list === 'error' ? ({ status: list } as const) : ({ status: 'ready', rooms: list === 'empty' ? [] : PREVIEW_MY_ROOMS } as const)
  return <MyRoomsDialog list={state} savingRoomIds={[]} onRetry={nothing} onClose={nothing} onCreateRoom={nothing} onEdit={nothing} onDelete={nothing} />
}

/** 내 합주실에서 여는 방 설정. 입력과 검사는 실제 그대로이고 저장은 하지 않는다(사용자가 없다) */
export function RoomEditPreview() {
  return <RoomEditDialog room={PREVIEW_MY_ROOMS[0]} userId={undefined} onClose={nothing} />
}
