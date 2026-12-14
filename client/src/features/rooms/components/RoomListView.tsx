import type { MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { Icon, Panel, UiButton, uiFocusRing, uiText } from '../../../shared/ui/kit/core'
import { cx } from '../../../shared/ui/cx'
import type { RoomListState } from '../useRoomList'
import { GenreFilter } from './GenreFilter'
import { RoomCodeJoin } from './RoomCodeJoin'
import { RoomRow, RoomRowHead } from './RoomRow'
import styles from './RoomListView.module.css'

export interface RoomListViewProps {
  list: RoomListState
  /** 고른 장르(roomFilters의 id) */
  filter: string
  onFilterChange: (filterId: string) => void
  /** 목록 불러오기 다시 시도 */
  onRetry: () => void
  signedIn: boolean
  onOpenMyRooms: () => void
  onCreateRoom: () => void
  /** 방 코드·초대 링크에서 알아낸 방으로 들어간다 */
  onJoinByCode: (roomId: string) => void
  /** 태그를 펼친 방(useExpandedTags) */
  expandedTags: ReadonlySet<string>
  onToggleTags: (e: MouseEvent, roomId: string) => void
}

/**
 * 합주실 목록 화면의 모양: 제목과 내 합주실·새 합주실 버튼, 방 코드 입장, 장르 고르기, 목록(불러오는 중·실패·빈 목록 포함).
 * 그리기만 한다 — 목록 데이터와 화면 이동은 Rooms가 넘긴다.
 */
export function RoomListView({
  list,
  filter,
  onFilterChange,
  onRetry,
  signedIn,
  onOpenMyRooms,
  onCreateRoom,
  onJoinByCode,
  expandedTags,
  onToggleTags,
}: RoomListViewProps) {
  return (
    <div className={cx(uiText, styles.page)}>
      <header className={styles.head}>
        <div className={styles.heading}>
          <h1 className={styles.title}>합주실 찾기</h1>
          <p className={styles.sub}>전 세계 음악가들과 실시간으로 연주하세요</p>
        </div>
        <div className={styles.actions}>
          <UiButton touch onClick={onOpenMyRooms}>
            내 합주실
          </UiButton>
          <UiButton touch variant="primary" icon={<Icon name="plus" />} onClick={onCreateRoom}>
            새 합주실 만들기
          </UiButton>
        </div>
      </header>

      <RoomCodeJoin onJoin={onJoinByCode} />
      <GenreFilter value={filter} onChange={onFilterChange} />

      <Panel as="section" padding="none" className={styles.list} aria-labelledby="room-list-title">
        <h2 id="room-list-title" className={styles.listTitle}>
          공개 합주실
        </h2>
        {list.status === 'loading' ? (
          <p className={styles.state} role="status">
            방 목록을 불러오는 중...
          </p>
        ) : list.status === 'error' ? (
          <div className={styles.state} role="alert">
            <p className={styles.stateText}>합주실 목록을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.</p>
            <UiButton touch onClick={onRetry}>
              다시 시도
            </UiButton>
          </div>
        ) : list.rooms.length === 0 ? (
          <p className={styles.state}>
            {list.total === 0 ? '아직 생성된 합주실이 없습니다. 첫 번째 방을 만들어보세요!' : '해당 장르의 합주실이 없습니다.'}
          </p>
        ) : (
          <>
            <RoomRowHead />
            <ul className={styles.rows}>
              {list.rooms.map((room) => (
                <RoomRow key={room.id} room={room} signedIn={signedIn} tagsExpanded={expandedTags.has(room.id)} onToggleTags={onToggleTags} />
              ))}
            </ul>
          </>
        )}
      </Panel>

      {!signedIn && (
        <p className={styles.loginHint}>
          합주실을 만들거나 잠긴 방에 입장하려면{' '}
          <Link to="/auth" className={cx(uiFocusRing, styles.loginLink)}>
            로그인
          </Link>
          이 필요합니다.
        </p>
      )}
    </div>
  )
}
