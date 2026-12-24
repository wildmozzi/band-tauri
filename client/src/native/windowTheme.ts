import type { ThemeController } from '../shared/lib/theme'
import { appSetTheme } from './engineApi'

/**
 * 데스크톱 앱 창의 바탕색을 테마에 맞춘다(P2-42 ⑥). 웹뷰가 그리기 전의 창 색은 Rust가 시작할 때 정하는데, 고른 값은 웹뷰의
 * localStorage에 있어 Rust가 읽지 못한다 — 그래서 지금 값과 바뀔 때마다 앱에 알린다(앱 설정 폴더에 남는다, src-tauri/src/theme.rs).
 * main.tsx가 데스크톱 앱에서만 지연 import한다(웹 첫 묶음에 Tauri 커맨드 래퍼가 실리지 않게).
 */
export function syncWindowTheme(controller: ThemeController, send: typeof appSetTheme = appSetTheme): () => void {
  let last: string | null = null
  const push = () => {
    // 시스템 따르기 중 OS 테마가 바뀌어도 다시 알린다. 창 색은 웹뷰가 그리는 값(resolved)으로 정한다 — 창의 OS 테마는 늦게 바뀔 수 있다(#361 리뷰 L-2)
    const { preference, resolved } = controller.getSnapshot()
    const key = `${preference}/${resolved}`
    if (key === last) return
    last = key
    send(preference, resolved).catch((e: unknown) => console.warn('[theme] 창 바탕색을 알리지 못함:', e))
  }
  push()
  return controller.subscribe(push)
}
