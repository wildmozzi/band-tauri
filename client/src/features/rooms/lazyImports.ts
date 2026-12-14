/**
 * 방 만들기 화면·내 합주실 대화상자 조각의 import() 모음 — 받는 일만 따로 둔다(시험이 받기 실패를 일으킬 수 있게).
 * 묶음 이름은 파일 이름을 따른다(e2e가 /assets/MyRooms-*.js 같은 요청을 막아 실패를 재현한다).
 */
export const importCreateRoom = () => import('./CreateRoom')
export const importMyRooms = () => import('./MyRooms')
