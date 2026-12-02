// features/demo-karaoke 공개 API — 노래방·음원 분리 데모. 합주 목표(docs/GOAL.md) 밖이지만 음원 분리는 계속 쓰는 기능이다.
// 다른 기능·app은 이 파일로만 import한다. 기능 전체가 지연 묶음이다(Tone.js·악보 — 첫 화면 JS에 싣지 않는다).
export { Karaoke } from './Karaoke'
/**
 * 노래방 화면 미리보기(/dev/shell). 조건을 여기 직접 쓴다 — 이 파일은 통째로 지연 import돼 쓰지 않는 export도 남으므로,
 * 조건이 없으면 운영 빌드에 미리보기 묶음이 생긴다
 */
export const loadKaraokePreview = import.meta.env.DEV || import.meta.env.VITE_UI_PREVIEW === 'true' ? () => import('./dev/KaraokePreview') : null
