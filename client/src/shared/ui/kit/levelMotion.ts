/**
 * 레벨 막대가 내려오는 움직임과 느린 기기 살피기(UI A+ 3단계) — 첫 화면에는 없고, 레벨이 처음 올 때 받는 조각이다(levelPaint가 받는다).
 * 받기 전·받지 못했을 때는 막대가 바로 그려진다(계단) — 화면은 그대로 돈다.
 *
 * 내려오는 움직임(fall): 일정한 빠르기(FALL_RATE)로 내려오는, 합성 단계에서만 도는 움직임(Web Animations) 둘(창, 그 안의 그림).
 * 프레임마다 값을 쓰지 않는다(그렇게 하면 프레임마다 스타일을 다시 계산한다 — 측정값은 docs/overhaul/ui-aplus-design.md).
 * - 오르내림은 **지금 화면에 보이는 값**과 견준다: 내려오는 도중에 전 값보다 조금 높은 값이 와도, 보이는 값보다 낮으면 계속 내려온다
 * - **움직임을 값마다 다시 걸지 않는다**: 많이 내려가야 하면(다음 값이 올 때까지도 못 닿을 거리) 바닥까지 가는 움직임을 한 번 걸고,
 *   그 뒤에 온 더 낮은 값은 아무것도 쓰지 않는다. 다음 값이 오기 전에 닿을 만큼 가까워지면 그 값에서 멈추는 움직임으로 바꾼다.
 *   움직임을 새로 걸 때마다(끝날 때도) 메인 스레드 프레임이 더 생기기 때문이다
 * - 기기가 느려 계단으로 바꾼 동안, 움직임 줄이기 설정, Web Animations가 없는 곳에서는 걸지 않는다(막대가 바로 그린다)
 *
 * 느린 기기 살피기: 레벨을 그린 뒤 가끔(네 번에 한 번) 그 프레임에 메인 스레드가 쓴 시간을 잰다 — rAF 하나와 타이머 하나, 레벨이 올 때만.
 * 레벨이 멈춰 있으면 아무것도 돌지 않는다. 그 값에 초당 그리는 횟수를 곱한 "초당 쓰는 시간"으로 판단한다(motionBudget — 순수 함수).
 * 결과는 levelFallsOn()과 <html data-level-motion>(계단인 동안 붙는다).
 *
 * 계단을 억지로 켜는 스위치(forceLevelSteps)는 미리보기(/dev/room?motion=step — 개발 서버와 e2e 빌드에만 있다)만 부른다:
 * 느린 기기가 아니어도 계단 모습을 보고 그 비용을 잴 수 있게 한다. 살피기(평균·이어진 시간)는 그동안에도 그대로 돈다.
 */
import { reducedMotion } from './glide'
import { METER_OFF, meterBack, meterShift, meterShown, setMeterFall, type MeterShown } from './meterState'
import { MOTION_BUDGET_START, nextMotionBudget } from './motionBudget'

/** 내려오는 빠르기: 막대 길이의 %/ms — 초당 80%(다 켜진 막대가 1.25초에 꺼진다). 실제 피크 미터처럼 거리가 아니라 빠르기가 일정하다 */
const FALL_RATE = 0.08
/**
 * 값이 오는 간격(interval — 막대마다 지난 간격으로 어림)에 견준 문턱:
 * 닿기까지 RIDE_FROM 간격보다 오래 걸리면 바닥까지 가는 움직임을 걸고, 그 움직임은 닿기까지 RIDE_UNTIL 간격이 남을 때까지 그대로 둔다.
 * 그 값에서 멈추는 움직임은 적어도 LAND_MIN 간격에 걸쳐 간다(값이 드물게 와도 LAND_MAX_MS까지만 늘인다 — 그보다 가까운 값에는 제 빠르기로 닿는다)
 */
const RIDE_FROM = 1.5
const RIDE_UNTIL = 1.25
const LAND_MIN = 2.2
const LAND_MAX_MS = 260

/**
 * 내려오는 움직임 하나: 어디서(from) 언제(at) 출발해 어디까지(to) 어떤 빠르기(rate, %/ms)로 가는지 — 지금 화면에 보이는 값은 이것과 시각으로 안다.
 * to는 그 막대의 shift이거나(그 값에서 멈춘다) METER_OFF다(끝까지 내려가는 중). land는 끝까지 내려가는 중에 값이 끊겼을 때 shift에서 멈추게 하는 타이머
 */
interface Falling {
  from: number
  at: number
  to: number
  rate: number
  anims: Animation[]
  land: ReturnType<typeof setTimeout> | null
  stop: () => void
}

/** 막대마다 값이 마지막으로 온 시각 — 다음 값이 언제 올지 어림한다 */
const ticks = new WeakMap<HTMLElement, number>()

