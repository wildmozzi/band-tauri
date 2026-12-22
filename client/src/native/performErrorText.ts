/**
 * 엔진 커맨드 실패(문자열·Error·그 밖의 값)를 안내·로그에 쓸 글로(코드가 붙은 오류는 코드를 뗀 설명 — engineErrors).
 * 연주 세션과 그 하위 객체(perform*)가 같이 쓴다
 */
export { engineErrorMessage as errorText } from './engineErrors'
