import type { WebSocket } from 'ws'
import type { TokenVerifier } from '../lib/auth'
import { ROOM_CAPACITY_MAX } from '../lib/roomCapacity'
import { DEFAULT_PASSWORD_ATTEMPT_LIMITS, type ScryptGate } from '../lib/roomPassword'
import type { StoredPaMix } from '../repositories/paMixRepository'
import type { RoomMeta } from '../repositories/roomRepository'
import type { TokenBucket } from './rateLimit'

export type Env = Record<string, string | undefined>
export type AuthState = 'pending' | 'verifying' | 'authenticated' | 'anonymous'

/** 외부 의존성 (테스트에서 교체 가능) */
export interface WsDeps {
  /** Supabase 등 인증/DB 백엔드가 설정되어 있는지 */
  hasBackend: boolean
  /** access token → 검증된 계정 { userId, photoUrl }(lib/auth). photoUrl은 app_metadata의 값이고 없으면 null(P2-32) */
  verifyToken: TokenVerifier
  /** 방 정보. 방이 없으면 null, 조회 자체가 실패하면 throw(호출부가 "방 없음"과 구분해 판단을 보류할 수 있게, PR #53 H1) */
  fetchRoomMeta: (roomId: string) => Promise<RoomMeta | null>
  updateParticipants: (roomId: string, count: number) => Promise<void>
  /**
   * 올린 합주실 음원 객체 삭제(P2-38, 설계 backing-track-design 1.3절). key는 `commitLoad`가 받은 값 그대로다 — 조립부가 자기 환경
   * 접두사(`room-tracks/<환경>/`)에 묶은 함수를 넣으므로 시그널링은 다른 접두사를 지울 수 없다. 없으면 삭제하지 않는다(저장소 미설정)
   */
  deleteRoomTrack?: (key: string) => Promise<void>
  /**
   * 관객 PA 믹스 읽기(P2-30, 설계 audience-pa-design 1.2절). `ok`의 mix는 저장된 JSONB 그대로(행이 없으면 null), `no-table`은
   * 마이그레이션 017 전이다(그 프로세스의 저장을 끈다). 일시 오류는 throw — "행 없음"과 구분해야 저장돼 있던 값을 덮지 않는다.
   * 없으면(저장소 미설정·테스트) PA는 메모리로만 돈다
   */
  fetchPaMix?: (roomId: string) => Promise<{ status: 'ok'; mix: unknown | null } | { status: 'no-table' }>
  /** 관객 PA 믹스 쓰기. 주 서버가 아니면 없다(읽기만). 일시 오류는 throw(다시 쓴다) */
  savePaMix?: (roomId: string, mix: StoredPaMix, userId: string | null) => Promise<'ok' | 'no-table'>
}

