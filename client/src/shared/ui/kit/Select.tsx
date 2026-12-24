import type { SelectHTMLAttributes } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import field from './field.module.css'
import styles from './Select.module.css'

export interface SelectOption<Value extends string> {
  value: Value
  label: string
  /** 마우스 도움말(고른 값의 설명) */
  title?: string
  /** 고를 수 없는 선택지(지금 값으로 보일 수는 있다) */
  disabled?: boolean
}

export interface SelectProps<Value extends string> extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange' | 'size' | 'multiple'> {
  /** 이름(aria-label) */
  label: string
  value: Value
  /** 목록에 있는 값만 온다 */
  onChange: (value: Value) => void
  options: readonly SelectOption<Value>[]
  size?: 'sm' | 'md'
  /** 좁은 화면(폭 768px 이하, 가로로 든 휴대폰은 높이 540px 이하)에서 높이를 44px로 키운다 */
  touch?: boolean
}

const SIZE = { sm: field.sm, md: field.md } satisfies Record<NonNullable<SelectProps<string>['size']>, string>

/** 네이티브 select에 입력칸 모양을 입힌다(펼친 목록·키보드·읽기는 브라우저 그대로) */
export function Select<Value extends string>({ label, value, onChange, options, size = 'md', touch, className, ...rest }: SelectProps<Value>) {
  return (
    <select
      aria-label={label}
      value={value}
      title={options.find((o) => o.value === value)?.title}
      className={cx(base.text, base.focusRingInset, base.disableable, field.field, SIZE[size], touch && field.touch, styles.select, className)}
      onChange={(e) => {
        const next = options.find((o) => o.value === e.target.value)
        if (next) onChange(next.value)
      }}
      {...rest}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value} title={o.title} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  )
}
