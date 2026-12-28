/**
 * 레벨 막대의 움직임: 엔진은 레벨을 초당 10번 보내므로, 화면 프레임마다 지금 값을 새 값 쪽으로 조금씩 옮긴다(빠르게 오르고 천천히 내려온다).
 * React와 무관하다 — 그리기는 받은 함수(draw)가 DOM에 바로 쓴다.
 * - 옮길 막대가 있을 때만 프레임을 돈다(모두 제 값에 닿으면 멈춘다). DOM에서 빠진 막대는 버린다.
 * - 문서가 가려지면(창 최소화·다른 탭) 멈추고 새 값은 바로 그린다. 움직임 줄이기 설정이면 늘 바로 그린다.
 * 지연 조각이다: kit Meter가 처음 set() 때 받는다(첫 화면 JS에 싣지 않는다).
 */

/** 한 프레임(60 Hz)에 남은 거리 중 옮기는 비율 — 시안 값 그대로 */
const ATTACK = 0.42
const RELEASE = 0.085
const FRAME_MS = 1000 / 60
/** 이만큼 가까워지면 제 값으로 맞추고 끝낸다(막대 200px에서 0.4px) */
const DONE = 0.002

export interface MeterMotion {
  /** 그 막대를 level까지 옮긴다 */
  to: (bar: HTMLElement, level: number) => void
  /** 그 막대의 옮기기를 그만둔다(다른 길로 바로 그릴 때) */
  drop: (bar: HTMLElement) => void
}

export function createMeterMotion(draw: (bar: HTMLElement, level: number) => void, shown: (bar: HTMLElement) => number): MeterMotion {
  /** 옮기는 중인 막대 → 목표 */
  const moving = new Map<HTMLElement, number>()
  // 움직임 설정을 알 수 없는 환경(matchMedia 없음)에서는 옮기지 않고 바로 그린다
  const reduce = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  const still = () => !reduce || reduce.matches || document.hidden
  let frame = 0
  let last = 0

  const step = (now: number) => {
    // 프레임 간격에 맞춘다: 프레임이 늦어도 같은 빠르기로 보인다(한 번에 4프레임까지)
    const frames = last ? Math.min(4, (now - last) / FRAME_MS) : 1
    last = now
    for (const [bar, target] of moving) {
      const from = shown(bar)
      const next = from + (target - from) * (1 - Math.pow(1 - (target > from ? ATTACK : RELEASE), frames))
      if (Math.abs(target - next) < DONE || !bar.isConnected) {
        moving.delete(bar)
        draw(bar, target)
      } else draw(bar, next)
    }
    frame = moving.size ? requestAnimationFrame(step) : 0
    if (!frame) last = 0
  }

  /** 멈추고 남은 막대를 제 값으로 그린다 */
  const settle = () => {
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    last = 0
    for (const [bar, target] of moving) draw(bar, target)
    moving.clear()
  }
  const settleIfStill = () => {
    if (still()) settle()
  }
  document.addEventListener('visibilitychange', settleIfStill)
  reduce?.addEventListener('change', settleIfStill)

  return {
    to(bar, level) {
      if (still() || Math.abs(level - shown(bar)) < DONE) {
        moving.delete(bar)
        draw(bar, level)
        return
      }
      moving.set(bar, level)
      if (!frame) frame = requestAnimationFrame(step)
    },
    drop: (bar) => void moving.delete(bar),
  }
}
