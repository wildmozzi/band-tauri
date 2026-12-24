/**
 * 합주실 목록·내 방·방 상세 서버 상태 (TanStack Query). 화면/페이지 훅은 Supabase를 직접 부르지 않는다.
 * 방 생성·비밀번호는 서버 API(roomApi.ts) 경유. 방 상세 조회는 roomApi.fetchRoomById(get_room RPC).
 *
 * 쿼리 키
 *   ['rooms', 'list']            공개 합주실 목록 (DB 행 전체, 화면에서 publicRooms/toRoom 변환)
 *   ['rooms', 'mine', userId]    내가 만든 방
 *   ['rooms', 'list', 'occupancy', ids]  목록에 보이는 방들의 악기별 연주 중인 수(서버 메모리, P2-36 ⑦). 목록 아래 키라 목록 무효화에 같이 다시 읽고,
 *                                누가 연주를 시작·멈추는 것은 DB에 남지 않아 15초마다도 다시 읽는다
 *   ['rooms', 'detail', roomId]  방 상세 (RoomDetail, 기본값을 채운 DetailRoom). 비공개 방도 id로 조회된다
 *
 * 무효화 규칙
 *   rooms 테이블 실시간 변경 → 목록·내 방 무효화(구독은 useRoomsQuery가 켜져 있는 동안만). 비활성 쿼리(닫힌 모달)는 stale 표시만 한다.
 *     상세는 stale 표시만 하고 다시 읽지 않는다 — 미니 플레이어가 보고 있어도 요청은 늘지 않는다(서버가 입·퇴장마다 어느 방이든 고친다).
 *     바뀐 방의 이름만 알림에 실려 온 값으로 캐시에 넣는다(미니 플레이어의 방 이름)
 *   내 방 모달 열기 → 열 때마다 서버에서 다시 읽는다(첫 열기 포함)
 *   내 방 삭제   → 내 방 캐시에서 제거 + 목록 무효화
 *   내 방 수정   → 내 방 캐시에 패치 적용 + 목록 무효화. 내 합주실 설정(useRoomEditor)은 상세 캐시도 갱신(미니 플레이어의 방 이름)
 *   방 상세 설정 저장(RoomDetail) → 위 '내 방 수정' + 비밀번호(서버 API)까지 성공한 뒤 patchRoomDetailCache로 상세 갱신
 *   참여자 수 새로고침 → 서버가 기록한 current_participants를 다시 읽어 상세 캐시 갱신 + 목록 무효화
 *                     (참여자 수는 서버(WebSocket 접속 수)만 쓴다. 클라이언트 UPDATE는 DB가 무시한다 — 011)
 *   방 상세에서 삭제 → 위 '내 방 삭제' + forgetRoomDetail로, 상세 화면이 내려간 뒤 상세 캐시 제거
 *                     (상세가 마운트된 채로 지우면 지운 방을 다시 조회한다 — removeQueriesWhenUnobserved)
 *   상세 조회 실패는 재시도하지 않는다(없는 방이면 바로 목록으로 — 기존 동작). 마운트마다 다시 확인(refetchOnMount: always)
 *   사용자 전환(features/auth) 때 상세·공개 목록은 사용자와 무관해 초기화하지 않는다
 */
