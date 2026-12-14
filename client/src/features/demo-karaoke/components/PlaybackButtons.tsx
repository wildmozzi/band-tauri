import { Icon, UiButton } from '../../../shared/ui/kit'
import styles from './PlaybackButtons.module.css'

interface PlaybackButtonsProps {
  isPlaying: boolean
  isPaused: boolean
  /** 재생할 것이 있는지(없으면 재생이 꺼진다). 기본 true */
  ready?: boolean
  onPlay: () => void
  onPause: () => void
  onStop: () => void
}

/** 일시정지 선 아이콘 — kit 아이콘 목록에 없어 여기서 같은 규격(20 격자, 1.5px 선)으로 그린다 */
function PauseIcon() {
  return (
    <svg className={styles.icon} width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.875" strokeLinecap="round" focusable="false" aria-hidden="true">
      <path d="M7 4.5v11M13 4.5v11" />
    </svg>
  )
}

/** 재생 · 일시정지 · 정지 — 음악재생 방과 가상음악이 같이 쓴다 */
export function PlaybackButtons({ isPlaying, isPaused, ready = true, onPlay, onPause, onStop }: PlaybackButtonsProps) {
  return (
    <div className={styles.buttons} role="group" aria-label="재생 조작">
      <UiButton touch variant="primary" icon={<Icon name="play" />} disabled={!ready || isPlaying} onClick={onPlay}>
        재생
      </UiButton>
      <UiButton touch icon={<PauseIcon />} disabled={!isPlaying} onClick={onPause}>
        일시정지
      </UiButton>
      <UiButton touch icon={<Icon name="stop" />} disabled={!isPlaying && !isPaused} onClick={onStop}>
        정지
      </UiButton>
    </div>
  )
}
