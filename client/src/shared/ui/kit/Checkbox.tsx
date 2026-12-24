import type { ReactNode } from 'react'
import { cx } from '../cx'
import { Icon } from './Icon'
import base from './base.module.css'
import styles from './Checkbox.module.css'

export interface CheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** 보이는 이름 */
  children: ReactNode
  disabled?: boolean
  /** 좁은 화면(폭 768px 이하, 가로로 든 휴대폰은 높이 540px 이하)에서 누르는 줄 높이를 44px로 키운다 */
  touch?: boolean
  className?: string
}

export function Checkbox({ checked, onChange, children, disabled, touch, className }: CheckboxProps) {
  return (
    <label className={cx(base.text, base.disableable, styles.checkbox, touch && styles.touch, className)} data-disabled={disabled || undefined}>
      <input
        type="checkbox"
        className={cx(base.nativeInput, styles.input)}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className={cx(base.focusTarget, styles.box)} aria-hidden="true">
        <Icon name="check" className={styles.check} />
      </span>
      <span>{children}</span>
    </label>
  )
}
