import type { CSSProperties } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './Slider.module.css'

export interface SliderProps {
  /** 이름(aria-label) */
  label: string
  /** FormField가 주는 연결(이름표의 htmlFor·도움말) */
  id?: string
  'aria-describedby'?: string
  value: number
  onChange: (value: number) => void
  /** 끌기를 놓거나 키를 뗐을 때 한 번(그때의 값). 값이 바뀔 때마다 보내면 안 되는 조작(재생 위치 이동)에 쓴다 */
  onCommit?: (value: number) => void
  min?: number
  max?: number
  step?: number
  orientation?: 'horizontal' | 'vertical'
  /** round = 둥근 손잡이(웹 관람), bar = 막대 손잡이(앱). 세로는 항상 페이더 손잡이 */
  cap?: 'round' | 'bar'
  /** 채움 색. 세로 페이더는 채움이 없다 */
  tone?: 'accent' | 'neutral'
  /** 읽어 줄 값(예: '−3 dB') */
  valueText?: string
  disabled?: boolean
  /** 좁은 화면(폭 768px 이하)에서 손잡이를 24px, 잡는 높이를 44px로 키운다(가로) */
  touch?: boolean
  className?: string
}

const ORIENTATION = { horizontal: styles.horizontal, vertical: styles.vertical } satisfies Record<NonNullable<SliderProps['orientation']>, string>
const CAP = { round: undefined, bar: styles.barCap } satisfies Record<NonNullable<SliderProps['cap']>, string | undefined>
const TONE = { accent: undefined, neutral: styles.neutral } satisfies Record<NonNullable<SliderProps['tone']>, string | undefined>

/**
 * 네이티브 range 위에 트랙·채움·손잡이를 직접 그린다(브라우저마다 다른 range 모양을 없애고 키보드·터치·읽기는 네이티브 그대로).
 * 투명한 input이 전체를 덮고, 네이티브 손잡이 크기를 그림과 같게 맞춰 잡는 위치가 어긋나지 않는다.
 * 세로는 표준 방식(writing-mode: vertical-lr + direction: rtl — 위가 큰 값): Chromium 119+(WebView2 포함)·Firefox 120+·Safari 17.4+.
 * 더 낮은 브라우저에서는 세로로 끌 수 없으므로 세로는 데스크톱 앱 믹서에만 쓰고 웹 관람은 가로를 쓴다.
 */
export function Slider({
  label,
  id,
  'aria-describedby': describedBy,
  value,
  onChange,
  onCommit,
  min = 0,
  max = 1,
  step = 0.01,
  orientation = 'horizontal',
  cap = 'round',
  tone = 'accent',
  valueText,
  disabled,
  touch,
  className,
}: SliderProps) {
  const safe = Number.isNaN(value) ? min : Math.max(min, Math.min(value, max)) // 값을 아직 모를 때(NaN)는 최소
  const ratio = max > min ? (safe - min) / (max - min) : 0
  return (
    <span
      className={cx(
        styles.slider,
        ORIENTATION[orientation],
        orientation === 'horizontal' && CAP[cap],
        TONE[tone],
        touch && orientation === 'horizontal' && styles.touch,
        className,
      )}
      style={{ '--ui-slider-ratio': ratio } as CSSProperties}
    >
      <input
        type="range"
        className={cx(base.nativeInput, styles.input)}
        id={id}
        aria-label={label}
        aria-describedby={describedBy}
        aria-valuetext={valueText}
        aria-orientation={orientation}
        min={min}
        max={max}
        step={step}
        value={safe}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={onCommit && ((e) => onCommit(Number(e.currentTarget.value)))}
        onKeyUp={onCommit && ((e) => onCommit(Number(e.currentTarget.value)))}
      />
      <span className={cx(base.dimTarget, styles.track)} data-part="track" aria-hidden="true">
        <span className={styles.fill} data-part="fill" />
      </span>
      <span className={cx(base.focusTarget, base.dimTarget, styles.cap)} data-part="cap" aria-hidden="true" />
    </span>
  )
}
