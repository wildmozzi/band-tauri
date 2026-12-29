import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { cx } from '../cx'
import { reducedMotion } from './glide'
import { levelFallsOn } from './levelPaint'
import styles from './Meter.module.css'

export interface MeterHandle {
  /** 레벨(0~1)을 리렌더 없이 그린다 — 오를 때는 바로, 내릴 때는 일정한 빠르기로 내려온다. 스테레오면 두 번째 값이 오른쪽(없으면 왼쪽과 같다) */
  set: (level: number, right?: number) => void
}

export interface MeterProps {
  /** 처음 값·드물게 바뀌는 값(바로 그린다). 자주 바뀌면 ref.set()을 쓴다 — 이 값이 그대로인 리렌더는 set()한 레벨을 건드리지 않는다 */
  value?: number
  /** 스테레오 두 번째 줄의 값(없으면 value) */
  right?: number
  stereo?: boolean
  orientation?: 'horizontal' | 'vertical'
  /** 이 값을 넘는 줄은 넘침 색으로 그린다(0~1, 입력 레벨의 클리핑 경고). 없으면 표시하지 않는다 */
  clipAt?: number
  /** 이름을 주면 role=meter로 읽힌다. 없으면 장식 */
  label?: string
  className?: string
}

const ORIENTATION = { horizontal: styles.horizontal, vertical: styles.vertical } satisfies Record<NonNullable<MeterProps['orientation']>, string>

const clamp01 = (n: number) => (n > 0 ? Math.min(n, 1) : 0) // NaN·음수는 0

/** 다 꺼진 막대의 가리는 양(%): 100보다 조금 더 민다 — 막대 위치가 소수 px일 때 끝에 1px이 남는다 */
const OFF = 102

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
 * 막대마다 마지막으로 그린 것.
 * - shift: 마지막으로 온 값(켜진 칸을 가리는 양 %, 0 = 다 켜짐)
 * - 내려오는 중(anims가 있다)이면 어디서(from) 언제(at) 출발해 어디까지(to) 가는지 — 지금 화면에 보이는 값은 이 셋과 시각으로 안다.
 *   to는 shift이거나(그 값에서 멈춘다) OFF다(끝까지 내려가는 중 — 값이 올 때마다 다시 걸지 않으려고)
 * - tick: 값이 마지막으로 온 시각(다음 값이 언제 올지 어림한다), land: 끝까지 내려가는 중에 값이 끊겼을 때 shift에서 멈추게 하는 타이머
 */
interface Shown {
  shift: number
  vertical: boolean
  from: number
  at: number
  to: number
  /** 내려오는 빠르기(%/ms) — 바닥까지는 FALL_RATE, 가까운 값에서 멈출 때는 그보다 느릴 수 있다 */
  rate: number
  tick: number
  anims: Animation[] | null
  land: ReturnType<typeof setTimeout> | null
  off: boolean
  /** 인라인 스타일에 적혀 있는 값(끝까지 내려가는 동안에는 shift보다 옛 값일 수 있다) */
  inline: number
}
const shown = new WeakMap<HTMLElement, Shown>()

const shiftOf = (vertical: boolean, shift: number) => (vertical ? `translateY(${shift}%)` : `translateX(${-shift}%)`)
const backOf = (vertical: boolean, shift: number) => (vertical ? `translateY(${-shift}%)` : `translateX(${shift}%)`)

function stop(s: Shown) {
  if (s.land !== null) clearTimeout(s.land)
  if (s.anims) for (const a of s.anims) a.cancel()
}

