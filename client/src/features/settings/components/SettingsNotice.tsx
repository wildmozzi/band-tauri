import type { ComponentProps } from 'react'
import { Notice } from '../../../shared/ui/kit'
import styles from './SettingsNotice.module.css'

/** 설정 안의 안내 상자 — kit Notice(줄 모양이 기본)에 테두리를 둘렀다 */
export function SettingsNotice(props: Omit<ComponentProps<typeof Notice>, 'className'>) {
  return <Notice className={styles.boxed} {...props} />
}
