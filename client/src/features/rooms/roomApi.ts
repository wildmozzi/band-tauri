// 방 생성/비밀번호 API (P2-6). 비밀번호는 서버가 해시해서 저장하므로 방 생성은 서버를 거친다.
// 방 조회는 Supabase: 비공개 방도 id를 알면 get_room(id)로 조회한다(목록에는 RLS로 숨김).
import { getApiUrl } from '../../shared/lib/apiUrl'
import { authHeaders } from '../../shared/lib/authHeaders'
import { supabase } from '../../shared/lib/supabaseClient'

export interface CreateRoomInput {
  title: string
  description: string | null
  genre: string
  maxParticipants: number
  tags: string[]
  freeJoin: boolean
  isPrivate: boolean
  instrumentSlots: { instrument: string; count: number }[]
  /** 비우면 비밀번호 없음 */
  password: string | null
}

export type RoomRecord = Record<string, unknown> & { id: string }

async function call<T>(method: string, path: string, body: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${getApiUrl()}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.')
  }
  let data: { success?: boolean; error?: string } & Record<string, unknown> = {}
  try {
    data = await res.json()
  } catch {
    // 본문 없음
  }
  if (!res.ok || data.success === false) {
    throw new Error(typeof data.error === 'string' ? data.error : `요청 실패 (${res.status})`)
  }
  return data as T
}

export async function createRoom(input: CreateRoomInput): Promise<RoomRecord> {
  const { room } = await call<{ room: RoomRecord }>('POST', '/api/rooms', input)
  return room
}

/** 방장만. null이면 비밀번호 해제 */
export async function setRoomPassword(roomId: string, password: string | null): Promise<boolean> {
  const { hasPassword } = await call<{ hasPassword: boolean }>('PUT', `/api/rooms/${encodeURIComponent(roomId)}/password`, { password })
  return hasPassword
}

/** 방마다 악기별 연주 중인 수: { [roomId]: { [instrument]: n } }. 사람이 없는 방은 빠진다 */
export type RoomOccupancy = Record<string, Record<string, number>>

/** 한 번에 물을 수 있는 방 수(서버 OCCUPANCY_MAX_ROOMS) — 넘는 방(오래된 쪽)은 묻지 않는다 */
export const OCCUPANCY_MAX_ROOMS = 100

/**
 * 합주실 목록의 악기 자리 표시 (P2-36 ⑦): 누가 어떤 악기를 연주 중인지는 DB에 없고 시그널링 서버 메모리에만 있다 —
 * 서버가 숫자만 내준다(로그인 없이, GET /api/rooms/occupancy).
 */
export async function fetchRoomOccupancy(ids: readonly string[]): Promise<RoomOccupancy> {
  const res = await fetch(`${getApiUrl()}/api/rooms/occupancy?ids=${ids.slice(0, OCCUPANCY_MAX_ROOMS).map(encodeURIComponent).join(',')}`)
  if (!res.ok) throw new Error(`악기 자리 조회 실패 (${res.status})`)
  return ((await res.json()) as { rooms: RoomOccupancy }).rooms
}

/** PostgREST: uuid 형식이 아닌 id(잘린 초대 링크·오타) — 일시 오류가 아니라 "그런 방 없음"이다 (#197 리뷰 L-1) */
export const INVALID_UUID_CODE = '22P02'

/** get_room 함수가 없음(마이그레이션 008 전, 또는 PostgREST 스키마 캐시 재적재 중): PostgREST PGRST202, Postgres 42883 */
const FUNCTION_MISSING_CODES: readonly string[] = ['PGRST202', '42883']

/**
 * id로 방 하나 조회 (비공개 방 포함). null은 **없는 것이 확실할 때만**(RPC가 성공해 0행, 또는 형식이 틀린 id) — 이 판정으로
 * 세션이 끝난다(useRoomPresence). 일시·알 수 없는 오류는 던진다.
 * 함수가 없을 때만 일반 select로 폴백하고, 폴백의 0행은 RLS가 비공개 방을 숨긴 것일 수 있어 "없음"으로 보지 않는다(#268 리뷰 H-1).
 */
export async function fetchRoomById(roomId: string): Promise<RoomRecord | null> {
  if (!supabase) return null
  const rpc = await supabase.rpc('get_room', { p_room_id: roomId })
  if (!rpc.error) {
    const rows = (rpc.data ?? []) as RoomRecord[]
    return rows[0] ?? null
  }
  if (rpc.error.code === INVALID_UUID_CODE) return null
  if (!FUNCTION_MISSING_CODES.includes(rpc.error.code)) throw rpc.error
  const { data, error } = await supabase.from('rooms').select('*').eq('id', roomId).maybeSingle()
  if (error?.code === INVALID_UUID_CODE) return null
  if (error) throw error
  if (!data) throw rpc.error
  return data as RoomRecord
}
