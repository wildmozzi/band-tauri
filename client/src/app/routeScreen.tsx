/**
 * 라우트에 들어갈 때 받는 화면(커뮤니티·프로필·결제·데모·오디오 설정 등). 받기에 실패해도 앱 전체가 빈 화면이 되지 않는다(#278 리뷰):
 * shared/lib/preloadable의 경계가 그 화면 자리에서 실패를 잡아 앱 틀(머리글·바닥글) 안에 안내(다시 시도, 거듭 실패하면 새로고침)를 보인다.
 * 합주실 세션과 미니 플레이어는 라우트 밖(App)이라 그대로 남는다 — 새로고침은 합주실에 있으면 먼저 묻는다(native/reloadApp).
 * 받는 동안은 App의 Suspense를 쓴다(suspense: false) — 이동하는 동안 앞 화면을 그대로 둔다(transition).
 */
import type { ComponentType } from 'react'
import { loadAudioSettings } from '../features/settings'
import { reloadApp } from '../native/reloadApp'
import { preloadableModule, preloadErrorText, type PreloadErrorContext } from '../shared/lib/preloadable'
import { LoadFailedNotice } from '../shared/ui/kit/core'
import styles from './routeScreen.module.css'

export const ROUTE_LOAD_FAILED_MESSAGE = '이 화면을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.'

function routeLoadFailed({ retry, repeated }: PreloadErrorContext) {
  return (
    <div className={styles.page}>
      <LoadFailedNotice onRetry={retry} onReload={repeated ? reloadApp : undefined}>
        {ROUTE_LOAD_FAILED_MESSAGE}
      </LoadFailedNotice>
    </div>
  )
}

type PreloadableModule<M extends Record<string, unknown>> = ReturnType<typeof preloadableModule<M>>

/** 기능이 가진(미리 받기도 하는) 지연 모듈의 name 컴포넌트를 라우트 화면으로 — 로그인 화면(features/auth의 authScreen) */
export function routeScreenOf<M extends Record<string, unknown>, K extends keyof M & string>(module: PreloadableModule<M>, name: K): ComponentType {
  // 화면 하나 크기 — 실행 오류는 화면 자리의 앱 오류 경계(app/AppErrorBoundary)가 "홈으로"까지 주며 안내한다
  return module.component(name, { suspense: false, renderError: routeLoadFailed, runtimeErrors: 'propagate' }) as ComponentType
}

/** load가 주는 모듈의 name 컴포넌트를 라우트 화면으로 */
export function routeScreen<M extends Record<string, unknown>, K extends keyof M & string>(load: () => Promise<M>, name: K): ComponentType {
  return routeScreenOf(preloadableModule(load), name)
}

/**
 * 머리글의 오디오 설정 창(지연). 못 받거나 그리다가 오류를 내면 화면 아래에 안내(다시 시도·닫기, 거듭 받기 실패면 새로고침) — 그 밖의 화면과
 * 합주 세션은 그대로다(연주 중에 여는 창이다, #343 리뷰 H-1)
 */
export const AudioSettingsModal = preloadableModule(loadAudioSettings).component('AudioSettings', {
  renderError: ({ kind, retry, repeated, props }) => (
    <LoadFailedNotice className={styles.floating} onRetry={retry} onReload={repeated ? reloadApp : undefined} onClose={(props as { onClose: () => void }).onClose}>
      {preloadErrorText(kind, '오디오 설정을 불러오지 못했습니다.')}
    </LoadFailedNotice>
  ),
})