function write(win: HTMLElement, inner: HTMLElement, vertical: boolean, shift: number) {
  win.style.transform = meterShift(vertical, shift)
  inner.style.transform = meterBack(vertical, shift)
}

function fall(bar: HTMLElement, win: HTMLElement, inner: HTMLElement, shift: number, last: MeterShown): boolean {
  if (typeof win.animate !== 'function' || !smooth() || reducedMotion()) return false
  const now = performance.now()
  const interval = Math.min(1000, Math.max(60, now - (ticks.get(bar) ?? -Infinity))) // 다음 값이 올 때까지(어림)
  ticks.set(bar, now)
  const going = last.fall as Falling | null
  const seen = going ? Math.min(going.to, going.from + going.rate * (now - going.at)) : last.shift
  if (shift <= seen) return false // 보이는 값보다 높다(같다): 바로 오른다

  const reach = (shift - seen) / FALL_RATE // 그 값에 닿기까지(ms)
  if (going) {
    if (going.to === shift) {
      // 가던 움직임이 바로 이 값에서 끝난다: 그대로 두되 "마지막 값"은 이 값으로 적고, 다른 값에서 멈추려던 타이머는 푼다 —
      // 풀지 않으면 앞 값에서 멈춰 선다(0으로 잦아들 때 막대가 켜진 채 남는다, 리뷰 #382 H1)
      if (going.land !== null) clearTimeout(going.land)
      going.land = null
      last.shift = shift
      return true
    }
    if (going.to > shift && reach > interval * RIDE_UNTIL) {
      // 더 낮은 곳으로 가는 중이고 다음 값이 올 때까지 닿지 않는다: 그대로 둔다(값이 끊기면 타이머가 그 값에서 멈춘다)
      if (going.land !== null) clearTimeout(going.land)
      last.shift = shift
      going.land = setTimeout(() => land(bar, last), reach)
      return true
    }
    going.stop()
  }
  const vertical = last.vertical
  if (last.inline !== shift) write(win, inner, vertical, shift)
  if (last.off) bar.toggleAttribute('data-off', false)
  const to = reach > interval * RIDE_FROM ? METER_OFF : shift
  // 그 값에서 멈추는 움직임은 다음 값이 오기 전에 끝나지 않게 늘인다(끝나는 것도 프레임을 하나 만든다 — 값이 이어 오면 끝나기 전에 바뀐다)
  const duration = to === shift ? Math.max(reach, Math.min(LAND_MAX_MS, interval * LAND_MIN)) : (to - seen) / FALL_RATE
  const timing: KeyframeAnimationOptions = { duration, easing: 'linear', fill: to === shift ? 'none' : 'forwards' }
  const anims = [
    win.animate([{ transform: meterShift(vertical, seen) }, { transform: meterShift(vertical, to) }], timing),
    inner.animate([{ transform: meterBack(vertical, seen) }, { transform: meterBack(vertical, to) }], timing),
  ]
  const falling: Falling = {
    from: seen,
    at: now,
    to,
    rate: (to - seen) / duration,
    anims,
    land: null,
    stop() {
      if (falling.land !== null) clearTimeout(falling.land)
      for (const a of anims) a.cancel()
    },
  }
  const next: MeterShown = { shift, vertical, off: false, inline: shift, fall: falling }
  if (to !== shift) falling.land = setTimeout(() => land(bar, next), reach)
  // 바닥까지 가는 움직임이 끝났고 마지막 값이 0이면 거기서 멈추고 창을 숨긴다(밀려난 창 끝으로 빛의 꼬리가 비치지 않게).
  // 처음부터 0으로 가던 것도, 가는 도중에 0이 온 것도 여기로 온다
  if (to === METER_OFF) {
    anims[0].onfinish = () => {
      if (next.shift === METER_OFF) land(bar, next)
    }
  }
  meterShown.set(bar, next)
  return true
}

/** 바닥까지 내려가던 막대가 마지막 값(shift)에 닿았다: 그 값에서 멈춘다 — 그사이 다른 값이 와서 바뀌었으면 아무것도 하지 않는다 */
function land(bar: HTMLElement, s: MeterShown) {
  if (meterShown.get(bar) !== s || !s.fall) return
  if (s.inline !== s.shift) {
    const win = bar.firstElementChild!.firstElementChild as HTMLElement
    write(win, win.firstElementChild as HTMLElement, s.vertical, s.shift)
  }
  s.fall.stop()
  const off = s.shift === METER_OFF
  if (off) bar.toggleAttribute('data-off', true)
  meterShown.set(bar, { ...s, inline: s.shift, fall: null, off })
}

