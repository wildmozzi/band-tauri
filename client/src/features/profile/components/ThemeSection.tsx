import { FormGroup, Icon, Panel, UiButton } from '../../../shared/ui/kit'
import type { ThemePreference } from '../../../shared/lib/theme'
import styles from './ThemeSection.module.css'

const CHOICES: readonly { id: ThemePreference; label: string }[] = [
  { id: 'system', label: '시스템 설정' },
  { id: 'dark', label: '다크' },
  { id: 'light', label: '라이트' },
]

export interface ThemeChoice {
  /** 지금 고른 값 */
  preference: ThemePreference
  onChange: (preference: ThemePreference) => void
}

/** '테마 변경' 탭: 화면 테마를 고른다. 고른 것은 눌린 버튼(aria-pressed)과 체크 표시 — 색만으로 알리지 않는다 */
export function ThemeSection({ preference, onChange }: ThemeChoice) {
  return (
    <Panel as="section" className={styles.section} aria-labelledby="profile-theme">
      <h2 id="profile-theme" className={styles.title}>
        테마 변경
      </h2>
      <FormGroup label="화면 테마" hint="시스템 설정은 기기의 밝은·어두운 화면 설정을 따릅니다. 고른 테마는 이 기기에 저장됩니다.">
        <div className={styles.choices}>
          {CHOICES.map(({ id, label }) => (
            <UiButton
              key={id}
              touch
              pressed={id === preference}
              icon={id === preference && <Icon name="check" />}
              className={styles.choice}
              onClick={() => onChange(id)}
            >
              {label}
            </UiButton>
          ))}
        </div>
      </FormGroup>
    </Panel>
  )
}
