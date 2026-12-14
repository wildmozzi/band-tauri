// features/rooms 공개 API — 방 카탈로그(목록·만들기·조회/수정)와 입장 규칙. 다른 기능·app은 이 파일로만 import한다(docs/frontend-architecture.md).
export { CreateRoom } from './lazyScreens'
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
  forgetAllRoomPasswords,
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
  effectiveRoomCapacity,
  NEW_ROOM_FIELDS,
  ROOM_CAPACITY_MAX,
  roomEditFieldsOf,
  validateRoomTitle,
} from './roomModel'
export type { DetailRoom, InstrumentSlot } from './roomModel'
export { useRoomFields } from './useRoomFields'
/** 합주실 목록·방 만들기·내 합주실의 미리보기(개발 서버·e2e 빌드의 /dev/shell에서만 부른다 — 운영 빌드에는 묶음이 생기지 않는다) */
export const loadRoomsPreview = () => import('./dev/RoomsPreview')
