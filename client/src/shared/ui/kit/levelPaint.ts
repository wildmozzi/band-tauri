/**
 * 레벨을 그리는 일을 한 번에 모은다(UI A+ 3단계) — 레벨 막대·사진 고리·VU 바늘이 같이 쓴다.
 *
 * 왜: 레벨을 쓸 때마다 메인 스레드 프레임이 하나 생긴다. 웹 관람은 레벨이 두 곳에서 따로 온다(전체 레벨 66 ms마다, 연주자별 레벨 100 ms마다)
 * — 그대로 그리면 초당 25번 프레임이 생긴다. 그래서 그리기 사이를 gapMs(90 ms) 이상 띄우고, 그사이에 온 **내려가는** 값은 받는 것마다
 * 마지막 것만 남겼다가 한 번에 그린다. 오른 값은 길어야 60 ms만 기다린다(막대는 오를 때 바로 보여야 한다). 한 곳에서 한꺼번에 오는 값(앱 합주실의 엔진 통계)은 전처럼 온 그 자리에서 바로 그린다.
 * - 조용하던 뒤 처음 온 값은 그 자리에서 그리고, 같은 작업 안에서 이어 온 값(다른 막대)도 같이 그린다(마이크로태스크가 끝날 때까지).
 * - 탭이 가려져 있으면 그리지 않고 마지막 값만 남겼다가 다시 보일 때 그린다.
 * - 데스크톱 앱 창이 최소화된 동안도 같다(setLevelPaintSuspended) — WebView2는 창이 최소화돼도 `document.hidden`이 false라
 *   앱이 따로 알려 준다(native/windowMinimized). 다시 그리는 첫 번은 내려오는 움직임 없이 지금 값에 바로 선다.
 * - start()를 부르기 전(단위 시험)에는 모으지 않는다 — 온 그 자리에서 그린다.
 *
 * 막대가 내려오는 움직임과 느린 기기 살피기(levelMotion)는 첫 화면 묶음에 넣지 않는다 — 레벨이 처음 올 때 받는다(e2e/bundle-budget).
 * 받기 전·받지 못했을 때는 막대가 바로 그려질 뿐이다.
 */
import { setMeterStill } from './meterState'

const pending = new Map<object, () => void>()
let gapMs = 0
let started = false
let lastFlush = -Infinity
let open = false
let timer: ReturnType<typeof setTimeout> | null = null
/** 걸어 둔 타이머가 울릴 시각 */
let timerDue = 0
/** 오른 값이 기다리는 가장 긴 시간(ms) — 내려가는 값은 gapMs(90)까지 모은다 */
const RISE_GAP_MS = 60
let watching = false
/** 한 번 그릴 때마다 불린다(levelMotion이 넣는다 — 느린 기기 살피기) */
let flushed: (() => void) | null = null
let motion: 'no' | 'wanted' | 'asked' = 'no'

/** 움직임 조각을 못 받았으면 이만큼 뒤에 온 레벨에서 다시 받아 본다 */
const MOTION_RETRY_MS = 30_000

/** 그리기를 쉬는 중(데스크톱 앱 창이 최소화됐다) */
let suspended = false

const hidden = () => suspended || (typeof document !== 'undefined' && document.hidden)

/**
 * key(받는 것 하나 — 막대의 그리기 함수 등)의 그리기를 맡긴다. 같은 key로 또 맡기면 앞의 것은 버린다(마지막 값만 그린다).
 * rise: 앞 값보다 오른 값이면 true — 길어야 RISE_GAP_MS(60 ms)만 기다린다
 */
export function queueLevelPaint(key: object, paint: () => void, rise = false): void {
  if (!started || (open && !suspended)) return paint()
  if (motion === 'wanted') loadMotion()
  const now = performance.now()
  // 오른 값(rise)은 오래 기다리지 않는다(리뷰 #382 M1): 마지막으로 그린 지 RISE_GAP_MS가 지났으면 지금 그리고(기다리던 것도 같이),
  // 아니면 그때까지만 기다린다. 아예 안 기다리게 했더니 웹 관람(레벨이 두 곳에서 따로 온다)에서 그리기가 초당 11 → 27번이 돼
  // 보통 빠르기에서도 "느린 기기"로 넘어갔다. 40 ms도 15~17초 뒤에 넘어갔고(바쁜 기기, 세 번 중 세 번), 60 ms는 넘어가지 않았다(측정 2026-12-29)
  const sinceFlush = now - lastFlush
  if (!hidden() && ((rise && sinceFlush >= RISE_GAP_MS) || (timer === null && pending.size === 0 && sinceFlush >= gapMs))) {
    // 같은 작업 안에서 이어 오는 값(다른 막대)도 지금 그린다
    open = true
    lastFlush = now
    if (timer !== null) clearTimeout(timer)
    timer = null
    pending.delete(key)
    if (pending.size > 0) {
      const waiting = [...pending.values()]
      pending.clear()
      for (const p of waiting) p()
    }
    queueMicrotask(() => {
      open = false
      flushed?.()
    })
    return paint()
  }
  pending.set(key, paint)
  if (hidden()) return watch()
  if (rise) {
    // 오른 값이 기다리게 됐다: 모으는 창을 RISE_GAP_MS로 당긴다
    const due = lastFlush + RISE_GAP_MS
    if (timer === null || due < timerDue) {
      if (timer !== null) clearTimeout(timer)
      timerDue = due
      timer = setTimeout(flush, Math.max(0, due - now))
    }
    return
  }
  if (timer === null) {
    timerDue = lastFlush + gapMs
    timer = setTimeout(flush, Math.max(0, timerDue - now))
  }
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

/**
 * 그리기를 쉰다/다시 그린다 — 데스크톱 앱 창이 최소화될 때와 돌아올 때 앱이 부른다(native/windowMinimized).
 * 쉬는 동안 온 값은 받는 것마다 마지막 것만 남고, 다시 그릴 때 그 값들을 **그 자리에서** 그린다. 그때는 막대가 내려오는 움직임을
 * 걸지 않는다(쉬기 전에 보이던 옛 값에서 지금 값으로 천천히 내려오는 모습이 되지 않게). 레벨을 받는 길(스토어·관람자에게 보내기)은 건드리지 않는다
 */
export function setLevelPaintSuspended(next: boolean): void {
  if (suspended === next) return
  suspended = next
  if (next || pending.size === 0 || hidden()) return
  if (timer !== null) clearTimeout(timer)
  setMeterStill(true)
  try {
    flush()
  } finally {
    setMeterStill(false)
  }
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
  suspended = false
  motion = 'no'
  flushed = null
}
