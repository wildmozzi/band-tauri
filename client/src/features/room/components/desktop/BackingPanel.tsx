import { IconButton, Slider, UiButton } from '../../../../shared/ui/kit'
import { cx } from '../../../../shared/ui/cx'
import type { BackingControls } from '../../hooks/useBackingControls'
import { BACKING_HEADPHONE_HINT } from '../../backingModel'
import { BackingTracks } from './BackingTracks'
import styles from './BackingSection.module.css'

const percent = (v: number) => `${Math.round(v * 100)}%`

/** 음원 칸을 펼친 부분: 위치 막대, 마지막 조작, 준비, 내 음량, 트랙·바꾸기·내리기 */
export function BackingPanel({ b, onReplace }: { b: BackingControls; onReplace: () => void }) {
  return (
    <div className={styles.panel} data-testid="backing-panel">
      <div className={styles.seek}>
        <Slider
          label="재생 위치 (모두에게)"
          cap="bar"
          tone="neutral"
          min={0}
          max={Math.max(1, b.durationSec)}
          step={1}
          value={b.posSec}
          valueText={`${b.posText} / ${b.durationText}`}
          disabled={!b.canOperate}
          onChange={b.scrubTo}
          onCommit={b.seekTo}
        />
        <UiButton size="xs" variant="ghost" disabled={!b.canOperate} onClick={b.restart}>
          처음으로
        </UiButton>
      </div>

      {b.byText && (
        <p className={cx(styles.hint, b.byFresh && styles.fresh)} role="status" data-testid="backing-by">
          {b.byText}
        </p>
      )}
      {b.readiness && (
        <p className={styles.hint} data-testid="backing-ready">
          <span className={cx(b.readiness.ready === b.readiness.total && styles.ok)}>
            준비 {b.readiness.ready}/{b.readiness.total}
          </span>
          {b.readiness.waiting && ` — ${b.readiness.waiting}`}
        </p>
      )}

      <div className={styles.volume}>
        <IconButton size="sm" icon={b.muted ? 'mute' : 'volume'} pressed={b.muted} aria-label="음원 소리 끄기 (나만)" onClick={b.toggleMuted} />
        <Slider label="음원 크기 (나만)" cap="bar" tone="neutral" min={0} max={2} step={0.05} value={b.volume} onChange={b.setVolume} valueText={percent(b.volume)} />
      </div>

      <div className={styles.actions}>
        {b.stems.length > 1 && <BackingTracks b={b} />}
        <UiButton size="xs" onClick={onReplace}>
          바꾸기
        </UiButton>
        <UiButton size="xs" variant="ghost" disabled={!b.canOperate} onClick={b.unload}>
          내리기
        </UiButton>
      </div>
      {/* 좁은 칸이라 한 줄만 — 전체 글은 마우스 도움말과 고르기 대화상자에 있다 */}
      <p className={styles.hint} title={BACKING_HEADPHONE_HINT}>
        헤드폰으로 들으세요.
      </p>
    </div>
  )
}
