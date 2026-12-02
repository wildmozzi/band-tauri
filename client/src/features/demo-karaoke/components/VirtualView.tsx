import type { CSSProperties, ReactNode } from 'react'
import { Checkbox, FormGroup, Panel } from '../../../shared/ui/kit'
import type { InstrumentType } from '../MusicPlayer'
import type { ScoreUploadState } from '../useScoreUpload'
import type { VirtualPlayerState } from '../useVirtualPlayer'
import { PlaybackButtons } from './PlaybackButtons'
import { ScoreUpload } from './ScoreUpload'
import { SliderRow } from './SliderRow'
import styles from './VirtualView.module.css'

const INSTRUMENTS: { id: InstrumentType; label: string }[] = [
  { id: 'piano', label: '피아노' },
  { id: 'guitar', label: '기타' },
  { id: 'drum', label: '드럼' },
]

interface VirtualViewProps {
  virtual: VirtualPlayerState
  upload: ScoreUploadState
  /** 악보(ScoreDisplay) — MusicXML이 있을 때만 그린다. 악보 엔진은 잇는 쪽(KaraokeVirtual)이 넣는다 */
  score: ReactNode
}

/** 가상음악: 파일 업로드 | 악보와 플레이어(악기·재생·진행·템포) 두 칸(좁으면 한 칸) */
export function VirtualView({ virtual, upload, score }: VirtualViewProps) {
  const { musicXmlUrl, midiUrl, currentFileName, instruments, tempo, progress } = virtual
  return (
    <div className={styles.virtual}>
      <Panel as="section" className={styles.section} aria-labelledby="karaoke-score-upload-title">
        <h2 id="karaoke-score-upload-title" className={styles.title}>
          파일 업로드
        </h2>
        <ScoreUpload upload={upload} />
        {currentFileName && (
          <p className={styles.current}>
            <span className={styles.currentLabel}>현재 파일:</span>
            <span className={styles.currentName}>{currentFileName}</span>
          </p>
        )}
      </Panel>

      <Panel as="section" className={styles.section} aria-labelledby="karaoke-score-title">
        <h2 id="karaoke-score-title" className={styles.title}>
          악보 및 플레이어
        </h2>

        {musicXmlUrl ? (
          score
        ) : (
          <p className={styles.placeholder}>{midiUrl ? 'MIDI 파일은 악보 표시를 지원하지 않습니다' : 'MusicXML 파일을 업로드하면 악보가 여기에 표시됩니다'}</p>
        )}

        <FormGroup label="악기 선택 (복수 선택 가능)">
          <div className={styles.instruments}>
            {INSTRUMENTS.map(({ id, label }) => (
              <Checkbox key={id} touch checked={instruments.includes(id)} onChange={() => virtual.onToggleInstrument(id)}>
                {label}
              </Checkbox>
            ))}
          </div>
        </FormGroup>

        <PlaybackButtons isPlaying={virtual.isPlaying} isPaused={virtual.isPaused} ready={Boolean(midiUrl)} onPlay={virtual.onPlay} onPause={virtual.onPause} onStop={virtual.onStop} />

        {midiUrl && (
          <div
            className={styles.progress}
            style={{ '--ui-karaoke-progress': progress } as CSSProperties}
            role="progressbar"
            aria-label="재생 진행"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          >
            <span className={styles.fill} data-part="fill" />
          </div>
        )}

        <SliderRow label="템포" display={`${tempo} BPM`} min={60} max={200} step={1} value={tempo} onChange={virtual.onTempoChange} />
      </Panel>
    </div>
  )
}
