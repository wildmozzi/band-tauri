import { cx } from '../../../shared/ui/cx'
import styles from './ProfileValues.module.css'

/** 고치지 않는 값의 목록(이름 · 값). 값은 골라 복사할 수 있는 글이고, 비었으면 그렇다고 적는다 */
export function ProfileValues({ values }: { values: readonly { label: string; value: string | undefined }[] }) {
  return (
    <dl className={styles.values}>
      {values.map(({ label, value }) => (
        <div key={label} className={styles.item}>
          <dt className={styles.label}>{label}</dt>
          <dd className={cx(styles.value, !value && styles.empty)}>{value || '입력하지 않음'}</dd>
        </div>
      ))}
    </dl>
  )
}
