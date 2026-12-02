import { Panel } from '../../../shared/ui/kit'
import styles from './ComingSoon.module.css'

/** 아직 없는 기능의 안내 */
export function ComingSoon({ title, children }: { title: string; children: string }) {
  return (
    <Panel as="section" className={styles.section}>
      <h2 className={styles.title}>{title}</h2>
      <p className={styles.text}>{children}</p>
    </Panel>
  )
}
