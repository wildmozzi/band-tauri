import type { RoomMeta } from '../repositories/roomRepository'
import { ROOM_META_TTL_MS } from './protocol'
import type { Client, WsDeps } from './types'

/**
 * 방 정보·방장 판정 (설계 docs/server-architecture.md 2.1절 D, 계층 1).
 * roomMetaCache·roomMetaInflight의 소유자. join은 maxAgeMs 0으로 캐시 없이 새로 읽는다.
 */
export function createRoomMeta(deps: WsDeps, insecureDevMode: boolean) {
  const roomMetaCache = new Map<string, { meta: RoomMeta | null; fetchedAt: number }>()
  /** roomId → 진행 중인 DB 조회 (동시에 여러 연결이 같은 방을 물으면 한 번만 조회, PR #53 L3) */
  const roomMetaInflight = new Map<string, Promise<RoomMeta | null>>()

  /**
   * 방 정보(캐시 maxAgeMs). null = 방 없음. 조회 실패는 throw하고 캐시하지 않는다(PR #53 H1).
   * maxAgeMs > 0이면 진행 중인 조회를 함께 기다린다(방금 시작한 조회라 나이 조건을 만족, L3).
   * maxAgeMs 0(join)은 요청 뒤에 시작한 조회만 믿는다.
   */
  async function getRoomMeta(roomId: string, maxAgeMs = ROOM_META_TTL_MS): Promise<RoomMeta | null> {
    const cached = roomMetaCache.get(roomId)
    if (cached && Date.now() - cached.fetchedAt <= maxAgeMs) return cached.meta
    const inflight = roomMetaInflight.get(roomId)
    if (inflight && maxAgeMs > 0) return inflight
    const p = deps.fetchRoomMeta(roomId).then(meta => {
      roomMetaCache.set(roomId, { meta, fetchedAt: Date.now() })
      return meta
    })
    roomMetaInflight.set(roomId, p)
    const clear = () => { if (roomMetaInflight.get(roomId) === p) roomMetaInflight.delete(roomId) }
    p.then(clear, clear)
    return p
  }

  /**
   * getRoomMeta, 조회 실패는 로그 후 마지막으로 읽은 값(나이 무관)으로 — checkHost와 같은 규칙. 읽은 적이 없으면 null("방 없음", fail-closed).
   * 연주 시작 권한(free_join)·악기 판단에 쓴다. 예전엔 실패를 곧바로 null로 봐서, 캐시가 지난 뒤 DB가 잠깐 끊기면 free_join 방에서
   * 이미 연주 중인 사람의 재전송(엔진 재시작 #208·재개 #211)이 perform-not-approved를 받고 클라이언트가 연주를 되돌렸다(PR #357 리뷰).
   * 사람이 있는 방은 입장 때 반드시 읽고(join은 maxAgeMs 0) 하트비트 정리도 지우지 않으므로 값이 늘 있다
   */
  async function getRoomMetaOrLastKnown(roomId: string, maxAgeMs = ROOM_META_TTL_MS): Promise<RoomMeta | null> {
    try {
      return await getRoomMeta(roomId, maxAgeMs)
    } catch (err) {
      const last = roomMetaCache.get(roomId)
      console.warn(`[DB] room lookup failed${last ? ' - using the last read value' : ''}:`, err instanceof Error ? err.message : err)
      return last?.meta ?? null
    }
  }

  /**
   * 방장 여부 재확인 (L2). 개발 모드에서는 join 때 값 유지.
   * hostUserId = DB 방장(방이 없으면 null). DB 조회가 실패하면 마지막으로 읽은 값(나이 무관)으로 권한만 판단하고
   * stale=true — 이때는 이양 판단(메트로놈 정지)을 하지 않는다(PR #53 H1). 읽은 적도 없으면 권한 없음.
   */
  async function checkHost(client: Client, maxAgeMs = ROOM_META_TTL_MS): Promise<{ isHost: boolean; hostUserId: string | null; stale: boolean }> {
    if (!client.member.roomId || insecureDevMode) return { isHost: client.member.isHost, hostUserId: null, stale: true }
    const roomId = client.member.roomId
    let meta: RoomMeta | null
    let stale = false
    try {
      meta = await getRoomMeta(roomId, maxAgeMs)
    } catch (err) {
      console.warn('[DB] host check failed:', err instanceof Error ? err.message : err)
      meta = roomMetaCache.get(roomId)?.meta ?? null
      stale = true
    }
    client.member.isHost = !!client.auth.userId && !!meta && meta.hostId === client.auth.userId
    return { isHost: client.member.isHost, hostUserId: meta?.hostId ?? null, stale }
  }

  /**
   * 권한 확인(P2-30, 설계 audience-pa-design 1.4절): "이 연결이 이 방에서 이 일을 할 수 있는가"를 묻는 한 곳.
   * 지금은 권한이 `pa-control`(관객 PA 조절) 하나이고 DB 방장(`rooms.host_id` = JWT userId)만 통과한다 — checkHost와 같은 규칙이다:
   * DB 조회가 실패하면 마지막으로 읽은 값으로 판단하고(stale), 읽은 적이 없으면 거부. 클라이언트가 보낸 isHost·userId는 보지 않는다.
   * 음향 엔지니어 역할이 생기면 이 함수가 `room_roles` 같은 테이블도 본다(호출부는 그대로).
   */
  async function checkCapability(client: Client, _capability: Capability, maxAgeMs = ROOM_META_TTL_MS): Promise<{ allowed: boolean; stale: boolean }> {
    const host = await checkHost(client, maxAgeMs)
    return { allowed: host.isHost, stale: host.stale }
  }

  async function refreshHost(client: Client): Promise<boolean> {
    return (await checkHost(client)).isHost
  }

  /** 방이 비었을 때: 캐시와 진행 중 조회 기록을 지운다 */
  function forget(roomId: string) {
    roomMetaCache.delete(roomId)
    roomMetaInflight.delete(roomId)
  }

  /**
   * 사람이 없는 방의 오래된 캐시 정리 (하트비트). forget은 방이 빌 때만 불려, 입장이 거부된 방(없는 방 id·비밀번호·정원)의
   * 캐시는 끝없이 쌓였다. 사람이 있는 방은 DB 장애 때 마지막 값으로 권한을 판단하므로(checkHost) 지우지 않는다.
   */
  function sweep(now: number, isActive: (roomId: string) => boolean) {
    for (const [roomId, entry] of roomMetaCache) {
      if (now - entry.fetchedAt > ROOM_META_TTL_MS && !isActive(roomId)) roomMetaCache.delete(roomId)
    }
  }

  /** 테스트·관측용: 캐시된 방 수 */
  function cacheSize(): number {
    return roomMetaCache.size
  }

  return { getRoomMeta, getRoomMetaOrLastKnown, checkHost, checkCapability, refreshHost, forget, sweep, cacheSize }
}

/** 방 안에서 따로 확인하는 권한의 이름. `pa-control` = 관객 PA(관람 방송 믹스) 조절 */
export type Capability = 'pa-control'

export type RoomMetaStore = ReturnType<typeof createRoomMeta>
