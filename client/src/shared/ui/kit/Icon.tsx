import { cx } from '../cx'
import { ICON_PATHS, type IconName } from './iconPaths'
import styles from './Icon.module.css'

export interface IconProps {
  name: IconName
  size?: 16 | 20
  /** 아이콘만으로 뜻을 전할 때의 이름. 없으면 장식(옆 글자나 버튼 이름이 뜻을 준다) */
  label?: string
  className?: string
}

/** 선 아이콘. 색은 글자색을 따르고 선은 어느 크기에서나 1.5px */
export function Icon({ name, size = 16, label, className }: IconProps) {
  return (
    <svg
      className={cx(styles.icon, className)}
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={(1.5 * 20) / size}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {ICON_PATHS[name]}
    </svg>
  )
}
