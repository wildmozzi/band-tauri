import { Suspense, useEffect, type ReactNode } from 'react'
import { BrowserRouter, useLocation, useRoutes } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from './queryClient'
import { AuthProvider } from '../features/auth'
import { RoomProvider, FloatingMiniPlayer, SessionEndedNotice, SessionRescue } from '../features/room'
import { AudioSettingsProvider, UpdateNotice } from '../features/settings'
import { PremiumProvider, PremiumModal, usePremium } from '../features/payment'
import { AppFrame } from './shell/AppFrame'
import { Navigation } from './shell/Navigation'
import { APP_ROUTES } from './routes'
import { pageTitleFor } from './pageTitle'
import { useAppChromeHidden } from '../shared/lib/appChrome'
import { AppErrorBoundary } from './AppErrorBoundary'
import { NoticeHost } from '../shared/ui/notify'

/** 라우트가 바뀔 때마다 탭 제목을 'IndigoMuse — <화면>'으로 맞춘다 (P3-12 ①) */
function DocumentTitle() {
  const { pathname } = useLocation()
  useEffect(() => {
    document.title = pageTitleFor(pathname)
  }, [pathname])
  return null
}

/** 화면 자리의 실행 오류 경계(P2-39 ②) — 경로가 바뀌면 새로 그린다 */
function ScreenBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()
  return (
    <AppErrorBoundary variant="screen" resetKey={pathname}>
      {children}
    </AppErrorBoundary>
  )
}

function AppContent() {
  const { premiumModal, closePremiumModal } = usePremium()
  // 라우트 정의는 routeTable.ts(경로·제목) + routes.tsx(화면) 한곳 (P3-8)
  const routes = useRoutes(APP_ROUTES)
  // 창 전체를 쓰는 화면(데스크톱 앱 합주실)이 떠 있으면 머리글·바닥글을 그리지 않는다
  const chromeHidden = useAppChromeHidden()

  return (
    <>
      <DocumentTitle />
      <AppFrame header={<Navigation hidden={chromeHidden} />} footer={!chromeHidden}>
        {/* 지연 로딩 화면(routes.tsx)을 처음 내려받는 동안은 비워 둔다. 라우터 이동은 transition이라 이전 화면을 유지한다 */}
        <ScreenBoundary>
          <Suspense fallback={null}>{routes}</Suspense>
        </ScreenBoundary>
      </AppFrame>

      {/* 미니 플레이어 - 합주실에서 다른 페이지로 이동했을 때 표시 */}
      <FloatingMiniPlayer />
      {/* 로그인 만료·계정 전환으로 합주실에서 나왔다는 안내 (P2-34 ⑤) */}
      <SessionEndedNotice />

      {/* 데스크톱 자동 업데이트 알림 (P2-1) */}
      <UpdateNotice />

      <PremiumModal
        isOpen={premiumModal.isOpen}
        onClose={closePremiumModal}
        feature={premiumModal.feature}
        requiredPlan={premiumModal.requiredPlan}
      />
    </>
  )
}

function App() {
  return (
    // 앱 틀·전역 Provider까지 멈췄을 때의 마지막 경계(화면 하나의 오류는 ScreenBoundary가 틀 안에서 잡는다)
    <AppErrorBoundary variant="app">
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <PremiumProvider>
              <AudioSettingsProvider>
                <RoomProvider>
                  {/* 라우트 밖 겹(머리글의 창·미니 플레이어·안내)이 멈춰도 RoomProvider는 남는다 — 합주 세션·녹음 유지(#343 리뷰 H-1) */}
                  {/* 안내가 거듭 떠도 소리를 끄거나 방에서 나갈 수 있게 세션 조작을 같이 둔다(재리뷰 L-c) */}
                  <AppErrorBoundary variant="frame" extra={<SessionRescue />}>
                    <AppContent />
                  </AppErrorBoundary>
                </RoomProvider>
              </AudioSettingsProvider>
            </PremiumProvider>
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
      {/* 앱 전역 알림 줄·확인 창(alert·confirm 대신) — 앱 틀이 멈춰도 남게 Provider 밖에 둔다 */}
      <NoticeHost />
    </AppErrorBoundary>
  )
}

export default App
