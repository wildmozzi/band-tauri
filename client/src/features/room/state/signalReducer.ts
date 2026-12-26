/**
 * 시그널링 메시지 → 방 상태 변경 + 부수효과 기술 (순수 함수, React·WS 없이 테스트).
 *
 * RoomProvider가 내 메시지 메아리를 거르고 엔진 세션(session.handleSignal)에 먼저 준 뒤, 거기서 처리하지 않은 메시지를
 * 여기 넘긴다. 처리 순서: 채팅 → 참여·악기 변경 요청 → 입장 오류 → 참가자/WebRTC (설계 문서 4절).
 * 엔진·WebRTC·저장소·타이머 호출은 하지 않고 `effects`로 돌려준다 — 실행은 RoomProvider.
 *
 * 신뢰 규칙: 발신자는 서버가 붙인 `from`/`oderId`만 쓴다.
 */
import { isRetryableJoinError, joinErrorFromSignal, joinErrorStopsSession, type JoinError } from '../../rooms'
import { appendChat, type ChatMessage } from './chatModel'
import {
  INSTRUMENT_CHANGE_RESULT_MS,
  isInstrumentChangeRequest,
  isPerformRequestSignal,
  performRequestReducer,
} from './performRequestState'
import type { RoomPatch, RoomState } from './roomSessionStore'
import { safeAvatarUrl, withAvatar, withPeer, type PeerInstrument } from './roomState'
import type { SignalPayload } from './useSignaling'

export type RoomEffect =
  /** 관람자 방송 중지 */
  | { type: 'stop-broadcast' }
  /** 엔진 세션 정지(알림 없이) */
  | { type: 'stop-session' }
  | { type: 'forget-password'; roomId: string }
  /** 기억해 둔 입장 비밀번호(재연결용) 비우기 */
  | { type: 'clear-password' }
  /** 입장 성공: 입력한 비밀번호가 있으면 세션 동안 기억 */
  | { type: 'remember-password'; roomId: string }
  | { type: 'set-rejoining'; value: boolean }
  | { type: 'clear-busy-retry' }
  /** password-busy: 같은 조건으로 다시 입장 시도 예약 */
  | { type: 'schedule-busy-retry'; roomId: string; delayMs: number }
  | { type: 'performer-appeared'; peerId: string }
  | { type: 'peer-gone'; peerId: string }
  | { type: 'close-viewer'; peerId: string }
  /** 관람 수신 연결 중 이 연주자들 것만 남기고 닫는다 (room-state: 세션 재개로 유지한 연결의 발신자가 그새 내려갔으면 닫기) */
  | { type: 'keep-viewers'; peerIds: string[] }
  | { type: 'viewer-offer'; from: string; offer: RTCSessionDescriptionInit }
  | { type: 'broadcast-answer'; from: string; answer: RTCSessionDescriptionInit }
  /** 방송 담당이 그 피어에 연결 중이면 방송 쪽, 아니면 관람 수신 쪽 */
  | { type: 'ice-candidate'; from: string; candidate: RTCIceCandidateInit }
  /** 내 연주 참여 요청 승인 (앱: 엔진 자동 시작) */
  | { type: 'my-request-approved'; instrument: string | null }
  /** 내 악기 변경 승인 (엔진 세션 악기 갱신) */
  | { type: 'my-instrument-changed'; instrument: string }
  /** 악기 변경 결과 표시 후 기본 상태로 */
  | { type: 'reset-instrument-change-after'; ms: number }
  | { type: 'server-error'; code: unknown; message: unknown }
  /** 방장이 나를 관람자로 내렸다(P2-9): 엔진 세션을 알림 없이 멈추고 안내 (서버가 이미 연주 상태를 지웠다) */
  | { type: 'demoted'; message: string }
  /** 관객 PA(P2-30) 메시지(`pa-mix-state`·`pa-mix-access`·`pa-*` 에러): 관객 PA 세션에 넘긴다(데스크톱 앱에만 있다 — 웹은 버린다) */
  | { type: 'pa-signal'; payload: SignalPayload }
  /** room-state를 받았다(입장·세션 재개·재연결): 방송 중이면 관객 PA를 다시 구독한다 */
  | { type: 'pa-room-state' }

