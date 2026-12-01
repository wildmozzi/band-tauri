import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../cx'

export interface UiButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'sm' | 'md'
  /** 글자 앞 아이콘(<Icon />이나 표시 점) */
  icon?: ReactNode
  /** 토글 버튼의 눌림 상태. 주면 aria-pressed가 붙는다 */
  pressed?: boolean
}

/** 새 공용 버튼. type 기본값은 'button' — 폼 제출 버튼은 type="submit"을 명시한다 */
export const UiButton = forwardRef<HTMLButtonElement, UiButtonProps>(function UiButton(
  { variant = 'secondary', size = 'md', icon, pressed, type = 'button', className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-pressed={pressed}
      className={cx('ui-btn', `ui-btn--${variant}`, `ui-btn--${size}`, className)}
      {...rest}
    >
      {icon}
      {children}
    </button>
  )
})
