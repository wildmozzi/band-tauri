import { useCallback, useEffect, useMemo, useState } from 'react'
import { filterRooms } from './roomFilters'
import { useRoomOccupancyQuery, useRoomsQuery } from './queries'
import { publicRooms, toRoom, type Room } from './roomModel'

const EMPTY: Room[] = []

/** 목록 화면이 그릴 것: 불러오는 중 · 실패 · 받은 목록(rooms는 고른 장르만, total은 장르와 무관한 공개 방 수) */
export type RoomListState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rooms: Room[]; total: number }

/** 공개 합주실 목록(실시간 갱신, 비공개 방 제외) + 장르 필터. */
export function useRoomList() {
  const roomsQuery = useRoomsQuery()
  const [filter, setFilter] = useState<string>('all')

  useEffect(() => {
    if (roomsQuery.error) console.error('Failed to fetch rooms:', roomsQuery.error)
  }, [roomsQuery.error])

  const baseRooms = useMemo(() => (roomsQuery.data ? publicRooms(roomsQuery.data).map(toRoom) : EMPTY), [roomsQuery.data])
  // 악기 자리가 있는 방만 묻는다(P2-36 ⑦). 못 받았으면 숫자 없이 정원만
  const slotRoomIds = useMemo(() => baseRooms.filter((r) => r.instrumentSlots.some((s) => s.count > 0)).map((r) => r.id), [baseRooms])
  const occupancyQuery = useRoomOccupancyQuery(slotRoomIds)
  // 다시 읽기가 실패하는 동안은 옛 숫자를 두지 않는다(L-4). 물은 방만 숫자를 채운다 — 묻지 않은 방은 0이 아니라 모름(L-3)
  const occupancy = occupancyQuery.isError ? undefined : occupancyQuery.data
  const rooms = useMemo(() => {
    if (!occupancy) return baseRooms
    const asked = new Set(occupancy.asked)
    return baseRooms.map((r) => (asked.has(r.id) ? { ...r, instrumentFilled: occupancy.rooms[r.id] ?? {} } : r))
  }, [baseRooms, occupancy])
  const filtered = useMemo(() => filterRooms(rooms, filter), [rooms, filter])
  // 설정이 없으면(쿼리 비활성) 로딩 표시 없이 빈 목록
  const loading = roomsQuery.isLoading
  // 목록을 한 번도 못 받았는데 조회가 실패했다(오프라인·DB 장애): "방이 없습니다"가 아니라 오류로 보여 준다
  const failed = roomsQuery.isError && !roomsQuery.data

  const list = useMemo<RoomListState>(
    () => (loading ? { status: 'loading' } : failed ? { status: 'error' } : { status: 'ready', rooms: filtered, total: rooms.length }),
    [loading, failed, filtered, rooms.length],
  )
  const { refetch } = roomsQuery
  const retry = useCallback(() => { void refetch() }, [refetch])

  return { list, filter, setFilter, retry }
}
