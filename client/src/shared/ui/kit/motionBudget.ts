/**
 * 느린 기기에서 레벨 막대의 내려오는 움직임을 끌지 정한다(UI A+ 3단계) — 순수 함수, 시계·DOM 없음.
 *
 * 재는 값(loadMsPerS)은 "레벨을 그리는 프레임에 메인 스레드가 초당 쓰는 시간"이다(levelPaint가 가끔 잰다: 프레임 하나의 값 × 초당 그리는 횟수).
 * 초당 10번 그릴 때 보통 기기는 20~30 ms/초, CPU가 4배 느리면 100 ms/초 안팎이다. 움직임을 걸 때마다 메인 스레드 프레임이 더 생기므로
 * (측정: docs/overhaul/ui-aplus-design.md), 부담이 계속 크면 움직임 없이 바로 그려(계단) 비용을 묶는다.
 * 한 번 튄 값으로 바꾸지 않게 평균(EMA)과 이어진 시간을 본다:
 * - 느림(평균 > SLOW_LOAD)이 DEGRADE_AFTER_MS 이어지면 계단으로
 * - 빠름(평균 < FAST_LOAD)이 wait만큼 이어지면 다시 부드럽게. 돌아온 지 얼마 안 돼 또 느려지면 wait를 두 배로(오락가락하지 않게)
 * - 두 문턱 사이면 지금 그대로다
 */
export interface MotionBudget {
  /** 부드럽게 내려오는가(false면 계단) */
  smooth: boolean
  /** 부담의 평균(ms/초). 아직 잰 적이 없으면 -1 */
  ema: number
  /** 지금 쪽을 바꿀 조건(부드러울 때는 느림, 계단일 때는 빠름)이 이어지기 시작한 시각. 아니면 -1 */
  since: number
  /** 계단에서 돌아오기까지 빠름이 이어져야 하는 시간(ms) */
  wait: number
  /** 마지막으로 쪽을 바꾼 시각 */
  changedAt: number
  /** 마지막으로 잰 시각 */
  sampledAt: number
}

export const SLOW_LOAD = 70
export const FAST_LOAD = 35
export const DEGRADE_AFTER_MS = 2000
export const RECOVER_AFTER_MS = 6000
export const RECOVER_MAX_MS = 60_000
/** 돌아온 뒤 이 시간 안에 또 느려지면 다음 기다림을 두 배로 */
export const RELAPSE_MS = 30_000
/** 이보다 오래 재지 않았으면(레벨이 멈춰 있었다) 이어진 시간을 처음부터 센다 */
const STALE_MS = 2500
const EMA_WEIGHT = 0.3
/** 한 번의 긴 멈춤(탭 전환·GC)이 평균을 오래 끌지 않게 */
const LOAD_CAP = 400

export const MOTION_BUDGET_START: MotionBudget = { smooth: true, ema: -1, since: -1, wait: RECOVER_AFTER_MS, changedAt: -Infinity, sampledAt: -Infinity }

export function nextMotionBudget(b: MotionBudget, loadMsPerS: number, now: number): MotionBudget {
  const load = Math.min(LOAD_CAP, Math.max(0, loadMsPerS))
  const stale = now - b.sampledAt > STALE_MS
  const ema = b.ema < 0 || stale ? load : b.ema + EMA_WEIGHT * (load - b.ema)
  const toward = b.smooth ? ema > SLOW_LOAD : ema < FAST_LOAD
  const since = !toward ? -1 : b.since < 0 || stale ? now : b.since
  const next = { ...b, ema, since, sampledAt: now }
  if (since < 0) return next
  if (b.smooth) {
    if (now - since < DEGRADE_AFTER_MS) return next
    // 돌아온 지 얼마 안 돼 또 느려졌다: 다음에는 더 오래 지켜본 뒤에 돌아온다
    const wait = now - b.changedAt < RELAPSE_MS ? Math.min(RECOVER_MAX_MS, b.wait * 2) : RECOVER_AFTER_MS
    return { ...next, smooth: false, since: -1, wait, changedAt: now }
  }
  if (now - since < b.wait) return next
  return { ...next, smooth: true, since: -1, changedAt: now }
}