let budget = MOTION_BUDGET_START
/** 미리보기가 계단을 억지로 켰다(forceLevelSteps) */
let forcedSteps = false
/** 지금 부드럽게 내려오는가: 살핀 결과가 부드럽고, 억지로 계단을 켜지 않았다 */
const smooth = () => budget.smooth && !forcedSteps
/** <html data-level-motion>을 지금 상태에 맞춘다(바뀌었을 때만 부른다) */
const mark = () => document.documentElement.toggleAttribute('data-level-motion', !smooth())
let sampling = false
let flushes = 0
let lastFlush = -Infinity
/** 그리는 간격의 평균(ms) */
let gapEma = 500

const SAMPLE_EVERY = 4
/**
 * 그린 뒤 다음 프레임까지 기다리는 시간은 느린 것이 아니다 — 화면 주기보다 더 늦은 만큼만 센다.
 * 화면 주기는 기기마다 다르다(60 Hz 17 ms, 저전력·30 Hz 화면 33 ms — 17로 못 박으면 그런 기기는 빨라도 계단에 머문다, 리뷰 #382 M3):
 * 가끔(PERIOD_EVERY번 잴 때 한 번) 프레임 둘의 간격을 재서 최근 셋 중 가장 짧은 것을 쓴다(바쁠 때 잰 값은 길게 나오므로 짧은 쪽을 믿는다)
 */
const PERIOD_EVERY = 16
const PERIOD_DEFAULT_MS = 17
let periods: number[] = []
let samples = 0
const vsyncMs = () => (periods.length ? Math.min(50, Math.max(4, Math.min(...periods))) + 1 : PERIOD_DEFAULT_MS)

/** 레벨을 한 번 그린 뒤 불린다: 그리는 간격을 적고, 가끔 이 프레임에 메인 스레드가 쓴 시간을 잰다 */
function flushed() {
  const wrote = performance.now()
  // 오래 쉬었다 온 값은 2초로 친다
  gapEma += 0.2 * (Math.min(2000, Math.max(16, wrote - lastFlush)) - gapEma)
  lastFlush = wrote
  if (sampling || ++flushes % SAMPLE_EVERY !== 0 || typeof requestAnimationFrame !== 'function') return
  sampling = true
  requestAnimationFrame(() => {
    const frame = performance.now()
    if (samples++ % PERIOD_EVERY === 0) {
      requestAnimationFrame(() => {
        periods = [...periods.slice(-2), performance.now() - frame]
      })
    }
    // 프레임의 스타일·그리기·넘기기는 rAF 콜백과 같은 작업에서 이어 돈다 — 그 뒤의 작업에서 시각을 본다
    setTimeout(() => {
      sampling = false
      const now = performance.now()
      const was = smooth()
      // (다음 프레임이 화면 주기보다 늦게 시작한 만큼) + (프레임 시작부터 그리기가 끝날 때까지) = 프레임 하나의 값.
      // 거기에 초당 그리는 횟수를 곱하면 레벨을 그리는 데 초당 쓰는 시간이다 — 드물게 그리면(앱 합주실 초당 2번) 프레임이 비싸도 부담이 아니다
      const frameMs = Math.max(0, frame - wrote - vsyncMs()) + (now - frame)
      budget = nextMotionBudget(budget, (frameMs * 1000) / gapEma, now)
      if (smooth() !== was) mark()
    }, 0)
  })
}

/** 내려오는 움직임을 걸어도 되는가 — 기기가 느려 계단으로 바꾼 동안은 false */
export function levelFallsOn(): boolean {
  return smooth()
}

/**
 * 시험·측정용: 기기가 느리지 않아도 계단으로 그리게 한다(on) / 살핀 결과를 다시 따른다(off).
 * 부르는 곳은 미리보기(/dev/room?motion=step)뿐이다 — 제품 화면에는 이것을 켜는 길이 없다.
 * 이미 걸려 있던 내려오는 움직임은 끝까지 간다(자동으로 계단이 될 때와 같다) — 다음 값부터 바로 그린다.
 */
export function forceLevelSteps(on: boolean): void {
  const was = smooth()
  forcedSteps = on
  if (smooth() !== was) mark()
}

/**
 * 막대에 내려오는 움직임을 붙이고 느린 기기를 살피기 시작한다(levelPaint가 이 조각을 받은 뒤 한 번 부른다).
 * onFlush는 "레벨을 한 번 그릴 때마다 부를 함수"를 받는 곳(levelPaint의 setLevelFlushHook) — 없으면 움직임만 붙인다
 */
export function installLevelMotion(onFlush?: (hook: () => void) => void): void {
  setMeterFall(fall)
  onFlush?.(flushed)
}

/** 시험용: 처음 상태로(움직임 없음, 재지 않음) */
export function resetLevelMotion(): void {
  setMeterFall(null)
  budget = MOTION_BUDGET_START
  forcedSteps = false
  sampling = false
  flushes = 0
  lastFlush = -Infinity
  gapEma = 500
  periods = []
  samples = 0
}