import { useEffect } from 'react'
import { keepPreviousData, useMutation, useMutationState, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { TablesUpdate } from '../../shared/lib/database.types'
import { isSupabaseConfigured, supabase } from '../../shared/lib/supabaseClient'
import { removeQueriesWhenUnobserved } from '../../shared/lib/removeQueriesWhenUnobserved'
import { fetchRoomById, fetchRoomOccupancy } from './roomApi'
import type { DbRoom, MyRoom } from './roomModel'
import { normalizeDetailRoom, type DetailRoom } from './roomModel'

export const roomKeys = {
  all: ['rooms'] as const,
  list: () => [...roomKeys.all, 'list'] as const,
  mines: () => [...roomKeys.all, 'mine'] as const,
  mine: (userId: string | null | undefined) => [...roomKeys.mines(), userId ?? null] as const,
  occupancy: (ids: readonly string[]) => [...roomKeys.list(), 'occupancy', ids.join(',')] as const,
  details: () => [...roomKeys.all, 'detail'] as const,
  detail: (roomId: string | null | undefined) => [...roomKeys.details(), roomId ?? null] as const,
}

function requireClient() {
  if (!supabase) throw new Error('Supabase not configured')
  return supabase
}

// ---------- 데이터 접근 ----------

export const roomsApi = {
  /** 보이는 방 전체(최신순). 남의 비공개 방은 RLS가 숨긴다 */
  async listRooms(): Promise<DbRoom[]> {
    const { data, error } = await requireClient()
      .from('rooms')
      .select('*')
      .order('created_at', { ascending: false })
    if (error) throw error
    return data as DbRoom[]
  },

  async listMyRooms(userId: string): Promise<MyRoom[]> {
    const { data, error } = await requireClient()
      .from('rooms')
      .select('*')
      .eq('host_id', userId)
      .order('created_at', { ascending: false })
    if (error) throw error
    return data as MyRoom[]
  },

  /** 방장 본인 방만 삭제 */
  async deleteRoom(roomId: string, userId: string): Promise<void> {
    const { error } = await requireClient()
      .from('rooms')
      .delete()
      .eq('id', roomId)
      .eq('host_id', userId)
    if (error) throw error
  },

  /** 방장 본인 방만 수정 */
  async updateRoom(roomId: string, userId: string, update: TablesUpdate<'rooms'>): Promise<void> {
    const { error } = await requireClient()
      .from('rooms')
      .update(update)
      .eq('id', roomId)
      .eq('host_id', userId)
    if (error) throw error
  },

  /** 방 상세 (비공개 방 포함). 없으면 'room not found' 오류 */
  async getRoomDetail(roomId: string): Promise<DetailRoom> {
    const data = await fetchRoomById(roomId)
    if (!data) throw new RoomNotFoundError(roomId)
    return normalizeDetailRoom(data)
  },

  /** 서버가 기록한 참여자 수 (방장 화면의 '참여자 수 새로고침'). 없는 방이면 RoomNotFoundError */
  async getParticipantCount(roomId: string): Promise<number> {
    const room = await roomsApi.getRoomDetail(roomId)
    return room.current_participants ?? 0
  },

  /** rooms 테이블 변경 구독. changed는 바뀐 뒤의 행(삭제면 비어 있다). 반환값을 호출하면 해제 */
  subscribeRoomChanges(onChange: (changed: Partial<DbRoom>) => void): () => void {
    if (!supabase) return () => {}
    const sb = supabase
    const channel = sb
      .channel('rooms-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'rooms' }, (payload) => onChange(payload.new))
      .subscribe()
    return () => {
      sb.removeChannel(channel)
    }
  },
}

// ---------- 훅 ----------

/**
 * 목록에 보이는 방들의 악기별 연주 중인 수(data.asked = 물은 방). 못 받으면(서버 없음·오류) 쓰는 쪽은 정원만 보인다 —
 * 한 번 받은 뒤 다시 읽기가 실패해도 react-query는 data를 남기므로 isError를 함께 본다(useRoomList, #343 리뷰 L-4).
 * 방이 바뀌어 다시 물을 때는 앞 숫자를 둔다(깜빡임 없음 — 그동안 새로 생긴 방은 asked에 없어 정원만)
 */
export function useRoomOccupancyQuery(ids: readonly string[]) {
  return useQuery({
    queryKey: roomKeys.occupancy(ids),
    queryFn: () => fetchRoomOccupancy(ids),
    enabled: ids.length > 0,
    staleTime: 5_000,
    refetchInterval: 15_000,
    retry: false,
    placeholderData: keepPreviousData,
  })
}

/** 보이는 방 목록 + 실시간 변경 시 재조회 */
export function useRoomsQuery() {
  const qc = useQueryClient()
  const enabled = isSupabaseConfigured()

  useEffect(() => {
    if (!enabled) return
    return roomsApi.subscribeRoomChanges(({ id, title }) => {
      // 캐시에 넣으면 stale 표시가 풀리므로 이름을 먼저 넣고 표시한다
      if (id && title) patchRoomDetailCache(qc, id, { title })
      void qc.invalidateQueries({ queryKey: roomKeys.details(), refetchType: 'none' })
      // RoomDetail(이 계층 밖)의 수정·삭제도 실시간으로 들어오므로 내 방까지 무효화한다
      void qc.invalidateQueries({ queryKey: roomKeys.list() })
      void qc.invalidateQueries({ queryKey: roomKeys.mines() })
    })
  }, [enabled, qc])

  return useQuery({
    queryKey: roomKeys.list(),
    queryFn: roomsApi.listRooms,
    enabled,
  })
}

/** 내가 만든 방. 보기 시작할 때마다(내 합주실 열기) 받아 둔 값이 새것이어도 서버에서 다시 읽는다 */
export function useMyRoomsQuery(userId: string | undefined) {
  return useQuery({
    queryKey: roomKeys.mine(userId),
    queryFn: () => roomsApi.listMyRooms(userId!),
    enabled: Boolean(userId) && isSupabaseConfigured(),
    refetchOnMount: 'always',
  })
}

export function useDeleteRoomMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ roomId, userId }: { roomId: string; userId: string }) => roomsApi.deleteRoom(roomId, userId),
    onSuccess: (_void, { roomId, userId }) => {
      qc.setQueryData<MyRoom[]>(roomKeys.mine(userId), prev => prev?.filter(r => r.id !== roomId))
      return qc.invalidateQueries({ queryKey: roomKeys.list() })
    },
  })
}

