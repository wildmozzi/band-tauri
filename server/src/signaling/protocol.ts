/**
 * 시그널링 계약의 TS 표현 (설계: docs/overhaul/native-engine-design.md 5절, docs/server-architecture.md 2.1절).
 * 상수·수신 메시지 타입·메시지 페이로드 타입과, 아래쪽에 송신 메시지(서버 → 클라이언트) 타입.
 * 이 파일은 다른 모듈을 import하지 않는다(실행 코드 없이 타입만 가져다 쓸 수 있게: e2e mock이 import type 한다).
 */

export const MAX_MESSAGE_BYTES = 64 * 1024
/**
 * 연결 하나의 보내기 대기열(ws.bufferedAmount) 상한. 읽지 않는(느린) 수신자에게 중계가 쌓이면 서버 메모리가 끝없이 늘어
 * 256MB VM이 OOM으로 죽는다(모든 방 합주 끊김). 정상 시그널링은 수십 KB를 넘지 않으므로 넘으면 그 연결을 끊는다(registry.send).
 */
export const MAX_BUFFERED_BYTES = 1024 * 1024
export const AUTH_TIMEOUT_MS = 5000
/**
 * 관람 WebRTC 중계 본문 상한 (#184 리뷰 M). 앱의 오디오 전용 SDP는 수 KB(후보는 trickle로 따로 보냄)라 16KB면 넉넉하다.
 * 후보 한 줄(candidate:…)은 수백 바이트. 넘으면 중계하지 않는다.
 */
export const MAX_SDP_LENGTH = 16 * 1024
export const MAX_ICE_CANDIDATE_LENGTH = 1024
export const MAX_ICE_FIELD_LENGTH = 256
export const MAX_PENDING_MESSAGES = 100
/**
 * 관람 중계(offer·answer·ice-candidate) 한 메시지의 원문(JSON) 바이트 상한. 본문 상한(MAX_SDP_LENGTH 16KB) + 봉투·이스케이프 여유.
 * 넘으면 파싱 뒤 줄에 세우지 않고 버린다(속도 제한 버림으로 센다) — 중계는 처리 대기 상한(MAX_PENDING_MESSAGES) 밖이라, 64KB짜리가
 * 체인 정지(auth·DB) 동안 쌓여 메모리를 묶지 못하게(#215 리뷰 H1). 실제 오디오 전용 SDP는 1~4KB다
 */
export const MAX_RELAY_MESSAGE_BYTES = 20 * 1024
/** 연결 하나가 처리 대기열(체인)에 세워 둘 수 있는 관람 중계 수·원문 바이트 합 상한(#215 리뷰 H1). 넘으면 버린다(속도 제한 버림으로 센다).
 *  관람자 14명에게 offer + ICE 12개를 한꺼번에 보내는 방송 담당이 약 180개·60KB라 여유가 크다 */
export const MAX_PENDING_RELAY_MESSAGES = 500
export const MAX_PENDING_RELAY_BYTES = 1024 * 1024
export const MAX_ROOM_ID_LENGTH = 128
export const MAX_NICKNAME_LENGTH = 50
export const MAX_CHAT_LENGTH = 1000
export const MAX_REJECT_REASON_LENGTH = 200
export const ROOM_META_TTL_MS = 30_000
export const REJOIN_WINDOW_MS = 60_000
export const APPROVAL_GRACE_MS = 60_000
export const TOKEN_EXPIRY_GRACE_MS = 60_000
export const PARTICIPANT_UPDATE_DEBOUNCE_MS = 1000
/** join 중 방 조회가 실패했을 때(room-unavailable) 클라이언트에게 권하는 재시도 간격 */
export const ROOM_UNAVAILABLE_RETRY_MS = 2000

/** 길이 제한이 있는 비어 있지 않은 문자열 (S3: wsService에서 이동, 순수) */
export function isNonEmptyString(v: unknown, max = 256): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= max
}

export function sanitizeNickname(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const trimmed = v.trim().slice(0, MAX_NICKNAME_LENGTH)
  return trimmed || undefined
}

/**
 * 앞 `max` UTF-16 코드 유닛까지 자르되 코드 포인트 경계를 지킨다: 경계에 서로게이트 쌍(이모지 등)이
 * 걸리면 짝 잃은 상위 서로게이트를 버린다(결과는 `max` 유닛 이하, 깨진 글자 없음).
 */
export function truncateCodePoints(s: string, max: number): string {
  if (s.length <= max) return s
  const code = s.charCodeAt(max - 1)
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max)
}

/**
 * 방장 거절 사유(`reject-perform`·`reject-instrument-change` 공통, P2-11): 문자열이 아니거나
 * 앞뒤 공백을 뺀 값이 비면 `fallback`, 아니면 앞뒤 공백을 뺀 앞 200 코드 유닛(코드 포인트 경계에서 자름).
 * 받는 쪽 UI가 빈 사유·공백 사유를 따로 걸러내지 않아도 서버가 늘 보여줄 문구를 채운다.
 */