export interface WsLimits {
  /** 일반 메시지 토큰 버킷 */
  msgBurst: number
  msgPerSec: number
  /** chat 토큰 버킷 */
  chatBurst: number
  chatPerSec: number
  /** join/leave 토큰 버킷 (DB 쓰기 증폭 방지) */
  joinBurst: number
  joinPerSec: number
  /** auth 토큰 버킷 — auth마다 Supabase getUser를 부르므로 연결당 횟수를 묶는다(서버 보안 점검: 증폭 방지) */
  authBurst: number
  authPerSec: number
  /** auth getUser(캐시 미스) IP(IPv4 또는 IPv6 /64) 버킷 — 연결을 새로 만들어 연결별 버킷을 우회하는 것을 막는다(#187 리뷰 M) */
  authIpBurst: number
  authIpPerSec: number
  /** 관람 WebRTC 중계: 보낸 사람 → 대상 하나당 메시지 버킷 (ICE trickle 한 번이 수십 개) */
  relayPerTargetBurst: number
  relayPerTargetPerSec: number
  /**
   * 관람 WebRTC 중계: 대상 하나가 받는 중계 바이트 버킷(보낸 사람 전체 합). 송신 대기열 상한(MAX_BUFFERED_BYTES 1MB)보다
   * 작게 잡아, 여러 관람자가 한 연주자에게 중계를 몰아 보내도 그 연주자의 대기열을 채워 끊기게 하지 못한다(#184 리뷰 M)
   */
  relayInBytesBurst: number
  relayInBytesPerSec: number
  /**
   * 관람 WebRTC 중계(offer·answer·ice-candidate) 메시지 수 버킷 — 일반 msgBucket 대신 쓴다(서버 부하 발굴: 관람자 여럿이 한꺼번에
   * 붙으면 방송 담당이 관람자마다 offer 1 + ICE N개를 보내야 해서 일반 버킷 40에 걸려 27~68%가 버려졌다).
   * 관람자(연주자 아님)는 기본값만(= 일반 버킷과 같은 40, 20/s). 연주자는 방 인원(자기 제외) 1명당 PerPeer만큼 더한다 —
   * 사람이 들어오면 그만큼 버스트를 바로 더 받는다(TokenBucket.resize). 실제 전달은 아래 쌍별·대상별 버킷(#184·#187)이 그대로 묶는다
   */
  relayMsgBurst: number
  relayMsgPerSec: number
  relayMsgBurstPerPeer: number
  relayMsgPerSecPerPeer: number
  /** 관람 WebRTC 중계: 보낸 사람 → 대상 쌍 하나의 바이트 버킷 (정상 흐름은 offer·answer 수 KB + 후보 몇 개) */
  relayPairBytesBurst: number
  relayPairBytesPerSec: number
  /** IP당 동시 연결 수 */
  maxConnectionsPerIp: number
  /** 서버 전체 동시 연결 수 (fly services.concurrency hard_limit 1000과 같음). 넘으면 1013 */
  maxConnections: number
  /**
   * 서버 전체 송신 대기열(bufferedAmount 합) 상한. 연결당 1MB 상한만으로는 연결 수만큼(최대 1GB) 쌓일 수 있어
   * 256MB VM을 지킨다: 1초마다 합을 보고 넘으면 가장 많이 쌓인 연결부터 끊는다(#184 리뷰 L)
   */
  maxTotalBufferedBytes: number
  /** 이만큼 메시지를 버리면 연결 종료 */
  maxDropped: number
  heartbeatMs: number
  /** 방 하나의 최대 연주자 수 (설계: 최대 6명) */
  maxPerformers: number
  /** 방 하나의 최대 인원(관람 포함) 서버 상한. rooms.max_participants가 없거나 더 크면 이 값 (방 생성 스키마 최대 20) */
  maxRoomParticipants: number
  /** 방 하나에 들어올 수 있는 익명(로그인 안 한) 관람자 수 상한 (정원과 별도, PR #23 H1) */
  maxAnonymousPerRoom: number
  /** 같은 IP(/64)에서 한 방에 들어올 수 있는 익명 연결 수 (PR #23 H1) */
  maxAnonymousPerIpPerRoom: number
  /** 인증된 사용자가 끊긴 뒤 세션을 재개할 수 있는 유예시간 (이 동안 방 참가자에게 leave를 보내지 않음) */
  resumeGraceMs: number
  /** 익명 관람자의 재개 유예시간 (P2-18c, 재개 토큰이 맞을 때만 재개). 0이면 익명은 유예하지 않는다 */
  anonResumeGraceMs: number
  /** 서버 전체에서 동시에 유예 중일 수 있는 익명 연결 수. 넘으면 유예 없이 바로 퇴장 (P2-18c) */
  maxSuspendedAnonymous: number
  /** 같은 IP(/64)에서 동시에 유예 중일 수 있는 익명 연결 수 (P2-18c) */
  maxSuspendedAnonymousPerIp: number
  /** 방 비밀번호: (방, 사용자) 허용 실패 횟수 */
  passwordMaxFailures: number
  /** 방 비밀번호: (방, IP) 허용 실패 횟수 */
  passwordMaxFailuresPerIp: number
  /** 방 비밀번호: (방 전체) 허용 실패 횟수 */
  passwordMaxFailuresPerRoom: number
  /** 방 비밀번호 실패 기록 유지 시간 */
  passwordWindowMs: number
  /** 메트로놈 상태를 다시 보내기 전 방장(DB host_id) 확인에 쓰는 방 정보 캐시 최대 나이 (PR #36 L1) */
  metronomeHostCheckMs: number
  /**
   * 관객 PA(P2-30) `pa-mix-set` 버킷: 연결당 초당 40개(순간 60). 일반 버킷 **대신** 쓴다 — 일반 버킷(20/s)을 같이 쓰면
   * 페이더 하나를 끄는 것(채널당 50 ms에 한 번 = 20/s)만으로 일반 한도에 닿는다
   */
  paSetBurst: number
  paSetPerSec: number
  /** 관객 PA 저장: 마지막 조작 뒤 쓰기까지의 디바운스, 첫 변경 뒤 쓰기까지의 상한(조작이 쉬지 않고 이어질 때), 쓰기 실패 뒤 다시 쓰기까지 */
  paSaveDebounceMs: number
  paSaveMaxWaitMs: number
  paSaveRetryMs: number
  /** 관객 PA 읽기 실패 뒤 다시 읽기 간격: 처음 값에서 두 배씩 최대값까지 */
  paLoadRetryMinMs: number
  paLoadRetryMaxMs: number
  /** `room_pa_mix` 테이블이 없다고 본 뒤(017 전) 다시 확인하는 간격 */
  paTableRecheckMs: number
}

