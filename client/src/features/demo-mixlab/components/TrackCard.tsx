import { useId } from 'react'
import { Panel, Slider, Tag } from '../../../shared/ui/kit'
import { panLabel, type MixParam, type MixTrack } from '../mixLogic'
import styles from './TrackCard.module.css'

const CONTROLS: { key: MixParam; label: string; min: number; max: number; tone: 'accent' | 'neutral'; show: (v: number) => string }[] = [
  { key: 'volume', label: '볼륨', min: 0, max: 100, tone: 'accent', show: String },
  { key: 'pan', label: '팬 (-L / +R)', min: -50, max: 50, tone: 'neutral', show: panLabel },
  { key: 'fx', label: 'FX Send', min: 0, max: 100, tone: 'accent', show: String },
]

/** 트랙 하나: 이름·역할·볼륨 값, 볼륨·팬·FX Send 슬라이더(값은 옆에 글자로) */
export function TrackCard({ track, onChange }: { track: MixTrack; onChange: (id: string, key: MixParam, value: number) => void }) {
  const nameId = useId()
  return (
    <Panel as="article" padding="sm" className={styles.card} aria-labelledby={nameId}>
      <div className={styles.head}>
        <h3 id={nameId} className={styles.name}>
          {track.name}
        </h3>
        <Tag>{track.role}</Tag>
        <span className={styles.volume}>{track.volume}%</span>
      </div>
      {CONTROLS.map((control) => {
        const value = track[control.key]
        return (
          <div key={control.key} className={styles.control}>
            <span className={styles.label} aria-hidden="true">
              {control.label}
            </span>
            <div className={styles.row}>
              <Slider
                className={styles.slider}
                touch
                label={`${track.name} ${control.label}`}
                min={control.min}
                max={control.max}
                step={1}
                tone={control.tone}
                value={value}
                valueText={control.show(value)}
                onChange={(next) => onChange(track.id, control.key, next)}
              />
              <span className={styles.value}>{control.show(value)}</span>
            </div>
          </div>
        )
      })}
    </Panel>
  )
}