/**
 * 막대 하나를 그 레벨로 그린다: 창(win)과 그 안의 그림(inner) 둘의 transform만 바꾼다 — 배치·그리기를 다시 하지 않는다.
 * - 가리는 양은 0.5% 단위로 맞추고, 전과 같으면 아무것도 쓰지 않는다(멈춰 있는 막대·음소거된 막대는 DOM을 건드리지 않는다).
 * - move면 오를 때는 바로, 내릴 때는 일정한 빠르기(FALL_RATE)로 내려온다 — 합성 단계에서만 도는 움직임(Web Animations) 둘.
 *   프레임마다 값을 쓰지 않는다(그렇게 하면 프레임마다 스타일을 다시 계산한다 — 측정값은 docs/overhaul/ui-aplus-design.md)
 * - 오르내림은 **지금 화면에 보이는 값**과 견준다: 내려오는 도중에 전 값보다 조금 높은 값이 와도, 보이는 값보다 낮으면 계속 내려온다
 * - **내려오는 움직임을 값마다 다시 걸지 않는다**: 많이 내려가야 하면(다음 값이 올 때까지도 못 닿을 거리) 바닥까지 가는 움직임을 한 번 걸고,
 *   그 뒤에 온 더 낮은 값은 아무것도 쓰지 않는다. 다음 값이 오기 전에 닿을 만큼 가까워지면 그 값에서 멈추는 움직임으로 바꾼다.
 *   움직임을 새로 걸 때마다 메인 스레드 프레임이 더 생기기 때문이다
 * - 기기가 느려 계단으로 바꾼 동안(levelFallsOn), 움직임 줄이기 설정, Web Animations가 없는 곳에서는 늘 바로 그린다
 */
function draw(bar: HTMLElement, level: number, move: boolean, vertical: boolean) {
  const shift = level > 0 ? Math.round((1 - level) * 200) / 2 : OFF
  const last = shown.get(bar)
  const same = last !== undefined && last.vertical === vertical
  if (same && !last.anims && last.shift === shift) return
  const win = bar.firstElementChild!.firstElementChild as HTMLElement
  const inner = win.firstElementChild as HTMLElement
  const prev = move && same && typeof win.animate === 'function' && levelFallsOn() && !reducedMotion() ? last : undefined
  const now = prev ? performance.now() : 0
  const seen = !prev ? 0 : prev.anims ? Math.min(prev.to, prev.from + prev.rate * (now - prev.at)) : prev.shift

  if (!prev || shift <= seen) {
    // 바로 그린다(오름·처음·value 속성)
    if (last) stop(last)
    if (!same || last.inline !== shift) {
      win.style.transform = shiftOf(vertical, shift)
      inner.style.transform = backOf(vertical, shift)
    }
    const off = shift === OFF
    if (last?.off !== off) bar.toggleAttribute('data-off', off)
    shown.set(bar, { shift, vertical, from: shift, at: 0, to: shift, rate: 0, tick: now, anims: null, land: null, off, inline: shift })
    return
  }

  // 보이는 값보다 낮다: 내려온다
  const reach = (shift - seen) / FALL_RATE // 그 값에 닿기까지(ms)
  const interval = Math.min(1000, Math.max(60, now - prev.tick)) // 다음 값이 올 때까지(어림)
  if (prev.anims) {
    if (prev.to === shift) {
      prev.tick = now
      return
    }
    if (prev.to > shift && reach > interval * RIDE_UNTIL) {
      // 바닥까지 내려가는 중이고 다음 값이 올 때까지 닿지 않는다: 그대로 둔다(값이 끊기면 타이머가 그 값에서 멈춘다)
      if (prev.land !== null) clearTimeout(prev.land)
      prev.shift = shift
      prev.tick = now
      prev.land = setTimeout(() => land(bar, prev), reach)
      return
    }
  }
  stop(prev)
  if (prev.inline !== shift) {
    win.style.transform = shiftOf(vertical, shift)
    inner.style.transform = backOf(vertical, shift)
  }
  if (prev.off) bar.toggleAttribute('data-off', false)
  const to = reach > interval * RIDE_FROM ? OFF : shift
  // 그 값에서 멈추는 움직임은 다음 값이 오기 전에 끝나지 않게 늘인다(끝나는 것도 프레임을 하나 만든다 — 값이 이어 오면 끝나기 전에 바뀐다)
  const duration = to === shift ? Math.max(reach, Math.min(LAND_MAX_MS, interval * LAND_MIN)) : (to - seen) / FALL_RATE
  const timing: KeyframeAnimationOptions = { duration, easing: 'linear', fill: to === shift ? 'none' : 'forwards' }
  const anims = [
    win.animate([{ transform: shiftOf(vertical, seen) }, { transform: shiftOf(vertical, to) }], timing),
    inner.animate([{ transform: backOf(vertical, seen) }, { transform: backOf(vertical, to) }], timing),
  ]
  const next: Shown = { shift, vertical, from: seen, at: now, to, rate: (to - seen) / duration, tick: now, anims, land: null, off: false, inline: shift }
  if (to !== shift) next.land = setTimeout(() => land(bar, next), reach)
  // 0으로 내려갈 때는 다 내려온 뒤에 창을 숨긴다(밀려난 창 끝으로 빛의 꼬리가 비치지 않게)
  else if (shift === OFF) {
    anims[0].onfinish = () => {
      if (shown.get(bar) !== next) return
      next.off = true
      bar.toggleAttribute('data-off', true)
    }
  }
  shown.set(bar, next)
}

