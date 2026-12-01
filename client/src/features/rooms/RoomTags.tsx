// 옛 모양의 태그·악기 표시 — '내 합주실' 대화상자(MyRoomsModal)만 쓴다. 방 목록은 components/RoomRow가 새 부품으로 그린다.
import { findInstrument, type InstrumentSlot } from './roomModel'
import './MyRoomsModal.css'

interface TagOverflowProps {
  roomId: string
  tags: string[]
  /** 'my-room-tag' */
  tagClassName: string
  expanded: boolean
  onToggle: (e: React.MouseEvent, roomId: string) => void
}

/** 앞 3개 태그 + "+N" 칩(클릭 시 나머지 팝업). */
export function TagOverflow({ roomId, tags, tagClassName, expanded, onToggle }: TagOverflowProps) {
  return (
    <>
      {tags.slice(0, 3).map(tag => (
        <span key={tag} className={tagClassName}>{tag}</span>
      ))}
      {tags.length > 3 && (
        <span
          className={`${tagClassName} more clickable`}
          onClick={(e) => onToggle(e, roomId)}
        >
          +{tags.length - 3}
          {expanded && (
            <div className="tags-popup">
              {tags.slice(3).map(tag => (
                <span key={tag} className="popup-tag">{tag}</span>
              ))}
            </div>
          )}
        </span>
      )}
    </>
  )
}

interface InstrumentBadgesProps {
  slots: InstrumentSlot[]
  /** 'my-room-instruments' */
  className: string
  /** 'my-room-inst' */
  itemClassName: string
}

/** 0보다 큰 악기 슬롯을 아이콘 + "0/N"으로 표시. */
export function InstrumentBadges({ slots, className, itemClassName }: InstrumentBadgesProps) {
  return (
    <div className={className}>
      {slots.filter(s => s.count > 0).map(slot => {
        const inst = findInstrument(slot.instrument)
        return (
          <span key={slot.instrument} className={itemClassName} title={inst?.name}>
            {inst?.icon} <span className="inst-slot-count">0/{slot.count}</span>
          </span>
        )
      })}
    </div>
  )
}
