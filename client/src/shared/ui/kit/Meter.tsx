import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { cx } from '../cx'
import styles from './Meter.module.css'

export interface MeterHandle {
  /** 레벨(0~1)을 리렌더 없이 그린다 — 오를 때는 바로, 내릴 때는 천천히 내려온다. 스테레오면 두 번째 값이 오른쪽(없으면 왼쪽과 같다) */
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

/** 내려오는 데 걸리는 시간 — Meter.module.css의 transition과 같은 값(곡선은 linear) */
const FALL_MS = 380

/**
 * 막대마다 마지막으로 그린 것: 가는 값(shift — 켜진 칸을 가리는 양 %, 0 = 다 켜짐)과 방향.
 * 내려오는 중이면 어디서(from) 언제(at) 출발했는지도 — 지금 화면에 보이는 값을 어림하는 데 쓴다
 */
const shown = new WeakMap<HTMLElement, { shift: number; vertical: boolean; from: number; at: number }>()

/**
 * 막대 하나를 그 레벨로 그린다: 창(win)과 그 안의 그림(inner) 둘의 transform만 바꾼다 — 배치·그리기를 다시 하지 않는다.
 * - 가리는 양은 0.5% 단위로 맞추고, 전과 같으면 아무것도 쓰지 않는다(멈춰 있는 막대·음소거된 막대는 DOM을 건드리지 않는다).
 * - move면 오를 때는 바로, 내릴 때는 천천히 내려온다(Meter.module.css의 transition). 프레임마다 값을 쓰지 않는다 — 그렇게 하면 프레임마다
 *   스타일을 다시 계산한다(측정값은 docs/overhaul/ui-aplus-design.md)
 * - 오르내림은 **지금 화면에 보이는 값**과 견준다: 내려오는 도중에 전 목표보다 조금 높은 값이 와도, 보이는 값보다 낮으면 계속 내려온다
 *   (목표와 견주면 그때 막대가 한 프레임에 뚝 떨어진다)
 */
function draw(bar: HTMLElement, level: number, move: boolean, vertical: boolean) {
  const shift = level > 0 ? Math.round((1 - level) * 200) / 2 : OFF
  const last = shown.get(bar)
  if (last && last.shift === shift && last.vertical === vertical) return
  const now = move ? performance.now() : 0
  // 지금 보이는 값: 내려오는 중이면 출발한 값과 가는 값 사이(시간에 비례 — transition이 linear다)
  const seen = !last || last.vertical !== vertical ? undefined : last.shift + (last.from - last.shift) * Math.min(1, Math.max(0, 1 - (now - last.at) / FALL_MS))
  const fall = move && seen !== undefined && shift > seen
  shown.set(bar, { shift, vertical, from: fall ? seen : shift, at: now })
  if (bar.hasAttribute('data-move') !== fall) bar.toggleAttribute('data-move', fall)
  if (bar.hasAttribute('data-off') !== (shift === OFF)) bar.toggleAttribute('data-off', shift === OFF)
  const win = bar.firstElementChild!.firstElementChild as HTMLElement
  const inner = win.firstElementChild as HTMLElement
  // 가로는 왼쪽부터, 세로는 아래부터 켜진다: 창은 꺼지는 쪽으로, 그림은 그만큼 반대로
  win.style.transform = vertical ? `translateY(${shift}%)` : `translateX(${-shift}%)`
  inner.style.transform = vertical ? `translateY(${-shift}%)` : `translateX(${shift}%)`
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
