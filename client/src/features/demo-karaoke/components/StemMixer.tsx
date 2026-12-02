import { Icon, IconButton, Panel, Slider, Switch, UiButton } from '../../../shared/ui/kit'
import { stemLabel } from '../musicRoomLogic'
import type { MusicRoomState } from '../useMusicRoom'
import styles from './StemMixer.module.css'

/** 세션(스템)마다 켜기/끄기 · 볼륨 · 내려받기, 위에 전부 내려받기 */
export function StemMixer({ stems }: { stems: MusicRoomState['stems'] }) {
  return (
    <Panel as="section" className={styles.mixer} aria-labelledby="karaoke-stems-title">
      <div className={styles.head}>
        <h2 id="karaoke-stems-title" className={styles.title}>
          세션 선택
        </h2>
        <UiButton touch size="sm" icon={<Icon name="download" />} onClick={stems.onDownloadAll}>
          모든 트랙 다운로드
        </UiButton>
      </div>
      <p className={styles.hint}>연습하고 싶은 세션을 꺼서 제외하세요 (제외된 세션은 음소거됩니다)</p>

      <ul className={styles.list}>
        {stems.names.map((name) => {
          const label = stemLabel(name)
          const enabled = stems.enabled[name] !== false
          const volume = stems.volumes[name] ?? 100
          return (
            <li key={name} className={styles.stem} data-testid={`stem-${name}`}>
              <Switch touch className={styles.toggle} checked={enabled} onChange={() => stems.onToggle(name)}>
                {label}
              </Switch>
              <Slider
                touch
                className={styles.volume}
                label={`${label} 볼륨`}
                valueText={`${volume}%`}
                min={0}
                max={100}
                step={1}
                value={volume}
                disabled={!enabled}
                onChange={(value) => stems.onVolumeChange(name, value)}
              />
              <span className={styles.value} aria-hidden="true">
                {volume}%
              </span>
              <IconButton touch icon="download" aria-label={`${label} 다운로드`} onClick={() => stems.onDownload(name)} />
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}
