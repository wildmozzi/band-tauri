import { useLocation } from 'react-router-dom'
import { safeRedirectPath } from './redirect'

/** 로그인 후(또는 이미 로그인돼 있으면) 돌아갈 곳: 보낸 화면이 준 같은 출처 경로, 없으면 /rooms(이전 기본값) */
export function useAuthRedirect(): string {
  const location = useLocation()
  return safeRedirectPath((location.state as { from?: unknown } | null)?.from)
}
