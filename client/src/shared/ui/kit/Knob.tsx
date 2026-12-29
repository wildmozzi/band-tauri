import { useRef, type CSSProperties, type PointerEvent } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './Knob.module.css'

export interface KnobProps {
  /** 이름(aria-label) */
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  /** 두 번 누르면 돌아가는 값(기본은 범위의 가운데) */
  resetValue?: number
  /** 읽어 줄 값(예: '왼쪽 30') */
  valueText?: string
  disabled?: boolean
  className?: string
}

/** 끌어서 끝에서 끝까지 가는 거리(px) — 위·오른쪽으로 끌면 커진다 */
const DRAG_RANGE_PX = 120
/** 눈금이 도는 범위: 가운데에서 양쪽으로 135° */
const SWEEP_DEG = 135

/**
 * 돌리는 손잡이(패닝). 슬라이더와 같은 네이티브 range 위에 그린다 — 키보드(방향키·PageUp/Down·Home/End)와 읽어 주기는 브라우저 그대로다.
 * 끌기는 직접 받는다: 작은 손잡이 위에서 range를 그대로 끌면 28px이 범위 전체라 너무 거칠다 — 위·오른쪽으로 120px이 범위 전체다.
 * 두 번 누르면 가운데(resetValue)로 돌아간다.
 */
export function Knob({ label, value, onChange, min = 0, max = 1, step = 0.01, resetValue = (min + max) / 2, valueText, disabled, className }: KnobProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  /** 끌기를 시작한 자리와 그때의 값 */
  const drag = useRef<{ id: number; x: number; y: number; from: number } | null>(null)
  const safe = Number.isNaN(value) ? min : Math.max(min, Math.min(value, max))
  const ratio = max > min ? (safe - min) / (max - min) : 0.5

  const snap = (next: number) => {
    const stepped = Math.round((next - min) / step) * step + min
    // step의 소수 오차(0.30000000000000004)를 없앤다
    return Math.max(min, Math.min(max, Number(stepped.toFixed(6))))
  }
  const emit = (next: number) => {
    const snapped = snap(next)
    if (snapped !== safe) onChange(snapped)
  }

  const onPointerDown = (e: PointerEvent<HTMLSpanElement>) => {
    if (disabled || e.button !== 0 || drag.current) return
    e.preventDefault() // 글자 고르기·네이티브 끌기를 막는다(포커스는 아래에서 준다)
    inputRef.current?.focus()
    if (e.currentTarget.setPointerCapture) e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: safe }
  }
  const onPointerMove = (e: PointerEvent<HTMLSpanElement>) => {
    const start = drag.current
    // 끌고 있는 그 포인터만 따른다(둘째 손가락·펜은 무시)
    if (!start || e.pointerId !== start.id) return
    // 놓는 것을 못 봤으면(잡기를 잃은 뒤 밖에서 놓음) 여기서 끝낸다 — 단추 없이 올리기만 해도 값이 바뀌지 않게
    if (e.pointerType === 'mouse' && !(e.buttons & 1)) {
      drag.current = null
      return
    }
    const moved = e.clientX - start.x + (start.y - e.clientY)
    emit(start.from + (moved / DRAG_RANGE_PX) * (max - min))
  }
  const endDrag = () => {
    drag.current = null
  }

  return (
    <span
      className={cx(styles.knob, className)}
      style={{ '--ui-knob-turn': `${(ratio * 2 - 1) * SWEEP_DEG}deg` } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onBlur={endDrag}
      data-held-control=""
      onDoubleClick={() => {
        if (!disabled) emit(resetValue)
      }}
    >
      <input
        ref={inputRef}
        type="range"
        className={cx(base.nativeInput, styles.input)}
        aria-label={label}
        aria-valuetext={valueText}
        min={min}
        max={max}
        step={step}
        value={safe}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className={cx(base.dimTarget, styles.ticks)} aria-hidden="true" />
      <span className={cx(base.focusTarget, base.dimTarget, styles.body)} data-part="knob" aria-hidden="true">
        <span className={styles.pointer} data-part="pointer" />
      </span>
    </span>
  )
}