export interface SignalContext {
  selfId: string | null
  /** 재연결 후 보낸 rejoin의 응답을 기다리는 중 */
  rejoining: boolean
  /** password-busy 자동 재시도 횟수 */
  busyRetryCount: number
  /**
   * 세션 재개 직후의 room-state인가 (P2-9, #180 리뷰 M-1). 그렇다면 room-state.isPerforming(서버 기준 내 연주 상태)으로
   * 엔진을 맞춘다. 재개가 아닌 입장의 room-state는 막 다시 시작한 엔진의 start-performing보다 먼저 처리됐을 수 있어 보지 않는다
   */
  verifySelfPerforming?: boolean
  now: () => number
  /** 0 이상 1 미만 난수 (재시도 간격 jitter). 없으면 Math.random */
  random?: () => number
  makeChatId: (senderId: string, timestamp: number) => string
}

export interface SignalResult {
  /** 이 메시지를 처리했는지 (모르는 메시지면 false) */
  handled: boolean
  patch: RoomPatch | null
  effects: RoomEffect[]
}

export const MAX_BUSY_RETRIES = 5

/** 관람자로 내려졌을 때 안내 (P2-9). 연주 오류 자리(데스크톱 앱 합주실의 Participation)에 보인다 */
export const DEMOTED_MESSAGE = '방장이 나를 관람자로 전환했습니다. 다시 연주하려면 "연주 참여하기"를 누르세요(승인제 방은 방장 승인이 필요합니다).'

/** 재개 뒤 서버 기준으로 내가 연주자가 아닐 때 (내리기 알림 유실 등, #180 리뷰 M-1) */
export const LOST_PERFORMER_MESSAGE = '연결이 끊긴 사이 연주자 자리가 해제되었습니다(방장이 관람자로 전환했을 수 있습니다). 다시 연주하려면 "연주 참여하기"를 누르세요.'

/** 방장: demote-not-performer를 받았을 때 (#180 리뷰 L-4) */
export const DEMOTE_FAILED_MESSAGE = '이미 연주를 멈췄거나 나간 참가자라 관람자로 내리지 못했습니다.'

/** 관람자로 내려졌을 때 비우는 내 요청 상태 (참여 요청·악기 변경) */
function clearMyRequests(req: RoomState['requests']): RoomState['requests'] {
  return { ...req, perform: performRequestReducer(req.perform, { type: 'cancelled' }), myInstrumentChangeStatus: 'none', myNewInstrument: null }
}

interface ParticipantPayload {
  oderId: string
  nickname?: string
  instrument?: string
  isPerforming?: boolean
  isHost?: boolean
  /** 프로필 사진(P2-32): 서버가 연주 중인 사람에게만 붙인다. 쓰기 전에 safeAvatarUrl로 거른다 */
  avatarUrl?: unknown
}

function isParticipant(v: unknown): v is ParticipantPayload {
  return !!v && typeof v === 'object' && typeof (v as ParticipantPayload).oderId === 'string'
}

function performerOf(p: ParticipantPayload & { instrument: string }): PeerInstrument {
  const performer: PeerInstrument = { peerId: p.oderId, instrument: p.instrument, nickname: p.nickname || `User ${p.oderId.slice(0, 4)}`, isHost: p.isHost === true }
  return withAvatar(performer, safeAvatarUrl(p.avatarUrl))
}

function withoutKey<T>(obj: Record<string, T>, key: string): Record<string, T> {
  if (!(key in obj)) return obj
  const next = { ...obj }
  delete next[key]
  return next
}

const UNHANDLED: SignalResult = { handled: false, patch: null, effects: [] }

export function reduceRoomSignal(s: RoomState, p: SignalPayload, ctx: SignalContext): SignalResult {
  return reduceChat(s, p, ctx) ?? reduceRequests(s, p) ?? reduceJoinError(s, p, ctx) ?? reducePa(p) ?? reduceParticipants(s, p, ctx) ?? UNHANDLED
}

// --- 관객 PA (P2-30) ---

/**
 * 관객 PA 메시지는 방 상태를 여기서 바꾸지 않는다: 적용 규칙(`epoch`·`rev`, 내 조작의 메아리)과 엔진 적용은 관객 PA 세션
 * (native/paSession — 데스크톱 전용 지연 묶음)이 하고, 그 결과가 스토어의 `pa` 슬라이스로 미러된다. 구독 거부(`pa-subscribe-rejected`)를
 * 포함해 어떤 PA 에러도 방 화면을 바꾸지 않는다
 */
