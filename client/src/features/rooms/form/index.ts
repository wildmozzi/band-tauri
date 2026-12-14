/**
 * 방 입력 폼의 모양 — 방 만들기 화면, 내 합주실 설정, 합주실 안의 방 설정(features/room)이 같이 쓴다.
 * 기능 공개 API(../index.ts)와 따로 둔 두 번째 입구다: 세 화면 모두 지연 묶음이라, 공개 API에 넣으면 첫 화면 JS에 실린다(e2e/bundle-budget).
 * 지연 묶음에서만 import한다. 밖에서 이 입구를 쓸 수 있는 예외는 eslint.config.js의 LAZY_ENTRIES.
 */
export { RoomFields } from './RoomFields'
export { VisibilityField } from './VisibilityField'
