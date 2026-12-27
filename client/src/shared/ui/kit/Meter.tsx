import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { cx } from '../cx'
import styles from './Meter.module.css'

export interface MeterHandle {
  /** 레벨(0~1)을 리렌더 없이 바로 그린다. 스테레오면 두 번째 값이 오른쪽(없으면 왼쪽과 같다) */
  set: (level: number, right?: number) => void
}

export interface MeterProps {
  /** 처음 값·드물게 바뀌는 값. 자주 바뀌면 ref.set()을 쓴다 — 이 값이 그대로인 리렌더는 set()한 레벨을 건드리지 않는다 */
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

/** 레벨 막대. 채움을 transform으로 옮겨 값이 바뀌어도 레이아웃을 다시 계산하지 않는다 */
export const Meter = forwardRef<MeterHandle, MeterProps>(function Meter(
  { value = 0, right, stereo = false, orientation = 'horizontal', clipAt, label, className },
  ref,
) {
  const rootRef = useRef<HTMLDivElement>(null)

  useImperativeHandle(ref, () => ({ set: (l, r) => paint(rootRef.current, l, r) }), [])
  useLayoutEffect(() => paint(rootRef.current, value, right), [value, right, stereo, orientation, clipAt, label])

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
      <span className={styles.bar} data-part="bar">
        <span className={styles.fill} data-part="fill" />
      </span>
      {stereo && (
        <span className={styles.bar} data-part="bar">
          <span className={styles.fill} data-part="fill" />
        </span>
      )}
    </div>
  )
})

function paint(root: HTMLElement | null, left: number, right: number = left) {
  if (!root) return
  const levels = [clamp01(left), clamp01(right)]
  const vertical = root.dataset.orientation === 'vertical'
  const clipAt = root.dataset.clipAt === undefined ? Infinity : Number(root.dataset.clipAt)
  let peak = 0
  for (let i = 0; i < root.children.length; i++) {
    const level = levels[i]
    peak = Math.max(peak, level)
    // 0이면 조금 더 민다: 막대 위치가 소수 px일 때 -100%가 반올림되어 끝에 1px이 남는다
    const off = level > 0 ? ((1 - level) * 100).toFixed(2) : '101'
    const fill = root.children[i].firstElementChild as HTMLElement
    fill.style.transform = vertical ? `translateY(${off}%)` : `translateX(-${off}%)`
    // 넘침 여부가 바뀔 때만 속성을 건드린다(매 프레임 스타일 재계산을 피한다)
    if (fill.hasAttribute('data-clip') !== level > clipAt) fill.toggleAttribute('data-clip', level > clipAt)
  }
  if (root.getAttribute('role') === 'meter') {
    const now = String(Math.round(peak * 100))
    if (root.getAttribute('aria-valuenow') !== now) root.setAttribute('aria-valuenow', now)
  }
}