function reducePa(p: SignalPayload): SignalResult | null {
  const paError = p.type === 'error' && typeof p.code === 'string' && p.code.startsWith('pa-')
  if (p.type !== 'pa-mix-state' && p.type !== 'pa-mix-access' && !paError) return null
  return { handled: true, patch: null, effects: [{ type: 'pa-signal', payload: p }] }
}

// --- 채팅 ---

function reduceChat(s: RoomState, p: SignalPayload, ctx: SignalContext): SignalResult | null {
  if (p.type !== 'chat') return null
  const senderId = p.oderId
  if (typeof senderId !== 'string' || typeof p.message !== 'string') return { handled: true, patch: null, effects: [] }
  const timestamp = typeof p.timestamp === 'number' ? p.timestamp : ctx.now()
  const msg: ChatMessage = {
    id: ctx.makeChatId(senderId, timestamp),
    peerId: senderId,
    nickname: typeof p.nickname === 'string' ? p.nickname : `User ${senderId.slice(0, 4)}`,
    message: p.message,
    timestamp,
  }
  return { handled: true, patch: { chat: appendChat(s.chat, msg) }, effects: [] }
}

// --- 연주 참여·악기 변경 요청 ---

function reduceRequests(s: RoomState, p: SignalPayload): SignalResult | null {
  const req = s.requests
  if (isPerformRequestSignal(p.type)) {
    const perform = performRequestReducer(req.perform, { type: 'signal', payload: p })
    const effects: RoomEffect[] = []
    if (p.type === 'perform-request-approved') {
      effects.push({ type: 'my-request-approved', instrument: typeof p.instrument === 'string' ? p.instrument : req.perform.myInstrument })
    }
    return { handled: true, patch: perform === req.perform ? null : { requests: { ...req, perform } }, effects }
  }
  const done = (requests: RoomState['requests'] | null, effects: RoomEffect[] = []): SignalResult =>
    ({ handled: true, patch: requests ? { requests } : null, effects })
  switch (p.type) {
    case 'instrument-change-request-sent':
      return done({ ...req, myInstrumentChangeStatus: 'pending' })
    case 'instrument-change-request-received': {
      if (!isInstrumentChangeRequest(p.request)) return done(null)
      const r = p.request
      return done(req.pendingInstrumentChanges.some((x) => x.oderId === r.oderId) ? null : { ...req, pendingInstrumentChanges: [...req.pendingInstrumentChanges, r] })
    }
    case 'instrument-change-request-cancelled': {
      if (typeof p.oderId !== 'string') return done(null)
      const id = p.oderId
      return done({ ...req, pendingInstrumentChanges: req.pendingInstrumentChanges.filter((r) => r.oderId !== id) })
    }
    case 'instrument-change-approved':
      if (typeof p.newInstrument !== 'string') return done(null)
      return done({ ...req, myInstrumentChangeStatus: 'approved' }, [
        { type: 'my-instrument-changed', instrument: p.newInstrument },
        { type: 'reset-instrument-change-after', ms: INSTRUMENT_CHANGE_RESULT_MS.approved },
      ])
    case 'instrument-change-rejected':
      return done({ ...req, myInstrumentChangeStatus: 'rejected' }, [
        { type: 'reset-instrument-change-after', ms: INSTRUMENT_CHANGE_RESULT_MS.rejected },
      ])
    case 'demoted-to-viewer':
      // 방장이 관람자로 내렸다(P2-9): 내 참여 요청·악기 변경 상태를 비우고 방송·엔진을 멈춘다(native-leave·stop-performing은
      // 보내지 않는다 — 서버가 이미 연주 상태를 지우고 다른 연주자에게 알렸다)
      // 엔진이 이미 멈춰 있으면 할 일이 없다(늦게 온 중복 알림이 새로 보낸 참여 요청을 지우지 않게)
      if (s.perform.phase === 'idle') return done(null)
      return done(clearMyRequests(req), [{ type: 'stop-broadcast' }, { type: 'demoted', message: DEMOTED_MESSAGE }])
    case 'participant-instrument-changed': {
      if (typeof p.oderId !== 'string' || typeof p.instrument !== 'string') return done(null)
      const prev = s.roster[p.oderId]
      return { handled: true, patch: prev ? { roster: { ...s.roster, [p.oderId]: { ...prev, instrument: p.instrument } } } : null, effects: [] }
    }
    default:
      return null
  }
}

// --- 입장 오류 (비밀번호·정원) ---

