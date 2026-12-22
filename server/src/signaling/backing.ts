import type { Ctx } from './ctx'
import {
  BACKING_CONTROL_BURST, BACKING_CONTROL_PER_SEC, MAX_BACKING_READY_CODE_LENGTH,
  type BackingBy, type BackingReadyStatus, type BackingReason, type BackingState, type BackingTrack, type BackingTransport, type Msg,
} from './protocol'
import { TokenBucket } from './rateLimit'
import { isAuthenticated, isPerformer, send, type Registry } from './registry'
import type { Client, WsDeps } from './types'

/**
 * 합주실 음원 함께 재생 (P2-38 S1) — 설계 docs/overhaul/backing-track-design.md 3절, 계약 native-engine-design.md 5절.
 * 계층 2, `backings`(roomId → 곡 + 조작 상태)의 소유자. 맵은 내보내지 않는다.
 *
 * - **누구나 조작**: 보낸 연결이 그 방의 인증된 연주자이고 엔진을 켰으면(`native.active`) 통과. 방장 확인이 없어 핸들러에 `await`가 없다
 *   → 서버가 메시지를 처리한 순서가 곧 전체 순서다(연결별 순차 체인 + 단일 스레드). 통과한 조작마다 `seq`를 올리고 전체 상태를
 *   같은 방 연주자 전원(보낸 사람 포함)에게 보낸다 — 마지막 조작이 이긴다.
 * - 신원·닉네임·시각·`refPeerId`는 서버가 붙인다. 클라이언트가 보낸 `from`·`userId`·`by`는 읽지 않는다.
 * - 관람자에게는 아무것도 보내지 않는다(거부 응답의 상태도).
 * - 곡을 넣는 것은 HTTP다(`routes/backingTracks.ts`). 라우트는 아래 `BackingGate`(조립부가 내놓는 입구)로만 들어온다.
 *   멤버십 판정이 DB가 아니라 이 서버 메모리(`registry`)인 것은 "권한은 DB" 규칙의 예외다 — 방 멤버십이 DB에 없다(server-architecture 2.2절).
 * - 저장소를 import하지 않는다. 올린 곡 삭제는 주입된 `deps.deleteRoomTrack`으로 한다(실패는 로그만 — 매시 청소가 치운다).
 */

/** 재생·이동의 시작 여유(엔진 `DEFAULT_START_LEAD_US`와 같은 1초). 기준 이탈 때 위치 어림에서 뺀다 */
const START_LEAD_MS = 1000
const FRAMES_PER_MS = 48

/** 곡의 출처. 서버만 안다(클라이언트에 보내지 않는다) — 서명 URL 발급과 삭제에 쓴다 */
export type BackingOrigin =
  /** 올린 곡: `room-tracks` 객체 하나. 교체·내리기·방 비움 때 지운다 */
  | { kind: 'upload'; key: string; bytes: number }
  /** 내 음원분리 기록: 복사 없이 원본을 가리킨다(지우지 않는다). bytes = 스템 이름 → 객체 크기 */
  | { kind: 'stems'; separationId: string; ownerUserId: string; bytes: Record<string, number> }

interface RoomBacking extends BackingState {
  origin: BackingOrigin | null
  /** 지금 재생을 반영한 서버 시각(ms). 정지면 null. 기준 이탈 때 위치 어림에만 쓴다 — 클라이언트가 준 startUs는 쓰지 않는다 */
  playedAtMs: number | null
  /** 지금 재생의 기준 연결 닉네임(기준이 방을 나간 뒤에도 by에 적을 수 있게) */
  refNickname: string
}

const STOPPED: BackingTransport = { playing: false, posFrames: 0, startUs: null, refPeerId: null }