export const DEFAULT_LIMITS: WsLimits = {
  msgBurst: 40,
  msgPerSec: 20,
  chatBurst: 5,
  chatPerSec: 2,
  joinBurst: 5,
  joinPerSec: 0.2,
  authBurst: 5,
  authPerSec: 0.1,
  authIpBurst: 20,
  authIpPerSec: 1,
  relayPerTargetBurst: 40,
  relayPerTargetPerSec: 10,
  relayInBytesBurst: 512 * 1024,
  relayInBytesPerSec: 64 * 1024,
  relayPairBytesBurst: 64 * 1024,
  relayPairBytesPerSec: 8 * 1024,
  relayMsgBurst: 40,
  relayMsgPerSec: 20,
  relayMsgBurstPerPeer: 20,
  relayMsgPerSecPerPeer: 2,
  maxConnectionsPerIp: 20,
  maxConnections: 1000,
  maxTotalBufferedBytes: 64 * 1024 * 1024,
  maxDropped: 200,
  maxPerformers: 6,
  maxRoomParticipants: ROOM_CAPACITY_MAX,
  maxAnonymousPerRoom: 10,
  maxAnonymousPerIpPerRoom: 2,
  resumeGraceMs: 30_000,
  anonResumeGraceMs: 30_000,
  maxSuspendedAnonymous: 100,
  maxSuspendedAnonymousPerIp: 4,
  heartbeatMs: 30_000,
  passwordMaxFailures: DEFAULT_PASSWORD_ATTEMPT_LIMITS.maxFailures,
  passwordMaxFailuresPerIp: DEFAULT_PASSWORD_ATTEMPT_LIMITS.maxFailuresPerIp,
  passwordMaxFailuresPerRoom: DEFAULT_PASSWORD_ATTEMPT_LIMITS.maxFailuresPerRoom,
  passwordWindowMs: DEFAULT_PASSWORD_ATTEMPT_LIMITS.windowMs,
  metronomeHostCheckMs: 2_000,
  paSetBurst: 60,
  paSetPerSec: 40,
  paSaveDebounceMs: 2_000,
  paSaveMaxWaitMs: 10_000,
  paSaveRetryMs: 30_000,
  paLoadRetryMinMs: 5_000,
  paLoadRetryMaxMs: 60_000,
  paTableRecheckMs: 600_000,
}

