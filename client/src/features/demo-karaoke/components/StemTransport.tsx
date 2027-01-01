import type { CSSProperties } from 'react'
import { Panel } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { formatPlaybackTime } from '../musicRoomLogic'
import type { MusicRoomState } from '../useMusicRoom'
import { PlaybackButtons } from './PlaybackButtons'
import { SliderRow } from './SliderRow'
import styles from './StemTransport.module.css'

/** 플레이어: 재생·일시정지·정지, 재생 위치 막대(누르거나 끌어 옮긴다), 템포·음정·볼륨 */
export function StemTransport({ transport }: { transport: MusicRoomState['transport'] }) {
  const { progressBarRef, isPlaying, isPaused, isDragging, progress, currentTime, duration, tempo, pitch, masterVolume } = transport
  const { onPlay, onPause, onStop, onSeekStart, onSeekKey, onSeekKeyEnd, onTempoChange, onPitchChange, onMasterVolumeChange } = transport
  const elapsed = formatPlaybackTime(currentTime)
  const total = formatPlaybackTime(duration)
  return (
    <Panel as="section" className={styles.transport} aria-labelledby="karaoke-player-title">
      <h2 id="karaoke-player-title" className={styles.title}>
        플레이어
      </h2>

      <PlaybackButtons isPlaying={isPlaying} isPaused={isPaused} onPlay={onPlay} onPause={onPause} onStop={onStop} />

      <div className={styles.position}>
        {/* 마우스·터치로 누르거나 끌어 옮기고(누른 뒤의 pointermove·pointerup은 useStemPlayer가 창에서 듣는다), 키보드로는 화살표·PageUp/Down·Home/End */}
        <div
          ref={progressBarRef}
          className={cx(styles.seek, isDragging && styles.dragging)}
          style={{ '--ui-karaoke-progress': progress } as CSSProperties}
          role="slider"
          tabIndex={duration > 0 ? 0 : -1}
          aria-label="재생 위치"
          aria-disabled={duration > 0 ? undefined : true}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          aria-valuetext={`${elapsed} / ${total}`}
          title="누르거나 끌어 재생 위치 이동"
          onPointerDown={onSeekStart}
          onKeyDown={onSeekKey}
          onKeyUp={onSeekKeyEnd}
          onBlur={onSeekKeyEnd}
        >
          <span className={styles.track} data-part="track">
            <span className={styles.fill} data-part="fill" />
          </span>
        </div>
        <div className={styles.times} aria-hidden="true">
          <span>{elapsed}</span>
          <span>{total}</span>
        </div>
      </div>

      <SliderRow label="템포" display={`${tempo.toFixed(2)}x`} min={0.5} max={2} step={0.05} value={tempo} onChange={onTempoChange} />
      <SliderRow label="음정" display={`${pitch > 0 ? '+' : ''}${pitch} 반음`} min={-12} max={12} step={1} value={pitch} onChange={onPitchChange} />
      <SliderRow label="볼륨" display={`${masterVolume}%`} min={0} max={100} step={1} value={masterVolume} onChange={onMasterVolumeChange} />
    </Panel>
  )
}