export function rejectReason(v: unknown, fallback: string): string {
  return (typeof v === 'string' ? truncateCodePoints(v.trim(), MAX_REJECT_REASON_LENGTH) : '') || fallback
}

export interface Participant {
  oderId: string
  nickname: string
  instrument?: string
  isPerforming: boolean
  isHost: boolean
  /** 프로필 사진 주소(P2-32) — **연주 중이고 사진이 있을 때만** 있다. 서버가 계정 정보에서 붙인다(클라이언트 값 아님) */
  avatarUrl?: string
}

export interface PerformRequest {
  oderId: string
  nickname: string
  instrument: string
  timestamp: number
}

export interface InstrumentChangeRequest {
  oderId: string
  nickname: string
  currentInstrument: string
  newInstrument: string
  timestamp: number
}

export type Msg = Record<string, unknown> & { type: string }

/** 공유 메트로놈(P2-3) 계획. startUs는 방장 엔진 시계(µs) 기준 박 0 시각 */
export interface MetronomeState {
  running: boolean
  bpm: number
  beatsPerBar: number
  startUs: number
  /** 울릴 마디 수(P2-29, 정수 1..999). 없으면 계속 울린다 — 옛 앱은 보내지 않고, 없을 때는 중계에도 싣지 않는다 */
  bars?: number
  /** 박 단위(박자표 분모, P2-31). 8만 싣는다(6/8 등) — 없으면 4. 클릭 수·시각은 beatsPerBar·bpm 그대로라 모르는 옛 앱도 같은 박을 울린다 */
  beatUnit?: 8
}

export interface EngineCandidate { kind: 'lan' | 'public'; addr: string }

// ---------- 합주실 음원 함께 재생 (P2-38, 계약: native-engine-design.md 5절, 상세: backing-track-design.md 3절) ----------

/** 음원 조작 버킷: 일반 메시지 버킷에 더해 연결당 초당 이만큼(설계 3.1절) */
export const BACKING_CONTROL_BURST = 5
export const BACKING_CONTROL_PER_SEC = 5
/** 곡 제목 상한(UTF-16 코드 유닛) */
export const MAX_BACKING_TITLE_LENGTH = 100
/** `backing-ready`의 `code` 상한(기록용 — 중계하지 않는다) */
export const MAX_BACKING_READY_CODE_LENGTH = 64

/** 방에 올라온 곡. 스템 이름: 기록 곡은 `vocals`·`drums`·`bass`·`piano`·`guitar`·`other` 중 있는 것, 올린 곡은 `mix` 하나 */
export interface BackingTrack {
  trackId: string
  title: string
  source: 'stems' | 'upload'
  stems: string[]
  /** 곡 길이(48 kHz 프레임, 1 이상) */
  durationFrames: number
}

/**
 * 재생 계획: "기준 시계 `startUs`에 트랙 프레임 `posFrames`가 귀에 닿는다". 정지면 `posFrames`가 멈춘 위치이고
 * `startUs`·`refPeerId`는 null이다. `refPeerId` = 재생·이동을 누른 연결의 clientId(= 그 엔진 peerId) — 서버가 붙인다
 */
export interface BackingTransport {
  playing: boolean
  posFrames: number
  startUs: number | null
  refPeerId: string | null
}

export type BackingAction = 'load' | 'play' | 'pause' | 'seek' | 'stem' | 'unload' | 'ended' | 'ref-lost'
/** `ref-lost`: `left`(기준 연주자가 나갔거나 연주·엔진을 멈춤)·`engine-restart`(기준 엔진이 새 ssrc로 다시 뜸). `unload`: `source-gone`(기록 곡이 만료·삭제됨) */
export type BackingReason = 'left' | 'engine-restart' | 'source-gone'
export type BackingReadyStatus = 'loading' | 'ready' | 'error'

/** 마지막 조작. 전부 서버가 만든다(nickname = 서버가 아는 닉네임, at = 서버 시각 ms) */
export interface BackingBy {
  clientId: string
  nickname: string
  action: BackingAction
  reason?: BackingReason
  at: number
}

/** S→C `backing-state`의 본문(3.1절 상태 전체) */
export interface BackingState {
  /** 방마다 1부터, 조작이 반영될 때마다 +1. 앱은 더 큰 seq만 적용한다(error에 딸려 온 상태는 같아도 다시 적용) */
  seq: number
  track: BackingTrack | null
  transport: BackingTransport
  stemsOn: Record<string, boolean>
  by: BackingBy
  /** clientId → 준비 상태. 곡이 바뀌면 비고, 연주자가 나가거나 연주를 멈추면 그 항목이 빠진다 */
  ready: Record<string, BackingReadyStatus>
}

