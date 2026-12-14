import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Dialog, Icon, StatusDot, Tag, UiButton, uiButtonClass } from '../../../shared/ui/kit'
import { effectiveRoomCapacity, formatDate, myRoomStatusLabel, type MyRoom } from '../roomModel'
import { useExpandedTags } from '../useExpandedTags'
import type { MyRoomsState } from '../useMyRooms'
import { RoomExtras } from './RoomExtras'
import styles from './MyRoomsDialog.module.css'

export interface MyRoomsDialogProps {
  list: MyRoomsState
  /** 설정을 저장하고 있는 방 — 끝날 때까지 다시 열 수 없다 */
  savingRoomIds: readonly string[]
  /** 목록 불러오기 다시 시도 */
  onRetry: () => void
  onClose: () => void
  onCreateRoom: () => void
  onEdit: (room: MyRoom) => void
  onDelete: (roomId: string) => void
}

/** "내가 만든 합주실" 대화상자의 모양: 방마다 입장·설정·삭제(불러오는 중·실패·빈 목록 포함). 그리기만 한다 — 데이터는 MyRooms가 넘긴다 */
export function MyRoomsDialog({ list, savingRoomIds, onRetry, onClose, onCreateRoom, onEdit, onDelete }: MyRoomsDialogProps) {
  const { expandedTags, toggleTagsExpanded } = useExpandedTags()

  return (
    <Dialog title="내가 만든 합주실" onClose={onClose} size="lg">
      {list.status === 'loading' ? (
        <State role="status">불러오는 중...</State>
      ) : list.status === 'error' ? (
        <State
          role="alert"
          action={
            <UiButton touch onClick={onRetry}>
              다시 시도
            </UiButton>
          }
        >
          내 합주실 목록을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.
        </State>
      ) : list.rooms.length === 0 ? (
        <State
          action={
            <UiButton
              touch
              variant="primary"
              icon={<Icon name="plus" />}
              onClick={() => {
                onClose()
                onCreateRoom()
              }}
            >
              새 합주실 만들기
            </UiButton>
          }
        >
          아직 만든 합주실이 없습니다.
        </State>
      ) : (
        <ul className={styles.rooms}>
          {list.rooms.map((room) => (
            <li key={room.id} className={styles.room}>
              <div className={styles.main}>
                <div className={styles.head}>
                  <h3 className={styles.title}>{room.title}</h3>
                  {room.is_private && <Tag>비공개</Tag>}
                  {room.has_password && <Icon name="lock" label="비밀번호" className={styles.lock} />}
                </div>
                {room.description && <p className={styles.description}>{room.description}</p>}
                <ul className={styles.facts} aria-label="방 정보">
                  <li>
                    <RoomStatus status={room.status} />
                  </li>
                  <li>{room.genre || '기타'}</li>
                  <li>{`${room.current_participants}/${effectiveRoomCapacity(room.max_participants)}명`}</li>
                  <li>{room.free_join !== false ? '자유 참여' : '승인 필요'}</li>
                  <li>{formatDate(room.created_at)}</li>
                </ul>
                <RoomExtras
                  tags={room.tags ?? []}
                  slots={room.instrument_slots ?? []}
                  tagsExpanded={expandedTags.has(room.id)}
                  onToggleTags={(e) => toggleTagsExpanded(e, room.id)}
                />
              </div>
              <div className={styles.actions} role="group" aria-label={room.title}>
                <Link to={`/rooms/${room.id}`} className={uiButtonClass({ touch: true }, styles.action)} onClick={onClose}>
                  입장
                </Link>
                <UiButton touch variant="ghost" className={styles.action} disabled={savingRoomIds.includes(room.id)} onClick={() => onEdit(room)}>
                  {savingRoomIds.includes(room.id) ? '저장 중...' : '설정'}
                </UiButton>
                <UiButton touch variant="ghost" className={styles.action} onClick={() => onDelete(room.id)}>
                  삭제
                </UiButton>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  )
}

function RoomStatus({ status }: { status: string }) {
  const label = myRoomStatusLabel(status)
  if (status === 'open' || status === 'recording') return <StatusDot status={status === 'open' ? 'ok' : 'bad'}>{label}</StatusDot>
  return (
    <span className={styles.locked}>
      <Icon name="lock" />
      {label}
    </span>
  )
}

/** 목록 대신 놓는 안내 */
function State({ role, action, children }: { role?: 'status' | 'alert'; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.state} role={role}>
      <p className={styles.stateText}>{children}</p>
      {action}
    </div>
  )
}
