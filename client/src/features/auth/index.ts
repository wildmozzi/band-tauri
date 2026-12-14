// features/auth 공개 API — 로그인 세션·로그인 화면·사용자 프로필 데이터(profiles 테이블). 다른 기능·app은 이 파일로만 import한다(docs/frontend-architecture.md).
import { authApi } from './queries'

export { AuthRoute } from './AuthRoute'
export { authScreen, useAuthScreenPreload } from './lazyScreen'
export { AuthProvider } from './AuthContext'
export { isSigningOutHere } from './queries'
/** 다른 기기에서 모두 로그아웃(이 기기는 유지 — P2-34 ④). 실패하면 throw */
export const signOutOtherDevices = () => authApi.signOutOtherDevices()
export {
  profileApi,
  useAudioSettingsQuery,
  useProfileNicknameQuery,
  useSaveProfileMutation,
  useUpdateUserMetadataMutation,
} from './profileQueries'
export { profilePhotoOf } from './profilePhoto'
export { useAuth } from './useAuth'
export { useRequireAuth } from './useRequireAuth'
/** 로그인 화면 미리보기(/dev/shell). 조건을 여기 직접 쓴다 — 운영 빌드에 미리보기 묶음이 생기지 않게 */
export const loadAuthPreview = import.meta.env.DEV || import.meta.env.VITE_UI_PREVIEW === 'true' ? () => import('./dev/AuthPreview') : null
