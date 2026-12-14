// features/profile 공개 API — 프로필 화면. 다른 기능·app은 이 파일로만 import한다(docs/frontend-architecture.md).
export { Profile } from './Profile'
/**
 * 프로필 화면 미리보기(/dev/shell). 조건을 여기 직접 쓴다 — 이 파일은 통째로 지연 import돼 쓰지 않는 export도 남으므로,
 * 조건이 없으면 운영 빌드에 미리보기 묶음이 생긴다
 */
export const loadProfilePreview = import.meta.env.DEV || import.meta.env.VITE_UI_PREVIEW === 'true' ? () => import('./dev/ProfilePreview') : null
