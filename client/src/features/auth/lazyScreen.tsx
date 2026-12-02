/**
 * 로그인·회원가입 화면 — 로그인하려고 할 때만 쓰므로 첫 화면 묶음에서 뺐다(e2e/bundle-budget).
 * 받지 못해도 앱은 그대로 돈다: shared/lib/preloadable의 경계가 그 자리에서 실패를 잡고 안내(다시 시도)를 보인다.
 * 받는 때: 처음 주소가 로그인 화면이면 이 모듈을 읽자마자(첫 묶음과 이어서), 로그인 전이면 첫 화면이 뜬 뒤 미리(useAuthScreenPreload) —
 * 누르면 바로 열리고, 그 뒤의 배포·끊김에도 열린다.
 */
import { useEffect } from 'react'
import { preloadableModule } from '../../shared/lib/preloadable'
import { LoadFailedNotice } from '../../shared/ui/kit/core'
import { ScreenStatus } from './components/ScreenStatus'
import { importAuth } from './lazyImports'
import { useAuth } from './useAuth'
import styles from './lazyScreen.module.css'

/** 첫 화면을 그리는 것과 겹치지 않게 조금 뒤에 받는다 */
export const AUTH_PRELOAD_DELAY_MS = 2000

const auth = preloadableModule(importAuth)

/** 실패해도 조용하다 — 화면을 열 때 다시 받는다 */
const preload = () => void auth.preload().catch(() => {})

// 로그인 화면으로 바로 들어왔다: 첫 그리기를 기다리지 않는다(window가 없는 곳 — node 시험 — 에서는 하지 않는다)
if (typeof window !== 'undefined' && /^\/auth\/?$/.test(window.location.pathname)) preload()

/** 로그인 화면의 지연 컴포넌트(로그인 전에만 그린다 — AuthRoute) */
export const AuthScreen = auth.component('Auth', {
  fallback: <ScreenStatus delayed>불러오는 중...</ScreenStatus>,
  renderError: ({ retry }) => (
    <LoadFailedNotice className={styles.failed} onRetry={retry}>
      로그인 화면을 불러오지 못했습니다.
    </LoadFailedNotice>
  ),
})

/** 로그인 전이면(세션 확인이 끝난 뒤) 로그인 화면을 미리 받는다 */
export function useAuthScreenPreload(): void {
  const { user, loading } = useAuth()
  const signedOut = !user && !loading
  useEffect(() => {
    if (!signedOut) return
    const timer = setTimeout(preload, AUTH_PRELOAD_DELAY_MS)
    return () => clearTimeout(timer)
  }, [signedOut])
}
