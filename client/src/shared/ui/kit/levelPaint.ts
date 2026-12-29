/**
 * 레벨을 그리는 일을 한 번에 모은다(UI A+ 3단계) — 레벨 막대·사진 고리·VU 바늘이 같이 쓴다.
 *
 * 왜: 레벨을 쓸 때마다 메인 스레드 프레임이 하나 생긴다. 웹 관람은 레벨이 두 곳에서 따로 온다(전체 레벨 66 ms마다, 연주자별 레벨 100 ms마다)
 * — 그대로 그리면 초당 25번 프레임이 생긴다. 그래서 그리기 사이를 gapMs(90 ms) 이상 띄우고, 그사이에 온 값은 받는 것마다 마지막 것만
 * 남겼다가 한 번에 그린다(초당 11번쯤). 한 곳에서 한꺼번에 오는 값(앱 합주실의 엔진 통계)은 전처럼 온 그 자리에서 바로 그린다.
 * - 조용하던 뒤 처음 온 값은 그 자리에서 그리고, 같은 작업 안에서 이어 온 값(다른 막대)도 같이 그린다(마이크로태스크가 끝날 때까지).
 * - 탭이 가려져 있으면 그리지 않고 마지막 값만 남겼다가 다시 보일 때 그린다.
 * - start()를 부르기 전(단위 시험)에는 모으지 않는다 — 온 그 자리에서 그린다.
 *
 * 막대가 내려오는 움직임과 느린 기기 살피기(levelMotion)는 첫 화면 묶음에 넣지 않는다 — 레벨이 처음 올 때 받는다(e2e/bundle-budget).
 * 받기 전·받지 못했을 때는 막대가 바로 그려질 뿐이다.
 */
const pending = new Map<object, () => void>()
let gapMs = 0
let started = false
let lastFlush = -Infinity
let open = false
let timer: ReturnType<typeof setTimeout> | null = null
let watching = false
/** 한 번 그릴 때마다 불린다(levelMotion이 넣는다 — 느린 기기 살피기) */
let flushed: (() => void) | null = null
let motion: 'no' | 'wanted' | 'asked' = 'no'

/** 움직임 조각을 못 받았으면 이만큼 뒤에 온 레벨에서 다시 받아 본다 */
const MOTION_RETRY_MS = 30_000

const hidden = () => typeof document !== 'undefined' && document.hidden

/** key(받는 것 하나 — 막대의 그리기 함수 등)의 그리기를 맡긴다. 같은 key로 또 맡기면 앞의 것은 버린다(마지막 값만 그린다) */
export function queueLevelPaint(key: object, paint: () => void): void {
  if (open || !started) return paint()
  if (motion === 'wanted') loadMotion()
  const now = performance.now()
  if (!hidden() && timer === null && pending.size === 0 && now - lastFlush >= gapMs) {
    // 같은 작업 안에서 이어 오는 값(다른 막대)도 지금 그린다
    open = true
    lastFlush = now
    queueMicrotask(() => {
      open = false
      flushed?.()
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
  lastFlush = performance.now()
  const paints = [...pending.values()]
  pending.clear()
  for (const paint of paints) paint()
  flushed?.()
}

function watch() {
  if (watching) return
  watching = true
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) flush()
  })
}

function loadMotion() {
  motion = 'asked'
  import('./levelMotion').then(
    (m) => m.installLevelMotion(setLevelFlushHook),
    () => {
      setTimeout(() => {
        if (motion === 'asked') motion = 'wanted'
      }, MOTION_RETRY_MS)
    },
  )
}

export function setLevelFlushHook(next: (() => void) | null): void {
  flushed = next
}

/**
 * 앱이 뜰 때 한 번(main.tsx): 그리기를 모으기 시작한다. 레벨이 처음 오면 움직임 조각(levelMotion)을 받는다 —
 * motion: false면 받지 않는다(시험에서 직접 installLevelMotion()을 부를 때)
 */
export function startLevelPaint(options: { gapMs?: number; motion?: boolean } = {}): void {
  started = true
  gapMs = options.gapMs ?? 90
  if (options.motion !== false && motion === 'no') motion = 'wanted'
}

/** 시험용: 처음 상태로(모으지 않음) */
export function resetLevelPaint(): void {
  if (timer !== null) clearTimeout(timer)
  timer = null
  pending.clear()
  started = false
  gapMs = 0
  lastFlush = -Infinity
  open = false
  motion = 'no'
  flushed = null
}
