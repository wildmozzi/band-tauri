import type { WebSocket } from 'ws'
import { MAX_BUFFERED_BYTES, type Participant } from './protocol'
import type { Client } from './types'

/**
 * 연결·방 멤버십 레지스트리 (설계 docs/server-architecture.md 2.1·2.2절, 계층 1).
 * clients/rooms 두 맵의 소유자. 맵은 내보내지 않는다(S4-3) — 다른 모듈은 아래 함수로만 읽고 쓴다(2.2절 표).
 * 유예 중인 Client도 clients·rooms에 남는다(1.2-7): 정원·바인딩·메트로놈이 유예 중에도 유지된다.
 */

/**
 * 보내기. 수신자가 읽지 않아 대기열이 MAX_BUFFERED_BYTES를 넘으면 보내지 않고 그 연결을 끊는다(terminate — close 프레임도
 * 대기열 뒤에 서므로 버퍼를 바로 풀려면 소켓을 닫아야 한다). 끊긴 연결은 close 핸들러가 평소처럼 유예·퇴장 처리한다.
 */
export function send(ws: WebSocket, data: unknown) {
  if (ws.readyState !== ws.OPEN) return
  if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
    console.warn(`[WS] send buffer over ${MAX_BUFFERED_BYTES} bytes (client not reading) - terminating`)
    ws.terminate()
    return
  }
  ws.send(JSON.stringify(data))
}

export const isAuthenticated = (c: Client) => c.auth.state === 'authenticated' && !!c.auth.userId
/**
 * 로그인으로 보나 — 채팅·연주 시작·auth-result의 `authenticated` 판정은 모두 이것 하나로 한다.
 * 운영: JWT로 검증한 userId가 있을 때만(`isAuthenticated`).
 * insecureDevMode(로컬 개발, Supabase 없음): auth를 보낸 연결도 로그인으로 본다(userId는 서버가 정한 dev-<clientId>, #308 L7).
 * userId로 사람을 찾거나 엔진(native)에 묶인 동작(음원·메트로놈·엔진 세션·연주 요청)은 이 예외 없이 `isAuthenticated`를 쓴다.
 */
export const isLoggedIn = (c: Client, insecureDevMode: boolean) =>
  isAuthenticated(c) || (insecureDevMode && c.auth.state === 'authenticated')
/** 합주실에서 고를 수 있는 악기 id — 클라이언트 features/rooms/roomModel의 AVAILABLE_INSTRUMENTS와 같다(바꾸면 함께) */
export const ROOM_INSTRUMENTS = ['vocal', 'guitar', 'bass', 'keyboard', 'drums', 'other'] as const
const ROOM_INSTRUMENT_SET: ReadonlySet<string> = new Set(ROOM_INSTRUMENTS)
const isRoomInstrument = (v: string): boolean => ROOM_INSTRUMENT_SET.has(v)

/**
 * 방에 내보내는 참가자 정보. 사진 주소(P2-32)는 **연주 중이고 사진이 있을 때만** 싣는다 — 로그인 관람자·연주하지 않는 방장의 주소는
 * 내보내지 않는다(주소에 계정 ID가 들어 있다, 설계 performer-display-design 3.3절). 사진이 없으면 필드 자체가 없다(기존 모양 그대로)
 */
export function participantOf(c: Client): Participant {
  const p: Participant = { oderId: c.id, nickname: c.member.nickname, instrument: c.perform.instrument, isPerforming: c.perform.isPerforming, isHost: c.member.isHost }
  const avatarUrl = performerAvatarUrl(c)
  if (avatarUrl) p.avatarUrl = avatarUrl
  return p
}

/** 이 사람의 사진 주소를 방에 실어도 되면 그 주소(연주 중 + 사진 있음), 아니면 undefined */
export const performerAvatarUrl = (c: Client): string | undefined =>
  c.perform.isPerforming ? c.member.avatarUrl : undefined

