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
 *
 * **창 이벤트(`tauri://resize` · `tauri://focus`)를 듣지 않고 주기적으로 묻는다.** 듣는 쪽이 있으면 Tauri는 창 이벤트마다 메인
 * 스레드에서 웹뷰 목록 락을 쥔 채 페이지에 `eval`한다 — 관람 방송의 믹스 청크 보내기가 기다리는 바로 그 락이고(같은 문서 결론 3),
 * 최소화·복원은 WebView2가 가장 바쁜 순간이다. 이벤트로 만든 첫 판에서 복원을 되풀이하니 청크 보내기가 265 ms 선 실행이 있었다
 * (3실행 중 1번, 바꾸기 전은 0번 — 근거는 약하지만 그 길에 일을 더하지 않는 쪽을 골랐다). 묻는 것은 `engine_stats`와 같은 보통 커맨드다.
 */

/** 보이는 동안 묻는 간격: 최소화를 알아채는 데 길어야 이만큼 걸린다(그동안은 전처럼 그린다) */
export const VISIBLE_POLL_MS = 1000
/** 최소화된 동안 묻는 간격: 복원을 알아채는 데 길어야 이만큼 — 보통은 창이 포커스를 받는 순간 바로 묻는다 */
export const MINIMIZED_POLL_MS = 200
/** 물은 답이 이만큼 안 오면 버리고 다시 묻는다 */
const ANSWER_TIMEOUT_MS = 3000

/** 최소화 상태를 화면에 반영한다 */
export function applyWindowMinimized(minimized: boolean): void {
  document.documentElement.toggleAttribute('data-window-minimized', minimized)
  setLevelPaintSuspended(minimized)
}

/**
 * 창의 최소화 여부를 따라간다: 지금 값을 묻고, 그 뒤로 주기적으로(보이는 동안 1초, 최소화된 동안 0.2초마다) 그리고 페이지가
 * 포커스를 받을 때 다시 묻는다. 값이 바뀔 때만 apply를 부른다. 답을 기다리는 동안에는 또 묻지 않는다.
 * 묻지 못하면(권한·창 닫힘) 최소화가 아닌 것으로 본다 — 그리기가 멈춘 채 남지 않게. 돌려준 함수를 부르면 따라가기를 끝낸다
 */
export function watchWindowMinimized(
  isMinimized: () => Promise<boolean> = () => getCurrentWindow().isMinimized(),
  apply: (minimized: boolean) => void = applyWindowMinimized,
): () => void {
  let minimized = false
  let stopped = false
  let asked = 0
  let askedAt = -Infinity
  let waiting = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const schedule = () => {
    if (timer !== null) clearTimeout(timer)
    timer = stopped ? null : setTimeout(check, minimized ? MINIMIZED_POLL_MS : VISIBLE_POLL_MS)
  }
  const check = () => {
    if (stopped) return
    const now = Date.now()
    if (waiting && now - askedAt < ANSWER_TIMEOUT_MS) return schedule()
    const mine = ++asked
    waiting = true
    askedAt = now
    isMinimized()
      .then(
        (next) => next,
        () => false,
      )
      .then((next) => {
        if (stopped || mine !== asked) return
        waiting = false
        if (next !== minimized) {
          minimized = next
          apply(next)
        }
        schedule()
      })
    schedule()
  }
  window.addEventListener('focus', check)
  check()
  return () => {
    stopped = true
    if (timer !== null) clearTimeout(timer)
    window.removeEventListener('focus', check)
    if (minimized) apply(false)
  }
}