/** 일시 오류(password-busy·room-unavailable) 자동 재시도 간격 */
function busyRetryDelayMs(je: JoinError, random: () => number = Math.random): number {
  let delayMs = je.retryAfterMs ?? 1000
  // 방 조회 실패는 재배포 직후 모든 연결이 동시에 재입장하며 몰린 탓일 수 있다: ±50% 흩어 다시 몰리지 않게 (#189 리뷰 L-5)
  if (je.code === 'room-unavailable') delayMs = Math.round(delayMs * (0.5 + random()))
  return Math.min(Math.max(delayMs, 500), 10_000)
}

export type GoneCheckReply =
  /** 서버도 방이 없다: 떠난다 */
  | { kind: 'leave' }
  /** 방이 있거나(room-state) 서버가 답을 못 준다(재시도 소진 등): 확인을 끝내고 세션을 그대로 둔다 */
  | { kind: 'keep' }
  /** 일시 오류: 화면을 바꾸지 않고 다시 묻는다 */
  | { kind: 'retry'; delayMs: number }

/**
 * 방 조회가 "없음"이라 해 보낸 join(P2-34 ①)의 답을 정한다. 이 답과 무관한 메시지면 null.
 * 끊김 없이 들어온 확인이라 재연결 rejoin과 달리 "다시 입장" 화면을 띄우지 않는다 — room-not-found만 세션을 끝낸다.
 * 재시도를 다 쓰면 네트워크 오류처럼 살아 있는 세션을 둔다(#293 리뷰 L-2)
 */
export function reduceGoneCheckReply(p: SignalPayload, roomId: string, busyRetryCount: number, random?: () => number): GoneCheckReply | null {
  if (p.type === 'room-state') return { kind: 'keep' }
  const je = joinErrorFromSignal(p)
  if (!je || (je.roomId && je.roomId !== roomId)) return null
  if (je.code === 'room-not-found') return { kind: 'leave' }
  if (isRetryableJoinError(je) && busyRetryCount < MAX_BUSY_RETRIES) return { kind: 'retry', delayMs: busyRetryDelayMs(je, random) }
  return { kind: 'keep' }
}

function reduceJoinError(s: RoomState, p: SignalPayload, ctx: SignalContext): SignalResult | null {
  const je = joinErrorFromSignal(p)
  if (!je) return null
  const roomId = s.connection.currentRoomId
  if (je.roomId && je.roomId !== roomId) return { handled: true, patch: null, effects: [] }
  const effects: RoomEffect[] = []
  if (roomId && je.code === 'password-invalid') effects.push({ type: 'forget-password', roomId })
  if (je.code === 'password-required' || je.code === 'password-invalid') effects.push({ type: 'clear-password' })
  const rejoining = ctx.rejoining
  const retryable = isRetryableJoinError(je)
  if (!retryable) effects.push({ type: 'set-rejoining', value: false })
  // 방 밖으로 밀려났다: 엔진·방송을 멈춘다 (서버는 방 밖 연결의 연주 메시지를 거부한다)
  // 관람 수신도 닫는다: 재개로 유지해 둔 연결이 입장 오류 화면 뒤에서 계속 소리를 내지 않게 (#192 리뷰 M-1)
  if (joinErrorStopsSession(je, rejoining)) effects.push({ type: 'stop-broadcast' }, { type: 'stop-session' }, { type: 'keep-viewers', peerIds: [] })
  // 서버 혼잡/방 준비 중/방 조회 실패: 같은 조건(비밀번호)으로 몇 번 자동 재시도
  const willRetry = retryable && !!roomId && ctx.busyRetryCount < MAX_BUSY_RETRIES
  if (willRetry && roomId) effects.push({ type: 'schedule-busy-retry', roomId, delayMs: busyRetryDelayMs(je, ctx.random) })
  // 방 안에서 재연결하다 방 조회가 잠깐 실패했다: 합주실 화면(연주·관람)을 그대로 두고 조용히 다시 시도한다.
  // 재시도를 다 쓰면 아래처럼 안내 화면을 보인다 (#189 리뷰 H-1)
  if (je.code === 'room-unavailable' && rejoining && willRetry) return { handled: true, patch: null, effects }
  return {
    handled: true,
    patch: {
      connection: {
        ...s.connection,
        joinError: { ...je, ...(rejoining ? { afterReconnect: true } : {}), ...(retryable ? { autoRetry: willRetry } : {}) },
        joinFeedback: '',
        roomJoined: false,
      },
    },
    effects,
  }
}

