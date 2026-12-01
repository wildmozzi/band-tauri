import { forwardRef, type InputHTMLAttributes } from 'react'
import { cx } from '../cx'

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'size'> {
  type?: 'text' | 'search' | 'email' | 'password' | 'url' | 'tel'
  /** 잘못된 값 표시(aria-invalid). 이유 글은 aria-describedby로 잇는다 */
  invalid?: boolean
}

/** 한 줄 글자 입력. 이름은 <label>이나 aria-label로 준다 */
export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { type = 'text', invalid, className, ...rest },
  ref,
) {
  return <input ref={ref} type={type} aria-invalid={invalid || undefined} className={cx('ui-input', 'ui-textinput', className)} {...rest} />
})
