import type { ReactNode } from 'react'
import { IconButton, UiButton } from '../../../../shared/ui/kit'
import { cx } from '../../../../shared/ui/cx'
import { MAX_PERFORMERS } from '../../../../native/engineEnv'
import styles from './RoomHeader.module.css'

/**
 * 데스크톱 앱 합주실 머리글(한 줄): 목록으로(방은 떠나지 않고 미니 플레이어로), 방 이름, "연주자 n/6, 관람 m명",
 * 방장의 요청 버튼(requests), 방 정보, (방장) 방 설정, 오디오 설정, 나가기.
 */
export function RoomHeader({
  title,
  performerCount,
  viewerCount,
  requests,
  isHost,
  onBack,
  onOpenInfo,
  onOpenSettings,
  onOpenAudioSettings,
  onLeave,
}: {
  title: string
  performerCount: number
  viewerCount: number
  /** 방장: 참여 요청 버튼과 팝업 */
  requests: ReactNode
  isHost: boolean
  onBack: () => void
  onOpenInfo: () => void
  onOpenSettings: () => void
  onOpenAudioSettings: () => void
  onLeave: () => void
}) {
  return (
    <header className={styles.header}>
      <IconButton size="sm" icon="back" aria-label="합주실 목록으로" onClick={onBack} />
      <h1 className={styles.title}>{title}</h1>
      <span className={styles.count}>
        <span className={styles.seats} aria-hidden="true">
          {Array.from({ length: MAX_PERFORMERS }, (_, i) => (
            <span key={i} className={cx(styles.seat, i < performerCount && styles.seatOn)} />
          ))}
        </span>
        연주자 {performerCount}/{MAX_PERFORMERS}, 관람 {viewerCount}명
      </span>
      <div className={styles.actions}>
        {requests}
        <UiButton size="sm" variant="ghost" onClick={onOpenInfo}>
          방 정보
        </UiButton>
        {isHost && (
          <UiButton size="sm" variant="ghost" onClick={onOpenSettings}>
            방 설정
          </UiButton>
        )}
        <UiButton size="sm" variant="ghost" onClick={onOpenAudioSettings}>
          오디오 설정
        </UiButton>
        <UiButton size="sm" onClick={onLeave}>
          나가기
        </UiButton>
      </div>
    </header>
  )
}
