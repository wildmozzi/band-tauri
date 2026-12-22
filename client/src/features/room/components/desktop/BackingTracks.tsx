import { useState } from 'react'
import { Dialog, Slider, Switch, UiButton } from '../../../../shared/ui/kit'
import type { BackingControls } from '../../hooks/useBackingControls'
import styles from './BackingSection.module.css'

/**
 * 트랙(보컬·드럼…) 대화상자: 켜기/끄기는 방 모두에게, 크기는 나만.
 * 왼쪽 칸은 스크롤되는 좁은 칸이라 팝업(Popover)은 잘린다 — 작은 대화상자로 띄운다.
 */
export function BackingTracks({ b }: { b: BackingControls }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <UiButton size="xs" onClick={() => setOpen(true)}>
        트랙
      </UiButton>
      {open && (
        <Dialog title="음원 트랙" description="켜기·끄기는 모두에게, 크기는 나만 바뀝니다." size="sm" onClose={() => setOpen(false)}>
          <ul className={styles.tracks}>
            {b.stems.map((stem) => (
              <li key={stem.name} className={styles.track}>
                <Switch checked={stem.on} disabled={!b.canOperate} onChange={(on) => b.setStem(stem.name, on)}>
                  {stem.label}
                </Switch>
                <Slider
                  label={`${stem.label} 크기 (나만)`}
                  cap="bar"
                  tone="neutral"
                  min={0}
                  max={2}
                  step={0.05}
                  value={stem.volume}
                  disabled={!stem.on}
                  onChange={(v) => b.setStemVolume(stem.name, v)}
                  valueText={`${Math.round(stem.volume * 100)}%`}
                />
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  )
}
