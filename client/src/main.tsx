import './shared/ui/tokens.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './app/App.tsx'
import { preloadDesktopRoom } from './features/room'
import { preloadAudioSettingsProvider, preloadSettingsPerformerUi } from './features/settings'
import { isNativeApp } from './native/engineEnv'
import { preloadNativeRuntime } from './native/runtimeLoader'
import { getThemeController } from './shared/lib/theme'
import { startLevelPaint } from './shared/ui/kit/levelPaint'
import './app/index.css'

// 테마를 적용하고 시스템 설정·다른 탭의 변경을 따라가기 시작한다. 첫 그리기 전의 적용은 index.html 머리의 스크립트가 이미 했다(vite/themeBoot.ts)
getThemeController().start()
startLevelPaint()
// 데스크톱 앱: 고른 테마를 앱에 알려 창 바탕색(웹뷰가 그리기 전)을 맞춘다(P2-42 ⑥). 지연 묶음이라 웹 첫 화면에는 실리지 않는다
if (isNativeApp()) {
  void import('./native/windowTheme')
    .then((m) => m.syncWindowTheme(getThemeController()))
    .catch((e: unknown) => console.warn('[theme] 창 테마 동기화를 시작하지 못함:', e))
  // 창이 최소화된 동안 레벨 막대 그리기와 CSS 애니메이션을 쉰다(WebView2는 최소화돼도 visibilityState가 visible이다). 실패하면 전처럼 계속 그린다
  void import('./native/windowMinimized')
    .then((m) => void m.watchWindowMinimized())
    .catch((e: unknown) => console.warn('[window] 창 최소화를 따라가지 못함:', e))
}

function render() {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

// 데스크톱 앱은 엔진 런타임(연주 세션·관람 방송)과 합주실 화면·연주자 전용 UI·오디오 설정 Provider 본체(지연 묶음)를 받은 뒤 그린다 — 합주실이 처음부터 진짜 세션과
// 화면을 가져 연주 시작 경로·타이밍이 그대로다. 웹은 받지 않고 바로 그린다(웹 관람 첫 묶음에서 빠진다).
// 실패해도 그린다(런타임 실패는 연주 시작 때 다시 시도, UI 조각은 그릴 때 다시 받는다)
const ready = isNativeApp()
  ? Promise.allSettled([preloadNativeRuntime(), preloadDesktopRoom(), preloadSettingsPerformerUi(), preloadAudioSettingsProvider()]).then((results) => {
      for (const r of results) if (r.status === 'rejected') console.error('[App] 데스크톱 묶음 미리 받기 실패:', r.reason)
    })
  : Promise.resolve()
void ready.finally(render)
