import { FormGroup, Panel } from '../../../shared/ui/kit'
import type { ThemePreference } from '../../../shared/lib/theme'
import { ThemeChoices } from '../../../shared/ui/theme/ThemeChoices'
import styles from './ThemeSection.module.css'

export interface ThemeChoice {
  /** 지금 고른 값 */
  preference: ThemePreference
  onChange: (preference: ThemePreference) => void
}

/**
 * '테마 변경' 탭: 화면 테마를 고른다(머리글의 테마 고르기와 같은 부품·같은 값 — shared/ui/theme).
 * 고르기가 스스로 라디오 묶음이라 FormGroup은 이름·설명만 그리고 그 id를 라디오 묶음에 넘긴다(묶음이 두 겹이 되지 않는다)
 */
export function ThemeSection({ preference, onChange }: ThemeChoice) {
  return (
    <Panel as="section" className={styles.section} aria-labelledby="profile-theme">
      <h2 id="profile-theme" className={styles.title}>
        테마 변경
      </h2>
      <FormGroup label="화면 테마" hint="시스템 설정은 기기의 밝은·어두운 화면 설정을 따릅니다. 고른 테마는 이 기기에 저장됩니다.">
        {(names) => <ThemeChoices layout="buttons" value={preference} onChange={onChange} {...names} />}
      </FormGroup>
    </Panel>
  )
}
