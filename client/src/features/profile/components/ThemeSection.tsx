import { useId } from 'react'
import { Panel } from '../../../shared/ui/kit'
import type { ThemePreference } from '../../../shared/lib/theme'
import { ThemeChoices } from '../../../shared/ui/theme/ThemeChoices'
import styles from './ThemeSection.module.css'

export interface ThemeChoice {
  /** 지금 고른 값 */
  preference: ThemePreference
  onChange: (preference: ThemePreference) => void
}

/** '테마 변경' 탭: 화면 테마를 고른다(머리글의 테마 고르기와 같은 부품·같은 값 — shared/ui/theme) */
export function ThemeSection({ preference, onChange }: ThemeChoice) {
  const id = useId()
  return (
    <Panel as="section" className={styles.section} aria-labelledby="profile-theme">
      <h2 id="profile-theme" className={styles.title}>
        테마 변경
      </h2>
      <div className={styles.field}>
        <span id={`${id}label`} className={styles.label}>
          화면 테마
        </span>
        <p id={`${id}hint`} className={styles.hint}>
          시스템 설정은 기기의 밝은·어두운 화면 설정을 따릅니다. 고른 테마는 이 기기에 저장됩니다.
        </p>
        <ThemeChoices layout="buttons" value={preference} onChange={onChange} aria-labelledby={`${id}label`} aria-describedby={`${id}hint`} />
      </div>
    </Panel>
  )
}
