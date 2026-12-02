/**
 * 로그인 화면 조각의 import() — 받는 일만 따로 둔다(시험이 받기 실패를 일으킬 수 있게).
 * 묶음 이름은 파일 이름을 따른다(e2e가 /assets/Auth-*.js 요청을 막아 실패를 재현한다).
 */
export const importAuth = () => import('./Auth')
