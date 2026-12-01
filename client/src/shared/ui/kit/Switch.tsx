import { useId, type ReactNode } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './Switch.module.css'

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** 보이는 이름 */
  children: ReactNode
  /** 이름 아래 설명(켜짐·꺼짐에 따라 바뀌어도 된다) — 스위치의 설명이 된다 */
  description?: ReactNode
  disabled?: boolean
  /** 좁은 화면(폭 768px 이하)에서 누르는 줄 높이를 44px로 키운다 */
  touch?: boolean
  className?: string
}

/** 설정 하나를 켜고 끈다. 여럿 가운데 고르거나 짧은 표시(카운트인 등)는 Checkbox */
export function Switch({ checked, onChange, children, description, disabled, touch, className }: SwitchProps) {
  const descriptionId = useId()
  return (
    <div className={cx(base.text, styles.root, className)}>
      <label className={cx(base.disableable, styles.switch, touch && styles.touch)} data-disabled={disabled || undefined}>
        <input
          type="checkbox"
          role="switch"
          className={cx(base.nativeInput, styles.input)}
          checked={checked}
          disabled={disabled}
          aria-describedby={description != null ? descriptionId : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className={cx(base.focusTarget, styles.track)} aria-hidden="true">
          <span className={styles.thumb} />
        </span>
        <span>{children}</span>
      </label>
      {description != null && (
        <p id={descriptionId} className={styles.description}>
          {description}
        </p>
      )}
    </div>
  )
}
