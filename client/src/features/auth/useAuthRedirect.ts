import { useLocation } from 'react-router-dom'
import { safeRedirectPath } from './redirect'

/**
 * 로그인 후(또는 이미 로그인돼 있으면) 돌아갈 곳: 보낸 화면이 준 같은 출처 경로, 없으면 /rooms(이전 기본값).
 * 앱 안 이동은 state.from으로, 새 탭으로 연 링크는 주소의 ?from=으로 온다(state는 새 탭에 따라가지 않는다 — P2-36 ⑤). 둘 다 같은 검사를 거친다
 */
export function useAuthRedirect(): string {
  const location = useLocation()
  const fromState = (location.state as { from?: unknown } | null)?.from
  return safeRedirectPath(fromState ?? new URLSearchParams(location.search).get('from') ?? undefined)
}
