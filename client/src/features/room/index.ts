// features/room 공개 API — 합주실 안(라이브 세션) 화면·상태. 다른 기능·app은 이 파일로만 import한다(docs/frontend-architecture.md).
export { RoomDetail } from './RoomDetail'
export { FloatingMiniPlayer } from './components/miniPlayerLoader'
export { SessionEndedNotice } from './components/sessionEndedNoticeLoader'
export { SessionRescue } from './components/SessionRescue'
export { RoomProvider } from './state/RoomProvider'
export { useUndownloadedRecordingCount } from './state/roomHooks'
export { SignOutConfirm } from './components/signOut/signOutConfirmLoader'
export { preloadDesktopRoom } from './components/desktop/desktopRoomLoader'
/** 데스크톱 앱 합주실 미리보기(개발 서버·e2e 빌드의 /dev/room에서만 부른다 — 운영 빌드에는 묶음이 생기지 않는다) */
export const loadRoomPreview = () => import('./dev/RoomPreview')
