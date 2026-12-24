import type { MouseEvent } from 'react'
import { Tag, UiButton } from '../../../shared/ui/kit/core'
import { findInstrument, type InstrumentSlot } from '../roomModel'
import styles from './RoomExtras.module.css'

/** 바로 보이는 태그 수 — 나머지는 "+N"을 눌러 펼친다 */
const VISIBLE_TAGS = 3

export interface RoomExtrasProps {
  tags: string[]
  slots: InstrumentSlot[]
  /** 악기별 지금 연주 중인 수. 없으면(모름) "n자리"로 정원만 */
  filled?: Record<string, number>
  /** 숨긴 태그까지 펼친 상태 */
  tagsExpanded: boolean
  onToggleTags: (e: MouseEvent) => void
}

/** 방의 태그(앞 셋 + 펼치기)와 악기 자리 한 줄 — 목록의 줄과 내 합주실이 같이 쓴다. 보일 것이 없으면 그리지 않는다 */
export function RoomExtras({ tags, slots, filled, tagsExpanded, onToggleTags }: RoomExtrasProps) {
  const shownTags = tagsExpanded ? tags : tags.slice(0, VISIBLE_TAGS)
  const hiddenTags = tags.length - VISIBLE_TAGS
  const openSlots = slots.filter((slot) => slot.count > 0)
  if (tags.length === 0 && openSlots.length === 0) return null

  return (
    <div className={styles.extras}>
      {shownTags.map((tag) => (
        <Tag key={tag}>{tag}</Tag>
      ))}
      {hiddenTags > 0 && (
        <UiButton
          size="xs"
          variant="ghost"
          className={styles.moreTags}
          aria-expanded={tagsExpanded}
          aria-label={tagsExpanded ? '태그 접기' : `태그 ${hiddenTags}개 더 보기`}
          onClick={onToggleTags}
        >
          {tagsExpanded ? '접기' : `+${hiddenTags}`}
        </UiButton>
      )}
      {openSlots.length > 0 && (
        <ul className={styles.slots} aria-label="악기 자리">
          {openSlots.map((slot) => (
            <li key={slot.instrument}>
              {findInstrument(slot.instrument)?.name ?? slot.instrument} {filled ? `${filled[slot.instrument] ?? 0}/${slot.count}` : `${slot.count}자리`}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
