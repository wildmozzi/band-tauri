import { useId } from 'react'
import { Icon, uiFocusRing } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import type { MixPreset } from '../mixLogic'
import styles from './PresetPicker.module.css'

/** 프리셋 카드 줄: 누르면 그 프리셋의 값을 트랙에 덮는다. 고른 것은 aria-pressed(체크 표시 — 색만으로 알리지 않는다) */
export function PresetPicker({ presets, selectedId, onApply }: { presets: MixPreset[]; selectedId: string; onApply: (id: string) => void }) {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.title}>
        프리셋
      </h2>
      <div className={styles.presets}>
        {presets.map((preset) => {
          const selected = preset.id === selectedId
          return (
            <button key={preset.id} type="button" className={cx(uiFocusRing, styles.preset)} aria-pressed={selected} onClick={() => onApply(preset.id)}>
              <span className={styles.name}>
                {preset.name}
                {selected && <Icon name="check" className={styles.check} />}
              </span>
              <span className={styles.description}>{preset.description}</span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
