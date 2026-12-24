// features/demo-recording 공개 API — 브라우저 녹음 데모. 합주 목표(docs/GOAL.md) 밖이다: 유지·지연 로딩(라우트 화면 routeScreen)·지우는 법은 docs/frontend-architecture.md 9절 "데모 기능".
// 다른 기능·app은 이 파일로만 import한다.
export { Recording } from './Recording'
/**
 * 녹음 화면 미리보기(/dev/shell). 조건을 여기 직접 쓴다 — 이 파일은 통째로 지연 import돼 쓰지 않는 export도 남으므로,
 * 조건이 없으면 운영 빌드에 미리보기 묶음이 생긴다
 */
export const loadRecordingPreview = import.meta.env.DEV || import.meta.env.VITE_UI_PREVIEW === 'true' ? () => import('./dev/RecordingPreview') : null