/** 바닥까지 내려가던 막대가 마지막 값(shift)에 닿았다: 그 값에서 멈춘다 — 그사이 다른 값이 와서 바뀌었으면 아무것도 하지 않는다 */
function land(bar: HTMLElement, s: Shown) {
  if (shown.get(bar) !== s || !s.anims) return
  s.land = null
  if (s.inline !== s.shift) {
    const win = bar.firstElementChild!.firstElementChild as HTMLElement
    win.style.transform = shiftOf(s.vertical, s.shift)
    ;(win.firstElementChild as HTMLElement).style.transform = backOf(s.vertical, s.shift)
  }
  stop(s)
  shown.set(bar, { ...s, from: s.shift, at: 0, to: s.shift, rate: 0, anims: null, inline: s.shift })
}

/**
 * 레벨 막대: 어두운 표시창 안에 칸칸이 켜지는 LED(74%까지 신호색, 90%까지 호박색, 그 위는 빨강)와 둘레의 빛 번짐.
 * 값이 바뀌어도 리렌더·배치·그리기 없이 transform만 바뀐다.
 */
export const Meter = forwardRef<MeterHandle, MeterProps>(function Meter(
  { value = 0, right, stereo = false, orientation = 'horizontal', clipAt, label, className },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null)

  useImperativeHandle(
    ref,
    () => ({
      set: (l, r) => paint(rootRef.current, l, r, true),
    }),
    [],
  )
  useLayoutEffect(() => paint(rootRef.current, value, right, false), [value, right, stereo, orientation, clipAt, label])

  const bar = (
    <span className={styles.bar} data-part="bar">
      <span className={styles.frame}>
        <span className={styles.win} data-part="window">
          <span className={styles.inner}>
            <span className={styles.glowInk} data-part="glow" />
            <span className={styles.ink} data-part="fill" />
          </span>
        </span>
      </span>
    </span>
  )
  return (
    <div
      ref={rootRef}
      className={cx(styles.meter, ORIENTATION[orientation], className)}
      data-orientation={orientation}
      data-clip-at={clipAt}
      role={label ? 'meter' : undefined}
      aria-label={label}
      aria-valuemin={label ? 0 : undefined}
      aria-valuemax={label ? 100 : undefined}
      aria-hidden={label ? undefined : true}
    >
      {bar}
      {stereo && bar}
    </div>
  )
})

/** move면 내릴 때 천천히, 아니면 바로. 읽어 주는 값(aria)과 넘침 표시는 늘 새 값으로 바로 바꾼다 */
function paint(root: HTMLElement | null, left: number, right: number = left, move: boolean) {
  if (!root) return
  const levels = [clamp01(left), clamp01(right)]
  const clipAt = root.dataset.clipAt === undefined ? Infinity : Number(root.dataset.clipAt)
  const vertical = root.dataset.orientation === 'vertical'
  let peak = 0
  for (let i = 0; i < root.children.length; i++) {
    const level = levels[i]
    peak = Math.max(peak, level)
    const bar = root.children[i] as HTMLElement
    // 넘침 여부가 바뀔 때만 속성을 건드린다(매번 스타일을 다시 계산하지 않게)
    if (bar.hasAttribute('data-clip') !== level > clipAt) bar.toggleAttribute('data-clip', level > clipAt)
    draw(bar, level, move, vertical)
  }
  if (root.getAttribute('role') === 'meter') {
    const now = String(Math.round(peak * 100))
    if (root.getAttribute('aria-valuenow') !== now) root.setAttribute('aria-valuenow', now)
  }
}
