import { useState } from 'react'
import { Icon, IconButton, Notice, RuleLabel, UiButton } from '../../../../shared/ui/kit'
import { cx } from '../../../../shared/ui/cx'
import { useBackingControls } from '../../hooks/useBackingControls'
import { useRoomEngineStats } from '../../state/roomHooks'
import { pickIsRecording } from '../../state/engineStatsPicks'
import { BACKING_HEADPHONE_HINT } from '../../backingModel'
import { BackingPanel } from './BackingPanel'
import { BackingPicker } from './BackingPicker'
import styles from './BackingSection.module.css'

/**
 * 음원 함께 재생(P2-38, 설계 4절) — 왼쪽 칸의 메트로놈과 녹음 사이. 연주 중인 데스크톱 앱에서만 보인다(performerUi 묶음).
 * 접으면 한 줄(재생·제목·시간), 펼치면 위치 막대·누가 무엇을 했는지·준비·내 음량·트랙·바꾸기·내리기.
 * 펼치면 아래의 녹음 칸이 왼쪽 칸 밖(스크롤 아래)으로 밀린다 — 녹음이 시작되면 접어서 녹음 상태·정지 버튼이 보이게 한다(#327 리뷰 L5).
 * 녹음 중에 다시 펼치는 것은 막지 않는다.
 */
export function BackingSection() {
  const b = useBackingControls()
  const [expanded, setExpanded] = useState(false)
  const [picking, setPicking] = useState(false)
  // 녹음이 시작되는 순간에만 접는다(그리는 중에 앞 값과 견준다 — 접힌 화면을 한 번에 그린다)
  const recording = useRoomEngineStats(pickIsRecording)
  const [wasRecording, setWasRecording] = useState(recording)
  if (recording !== wasRecording) {
    setWasRecording(recording)
    if (recording) setExpanded(false)
  }
  if (!b.available) return null
  const openPicker = () => setPicking(true)

  return (
    <section className={styles.backing} aria-label="음원" data-testid="backing-section" data-status={b.status}>
      <RuleLabel className={styles.cap} aria-hidden="true">
        음원
      </RuleLabel>
      {b.track ? (
        <div className={styles.line}>
          <IconButton
            size="sm"
            variant="secondary"
            icon={b.playing ? 'pause' : 'play'}
            aria-label={b.playing ? '음원 일시정지 (모두에게)' : '음원 재생 (모두에게)'}
            disabled={!b.canOperate}
            onClick={b.togglePlay}
          />
          <span className={styles.summary}>
            <span className={styles.title} title={b.track.title}>
              {b.track.title}
            </span>
            <span className={styles.time} data-testid="backing-time">
              {b.statusLabel ?? `${b.posText} / ${b.durationText}`}
            </span>
          </span>
          <IconButton
            size="sm"
            icon="chevronDown"
            className={cx(expanded && styles.flipped)}
            aria-label="음원 자세히"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          />
        </div>
      ) : (
        !b.adding && (
          <UiButton size="sm" className={styles.pick} icon={<Icon name="plus" size={16} />} onClick={openPicker}>
            음원 고르기
          </UiButton>
        )
      )}
      {/* 넣는 중인 곡: 곡이 걸려 있어도(바꾸는 중) 대화상자를 닫은 뒤의 진행·품질 확인이 여기 보인다 */}
      {b.adding && (
        <div className={styles.line} data-testid="backing-adding">
          <span className={styles.summary}>
            <span className={styles.title} title={b.adding.name}>
              {b.track ? '바꿀 곡: ' : ''}
              {b.adding.name ?? '음원'}
            </span>
            <span className={styles.time} role="status">
              {b.adding.label}
            </span>
          </span>
          <UiButton size="sm" variant={b.adding.phase === 'confirming' ? 'accent' : 'ghost'} onClick={b.adding.phase === 'confirming' ? openPicker : b.cancelAdding}>
            {b.adding.phase === 'confirming' ? '확인' : '취소'}
          </UiButton>
        </div>
      )}

      {b.notice && (
        <p className={cx(styles.hint, styles.warn)} role="status">
          {b.notice}
        </p>
      )}
      {b.syncHint && (
        <p className={styles.hint} role="status" data-testid="backing-sync-hint">
          {b.syncHint}
        </p>
      )}
      {b.error && (
        <Notice
          tone="bad"
          role="alert"
          className={styles.error}
          actions={
            <>
              {b.error.retry && (
                <UiButton size="sm" onClick={b.retryLoad}>
                  다시 받기
                </UiButton>
              )}
              <UiButton size="sm" variant="ghost" onClick={b.dismissError}>
                닫기
              </UiButton>
            </>
          }
        >
          {b.error.message}
        </Notice>
      )}

      {b.track && expanded && <BackingPanel b={b} onReplace={openPicker} />}
      {!b.track && !b.adding && <p className={styles.hint}>같이 들으며 연주할 곡을 넣습니다.</p>}
      {picking && <BackingPicker onClose={() => setPicking(false)} hint={BACKING_HEADPHONE_HINT} />}
    </section>
  )
}
