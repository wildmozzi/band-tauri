import { cx } from '../cx'
import base from './base.module.css'
import styles from './UiButton.module.css'

/** 버튼 모양을 정하는 값 — 버튼(UiButton)과 버튼 모양 링크(uiButtonClass)가 같이 쓴다 */
export interface UiButtonLook {
  /** accent = 강조색을 옅게 깐 버튼(새로 온 것을 알릴 때) */
  variant?: 'primary' | 'secondary' | 'ghost' | 'accent' | 'danger'
  /** md 32 · sm 24 · xs 20 px(좁은 자리의 작은 버튼 — 채널 스트립) */
  size?: 'xs' | 'sm' | 'md'
  /** 좁은 화면(폭 768px 이하 — 휴대폰·태블릿 세로, 높이 540px 이하 — 가로로 든 휴대폰)에서 누르는 자리를 44px로 키운다. 웹 화면의 버튼에 쓴다 */
  touch?: boolean
}

const VARIANT = {
  primary: styles.primary,
  secondary: styles.secondary,
  ghost: styles.ghost,
  accent: styles.accent,
  danger: styles.danger,
} satisfies Record<NonNullable<UiButtonLook['variant']>, string>
const SIZE = { xs: styles.xs, sm: styles.sm, md: undefined } satisfies Record<NonNullable<UiButtonLook['size']>, string | undefined>

/**
 * 버튼 모양의 클래스. UiButton이 쓰고, 다른 화면으로 가는 링크(<a>, 라우터 <Link>)에도 건다 —
 * 화면을 옮기는 것은 버튼이 아니라 링크이므로 모양만 버튼과 같게 한다. className은 배치(여백·폭)만 더한다.
 */
export function uiButtonClass({ variant = 'secondary', size = 'md', touch }: UiButtonLook = {}, className?: string): string {
  return cx(base.text, base.focusRing, base.disableable, base.pressable, styles.button, VARIANT[variant], SIZE[size], touch && styles.touch, className)
}
