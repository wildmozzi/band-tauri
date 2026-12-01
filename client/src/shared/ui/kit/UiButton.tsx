import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../cx'
import base from './base.module.css'
import styles from './UiButton.module.css'

export interface UiButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** accent = 강조색을 옅게 깐 버튼(새로 온 것을 알릴 때) */
  variant?: 'primary' | 'secondary' | 'ghost' | 'accent' | 'danger'
  /** md 32 · sm 24 · xs 20 px(좁은 자리의 작은 버튼 — 채널 스트립) */
  size?: 'xs' | 'sm' | 'md'
  /** 글자 앞 아이콘(<Icon />이나 표시 점) */
  icon?: ReactNode
  /** 토글 버튼의 눌림 상태. 주면 aria-pressed가 붙는다 */
  pressed?: boolean
  /** 좁은 화면(폭 768px 이하 — 휴대폰·태블릿 세로)에서 누르는 자리를 44px로 키운다. 웹 화면의 버튼에 쓴다 */
  touch?: boolean
}

const VARIANT = {
  primary: styles.primary,
  secondary: styles.secondary,
  ghost: styles.ghost,
  accent: styles.accent,
  danger: styles.danger,
} satisfies Record<NonNullable<UiButtonProps['variant']>, string>
const SIZE = { xs: styles.xs, sm: styles.sm, md: undefined } satisfies Record<NonNullable<UiButtonProps['size']>, string | undefined>

/** 새 공용 버튼. type 기본값은 'button' — 폼 제출 버튼은 type="submit"을 명시한다 */
export const UiButton = forwardRef<HTMLButtonElement, UiButtonProps>(function UiButton(
  { variant = 'secondary', size = 'md', icon, pressed, touch, type = 'button', className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-pressed={pressed}
      className={cx(base.text, base.focusRing, base.disableable, base.pressable, styles.button, VARIANT[variant], SIZE[size], touch && styles.touch, className)}
      {...rest}
    >
      {icon}
      {children}
    </button>
  )
})
