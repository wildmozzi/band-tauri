import { forwardRef, type InputHTMLAttributes } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import field from './field.module.css'
import styles from './TextInput.module.css'

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> {
  type?: 'text' | 'search' | 'email' | 'password' | 'url' | 'tel' | 'date'
  /** 잘못된 값 표시(aria-invalid). 이유 글은 aria-describedby로 잇는다 */
  invalid?: boolean
  /** 좁은 화면(폭 768px 이하, 가로로 든 휴대폰은 높이 540px 이하)에서 높이를 44px로 키운다(글자는 16px — iOS가 입력칸을 확대하지 않게) */
  touch?: boolean
}

/** 한 줄 글자 입력(날짜 포함 — 고르는 달력은 브라우저 것). 이름은 <label>이나 aria-label로 준다 */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { type = 'text', invalid, touch, className, ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      aria-invalid={invalid || undefined}
      className={cx(base.text, base.focusRingInset, base.disableable, field.field, field.md, touch && field.touch, styles.input, className)}
      {...rest}
    />
  )
})
