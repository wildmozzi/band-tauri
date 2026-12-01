import { forwardRef } from 'react'
import { cx } from '../cx'
import { Icon } from './Icon'
import type { IconName } from './iconPaths'
import { UiButton, type UiButtonProps } from './UiButton'
import styles from './UiButton.module.css'

export interface IconButtonProps extends Omit<UiButtonProps, 'icon' | 'children' | 'aria-label'> {
  icon: IconName
  /** 버튼 이름(필수) — 마우스 도움말로도 쓴다 */
  'aria-label': string
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, variant = 'ghost', size = 'md', className, ...rest },
  ref,
) {
  return (
    <UiButton
      ref={ref}
      variant={variant}
      size={size}
      title={rest['aria-label']}
      className={cx(styles.iconOnly, className)}
      icon={<Icon name={icon} size={size === 'sm' ? 16 : 20} />}
      {...rest}
    />
  )
})
