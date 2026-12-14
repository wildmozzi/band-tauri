import { ENGINE_PRESETS, type EnginePresetId } from '../../../native/engineConfig'
import { cx } from '../../../shared/ui/cx'
import { UiButton } from '../../../shared/ui/kit'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { SettingsSection } from './SettingsSection'
import styles from './PresetSection.module.css'

const PRESET_IDS = Object.keys(ENGINE_PRESETS) as EnginePresetId[]

/** 프리셋 고르기. 지금 설정이 어느 프리셋과도 다르면 "사용자 정의"가 고른 것으로 보인다(누르는 것이 아니다) */
export function PresetSection({ selectedPreset, applyPreset }: Pick<AudioSettingsContextType, 'selectedPreset' | 'applyPreset'>) {
  const custom = selectedPreset === null
  return (
    <SettingsSection title="프리셋">
      <ul className={styles.presets}>
        {PRESET_IDS.map((id) => (
          <li key={id} className={styles.preset}>
            <UiButton pressed={selectedPreset === id} onClick={() => applyPreset(id)}>
              {ENGINE_PRESETS[id].label}
            </UiButton>
            <span className={styles.desc}>{ENGINE_PRESETS[id].desc}</span>
          </li>
        ))}
        <li className={styles.preset} aria-current={custom ? 'true' : undefined}>
          <span className={cx(styles.custom, custom && styles.current)}>사용자 정의</span>
          <span className={styles.desc}>아래에서 직접 설정</span>
        </li>
      </ul>
    </SettingsSection>
  )
}
