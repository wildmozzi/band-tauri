/** 엔진 커맨드 실패(문자열·Error·그 밖의 값)를 안내·로그에 쓸 글로. 연주 세션과 그 하위 객체(perform*)가 같이 쓴다 */
export function errorText(err: unknown): string {
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}