// ---------- 관객 PA — 관람 방송 전용 믹스 (P2-30, 계약: native-engine-design.md 5절, 상세: audience-pa-design.md 1·2절) ----------

/** 값 범위: gain은 엔진 `clamp_gain`과 같은 0..4(선형, 1 = 0 dB), pan은 −1..1 */
export const PA_GAIN_MAX = 4
/** 방 하나가 기억하는 채널 수 상한. 넘으면 방에 없는 사람의 가장 오래된 값부터 버린다 */
export const PA_MAX_CHANNELS = 32
/** 서버 정상 종료 때 바뀐 방을 쓰며 기다리는 상한 */
export const PA_SHUTDOWN_FLUSH_MS = 2000

/** 채널 하나의 PA 값 */
export interface PaChannel {
  gain: number
  pan: number
  muted: boolean
}

export type PaSubscribeRejectReason = 'not-performing' | 'engine-off' | 'not-broadcaster'

/**
 * S→C `pa-mix-state`의 본문. 받는 사람: PA 조절 권한이 있는 로그인 연결과, 구독이 받아들여진 방송 담당 한 명뿐이다.
 * - `epoch`: 그 방의 PA 상태를 서버 메모리에 올릴 때마다 새로 만드는 무작위 문자열. `rev`: 그 안에서 믹스 값이 바뀔 때마다 +1(1부터).
 *   앱은 `epoch`가 다르면 무조건, 같으면 `rev`가 같거나 크면 적용한다
 * - `channels`: 지금 연주 중인 사람 전원(기본값 포함). `peerId` = 그 연결의 clientId(= 엔진 peerId) — userId는 나가지 않는다
 * - `ackOp`: **받는 그 연결**이 보낸 조작 가운데 이 상태에 반영된 마지막 `op`(없으면 0)
 * - `broadcaster`(지금 구독자의 peerId 또는 null)·`by`(마지막으로 바꾼 사람)는 `canControl`인 사람에게만 싣는다
 */
export interface PaMixState {
  epoch: string
  rev: number
  canControl: boolean
  ackOp: number
  master: { gain: number }
  channels: ({ peerId: string } & PaChannel)[]
  broadcaster?: string | null
  by?: { clientId: string; nickname: string }
}

// ---------- 송신 메시지(서버 → 클라이언트) ----------
// 모양의 기준은 서버 코드와 test/fixtures/ws-transcript.json이다. 서버 send는 아직 이 타입으로 검사하지 않는다
// (S3은 위치만 옮겨 아직 하지 않음 — S4 이후). 지금은 e2e mock(client/e2e/mocks/signaling.ts)이 이 타입으로 맞춰 mock이 서버와 어긋나면 e2e tsc가 실패한다.

/** 관람 중계 본문: RTCSessionDescriptionInit 중 type·sdp (type은 offer|answer|pranswer|rollback) */
export interface SessionDescription { type?: string; sdp: string }
/** 관람 중계 본문: RTCIceCandidateInit 중 candidate(빈 문자열 = 후보 끝)·sdpMid·sdpMLineIndex(0..65535)·usernameFragment */
export interface IceCandidate { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null }

export interface EngineDescriptor {
  ssrc: number
  key: string
  candidates: EngineCandidate[]
}

type ErrorOf<C extends string, X = Record<never, never>> = { type: 'error'; code: C; message: string } & X

export type ServerError =
  | ErrorOf<'auth-required' | 'rate-limited', { rejectedType: string }>
  | ErrorOf<'room-not-found'>
  | ErrorOf<'password-required', { roomId: string }>
  | ErrorOf<'password-invalid', { roomId: string; remainingAttempts: number }>
  | ErrorOf<'password-rate-limited' | 'password-busy' | 'room-unavailable', { roomId: string; retryAfterMs: number }>
  | ErrorOf<'room-full', { reason: 'room-full' | 'anonymous-limit'; roomId: string; maxParticipants: number }>
  | ErrorOf<'login-required' | 'chat-login-required' | 'perform-not-approved' | 'room-full-performers' | 'descriptor-invalid' | 'key-conflict' | 'ssrc-conflict' | 'metronome-invalid' | 'metronome-host-only' | 'demote-not-performer'>
  /** 음원 조작 거부(P2-38). 연주자에게는 곧이어 현재 `backing-state`를 보낸다(곡이 한 번도 없던 방이면 없음) */
  | ErrorOf<'backing-not-performer' | 'backing-stale-track' | 'backing-invalid' | 'backing-rate-limited'>
  /** 관객 PA 거부(P2-30). 값은 싣지 않는다. `pa-subscribe-rejected`는 권한 거부가 아니다(앱은 탭을 닫지 않고 다시 구독한다) */
  | ErrorOf<'pa-not-allowed' | 'pa-invalid' | 'pa-unknown-channel' | 'pa-rate-limited'>
  | ErrorOf<'pa-subscribe-rejected', { reason: PaSubscribeRejectReason }>

