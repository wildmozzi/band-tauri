import { useState, type ReactNode } from 'react'
import { cx } from '../cx'

export interface NumberFieldProps {
  /** 이름(aria-label) */
  label: string
  value: number
  /** 범위 안의 정수만 온다 */
  onChange: (value: number) => void
  min: number
  max: number
  /** 뒤에 붙는 단위 글자(예: '마디') */
  unit?: ReactNode
  disabled?: boolean
  className?: string
}

/**
 * 작은 정수 입력. 고치는 동안에는 쓴 글자를 그대로 두고(빈칸·범위 밖도 잠시 허용) 범위 안일 때만 알린다.
 * 나가거나 Enter를 누르면 범위로 맞춘다 — 빈칸이면 마지막 값으로 돌아간다.
 * 이미 알린 값은 나갈 때 다시 알리지 않고, 고치는 동안 밖에서 값이 바뀌면(서버 보정·다른 사람) 그 값을 따른다 — 나가기만 해도
 * 남의 변경을 덮는 일이 없게.
 */
export function NumberField({ label, value, onChange, min, max, unit, disabled, className }: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  /** 이번에 고치면서 알린 값들. 늦게 돌아온 내 값과 밖에서 바뀐 값을 가른다 */
  const [notified, setNotified] = useState<readonly number[]>([])
  const [seen, setSeen] = useState(value)

  const isValid = (text: string) => {
    const n = Number(text)
    return text !== '' && Number.isInteger(n) && n >= min && n <= max
  }

  if (value !== seen) {
    setSeen(value)
    if (!notified.includes(value)) {
      setNotified([])
      // 빈칸·범위 밖처럼 아직 쓰는 중인 글자는 남긴다
      if (draft !== null && isValid(draft)) setDraft(null)
    }
  }

  const last = notified.length > 0 ? notified[notified.length - 1] : value
  const change = (text: string) => {
    setDraft(text)
    const n = Number(text)
    if (!isValid(text) || n === last) return
    setNotified([...notified, n])
    onChange(n)
  }
  const commit = () => {
    if (draft === null) return
    setDraft(null)
    setNotified([])
    const n = Math.round(Number(draft))
    if (draft === '' || !Number.isFinite(n)) return
    const next = Math.min(Math.max(n, min), max)
    if (next !== last) onChange(next)
  }

  return (
    <span className={cx('ui-number', className)}>
      <input
        type="number"
        className="ui-input ui-number__input"
        aria-label={label}
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        value={draft ?? String(value)}
        disabled={disabled}
        onChange={(e) => change(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
      />
      {unit != null && <span className="ui-number__unit">{unit}</span>}
    </span>
  )
}
