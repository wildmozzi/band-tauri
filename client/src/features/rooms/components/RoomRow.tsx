import type { MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { Icon, StatusDot, Tag, UiButton, uiButtonClass } from '../../../shared/ui/kit/core'
import { cx } from '../../../shared/ui/cx'
import { roomEntryTarget } from '../roomAccess'
import { findInstrument, roomStatusLabel, type Room } from '../roomModel'
import styles from './RoomRow.module.css'

/** 줄에 바로 보이는 태그 수 — 나머지는 "+N"을 눌러 펼친다 */
const VISIBLE_TAGS = 3

export interface RoomRowProps {
  room: Room
  /** 로그인 여부 — 잠긴 방은 로그인해야 들어간다(roomEntryTarget) */
  signedIn: boolean
  /** 숨긴 태그까지 펼친 상태 */
  tagsExpanded: boolean
  onToggleTags: (e: MouseEvent, roomId: string) => void
}

/** 넓은 화면의 목록 머리줄(칸 이름). 줄의 값마다 화면 낭독기용 이름이 따로 있어 장식으로 둔다 */
export function RoomRowHead() {
  return (
    <div className={cx(styles.columns, styles.head)} aria-hidden="true">
      <span>방</span>
      <span>장르</span>
      <span>상태</span>
      <span>인원</span>
      <span>참여</span>
    </div>
  )
}

/**
 * 합주실 목록의 한 줄. 줄 어디를 눌러도 방으로 들어간다 — 방 이름 링크 하나가 줄 전체를 덮고(키보드·화면 낭독기에는 링크 하나),
 * 끝의 '입장'은 그 링크를 눈에 보이게 한 표시일 뿐이다. 값 앞의 이름(장르·상태·인원·참여)은 화면 낭독기에만 읽힌다 — 눈에는 넓은 화면은
 * 목록 머리줄이, 좁은 화면은 값 뒤의 단위('명', '참여')가 무엇인지 알린다.
 */
export function RoomRow({ room, signedIn, tagsExpanded, onToggleTags }: RoomRowProps) {
  const target = roomEntryTarget(room, signedIn)
  const tags = tagsExpanded ? room.tags : room.tags.slice(0, VISIBLE_TAGS)
  const hiddenTags = room.tags.length - VISIBLE_TAGS
  const slots = room.instrumentSlots.filter((slot) => slot.count > 0)
  const locked = room.status === 'locked'

  return (
    <li className={cx(styles.columns, styles.row)}>
      <div className={styles.main}>
        <h3 className={styles.title}>
          <Link to={target.to} state={target.state} className={styles.link}>
            {room.hasPassword && <Icon name="lock" label="비밀번호 필요" className={styles.lock} />}
            {room.title}
          </Link>
        </h3>
        <p className={styles.vibe}>{room.vibe}</p>
        {(room.tags.length > 0 || slots.length > 0) && (
          <div className={styles.extras}>
            {tags.map((tag) => (
              <Tag key={tag}>{tag}</Tag>
            ))}
            {hiddenTags > 0 && (
              <UiButton
                size="xs"
                variant="ghost"
                className={styles.moreTags}
                aria-expanded={tagsExpanded}
                aria-label={tagsExpanded ? '태그 접기' : `태그 ${hiddenTags}개 더 보기`}
                onClick={(e) => onToggleTags(e, room.id)}
              >
                {tagsExpanded ? '접기' : `+${hiddenTags}`}
              </UiButton>
            )}
            {slots.length > 0 && (
              <ul className={styles.slots} aria-label="악기 자리">
                {slots.map((slot) => (
                  <li key={slot.instrument}>
                    {findInstrument(slot.instrument)?.name ?? slot.instrument} 0/{slot.count}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className={styles.meta}>
        <span className={styles.cell}>
          <span className={styles.cellLabel}>장르</span>
          <span>{room.genre}</span>
        </span>
        <span className={styles.cell}>
          <span className={styles.cellLabel}>상태</span>
          {locked ? (
            <span className={styles.locked}>
              <Icon name="lock" />
              {roomStatusLabel(room.status)}
            </span>
          ) : (
            <StatusDot status={room.status === 'recording' ? 'bad' : 'ok'}>{roomStatusLabel(room.status)}</StatusDot>
          )}
        </span>
        <span className={styles.cell}>
          <span className={styles.cellLabel}>인원</span>
          <span>
            <span>
              {room.musicians}/{room.capacity}
            </span>
            <span className={styles.unit}>명</span>
          </span>
        </span>
        <span className={styles.cell}>
          <span className={styles.cellLabel}>참여</span>
          <span>
            <span>{room.freeJoin ? '자유' : '승인'}</span>
            {/* 값의 이름("참여")을 화면 낭독기가 이미 읽는다 — 눈에만 보이는 단위다 */}
            <span className={styles.unit} aria-hidden="true">
              {' '}
              참여
            </span>
          </span>
        </span>
      </div>

      <span className={uiButtonClass({ touch: true }, styles.enter)} aria-hidden="true">
        {locked ? '초대 필요' : '입장'}
      </span>
    </li>
  )
}