/** 방 안 브로드캐스트(broadcastToRoom)가 붙이는 보낸 사람 표시. 둘 다 보낸 사람의 clientId */
type FromSender = { oderId: string; from: string }

export type ServerMessage =
  | { type: 'welcome'; clientId: string; resumed?: true }
  /**
   * userId: auth 타임아웃(AUTH_TIMEOUT_MS) 경로는 이 키 없이 보낸다.
   * resumeToken(P2-18c): 익명(authenticated:false)일 때만. 익명 세션 재개용 1회용 토큰(무작위 256비트, base64url) —
   * 보낼 때마다 새로 만들고 이전 것은 무효가 된다
   */
  | { type: 'auth-result'; authenticated: boolean; userId?: string | null; resumed?: true; resumeToken?: string }
  /** 앱 수준 ping에 대한 응답 (P1-15) */
  | { type: 'pong' }
  | ServerError
  /** isPerforming: 받는 사람 자신의 연주 상태(서버 기준, P2-9) */
  | { type: 'room-state'; participants: Participant[]; peerIds: string[]; isHost: boolean; isPerforming: boolean }
  | ({ type: 'participant-joined'; participant: Participant; rejoin: boolean } & FromSender)
  | { type: 'participant-left'; oderId: string }
  /** avatarUrl(P2-32): isPerforming=true이고 사진이 있을 때만. false면 싣지 않는다(받는 쪽은 그 사람의 사진을 버린다) */
  | ({ type: 'performer-updated'; nickname: string; instrument?: string; isPerforming: boolean; isHost?: boolean; avatarUrl?: string } & FromSender)
  /** 연주 중인 사람의 프로필 사진이 바뀌었다(P2-32). null이면 지웠다. 방 전원에게 간다(본인 포함) */
  | { type: 'participant-updated'; oderId: string; avatarUrl: string | null }
  | ({ type: 'chat'; message: string; nickname: string; timestamp: number } & FromSender)
  /** 관람 WebRTC 중계: 서버가 아는 필드만으로 다시 구성한다(viewerRelay.buildViewerSignal). from은 서버의 clientId */
  | { type: 'offer'; from: string; to: string; offer: SessionDescription }
  | { type: 'answer'; from: string; to: string; answer: SessionDescription }
  | { type: 'ice-candidate'; from: string; to: string; candidate: IceCandidate }
  | { type: 'native-descriptor'; from: string; descriptor: EngineDescriptor }
  | { type: 'native-leave'; from: string }
  | { type: 'relay-token'; token: string; bindKey: string; addr: string; ssrc: number; expiresAt: number; expiresIn: number; serverNow: number }
  | { type: 'metronome'; from: string; state: MetronomeState }
  | { type: 'request-perform-error'; code: 'login-required'; message: string }
  | { type: 'perform-request-sent'; instrument: string; hostOnline: boolean }
  | { type: 'perform-request-received'; request: PerformRequest }
  | { type: 'perform-request-approved'; instrument: string }
  | { type: 'perform-request-rejected'; reason: string; instrument: string }
  | { type: 'perform-request-cancelled'; oderId: string }
  | { type: 'instrument-change-request-sent'; newInstrument: string }
  | { type: 'instrument-change-request-received'; request: InstrumentChangeRequest }
  | { type: 'instrument-change-approved'; newInstrument: string }
  | { type: 'instrument-change-rejected'; reason: string }
  | { type: 'instrument-change-request-cancelled'; oderId: string }
  | { type: 'participant-instrument-changed'; oderId: string; instrument: string }
  /** 방장이 나를 관람자로 내렸다 (P2-9): 엔진 연주를 멈추고 관람 모드로 */
  | { type: 'demoted-to-viewer' }
  /** 음원 상태 전체 (P2-38). 같은 방 연주자에게만 — 조작이 반영될 때(보낸 사람 포함), 엔진을 (다시) 켠 연주자에게, 거부 응답 뒤에 */
  | ({ type: 'backing-state' } & BackingState)
  /** 준비 상태만 바뀜 (P2-38). seq를 올리지 않는다 */
  | { type: 'backing-ready-state'; trackId: string; ready: Record<string, BackingReadyStatus> }
  /** 관객 PA 상태 전체 (P2-30). 권한자와 구독이 받아들여진 방송 담당에게만 */
  | ({ type: 'pa-mix-state' } & PaMixState)
  /** 관객 PA 조절 권한이 바뀌었다 (P2-30). true면 곧이어 `pa-mix-state`가 온다. 권한을 가진 적 없는 사람에게는 보내지 않는다 */
  | { type: 'pa-mix-access'; canControl: boolean }
