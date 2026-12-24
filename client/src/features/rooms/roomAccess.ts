/**
 * 방 입장 접근 제어 (P2-6): 비밀번호 방, 비공개 방(초대 링크/방 코드).
 * 비밀번호 검증과 실패 제한은 서버가 한다. 여기는 입력 해석·에러 표시·세션 내 비밀번호 기억만.
 */

export const ROOM_PASSWORD_MIN = 6
export const ROOM_PASSWORD_MAX = 64

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/** 방 코드 또는 초대 링크에서 방 id를 꺼낸다. 알아볼 수 없으면 null */
export function parseRoomCode(input: string): string | null {
  const text = input.trim()
  if (!text) return null
  const fromPath = text.match(new RegExp(`/rooms/(${UUID_RE.source})`, 'i'))
  if (fromPath) return fromPath[1].toLowerCase()
  const exact = text.match(new RegExp(`^${UUID_RE.source}$`, 'i'))
  return exact ? exact[0].toLowerCase() : null
}

/** 목록에서 방으로 들어가는 링크의 목적지 */
export interface RoomEntryTarget {
  to: string
  /** 로그인 화면이 로그인 뒤 돌아갈 곳 */
  state?: { from: string }
}

/**
 * 목록에서 방으로 들어가는 곳: 잠긴 방은 로그인해야 들어간다 — 로그인 화면으로 보내고 돌아올 방을 넘긴다.
 * 돌아올 곳은 주소(?from=)에도 싣는다: 링크를 새 탭으로 열면 history state(state.from)는 따라가지 않는다(P2-36 ⑤, features/auth/useAuthRedirect)
 */
export function roomEntryTarget(room: { id: string; status: string }, signedIn: boolean): RoomEntryTarget {
  const path = `/rooms/${room.id}`
  return room.status === 'locked' && !signedIn ? { to: `/auth?from=${encodeURIComponent(path)}`, state: { from: path } } : { to: path }
}

/** 초대 링크. 데스크톱 앱(tauri://)에서는 웹 주소(VITE_PUBLIC_WEB_URL)를 쓴다 */
export function inviteLink(roomId: string, webBase: string | undefined, origin: string): string {
  const base = webBase || (/^https?:/.test(origin) ? origin : '')
  return base ? `${base.replace(/\/+$/, '')}/rooms/${roomId}` : roomId
}

/** 방 비밀번호 입력 검증 (서버와 같은 규칙: NFC 기준 6~64자). 문제 없으면 null */
export function validateRoomPasswordInput(raw: string): string | null {
  const password = raw.normalize('NFC')
  if (password.length < ROOM_PASSWORD_MIN) return `비밀번호는 ${ROOM_PASSWORD_MIN}자 이상이어야 합니다.`
  if (password.length > ROOM_PASSWORD_MAX) return `비밀번호는 ${ROOM_PASSWORD_MAX}자 이하여야 합니다.`
  return null
}

/**
 * room-not-found: 방이 없다 — 보고 있던 방이 종료(삭제)된 뒤 재연결하면 받는다(서버 membership checkRoom).
 * room-unavailable: 서버의 방 조회가 실패했다(DB 일시 장애) — 방이 없다는 뜻이 아니므로 세션을 유지하고 자동 재시도한다(#189 리뷰 H-1)
 */
export type JoinErrorCode = 'password-required' | 'password-invalid' | 'password-rate-limited' | 'password-busy' | 'room-full' | 'room-not-found' | 'room-unavailable'

export interface JoinError {
  code: JoinErrorCode
  roomId: string | null
  remainingAttempts: number | null
  retryAfterMs: number | null
  /** room-full: 서버가 적용한 정원(관람 포함) */
  maxParticipants?: number | null
  /** room-full: 'room-full'(정원) | 'anonymous-limit'(로그인하지 않은 관람자 상한) */
  reason?: string | null
  /** 재연결 중 다시 입장하다 거부됨 (끊긴 사이 자리를 잃음, PR #23 M3) */
  afterReconnect?: boolean
  /** 일시 오류(password-busy·room-unavailable)를 클라이언트가 자동으로 다시 시도하는 중인가. false면 재시도를 다 썼다 → 수동 재시도 안내 (#189 리뷰 L-6) */
  autoRetry?: boolean
}

/**
 * 입장 거부 시 연주 세션(엔진·방송)을 멈춰야 하는지 (PR #23 M3).
 * 방 밖으로 밀려나면 서버가 연주 메시지를 거부하므로 엔진을 띄워 둘 이유가 없다.
 * room-full·room-not-found는 항상, 재연결 중 거부는 자동 재시도하는 일시 오류(password-busy·room-unavailable) 말고 모두.
 */
export function joinErrorStopsSession(e: JoinError, rejoining: boolean): boolean {
  if (e.code === 'room-full' || e.code === 'room-not-found') return true
  return rejoining && !isRetryableJoinError(e)
}