// --- 참가자·연주자 / WebRTC 중계 ---

function reduceParticipants(s: RoomState, p: SignalPayload, ctx: SignalContext): SignalResult | null {
  const self = ctx.selfId
  const from = typeof p.from === 'string' ? p.from : null
  const conn = s.connection
  const ensurePeer = (peerId: string | null): RoomPatch | null => {
    const peers = withPeer(conn.peers, peerId, self)
    return peers === conn.peers ? null : { connection: { ...conn, peers } }
  }

  switch (p.type) {
    case 'room-state': {
      // 이미 나왔다(나가기와 엇갈려 늦게 온 응답): 방 밖에 참가자·입장 완료 상태를 남기지 않는다
      if (conn.currentRoomId === null) return { handled: true, patch: null, effects: [] }
      const peerIds = Array.isArray(p.peerIds) ? (p.peerIds as unknown[]).filter((x): x is string => typeof x === 'string' && x !== self) : []
      const participants = Array.isArray(p.participants) ? (p.participants as unknown[]).filter(isParticipant) : []
      const roster: Record<string, PeerInstrument> = {}
      for (const part of participants) {
        if (part.isPerforming && part.instrument && part.oderId !== self) roster[part.oderId] = performerOf({ ...part, instrument: part.instrument })
      }
      const effects: RoomEffect[] = [{ type: 'set-rejoining', value: false }, { type: 'clear-busy-retry' }, { type: 'keep-viewers', peerIds: Object.keys(roster) }]
      if (conn.currentRoomId) effects.push({ type: 'remember-password', roomId: conn.currentRoomId })
      // 재개했는데 서버는 내가 연주자가 아니라고 한다(끊긴 사이 내려졌는데 알림이 유실됨 등): 아무도 못 듣는 "연주 중"으로 남지 않게 멈춘다
      const ghost = ctx.verifySelfPerforming === true && p.isPerforming === false && (s.perform.phase === 'running' || s.perform.phase === 'restarting')
      if (ghost) effects.push({ type: 'stop-broadcast' }, { type: 'demoted', message: LOST_PERFORMER_MESSAGE })
      // 방송을 멈출 일이 있으면 그 뒤에: 방송 중이면 관객 PA를 다시 구독하고, 아니면 남았을지 모를 옛 구독을 지운다
      effects.push({ type: 'pa-room-state' })
      return {
        handled: true,
        patch: {
          ...(ghost ? { requests: clearMyRequests(s.requests) } : {}),
          // 새로 들어왔다(재연결·재로그인 포함): 채팅 거절 안내를 푼다 — 여전히 익명이면 서버가 다시 거절한다
          ...(s.local.chatLoginRequired ? { local: { ...s.local, chatLoginRequired: false } } : {}),
          connection: {
            ...conn,
            ...(typeof p.isHost === 'boolean' ? { isRoomHost: p.isHost } : {}),
            peers: peerIds,
            joinError: null,
            roomJoined: true,
            joinFeedback: `룸 입장 완료 · 동시 연결 ${peerIds.length + 1}명`,
          },
          roster,
        },
        effects,
      }
    }

    case 'participant-joined': {
      const part = p.participant
      if (!isParticipant(part)) return { handled: true, patch: null, effects: [] }
      const patch: RoomPatch = { ...ensurePeer(part.oderId) }
      const effects: RoomEffect[] = []
      if (part.isPerforming && part.instrument) {
        if (part.oderId !== self) patch.roster = { ...s.roster, [part.oderId]: performerOf({ ...part, instrument: part.instrument }) }
        effects.push({ type: 'performer-appeared', peerId: part.oderId })
      }
      return { handled: true, patch, effects }
    }

    case 'participant-left': {
      if (typeof p.oderId !== 'string') return { handled: true, patch: null, effects: [] }
      const id = p.oderId
      // 바뀐 것이 없는 조각은 패치에 넣지 않는다(기존 참조 유지) — 그 조각을 구독한 화면을 다시 그리지 않는다
      const patch: RoomPatch = {}
      const peers = conn.peers.filter((x) => x !== id)
      if (peers.length !== conn.peers.length) patch.connection = { ...conn, peers }
      const roster = withoutKey(s.roster, id)
      if (roster !== s.roster) patch.roster = roster
      const perform = performRequestReducer(s.requests.perform, { type: 'peer-left', peerId: id })
      const changes = s.requests.pendingInstrumentChanges
      const remaining = changes.filter((r) => r.oderId !== id)
      const changesTouched = remaining.length !== changes.length
      if (perform !== s.requests.perform || changesTouched) {
        patch.requests = { ...s.requests, perform, pendingInstrumentChanges: changesTouched ? remaining : changes }
      }
      return { handled: true, patch, effects: [{ type: 'peer-gone', peerId: id }, { type: 'close-viewer', peerId: id }] }
    }

    case 'performer-updated': {
      if (typeof p.oderId !== 'string') return { handled: true, patch: null, effects: [] }
      const id = p.oderId
      const patch: RoomPatch = { ...ensurePeer(id) }
      if (p.isPerforming === true && typeof p.instrument === 'string') {
        if (id !== self) {
          patch.roster = { ...s.roster, [id]: performerOf({ oderId: id, nickname: p.nickname as string | undefined, instrument: p.instrument, isHost: p.isHost === true, avatarUrl: p.avatarUrl }) }
        }
        return { handled: true, patch, effects: [{ type: 'performer-appeared', peerId: id }] }
      }
      patch.roster = withoutKey(s.roster, id)
      return { handled: true, patch, effects: [{ type: 'peer-gone', peerId: id }, { type: 'close-viewer', peerId: id }] }
    }

    case 'participant-updated': {
      // 연주 중인 사람의 프로필 사진이 바뀌었다(P2-32). 명단에 없는 사람(관람자·모르는 사람)은 흘려보낸다
      if (!('avatarUrl' in p)) return { handled: true, patch: null, effects: [] }
      const avatarUrl = safeAvatarUrl(p.avatarUrl)
      // 나: 로그인 정보에서 읽은 내 사진을 서버가 방에 알린 값으로 바꾼다 — 다른 기기에서 바꿨거나 토큰이 아직 옛 값이어도 남이 보는 것과 같게.
      // 로그인 정보의 값이 바뀌면 RoomProvider가 다시 그 값으로 덮는다
      if (self && p.oderId === self) {
        return { handled: true, patch: (avatarUrl ?? '') === conn.avatarUrl ? null : { connection: { ...conn, avatarUrl: avatarUrl ?? '' } }, effects: [] }
      }
      const prev = typeof p.oderId === 'string' ? s.roster[p.oderId] : undefined
      if (!prev) return { handled: true, patch: null, effects: [] }
      if (avatarUrl === prev.avatarUrl) return { handled: true, patch: null, effects: [] }
      return { handled: true, patch: { roster: { ...s.roster, [prev.peerId]: withAvatar(prev, avatarUrl) } }, effects: [] }
    }

    case 'offer': {
      // 관람자만 받는다. 앱 연주자는 엔진으로 듣는다.
      const effects: RoomEffect[] = []
      if (from && p.offer && s.perform.phase === 'idle') effects.push({ type: 'viewer-offer', from, offer: p.offer as RTCSessionDescriptionInit })
      return { handled: true, patch: ensurePeer(from), effects }
    }

    case 'answer':
      return {
        handled: true,
        patch: ensurePeer(from),
        effects: from && p.answer ? [{ type: 'broadcast-answer', from, answer: p.answer as RTCSessionDescriptionInit }] : [],
      }

    case 'ice-candidate':
      if (!from || !p.candidate) return { handled: true, patch: null, effects: [] }
      return { handled: true, patch: ensurePeer(from), effects: [{ type: 'ice-candidate', from, candidate: p.candidate as RTCIceCandidateInit }] }

    case 'error':
      return {
        handled: true,
        // 방장: 내리기가 거절됐다(대상이 이미 연주를 멈췄거나 나감) — 패널에 안내 (#180 리뷰 L-4)
        // 익명 연결의 채팅 거절(P2-14c): 입력창 대신 로그인 안내 (로그인했지만 WS 인증이 익명으로 끝난 경우 — 토큰 만료 등)
        patch: p.code === 'demote-not-performer'
          ? { requests: { ...s.requests, hostActionError: DEMOTE_FAILED_MESSAGE } }
          : p.code === 'chat-login-required'
            ? { local: { ...s.local, chatLoginRequired: true } }
            : null,
        effects: [{ type: 'server-error', code: p.code, message: p.message }],
      }

    default:
      return null
  }
}
