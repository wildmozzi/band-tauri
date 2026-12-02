/**
 * 로그인·회원가입 화면 — 로그인하려고 할 때만 쓰므로 첫 화면 묶음에서 뺐다(e2e/bundle-budget). 새 화면을 첫 묶음에 넣으면 첫 화면 JS가 상한에 닿는다.
 * 받는 모듈은 여기 하나(authScreen)이고, 라우트가 그 모듈을 다른 라우트 화면과 같은 경계로 그린다(app/routeScreen — 못 받으면 앱 틀 안에 안내,
 * 다시 시도, 거듭 실패하면 새로고침). 미리 받기도 같은 모듈이라 조용한 미리 받기의 실패도 거듭 실패로 센다.
 * 받는 때: 처음 주소가 로그인 화면이면 이 모듈을 읽자마자(첫 그리기를 기다리지 않는다), 로그인 전이면 첫 화면이 뜬 뒤 미리(useAuthScreenPreload),
 * 그 밖에는 화면을 열 때. 이미 로그인한 사용자는 받지 않는다(AuthRoute가 먼저 돌려보낸다).
 */
import { useEffect } from 'react'
import { preloadableModule } from '../../shared/lib/preloadable'
import { importAuth } from './lazyImports'
import { useAuth } from './useAuth'

/** 첫 화면을 그리는 것과 겹치지 않게 조금 뒤에 받는다 */
export const AUTH_PRELOAD_DELAY_MS = 2000

/** 로그인 화면 모듈(그리기는 app/routes가 routeScreen으로) */
export const authScreen = preloadableModule(importAuth)

/** 실패해도 조용하다 — 화면을 열 때 다시 받는다 */
const preload = () => void authScreen.preload().catch(() => {})

// 로그인 화면으로 바로 들어왔다: 첫 그리기를 기다리지 않는다(window가 없는 곳 — node 시험 — 에서는 하지 않는다)
if (typeof window !== 'undefined' && /^\/auth\/?$/.test(window.location.pathname)) preload()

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
