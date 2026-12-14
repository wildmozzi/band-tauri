import { useContext, useId, type HTMLAttributes, type ReactNode } from 'react'
import { cx } from '../../../shared/ui/cx'
import { SettingsLayoutContext, type SettingsLayout } from './settingsLayout'
import styles from './SettingsSection.module.css'

const LAYOUT = { dialog: styles.inDialog, page: styles.onPage } satisfies Record<SettingsLayout, string>

export interface SettingsSectionProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: ReactNode
  /** 제목 옆 표시(꼬리표 등) */
  aside?: ReactNode
  children: ReactNode
}

/** 설정 한 구획: 제목과 그 아래 줄들. 제목이 구획의 이름이 된다(region) */
export function SettingsSection({ title, aside, className, children, ...rest }: SettingsSectionProps) {
  const layout = useContext(SettingsLayoutContext)
  const titleId = useId()
  const Heading = layout === 'dialog' ? 'h3' : 'h2'
  return (
    <section className={cx(styles.section, LAYOUT[layout], className)} aria-labelledby={titleId} {...rest}>
      <div className={styles.head}>
        <Heading id={titleId} className={styles.title}>
          {title}
        </Heading>
        {aside}
      </div>
      {children}
    </section>
  )
}