/** 라우트(HTTP)가 쓰는 입구. 조립부(wsService)가 `wsBacking(wss)`로 내놓는다 */
export interface BackingGate {
  /**
   * 이 사용자가 이 방에 곡을 올리거나 고를 수 있는가: 그 방에 있는 그 userId의 연결 가운데 **연주자이고 엔진을 켠** 연결이 하나라도 있어야 한다.
   * 요금제 제한(설계 6절 결정 7 — 지금은 없음)을 걸 자리도 여기 한 곳이다
   */
  canLoad(roomId: string, userId: string): boolean
  /** 이 사용자가 이 방의 연주자인가(서명 URL 받기 — 엔진을 켰는지는 보지 않는다) */
  isRoomPerformer(roomId: string, userId: string): boolean
  /** 방마다 진행 중인 올리기는 하나: 잡았으면 true(끝나면 반드시 endUpload) */
  beginUpload(roomId: string): boolean
  endUpload(roomId: string): void
  /** 곡을 방에 건다(이전 곡은 내리고 올린 객체를 지운다). 그사이 요청자가 자격을 잃었으면 false — 부른 쪽이 객체를 지운다 */
  commitLoad(roomId: string, userId: string, track: BackingTrack, origin: BackingOrigin): boolean
  /** 지금 곡과 출처. 곡이 없으면 null */
  current(roomId: string): { track: BackingTrack; origin: BackingOrigin } | null
  /** 기록 곡의 원본이 사라졌다(만료·삭제): 그 곡이 아직 지금 곡이면 내린다 */
  sourceGone(roomId: string, trackId: string, userId: string): void
  /** 메모리가 가리키는 올린 객체 key(매시 청소가 지우지 않을 것) */
  referencedUploadKeys(): string[]
}

