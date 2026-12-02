import { Navigate } from 'react-router-dom'
import { AuthScreen } from './lazyScreen'
import { useAuth } from './useAuth'
import { useAuthRedirect } from './useAuthRedirect'

/** /auth 라우트. 이미 로그인돼 있으면 화면 조각을 기다리지 않고 돌아갈 곳으로 (예: /payment?plan=… 에서 보낸 경우 결제 화면으로 — P3-12 ⑩) */
export function Auth() {
  const { user } = useAuth()
  const redirectTo = useAuthRedirect()
  if (user) return <Navigate to={redirectTo} replace />
  return <AuthScreen />
}
