import { forwardRef, type TextareaHTMLAttributes } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import field from './field.module.css'
import styles from './TextInput.module.css'

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** 잘못된 값 표시(aria-invalid) */
  invalid?: boolean
  /** 좁은 화면(폭 768px 이하)에서 글자를 16px로(iOS가 입력칸을 확대하지 않게) */
  touch?: boolean
}

/** 여러 줄 글자 입력. 이름은 <label>이나 aria-label로 준다. 높이는 rows로 정하고 세로로만 늘릴 수 있다 */
export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea({ invalid, touch, className, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cx(base.text, base.focusRingInset, base.disableable, field.field, field.md, touch && field.touch, styles.input, styles.area, className)}
      {...rest}
    />
  )
})