export function createBacking(registry: Registry, deps: Pick<WsDeps, 'deleteRoomTrack'>, now: () => number = Date.now) {
  const { roomMembers } = registry
  const backings = new Map<string, RoomBacking>()
  /** 올리기가 진행 중인 방 */
  const uploading = new Set<string>()
  /** native-descriptor 순번(서버 전체에서 증가). 한 사용자의 연결이 여럿이면 가장 최근에 descriptor를 보낸 연결이 조작 주체다 */
  let descriptorOrder = 0

  const own = (c: Client) => (c.backing ??= { control: new TokenBucket(BACKING_CONTROL_BURST, BACKING_CONTROL_PER_SEC), descriptorOrder: 0 })

  /** 송신 본문: 공개 필드만 새로 구성한다(origin·playedAtMs는 나가지 않는다) */
  function message(b: RoomBacking): { type: 'backing-state' } & BackingState {
    return {
      type: 'backing-state',
      seq: b.seq,
      track: b.track && { ...b.track, stems: [...b.track.stems] },
      transport: { ...b.transport },
      stemsOn: { ...b.stemsOn },
      by: { ...b.by },
      ready: { ...b.ready },
    }
  }

  /** 같은 방 연주자 전원에게(관람자 제외) */
  function broadcast(roomId: string, data: unknown) {
    for (const peer of roomMembers(roomId)) {
      if (isPerformer(peer)) send(peer.conn.ws, data)
    }
  }

  function broadcastReady(roomId: string, b: RoomBacking) {
    if (b.track) broadcast(roomId, { type: 'backing-ready-state', trackId: b.track.trackId, ready: { ...b.ready } })
  }

  /** 조작 하나를 반영: seq를 올리고 by를 적고 전원에게 보낸다 */
  function apply(roomId: string, b: RoomBacking, by: Omit<BackingBy, 'at'>) {
    b.seq++
    b.by = { ...by, at: now() }
    broadcast(roomId, message(b))
  }

  /** 올린 곡이면 저장소 객체를 지운다(기록 곡은 원본이라 지우지 않는다). 실패는 로그만 */
  function dropUpload(origin: BackingOrigin | null) {
    if (origin?.kind !== 'upload' || !deps.deleteRoomTrack) return
    const key = origin.key
    Promise.resolve()
      .then(() => deps.deleteRoomTrack!(key))
      .catch(err => console.warn(`[BACKING] failed to delete uploaded track ${key}:`, err instanceof Error ? err.message : err))
  }

  /** 곡을 내린 상태로(seq·by는 apply가 정한다) */
  function clearTrack(b: RoomBacking) {
    dropUpload(b.origin)
    b.track = null
    b.origin = null
    b.transport = { ...STOPPED }
    b.stemsOn = {}
    b.ready = {}
    b.playedAtMs = null
    b.refNickname = ''
  }

  /** 그 방의 그 사용자 연결 가운데 연주자인 것(엔진을 켰는지는 `active`로) — 가장 최근에 descriptor를 보낸 연결 */
  function findPerformer(roomId: string, userId: string, active: boolean): Client | null {
    let best: Client | null = null
    for (const c of roomMembers(roomId)) {
      if (!isAuthenticated(c) || c.auth.userId !== userId || !isPerformer(c)) continue
      if (active && !c.native.active) continue
      if (!best || (c.backing?.descriptorOrder ?? 0) > (best.backing?.descriptorOrder ?? 0)) best = c
    }
    return best
  }

  /**
   * 기준 피어(재생·이동을 누른 연결의 엔진)가 사라졌다(설계 3.3절): 재생 중이고 그 연결이 기준이면 일시정지로 바꾼다.
   * 위치는 서버 시각만으로 어림한다 — `posFrames + max(0, 지금 − 그 재생을 반영한 시각 − 1초) × 48`(0..길이).
   * 클라이언트가 준 `startUs`는 쓰지 않는다(임의 값일 수 있고 서버 시계와 축이 다르다). 바꿨으면 true
   */
  function refLost(roomId: string, b: RoomBacking, clientId: string, reason: BackingReason): boolean {
    if (!b.track || !b.transport.playing || b.transport.refPeerId !== clientId) return false
    const elapsedMs = Math.max(0, now() - (b.playedAtMs ?? now()) - START_LEAD_MS)
    const posFrames = Math.min(b.track.durationFrames, b.transport.posFrames + Math.floor(elapsedMs * FRAMES_PER_MS))
    const nickname = b.refNickname
    console.log(`[BACKING] reference peer ${clientId.slice(0, 8)} lost (${reason}) in room ${roomId.slice(0, 8)} - pausing at ${posFrames}`)
    b.transport = { playing: false, posFrames, startUs: null, refPeerId: null }
    b.playedAtMs = null
    b.refNickname = ''
    apply(roomId, b, { clientId, nickname, action: 'ref-lost', reason })
    return true
  }

  /** 연주자가 방을 나갔거나 연주를 멈췄다: 준비 표시를 지우고, 기준이면 일시정지 */
  function dropPerformer(roomId: string, clientId: string) {
    const b = backings.get(roomId)
    if (!b) return
    const had = clientId in b.ready
    delete b.ready[clientId]
    if (refLost(roomId, b, clientId, 'left')) return // 상태 전체에 준비 표시도 들어 있다
    if (had) broadcastReady(roomId, b)
  }

  /** 퇴장 정리 단계 (membership.handleLeave 6단계 뒤). 나간 사람은 이미 방 멤버가 아니라 알림을 받지 않는다 */
  function onMemberLeft(roomId: string, clientId: string) {
    dropPerformer(roomId, clientId)
  }

  /** 연주 중단(stop-performing)·관람자로 내려짐(demote-performer) */
  function onPerformerStopped(roomId: string, clientId: string) {
    dropPerformer(roomId, clientId)
  }

  /** 엔진이 내려갔다(native-leave): 기준이면 일시정지. 준비 표시는 둔다(음원 저장소는 엔진 재시작 뒤에도 남는다 — 설계 1.4절) */
  function onEngineDown(roomId: string, clientId: string) {
    const b = backings.get(roomId)
    if (b) refLost(roomId, b, clientId, 'left')
  }

  /** 방이 비었다(membership.handleLeave 7단계): 상태와 올린 곡을 지운다 */
  function onRoomEmpty(roomId: string) {
    const b = backings.get(roomId)
    if (!b) return
    dropUpload(b.origin)
    backings.delete(roomId)
  }

  /**
   * 연주자가 native-descriptor를 보냈다(엔진 시작·재시작, 늦은 입장 — 설계 3.4절). `restarted` = ssrc가 바뀜(native-leave 없이 새 엔진).
   * 기준 엔진이 다시 뜬 것이면 일시정지를 전원에게 알리고(이 연결 포함), 아니면 이 연결에만 현재 상태를 다시 보낸다
   */
  function onDescriptor(client: Client, roomId: string, restarted: boolean) {
    own(client).descriptorOrder = ++descriptorOrder
    const b = backings.get(roomId)
    if (!b) return
    if (restarted && refLost(roomId, b, client.id, 'engine-restart')) return
    send(client.conn.ws, message(b))
  }

  // ---------- HTTP 쪽 입구 ----------

  const gate: BackingGate = {
    canLoad: (roomId, userId) => findPerformer(roomId, userId, true) !== null,
    isRoomPerformer: (roomId, userId) => findPerformer(roomId, userId, false) !== null,
    beginUpload(roomId) {
      if (uploading.has(roomId)) return false
      uploading.add(roomId)
      return true
    },
    endUpload(roomId) {
      uploading.delete(roomId)
    },
    commitLoad(roomId, userId, track, origin) {
      const actor = findPerformer(roomId, userId, true)
      if (!actor) return false
      let b = backings.get(roomId)
      if (b) clearTrack(b)
      else {
        b = { seq: 0, track: null, origin: null, transport: { ...STOPPED }, stemsOn: {}, by: { clientId: '', nickname: '', action: 'load', at: 0 }, ready: {}, playedAtMs: null, refNickname: '' }
        backings.set(roomId, b)
      }
      b.track = { ...track, stems: [...track.stems] }
      b.origin = origin
      for (const stem of track.stems) b.stemsOn[stem] = true
      console.log(`[BACKING] ${actor.id.slice(0, 8)} loaded a ${track.source} track (${track.stems.length} stems, ${track.durationFrames} frames) in room ${roomId.slice(0, 8)}`)
      apply(roomId, b, { clientId: actor.id, nickname: actor.member.nickname, action: 'load' })
      return true
    },
    current(roomId) {
      const b = backings.get(roomId)
      return b?.track && b.origin ? { track: b.track, origin: b.origin } : null
    },
    sourceGone(roomId, trackId, userId) {
      const b = backings.get(roomId)
      if (!b?.track || b.track.trackId !== trackId) return
      const who = findPerformer(roomId, userId, false)
      console.log(`[BACKING] source of track ${trackId.slice(0, 8)} is gone - unloading in room ${roomId.slice(0, 8)}`)
      clearTrack(b)
      apply(roomId, b, { clientId: who?.id ?? '', nickname: who?.member.nickname ?? '', action: 'unload', reason: 'source-gone' })
    },
    referencedUploadKeys() {
      const keys: string[] = []
      for (const b of backings.values()) if (b.origin?.kind === 'upload') keys.push(b.origin.key)
      return keys
    },
  }

  // ---------- 핸들러 본체 (await 없음) ----------

  /** 거부: error를 보내고, 연주자면 현재 상태도 보낸다(앱은 seq가 같아도 다시 적용한다 — 먼저 적용한 일시정지를 되돌린다) */
  function reject(ws: Client['conn']['ws'], client: Client, roomId: string, code: string, message_: string) {
    send(ws, { type: 'error', code, message: message_ })
    const b = backings.get(roomId)
    if (b && isAuthenticated(client) && isPerformer(client)) send(ws, message(b))
  }

  // 개발 모드 예외(registry `isLoggedIn`)는 일부러 쓰지 않는다: 조작자는 엔진을 켠 연결(native.active)인데
  // 엔진 세션(nativeSession)부터 `isAuthenticated`를 요구하고, findPerformer는 userId로 찾는다. 여기만 넓혀도 열리는 경로가 없다.
  const isOperator = (c: Client) => isAuthenticated(c) && isPerformer(c) && c.native.active

  function control(ws: Client['conn']['ws'], client: Client, roomId: string, msg: Msg) {
    if (!isOperator(client)) return reject(ws, client, roomId, 'backing-not-performer', '엔진을 켠 연주자만 음원을 조작할 수 있습니다.')
    if (!own(client).control.take()) return reject(ws, client, roomId, 'backing-rate-limited', '음원 조작을 너무 자주 보냈습니다.')
    const invalid = () => reject(ws, client, roomId, 'backing-invalid', '음원 조작이 올바르지 않습니다.')
    const { trackId, op } = msg
    if (typeof trackId !== 'string' || typeof op !== 'string') return invalid()
    const b = backings.get(roomId)
    // 곡이 바뀐(또는 내려간) 걸 모르고 누른 조작이 새 곡에 닿지 않게
    if (!b?.track || b.track.trackId !== trackId) return reject(ws, client, roomId, 'backing-stale-track', '그사이 곡이 바뀌었습니다.')
    const who = { clientId: client.id, nickname: client.member.nickname }

    if (op === 'transport') {
      const { action, playing, posFrames, startUs } = msg
      if (action !== 'play' && action !== 'pause' && action !== 'seek') return invalid()
      if (typeof playing !== 'boolean' || (action === 'play' && !playing) || (action === 'pause' && playing)) return invalid()
      if (typeof posFrames !== 'number' || !Number.isInteger(posFrames) || posFrames < 0 || posFrames > b.track.durationFrames) return invalid()
      // startUs는 정수 µs다(엔진 시계). 소수·범위 밖 값이 전원의 엔진 호출을 실패시키지 않게 여기서 막는다
      if (playing && (typeof startUs !== 'number' || !Number.isSafeInteger(startUs) || startUs < 0)) return invalid()
      b.transport = playing
        ? { playing: true, posFrames, startUs: startUs as number, refPeerId: client.id }
        : { playing: false, posFrames, startUs: null, refPeerId: null }
      b.playedAtMs = playing ? now() : null
      b.refNickname = playing ? client.member.nickname : ''
      return apply(roomId, b, { ...who, action })
    }
    if (op === 'stem') {
      const { stem, on } = msg
      if (typeof stem !== 'string' || typeof on !== 'boolean' || !b.track.stems.includes(stem)) return invalid()
      b.stemsOn[stem] = on
      return apply(roomId, b, { ...who, action: 'stem' })
    }
    if (op === 'unload') {
      clearTrack(b)
      return apply(roomId, b, { ...who, action: 'unload' })
    }
    if (op === 'ended') {
      // 여러 엔진이 곡 끝에 닿아 저마다 보낸다: 그 seq가 지금 값이고 재생 중일 때 한 번만 반영하고 나머지는 조용히 버린다
      if (typeof msg.seq !== 'number' || !Number.isInteger(msg.seq)) return invalid()
      if (msg.seq !== b.seq || !b.transport.playing) return
      b.transport = { ...STOPPED }
      b.playedAtMs = null
      b.refNickname = ''
      return apply(roomId, b, { ...who, action: 'ended' })
    }
    return invalid()
  }

  function ready(ws: Client['conn']['ws'], client: Client, roomId: string, msg: Msg) {
    if (!isOperator(client)) return reject(ws, client, roomId, 'backing-not-performer', '엔진을 켠 연주자만 음원을 조작할 수 있습니다.')
    const { trackId, status, code } = msg
    if (typeof trackId !== 'string' || (status !== 'loading' && status !== 'ready' && status !== 'error')) {
      return reject(ws, client, roomId, 'backing-invalid', '음원 조작이 올바르지 않습니다.')
    }
    const b = backings.get(roomId)
    // 받는 사이 곡이 바뀐 것은 흔한 경합이다: 오류로 알리지 않고 버린다(새 곡의 상태는 이미 보냈다)
    if (!b?.track || b.track.trackId !== trackId) return
    if (status === 'error') {
      const detail = typeof code === 'string' ? code.slice(0, MAX_BACKING_READY_CODE_LENGTH).replace(/[^\w-]/g, '?') : ''
      console.log(`[BACKING] ${client.id.slice(0, 8)} failed to load track ${trackId.slice(0, 8)}${detail ? `: ${detail}` : ''}`)
    }
    if (b.ready[client.id] === status) return
    b.ready[client.id] = status as BackingReadyStatus
    broadcastReady(roomId, b)
  }

  // 함수만 내보낸다(상태 소유 규칙, server-architecture 2.2절). gate의 함수들은 HTTP 쪽 입구(BackingGate)다
  return { ...gate, onMemberLeft, onPerformerStopped, onEngineDown, onRoomEmpty, onDescriptor, control, ready }
}

export type Backing = ReturnType<typeof createBacking>

/** 음원 핸들러가 쓰는 공용 서비스 조각 (전체 모양은 dispatch.ts SignalingServices) */
export interface BackingSvc {
  backing: Backing
}

/** `backing-control { trackId, op, … }` — await가 없다: 처리 순서가 전체 순서다(설계 3.1절). 방 밖이면 무시 */
export function handleBackingControl(ctx: Ctx<BackingSvc>, msg: Msg): void {
  const roomId = ctx.client.member.roomId
  if (roomId) ctx.svc.backing.control(ctx.ws, ctx.client, roomId, msg)
}

/** `backing-ready { trackId, status, code? }` — 준비 상태만 바꾼다(seq를 올리지 않는다) */
export function handleBackingReady(ctx: Ctx<BackingSvc>, msg: Msg): void {
  const roomId = ctx.client.member.roomId
  if (roomId) ctx.svc.backing.ready(ctx.ws, ctx.client, roomId, msg)
}
