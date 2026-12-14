import type { ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from './useAuth'
import { useAuthRedirect } from './useAuthRedirect'

/**
 * /auth 라우트의 문지기(첫 화면 묶음). 이미 로그인돼 있으면 로그인 화면 조각을 기다리거나 그 실패에 걸리지 않고 돌아갈 곳으로
 * (예: /payment?plan=… 에서 보낸 경우 결제 화면으로 — P3-12 ⑩). 아니면 children(지연 로그인 화면)을 그린다
 */
export function AuthRoute({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const redirectTo = useAuthRedirect()
  if (user) return <Navigate to={redirectTo} replace />
  return children
}