export interface WsOptions {
  /** scrypt 동시 실행 게이트 (테스트 주입용, 기본: 프로세스 공용) */
  scryptGate?: ScryptGate
  deps?: Partial<WsDeps>
  limits?: Partial<WsLimits>
  env?: Env
  /** 릴레이 제어 패킷(RelayRevoke) 송신 (테스트 주입용, 기본: RELAY_ADDR로 UDP — services/relayRevoke.ts) */
  relaySender?: (packet: Buffer) => void
  /** 관객 PA 테이블 재확인 간격(paTableRecheckMs)을 재는 시계 (테스트 주입용, 기본 Date.now). 테스트가 벽시계 창에 기대지 않게 */
  paMixClock?: () => number
  /**
   * 프로필 사진 주소의 허용 앞부분(P2-32, lib/avatarStorage.avatarUrlBases) — index.ts가 저장소 공개 주소·PUBLIC_API_URL에서 얻어 넘긴다.
   * 있으면 방에 내보내는 주소가 그중 하나 바로 뒤의 `<userId>/<파일>`이어야 한다. 없으면(시험·저장소 미설정) 호스트는 보지 않는다
   */
  avatarUrlBases?: readonly string[]
  /** rooms.current_participants 갱신 여부 (기본 true). 주 서버가 아니면 false — index.ts가 shouldRunMaintenance로 정한다 */
  writeParticipantCounts?: boolean
}

/**
 * 연결 하나의 상태. 객체 하나로 두되 필드를 소유 묶음으로 나눈다(설계 2.2절, S4-3).
 * 세션 재개가 "옛 Client에 새 소켓 붙이기"이고 연결당 상태의 메모리 상한이 연결 수라서 한 객체가 맞다.
 * 묶음마다 쓰는 모듈이 정해져 있다. 다른 모듈은 읽기만 한다(예외는 각 묶음 주석에).
 */