/** 같은 조건으로 자동 재시도하는 일시 오류 (서버가 retryAfterMs를 준다) */
export function isRetryableJoinError(e: JoinError): boolean {
  return e.code === 'password-busy' || e.code === 'room-unavailable'
}

const JOIN_ERROR_CODES = new Set<string>(['password-required', 'password-invalid', 'password-rate-limited', 'password-busy', 'room-full', 'room-not-found', 'room-unavailable'])

/** 서버 error 메시지 중 입장(비밀번호·정원) 관련이면 JoinError로 */
export function joinErrorFromSignal(p: { type: string; [k: string]: unknown }): JoinError | null {
  if (p.type !== 'error' || typeof p.code !== 'string' || !JOIN_ERROR_CODES.has(p.code)) return null
  return {
    code: p.code as JoinErrorCode,
    roomId: typeof p.roomId === 'string' ? p.roomId : null,
    remainingAttempts: typeof p.remainingAttempts === 'number' ? p.remainingAttempts : null,
    retryAfterMs: typeof p.retryAfterMs === 'number' ? p.retryAfterMs : null,
    maxParticipants: typeof p.maxParticipants === 'number' ? p.maxParticipants : null,
    reason: typeof p.reason === 'string' ? p.reason : null,
  }
}

/** 사용자에게 보일 문구 */
export function describeJoinError(e: JoinError): string {
  switch (e.code) {
    case 'password-required':
      return '비밀번호가 걸린 합주실입니다. 비밀번호를 입력하세요.'
    case 'password-invalid':
      return e.remainingAttempts !== null
        ? `비밀번호가 올바르지 않습니다. (남은 시도 ${e.remainingAttempts}회)`
        : '비밀번호가 올바르지 않습니다.'
    case 'password-busy':
      return e.autoRetry === false
        ? '서버가 혼잡하거나 합주실을 준비 중입니다. 잠시 후 다시 입장해 주세요.'
        : '서버가 혼잡하거나 합주실을 준비 중입니다. 잠시 후 자동으로 다시 시도합니다.'
    case 'password-rate-limited': {
      const min = e.retryAfterMs !== null ? Math.max(1, Math.ceil(e.retryAfterMs / 60_000)) : null
      return min !== null
        ? `비밀번호를 너무 많이 틀렸습니다. 약 ${min}분 뒤에 다시 시도하세요.`
        : '비밀번호를 너무 많이 틀렸습니다. 잠시 후 다시 시도하세요.'
    }
    case 'room-not-found':
      return '합주실이 종료되었거나 찾을 수 없습니다.'
    case 'room-unavailable':
      return e.autoRetry === false
        ? '합주실 정보를 불러오지 못했습니다. 잠시 후 [다시 시도]를 눌러 주세요.'
        : '합주실 정보를 불러오지 못했습니다. 잠시 후 자동으로 다시 시도합니다.'
    case 'room-full': {
      const lost = e.afterReconnect ? '연결이 끊긴 사이 자리를 잃었습니다. ' : ''
      if (e.reason === 'anonymous-limit') {
        return `${lost}로그인하지 않은 관람자 자리가 가득 찼습니다. 로그인하면 입장할 수 있습니다.`
      }
      return e.maxParticipants
        ? `${lost}합주실 정원(관람 포함 ${e.maxParticipants}명)이 가득 찼습니다. 잠시 후 다시 시도하세요.`
        : `${lost}합주실 정원이 가득 찼습니다. 잠시 후 다시 시도하세요.`
    }
  }
}

// --- 세션 동안 비밀번호 기억 (재연결 시 다시 join 하려면 필요). 탭을 닫으면 사라진다 ---

const STORAGE_PREFIX = 'band:room-pw:'

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function storage(): StorageLike | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null
  } catch {
    return null
  }
}

export function rememberRoomPassword(roomId: string, password: string, s: StorageLike | null = storage()): void {
  try {
    s?.setItem(STORAGE_PREFIX + roomId, password)
  } catch {
    // 저장 불가(사생활 보호 모드 등): 이번 연결 동안만 메모리에 있다
  }
}

export function recallRoomPassword(roomId: string, s: StorageLike | null = storage()): string | null {
  try {
    return s?.getItem(STORAGE_PREFIX + roomId) ?? null
  } catch {
    return null
  }
}

export function forgetRoomPassword(roomId: string, s: StorageLike | null = storage()): void {
  try {
    s?.removeItem(STORAGE_PREFIX + roomId)
  } catch {
    // 무시
  }
}

type ListableStorage = Pick<Storage, 'key' | 'length' | 'removeItem'>

/** 기억한 방 비밀번호를 모두 지운다 — 로그아웃(어느 경로든)·계정 전환 때 (P2-34 ③) */
export function forgetAllRoomPasswords(s: ListableStorage | null = storage() as ListableStorage | null): void {
  try {
    if (!s) return
    const keys: string[] = []
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i)
      if (k?.startsWith(STORAGE_PREFIX)) keys.push(k)
    }
    for (const k of keys) s.removeItem(k)
  } catch {
    // 무시
  }
}
