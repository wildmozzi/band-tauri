import { MOTION_BUDGET_START, nextMotionBudget } from './motionBudget'

/**
 * 레벨을 그리는 일을 한 번에 모은다(UI A+ 3단계) — 레벨 막대·사진 고리·VU 바늘이 같이 쓴다.
 *
 * 왜: 레벨을 쓸 때마다 메인 스레드 프레임이 하나 생긴다. 웹 관람은 레벨이 두 곳에서 따로 온다(전체 레벨 66 ms마다, 연주자별 레벨 100 ms마다)
 * — 그대로 그리면 초당 25번 프레임이 생긴다. 그래서 그리기 사이를 gapMs(90 ms) 이상 띄우고, 그사이에 온 값은 받는 것마다 마지막 것만
 * 남겼다가 한 번에 그린다(초당 11번쯤). 한 곳에서 한꺼번에 오는 값(앱 합주실의 엔진 통계)은 전처럼 온 그 자리에서 바로 그린다.
 * - 조용하던 뒤 처음 온 값은 그 자리에서 그리고, 같은 작업 안에서 이어 온 값(다른 막대)도 같이 그린다(마이크로태스크가 끝날 때까지).
 * - 탭이 가려져 있으면 그리지 않고 마지막 값만 남겼다가 다시 보일 때 그린다.
 * - start()를 부르기 전(단위 시험)에는 모으지 않고 재지 않는다 — 온 그 자리에서 그린다.
 *
 * 느린 기기 살피기: 그린 뒤 가끔(네 번에 한 번) 그 프레임에 메인 스레드가 쓴 시간을 잰다 — rAF 하나와 타이머 하나, 레벨이 올 때만.
 * 레벨이 멈춰 있으면 아무것도 돌지 않는다. 그 값에 초당 그리는 횟수를 곱한 "초당 쓰는 시간"으로 판단한다(motionBudget — 순수 함수).
 * 결과는 levelFallsOn()과 <html data-level-motion>(계단인 동안 붙는다).
 */
const pending = new Map<object, () => void>()
let gapMs = 0
let started = false
let lastFlush = -Infinity
let open = false
let timer: ReturnType<typeof setTimeout> | null = null
let watching = false
let budget = MOTION_BUDGET_START
let sampling = false
let flushes = 0
/** 그리는 간격의 평균(ms) */
let gapEma = 500

const SAMPLE_EVERY = 4
/** 그린 뒤 다음 프레임까지 기다리는 시간은 느린 것이 아니다(화면 주기 60 Hz) — 이보다 더 늦은 만큼만 센다 */
const VSYNC_MS = 17

const hidden = () => typeof document !== 'undefined' && document.hidden

/** key(받는 것 하나 — 막대의 그리기 함수 등)의 그리기를 맡긴다. 같은 key로 또 맡기면 앞의 것은 버린다(마지막 값만 그린다) */
export function queueLevelPaint(key: object, paint: () => void): void {
  if (open || !started) return paint()
  const now = performance.now()
  if (!hidden() && timer === null && pending.size === 0 && now - lastFlush >= gapMs) {
    // 같은 작업 안에서 이어 오는 값(다른 막대)도 지금 그린다
    open = true
    mark(now)
    queueMicrotask(() => {
      open = false
      sample()
    })
    return paint()
  }
  pending.set(key, paint)
  if (hidden()) return watch()
  if (timer === null) timer = setTimeout(flush, Math.max(0, lastFlush + gapMs - now))
}

/** 맡겨 둔 그리기를 버린다(받는 것이 사라질 때) */
export function dropLevelPaint(key: object): void {
  pending.delete(key)
}

function flush() {
  timer = null
  if (pending.size === 0) return
  if (hidden()) return watch()
  mark(performance.now())
  const paints = [...pending.values()]
  pending.clear()
  for (const paint of paints) paint()
  sample()
}

/** 그린 시각을 적고, 그리는 간격의 평균을 고친다(오래 쉬었다 온 값은 2초로 친다) */
function mark(now: number) {
  gapEma += 0.2 * (Math.min(2000, Math.max(16, now - lastFlush)) - gapEma)
  lastFlush = now
}

function watch() {
  if (watching) return
  watching = true
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) flush()
  })
}

/** 이 프레임에 메인 스레드가 쓴 시간을 한 번 잰다: (다음 프레임이 화면 주기보다 늦게 시작한 만큼) + (프레임 시작부터 그리기가 끝날 때까지) */
function sample() {
  if (sampling || ++flushes % SAMPLE_EVERY !== 0 || typeof requestAnimationFrame !== 'function') return
  sampling = true
  const wrote = performance.now()
  requestAnimationFrame(() => {
    const frame = performance.now()
    // 프레임의 스타일·그리기·넘기기는 rAF 콜백과 같은 작업에서 이어 돈다 — 그 뒤의 작업에서 시각을 본다
    setTimeout(() => {
      sampling = false
      const now = performance.now()
      const was = budget.smooth
      // 프레임 하나의 값 × 초당 그리는 횟수 = 레벨을 그리는 데 초당 쓰는 시간(ms/초). 드물게 그리면(앱 합주실 초당 2번) 프레임이 비싸도 부담이 아니다
      const frameMs = Math.max(0, frame - wrote - VSYNC_MS) + (now - frame)
      budget = nextMotionBudget(budget, (frameMs * 1000) / gapEma, now)
      if (budget.smooth !== was) document.documentElement.toggleAttribute('data-level-motion', !budget.smooth)
    }, 0)
  })
}

/** 내려오는 움직임을 걸어도 되는가 — 기기가 느려 계단으로 바꾼 동안은 false */
export function levelFallsOn(): boolean {
  return budget.smooth
}

/** 앱이 뜰 때 한 번(main.tsx): 그리기를 모으고 느린 기기를 살피기 시작한다 */
export function startLevelPaint(options: { gapMs?: number } = {}): void {
  started = true
  gapMs = options.gapMs ?? 90
}

/** 시험·미리보기용: 처음 상태로(모으지 않음, 부드럽게) */
export function resetLevelPaint(): void {
  if (timer !== null) clearTimeout(timer)
  timer = null
  pending.clear()
  started = false
  gapMs = 0
  lastFlush = -Infinity
  open = false
  sampling = false
  flushes = 0
  gapEma = 500
  budget = MOTION_BUDGET_START
}