export interface Client {
  id: string
  /** connection: 소켓·주소·순차 체인·속도 제한. 세션 재개(resume.attachSession)가 새 연결의 값으로 옮겨 붙인다 */
  conn: {
    ws: WebSocket
    ip: string
    /** 메시지 순차 처리 체인 (비동기 auth/DB 조회 중 순서 보장) */
    chain: Promise<void>
    pending: number
    /** 처리 대기 중인 관람 중계 수·원문 바이트 합(중계는 pending에 세지 않고 이 상한을 따로 쓴다, #215 리뷰 H1) */
    pendingRelay: number
    pendingRelayBytes: number
    isAlive: boolean
    msgBucket: TokenBucket
    /** 관람 중계 메시지 버킷(WsLimits.relayMsg*) — 연주자는 방 인원에 따라 크기가 바뀐다(viewerRelay.takeRelayMessage) */
    relayBucket: TokenBucket
    chatBucket: TokenBucket
    joinBucket: TokenBucket
    authBucket: TokenBucket
    /**
     * 속도 제한을 통과한 join 뒤 아직 leave가 오지 않았다(P2-34 ②). leave는 입장/퇴장 버킷을 쓰지 않고, 방 안이거나 이 값이 켜져 있으면
     * 일반 버킷이 비어도 버리지 않는다 — 버려진 leave는 유령 자리를 남긴다. join 하나에 공짜 leave 하나라 leave만 쏟아 막힘을 피하지 못한다
     */
    leaveOwed: boolean
    dropped: number
    lastRateLimitNotice: number
  }
  /** auth: 신원. userId를 쓰는 곳은 auth뿐이다(JWT 검증 값만 — 개발 모드에서도 클라이언트 userId를 채택하지 않는다, #308 L7) */
  auth: {
    state: AuthState
    /** 서버가 검증한 userId (익명이면 undefined) */
    userId?: string
    /** 토큰 만료 시각(ms). 알 수 없으면 null */
    tokenExp: number | null
    expiryTimer?: ReturnType<typeof setTimeout>
  }
  /** viewerRelay: 관람 중계 속도 제한(처음 중계할 때 만든다). out = 대상 clientId → 버킷, inBytes = 이 연결이 받는 중계 바이트 */
  relay?: {
    /** 대상 clientId → (메시지 버킷, 바이트 버킷) — 보낸 사람·대상 쌍마다 따로(#187 리뷰 M: 한 공격자가 대상 합계 예산을 독차지하지 못하게) */
    out: Map<string, { msgs: TokenBucket; bytes: TokenBucket }>
    inBytes: TokenBucket
  }
  /** resume: 재개 유예 */
  resume: {
    /** 끊긴 뒤 세션 재개 대기 중이면 유예 만료 타이머 */
    timer?: ReturnType<typeof setTimeout>
    /** 재개 유예 중에 이양으로 내 메트로놈이 꺼졌다: 재개 때 metronome-host-only를 보낸다 (PR #53 L2). metronome이 켠다 */
    pendingMetronomeStop?: boolean
    /** 재개 유예 중에 방장이 관람자로 내렸다: 재개 때 demoted-to-viewer를 보낸다 (P2-9). requests가 켠다 */
    pendingDemoted?: boolean
    /**
     * 익명 재개 토큰의 SHA-256 (P2-18c). 익명 auth-result를 보낼 때마다 resume.issueAnonToken이 새로 만든다.
     * 원문은 쥐지 않는다. 재개에 성공하면 새 토큰으로 바뀌어 이전 토큰은 다시 쓸 수 없다
     */
    anonTokenHash?: Buffer
  }
  /** membership: 방 멤버십. isHost는 roomMeta.checkHost도 갱신한다 */
  member: {
    roomId?: string
    nickname: string
    isHost: boolean
    /**
     * 연결별 권한 캐시(P2-30, 설계 audience-pa-design 1.4절): 마지막으로 DB에 물은 "이 방의 관객 PA를 조절할 수 있는가".
     * paMix가 `roomMeta.checkCapability` 결과로 쓰고(입장·재개·`pa-mix-*`마다·하트비트), 퇴장 때 membership이 지운다.
     * 동기 코드(퇴장 정리 등)는 DB를 읽을 수 없어 PA 값의 수신자를 이 캐시로 정한다 — isHost를 직접 보지 않는다
     */
    caps?: { paControl: boolean; checkedAt: number }
    /**
     * 프로필 사진 주소(P2-32). **profilePhoto만 쓴다** — 토큰 검증 때 받은 계정 정보(app_metadata)나 같은 서버의 사진 라우트가 알린 값을
     * safeAvatarUrl로 거른 것. 클라이언트가 보낸 값은 쓰지 않는다. 로그인한 연결이면 관람자에게도 있지만(방을 옮겨도 남는다),
     * **내보낼 때는 perform.isPerforming인 사람만** 싣는다(registry.participantOf, performer-updated). 익명·개발 모드는 없다
     */
    avatarUrl?: string
  }
  /** paMix: `pa-mix-set` 버킷과 이 연결이 보낸 조작 가운데 반영된 마지막 op(처음 쓸 때 만든다). 세션 재개 뒤에도 이어진다 */
  pa?: {
    set: TokenBucket
    ackOp: number
    lastRateNotice: number
  }
  /** performers: 연주 상태. instrument는 requests(악기 변경 승인)도 쓴다 — 1.2-4. 퇴장·이동 때 membership이 지운다 */
  perform: {
    isPerforming: boolean
    instrument?: string
    /**
     * start-performing이 권한 확인(방 정보 조회 await)을 기다리는 중. 그 사이 방장이 내리면(demote) cancelledStart를 켜고
     * 시작을 취소한다 — 아니면 방장은 demote-not-performer를 받고 대상은 곧이어 연주를 시작했다(시그널링 상태 점검)
     */
    starting?: boolean
    cancelledStart?: boolean
  }
  /** backing: 음원 조작 버킷과 native-descriptor 순번(처음 쓸 때 만든다). 순번 = 이 서버에서 그 연결이 마지막으로 descriptor를 보낸 차례 */
  backing?: {
    control: TokenBucket
    descriptorOrder: number
  }
  /** nativeSession: 엔진 바인딩. stop-performing이 ssrc를 지운다 — 1.2-5 */
  native: {
    /** native-descriptor를 보낸 적 있음 (native-leave 허용 판단용) */
    active: boolean
    /** 마지막 native-descriptor의 ssrc (릴레이 토큰 발급용) */
    ssrc?: number
    /** 마지막 native-descriptor의 엔진 공개키 (같은 방 안에서 이 연결·userId에 묶임, P1-1c) */
    key?: string
  }
}

export type LeaveReason = 'leave' | 'move' | 'close' | 'duplicate'
