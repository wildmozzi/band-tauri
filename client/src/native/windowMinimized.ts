import { getCurrentWindow } from '@tauri-apps/api/window'
import { setLevelPaintSuspended } from '../shared/ui/kit/levelPaint'

/**
 * 데스크톱 앱 창이 최소화된 동안 화면 그리기를 쉰다. WebView2는 창이 최소화돼도 `document.visibilityState`가 `visible`로 남아
 * (측정: docs/overhaul/app-level-gap-2026-12-31.md 결론 4) 웹에서 쓰는 "탭이 가려지면 그리지 않는다"가 걸리지 않는다 — 그래서 창에 묻는다.
 * - 레벨 막대: 그리기를 쉬고 마지막 값만 남겼다가, 돌아오는 순간 그 값을 바로 그린다(shared/ui/kit/levelPaint)
 * - CSS 애니메이션(돌아가는 표시 등): `<html data-window-minimized>`가 붙은 동안 멈춘다(app/index.css)
 * 쉬는 것은 **그리기뿐**이다: 엔진 통계 폴링·스토어·관람자에게 보내는 믹스와 레벨·소리는 그대로 돈다.
 * 다른 창에 다 가려진 창은 다루지 않는다(믿을 만한 신호가 없다).
 * main.tsx가 데스크톱 앱에서만 지연 import한다(웹 첫 묶음에 Tauri 창 API가 실리지 않게).
 */

/** 이 모듈이 쓰는 창 API(시험에서 가짜를 넣는다) */
export interface MinimizableWindow {
  isMinimized(): Promise<boolean>
  onResized(handler: () => void): Promise<() => void>
  onFocusChanged(handler: () => void): Promise<() => void>
}

/** 최소화 상태를 화면에 반영한다 */
export function applyWindowMinimized(minimized: boolean): void {
  document.documentElement.toggleAttribute('data-window-minimized', minimized)
  setLevelPaintSuspended(minimized)
}

/**
 * 창의 최소화 여부를 따라간다: 지금 값을 한 번 묻고, 크기·포커스가 바뀔 때마다 다시 묻는다(최소화·복원은 둘 다를 일으킨다 —
 * 최소화 전용 이벤트는 없다). 값이 바뀔 때만 apply를 부른다. 물어본 답이 늦게 오면 가장 나중에 물은 것만 쓴다.
 * 묻지 못하면(권한·창 닫힘) 최소화가 아닌 것으로 본다 — 그리기가 멈춘 채 남지 않게. 돌려준 함수를 부르면 따라가기를 끝낸다
 */
export async function watchWindowMinimized(
  win: MinimizableWindow = getCurrentWindow(),
  apply: (minimized: boolean) => void = applyWindowMinimized,
): Promise<() => void> {
  let minimized = false
  let asked = 0
  let stopped = false
  const check = () => {
    const mine = ++asked
    win.isMinimized().then(
      (next) => next,
      () => false,
    ).then((next) => {
      if (stopped || mine !== asked || next === minimized) return
      minimized = next
      apply(next)
    })
  }
  const unlisten = await Promise.all([win.onResized(check), win.onFocusChanged(check)])
  check()
  return () => {
    stopped = true
    for (const off of unlisten) off()
    if (minimized) apply(false)
  }
}
