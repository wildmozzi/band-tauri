import { useId } from 'react'
import { uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { MIX_PRESETS } from '../mixLogic'
import type { MixLabState } from '../useMixLab'
import { PresetPicker } from './PresetPicker'
import { TrackCard } from './TrackCard'
import styles from './MixLabView.module.css'

/**
 * 믹스 연습 데모 화면의 모양: 제목과 균형 점수, 프리셋, 트랙마다 볼륨·팬·FX Send.
 * 그리기만 한다 — 값과 프리셋 적용은 useMixLab이 준다.
 */
export function MixLabView({ mix }: { mix: MixLabState }) {
  const { insights } = mix
  const tracksId = useId()
  return (
    <div className={cx(uiText, styles.page)}>
      <header className={styles.head}>
        <div className={styles.heading}>
          <h1 className={styles.title}>Mix Lab</h1>
          <p className={styles.sub}>실시간 믹스 실험실</p>
        </div>
        <p className={styles.insight}>
          <strong className={styles.score}>Balance Score · {insights.quality}</strong>
          <span className={styles.details}>
            Avg Vol {insights.avgVolume}% · Spread {insights.spread}% · FX {insights.fx}%
          </span>
        </p>
      </header>

      <PresetPicker presets={MIX_PRESETS} selectedId={mix.selectedPresetId} onApply={mix.applyMixPreset} />

      <section aria-labelledby={tracksId}>
        <h2 id={tracksId} className={styles.sectionTitle}>
          트랙
        </h2>
        <div className={styles.tracks}>
          {mix.tracks.map((track) => (
            <TrackCard key={track.id} track={track} onChange={mix.setTrackValue} />
          ))}
        </div>
      </section>
    </div>
  )
}