/** 연주자 = 연주 중이거나 방장 */
export const isPerformer = (c: Client) => c.perform.isPerforming || c.member.isHost

/** 운영 집계 숫자 (GET /api/ops/activity 응답의 본체) */
export interface ActivityCounts {
  /** 사람이 한 명 이상 있는 방 수 */
  activeRooms: number
  /** 방 안의 연주자(연주 중이거나 방장) 수 — 재개 유예 중 포함 */
  performers: number
  /** 방 안의 관람자 수 — 재개 유예 중 포함 */
  viewers: number
  /** 그중 연결이 끊겨 세션 재개를 기다리는 수 */
  resuming: number
  /** 전체 WS 연결 수 (방 밖 포함) */
  connections: number
}

export function createRegistry() {
  const rooms = new Map<string, Set<string>>()
  const clients = new Map<string, Client>()

  function addClient(c: Client) {
    clients.set(c.id, c)
  }

  function removeClient(clientId: string) {
    clients.delete(clientId)
  }

  /** clientId의 현재 Client. 비동기 처리 뒤 "이 연결이 아직 그 Client인가" 재확인에 쓴다(1.2-9) */
  function getClient(clientId: string): Client | undefined {
    return clients.get(clientId)
  }

  function clientCount(): number {
    return clients.size
  }

  /** 모든 연결(유예 중 포함) — 하트비트 순회용. 원래처럼 살아 있는 반복자다 */
  function allClients(): IterableIterator<Client> {
    return clients.values()
  }

  function hasRoom(roomId: string): boolean {
    return rooms.has(roomId)
  }

  function isInRoom(roomId: string, clientId: string): boolean {
    return rooms.get(roomId)?.has(clientId) ?? false
  }

  /** 방 멤버 clientId 목록(복사본, 순서는 입장 순). clients에 없는 id도 그대로 — 정원 계산처럼 id 단위로 세는 곳용 */
  function roomMemberIds(roomId: string): string[] {
    return [...(rooms.get(roomId) || [])]
  }

  /** 방 멤버 Client 목록(복사본, 입장 순). clients에 없는 id는 건너뛴다(원래 루프의 `if (peer && …)`와 같음) */
  function roomMembers(roomId: string): Client[] {
    const out: Client[] = []
    for (const id of rooms.get(roomId) || []) {
      const c = clients.get(id)
      if (c) out.push(c)
    }
    return out
  }

  /** 방 멤버 집합에 추가 (없으면 방을 만든다) */
  function addToRoom(roomId: string, clientId: string) {
    if (!rooms.has(roomId)) rooms.set(roomId, new Set())
    rooms.get(roomId)!.add(clientId)
  }

  /** 방 멤버 집합에서 제거 (빈 방 정리는 퇴장 처리 끝에서 따로 한다 — 정리 순서 2.2절) */
  function removeFromRoom(roomId: string, clientId: string) {
    rooms.get(roomId)?.delete(clientId)
  }

  /** 방 멤버 수 (방이 없으면 0) */
  function roomSize(roomId: string): number {
    return rooms.get(roomId)?.size ?? 0
  }

  /** 빈 방 정리 (퇴장 처리 끝, 2.2절) */
  function deleteRoom(roomId: string) {
    rooms.delete(roomId)
  }

  /** 남은 방 멤버 전원에게 participant-left (퇴장 정리 단계, 2.2절) */
  function broadcastLeft(roomId: string, clientId: string) {
    for (const oderId of rooms.get(roomId) || []) {
      const peer = clients.get(oderId)
      if (peer) send(peer.conn.ws, { type: 'participant-left', oderId: clientId })
    }
  }

  function getRoomParticipants(roomId: string): Participant[] {
    const room = rooms.get(roomId)
    if (!room) return []
    const participants: Participant[] = []
    for (const oderId of room) {
      const c = clients.get(oderId)
      if (c) participants.push(participantOf(c))
    }
    return participants
  }

  function broadcastToRoom(roomId: string, senderId: string, data: object) {
    const room = rooms.get(roomId)
    if (!room) return
    for (const oderId of room) {
      if (oderId === senderId) continue
      const peer = clients.get(oderId)
      if (peer) send(peer.conn.ws, { ...data, oderId: senderId, from: senderId })
    }
  }

  function findRoomHost(roomId: string): Client | null {
    for (const oderId of rooms.get(roomId) || []) {
      const c = clients.get(oderId)
      if (c?.member.isHost) return c
    }
    return null
  }

  /** 같은 방에 있는 대상만 반환 (방 밖 중계 차단) */
  function getRoomPeer(sender: Client, targetId: unknown): Client | null {
    if (!sender.member.roomId || typeof targetId !== 'string' || targetId === sender.id) return null
    const target = clients.get(targetId)
    if (!target || target.member.roomId !== sender.member.roomId) return null
    return target
  }

  /**
   * 운영 집계(P1-17①, 배포 전 확인): 사람이 있는 방 수와 그 안의 연주자(isPerformer)·관람자 수. 숫자만 —
   * 방 id·사용자 정보는 내보내지 않는다. 재개 유예 중인 Client도 방에 남아 있으므로 포함하고, 그 수는 resuming으로 따로 센다.
   * connections는 방 밖 연결(로비 등)까지 포함한 전체 연결 수다.
   */
  function activityCounts(isSuspended: (clientId: string) => boolean): ActivityCounts {
    let activeRooms = 0
    let performers = 0
    let viewers = 0
    let resuming = 0
    for (const ids of rooms.values()) {
      let present = 0
      for (const id of ids) {
        const c = clients.get(id)
        if (!c) continue
        present++
        if (isPerformer(c)) performers++
        else viewers++
        if (isSuspended(id)) resuming++
      }
      if (present > 0) activeRooms++
    }
    return { activeRooms, performers, viewers, resuming, connections: clients.size }
  }

  /**
   * 합주실 목록의 악기 자리 표시(P2-36 ⑦): 방마다 악기별로 지금 연주 중인 사람 수. 숫자만 — 사용자 정보는 내보내지 않는다.
   * 재개 유예 중인 Client도 자리를 잡고 있으므로 센다. 연주 중인데 악기가 없으면 세지 않는다. 사람이 없는 방은 결과에 없다.
   * 악기 값은 연주자가 보낸 자유 글자라(start-performing) 아는 악기 id(ROOM_INSTRUMENTS)만 센다 — 로그인 없이 읽는 응답에 사용자가 넣은 글자가
   * 나가지 않고, `constructor` 같은 값이 객체의 물려받은 속성과 섞이지 않는다(프로토타입 없는 객체, #343 리뷰 M-2)
   */
  function instrumentCounts(roomIds: readonly string[]): Record<string, Record<string, number>> {
    const out: Record<string, Record<string, number>> = Object.create(null)
    for (const roomId of roomIds) {
      const counts: Record<string, number> = Object.create(null)
      let any = false
      for (const id of rooms.get(roomId) ?? []) {
        const c = clients.get(id)
        const instrument = c?.perform.isPerforming ? c.perform.instrument : undefined
        if (!instrument || !isRoomInstrument(instrument)) continue
        counts[instrument] = (counts[instrument] ?? 0) + 1
        any = true
      }
      if (any) out[roomId] = counts
    }
    return out
  }

  return {
    addClient, removeClient, getClient, clientCount, allClients,
    addToRoom, removeFromRoom, hasRoom, isInRoom, roomSize, deleteRoom, roomMemberIds, roomMembers,
    broadcastLeft, getRoomParticipants, broadcastToRoom, findRoomHost, getRoomPeer,
    activityCounts, instrumentCounts,
  }
}

export type Registry = ReturnType<typeof createRegistry>
