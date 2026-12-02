import { Slider } from '../../../shared/ui/kit'
import styles from './SliderRow.module.css'

interface SliderRowProps {
  /** 이름(슬라이더의 이름이기도 하다) */
  label: string
  /** 지금 값의 글자(예: '1.25x', '+2 반음') — 이름 옆에 보이고 슬라이더 값으로 읽힌다 */
  display: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
}

/** 이름과 지금 값 한 줄, 그 아래 슬라이더 (템포·음정·볼륨) */
export function SliderRow({ label, display, value, min, max, step, onChange }: SliderRowProps) {
  return (
    <div className={styles.row}>
      <div className={styles.head} aria-hidden="true">
        <span>{label}</span>
        <span className={styles.value}>{display}</span>
      </div>
      <Slider touch label={label} valueText={display} value={value} min={min} max={max} step={step} onChange={onChange} />
    </div>
  )
}
