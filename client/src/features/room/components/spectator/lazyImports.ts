/**
 * 웹 관람 화면이 쓸 때 받는 조각의 import() 모음 — 받는 일만 따로 둔다(시험이 받기 실패를 일으킬 수 있게).
 * 묶음 이름은 파일 이름을 따른다(e2e가 /assets/RoomInfoModal-*.js 같은 요청을 막아 실패를 재현한다).
 */
export const importRoomInfoModal = () => import('../RoomInfoModal')
export const importRoomSettingsModal = () => import('../RoomSettingsModal')
export const importRecordingsModal = () => import('../RecordingsModal')
export const importRequestsPopover = () => import('../RequestsPopover')
export const importPerformerMenu = () => import('../PerformerMenu')
export const importPerformerLevelMeter = () => import('../PerformerLevelMeter')
export const importVuMeter = () => import('./VuMeter')
