import type { ReactNode } from 'react'
import { cx } from '../cx'
import { Icon } from './Icon'

export interface CheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** 보이는 이름 */
  children: ReactNode
  disabled?: boolean
  className?: string
}

export function Checkbox({ checked, onChange, children, disabled, className }: CheckboxProps) {
  return (
    <label className={cx('ui-checkbox', disabled && 'ui-checkbox--disabled', className)}>
      <input
        type="checkbox"
        className="ui-checkbox__input"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="ui-checkbox__box" aria-hidden="true">
        <Icon name="check" />
      </span>
      <span>{children}</span>
    </label>
  )
}