const UPDATE_ROOM_KEY = [...roomKeys.all, 'update'] as const

export function useUpdateRoomMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: UPDATE_ROOM_KEY,
    mutationFn: ({ roomId, userId, update }: { roomId: string; userId: string; update: TablesUpdate<'rooms'> & Partial<MyRoom> }) =>
      roomsApi.updateRoom(roomId, userId, update),
    onSuccess: (_void, { roomId, userId, update }) => {
      patchMyRoomCache(qc, userId, roomId, update)
      // 저장 전에 시작한 조회가 끝나며 저장 전 값으로 덮지 않게 다시 읽는다
      if (qc.getQueryState(roomKeys.mine(userId))?.fetchStatus === 'fetching') void qc.invalidateQueries({ queryKey: roomKeys.mine(userId) })
      return qc.invalidateQueries({ queryKey: roomKeys.list() })
    },
  })
}

/** 저장하고 있는 방들의 id — 그동안 설정을 다시 열면 저장 전 값으로 시작하므로 열지 않는다 */
export function useSavingRoomIds(): readonly string[] {
  return useMutationState({
    filters: { mutationKey: UPDATE_ROOM_KEY, status: 'pending' },
    select: (m) => (m.state.variables as { roomId: string }).roomId,
  })
}

function patchMyRoomCache(
  qc: ReturnType<typeof useQueryClient>,
  userId: string | undefined,
  roomId: string,
  patch: Partial<MyRoom>,
) {
  qc.setQueryData<MyRoom[]>(roomKeys.mine(userId), prev =>
    prev?.map(r => (r.id === roomId ? { ...r, ...patch } : r)),
  )
}

// ---------- 방 상세 (RoomDetail) ----------

/** 그 id의 방이 없음(삭제됨). 일시적 조회 실패와 구분해 화면이 목록으로 이동한다 */
export class RoomNotFoundError extends Error {
  constructor(roomId: string) {
    super('room not found')
    this.name = 'RoomNotFoundError'
    this.roomId = roomId
  }
  roomId: string
}

const roomDetailOptions = (roomId: string | undefined) => ({
  queryKey: roomKeys.detail(roomId),
  queryFn: () => roomsApi.getRoomDetail(roomId!),
  enabled: Boolean(roomId) && isSupabaseConfigured(),
  retry: false,
})

const selectTitle = (room: DetailRoom) => room.title

/**
 * 방 상세. 실패는 재시도하지 않는다(없는 방 → 화면이 목록으로 이동).
 * 마운트할 때마다 다시 확인한다(미니 플레이어에서 돌아온 사이 삭제·수정된 방 반영 — 기존 동작). 캐시는 그동안 바로 보여준다
 */
export function useRoomDetailQuery(roomId: string | undefined) {
  return useQuery({ ...roomDetailOptions(roomId), refetchOnMount: 'always' })
}

/**
 * 방 이름만(미니 플레이어). 방 상세와 같은 캐시라 방 화면이 받아 둔 이름을 그대로 쓰고, 이름이 바뀌면(설정 저장의 캐시 패치,
 * 목록의 실시간 알림) 따라 바뀐다. 떠나는 순간 30초 넘은 값이면 한 번 다시 읽는다. roomId가 없으면 조회하지 않는다. 모르면 null
 */
export function useRoomTitle(roomId: string | undefined): string | null {
  return useQuery({ ...roomDetailOptions(roomId), select: selectTitle }).data ?? null
}

export function patchRoomDetailCache(qc: QueryClient, roomId: string, patch: Partial<DetailRoom>) {
  qc.setQueryData<DetailRoom>(roomKeys.detail(roomId), prev => (prev ? { ...prev, ...patch } : prev))
}

/** 삭제한 방의 상세 캐시 제거. 보고 있는 화면(상세)이 있으면 그 화면이 내려간 뒤에 지운다 */
export function forgetRoomDetail(qc: QueryClient, roomId: string) {
  removeQueriesWhenUnobserved(qc, roomKeys.detail(roomId))
}

export function useSyncParticipantsMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ roomId }: { roomId: string }) => roomsApi.getParticipantCount(roomId),
    onSuccess: (count, { roomId }) => {
      patchRoomDetailCache(qc, roomId, { current_participants: count })
      return qc.invalidateQueries({ queryKey: roomKeys.list() })
    },
  })
}
