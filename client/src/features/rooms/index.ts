// features/rooms 공개 API — 방 카탈로그(목록·만들기·조회/수정)와 입장 규칙. 다른 기능·app은 이 파일로만 import한다(docs/frontend-architecture.md).
export { CreateRoom } from './CreateRoom'
export { Rooms } from './Rooms'
export {
  forgetRoomDetail,
  patchRoomDetailCache,
  roomKeys,
  RoomNotFoundError,
  useDeleteRoomMutation,
  useRoomDetailQuery,
  useRoomTitle,
  useSyncParticipantsMutation,
  useUpdateRoomMutation,
} from './queries'
export {
  describeJoinError,
  forgetRoomPassword,
  inviteLink,
  joinErrorFromSignal,
  joinErrorStopsSession,
  isRetryableJoinError,
  recallRoomPassword,
  rememberRoomPassword,
  validateRoomPasswordInput,
} from './roomAccess'
export type { JoinError } from './roomAccess'
export { setRoomPassword } from './roomApi'
export {
  AVAILABLE_INSTRUMENTS,
  buildRoomUpdate,
  COMMON_TAGS,
  effectiveRoomCapacity,
  GENRES,
  instrumentsNotInSlots,
  MAX_PARTICIPANTS_HINT,
  MAX_PARTICIPANTS_LABEL,
  maxParticipantOptionsFor,
  maxParticipantsOptionLabel,
  ROOM_CAPACITY_MAX,
  setSlotCount,
  toggleTag,
  totalSlotCount,
} from './roomModel'
export type { DetailRoom, InstrumentSlot } from './roomModel'
// 합주실 목록 화면의 모양과 그 화면이 쓰는 장르 거르기·태그 펼치기 — 앱 틀 미리보기(/dev/shell)가 서버 없이 그린다
export { RoomListView } from './components/RoomListView'
export { filterRooms } from './roomFilters'
export { useExpandedTags } from './useExpandedTags'
export type { RoomListState } from './useRoomList'
/** 미리보기용 가짜 방(개발 서버·e2e 빌드의 /dev/shell에서만 부른다 — 운영 빌드에는 묶음이 생기지 않는다) */
export const loadPreviewRooms = () => import('./dev/previewRooms')
