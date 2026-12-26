import { WebSocketServer } from 'ws'
import { Server as HttpServer } from 'http'
import { Server as HttpsServer } from 'https'
import { SupabaseClient } from '@supabase/supabase-js'
import { isInsecureDevMode } from '../lib/securityConfig'
import type { RoomMeta } from '../repositories/roomRepository'
import { defaultScryptGate } from '../lib/roomPassword'
import { MAX_MESSAGE_BYTES } from '../signaling/protocol'
import { DEFAULT_LIMITS, type WsDeps, type WsLimits, type WsOptions } from '../signaling/types'
import { createMetronome } from '../signaling/metronome'
import { createBacking, type BackingGate } from '../signaling/backing'
import { createPaMix } from '../signaling/paMix'
import { createConnection } from '../signaling/connection'
import { supabaseDeps } from '../signaling/supabaseDeps'
import { createRegistry, type ActivityCounts } from '../signaling/registry'
import { createRoomMeta } from '../signaling/roomMeta'
import { createRequests } from '../signaling/requests'
import { createCapacity } from '../signaling/capacity'
import { createPassword } from '../signaling/password'
import { createPerformers } from '../signaling/performers'
import { createProfilePhotos } from '../signaling/profilePhoto'
import { createNativeSession } from '../signaling/nativeSession'
import { createResume } from '../signaling/resume'
import type { SignalingServices } from '../signaling/dispatch'

/**
 * 시그널링 WebSocket 조립부. 구조: docs/server-architecture.md, 메시지 계약: docs/overhaul/native-engine-design.md 5절.
 * - deps·limits를 정하고 팩토리로 상태 소유 모듈(signaling/*)을 만들어 연결마다 dispatch에 넘긴다.
 * - 연결 하나의 수명(접속 상한·인증 대기·속도 제한·처리 대기 상한·끊김 정리)은 signaling/connection, 하트비트·전체 송신 대기열 상한은 여기.
 * - 신원은 JWT(signaling/auth), 권한은 DB(roomMeta) — 클라이언트가 보낸 isHost/userId/from은 믿지 않는다.
 */

// S1(docs/server-architecture.md 3절): 클로저 밖 순수 코드는 signaling/*로 옮겼다. 기존 import 경로를 유지하는 재수출
export type { RoomMeta }
export type { WsDeps, WsLimits, WsOptions } from '../signaling/types'
export { MAX_ENGINE_CANDIDATES, parseCandidates, parseEngineKey } from '../signaling/descriptor'
export { roomDeps } from '../signaling/roomDeps'
export type { ActivityCounts } from '../signaling/registry'
export type { BackingGate } from '../signaling/backing'

/** 서버별 운영 집계 함수 (P1-17①). 상태 맵은 내보내지 않고 숫자만 돌려주는 함수를 건다 */
const activityByServer = new WeakMap<WebSocketServer, () => ActivityCounts>()

/** 이 WS 서버의 지금 활성 방·연주자·관람자 수 (배포 전 확인용, GET /api/ops/activity). 모르는 서버면 null */
export function wsActivity(wss: WebSocketServer): ActivityCounts | null {
  return activityByServer.get(wss)?.() ?? null
}


/** 서버별 방 악기 자리 집계 (P2-36 ⑦). 상태 맵은 내보내지 않고 숫자만 돌려주는 함수를 건다 */
const instrumentCountsByServer = new WeakMap<WebSocketServer, (roomIds: readonly string[]) => Record<string, Record<string, number>>>()

/** 이 WS 서버에서 그 방들의 악기별 연주자 수 (GET /api/rooms/occupancy). 모르는 서버면 null */
export function wsInstrumentCounts(wss: WebSocketServer, roomIds: readonly string[]): Record<string, Record<string, number>> | null {
  return instrumentCountsByServer.get(wss)?.(roomIds) ?? null
}

/** 서버별 합주실 음원 입구 (P2-38). 상태 맵은 내보내지 않고 함수만 건다 — routes/backingTracks.ts가 쓴다 */
const backingByServer = new WeakMap<WebSocketServer, BackingGate>()

/** 이 WS 서버의 음원 입구(올리기·고르기·서명 URL의 권한 판정과 반영). 모르는 서버면 null */
export function wsBacking(wss: WebSocketServer): BackingGate | null {
  return backingByServer.get(wss) ?? null
}

/** 종료 쓰기 결과: 쓰려고 한 방 수, 그 가운데 저장되지 않은 방 수, 상한을 넘겼는가 */
export type PaFlushResult = { rooms: number; failed: number; timedOut: boolean }

/** 서버별 관객 PA 종료 쓰기 (P2-30). 상태 맵은 내보내지 않고 함수만 건다 */
const paFlushByServer = new WeakMap<WebSocketServer, (timeoutMs: number) => Promise<PaFlushResult>>()

/**
 * 서버 정상 종료 때: 이 WS 서버에서 바뀐 관객 PA 믹스를 한 번 쓴다(기다리는 상한 timeoutMs). 모르는 서버면 쓴 것 없음.
 * 설계 audience-pa-design 1.2절 — index.ts의 종료 신호 처리가 부른다
 */
export function wsFlushPaMix(wss: WebSocketServer, timeoutMs: number): Promise<PaFlushResult> {
  return paFlushByServer.get(wss)?.(timeoutMs) ?? Promise.resolve({ rooms: 0, failed: 0, timedOut: false })
}

/** 서버별 프로필 사진 변경 알림 (P2-32). 상태 맵은 내보내지 않고 함수만 건다 */
const photoChangedByServer = new WeakMap<WebSocketServer, (userId: string, url: string | null) => void>()

/**
 * 프로필 사진이 바뀌었다(올리기 확인·지우기 성공) — index.ts가 사진 라우트의 콜백에 건다(라우트는 시그널링을 import하지 않는다).
 * userId는 라우트가 JWT로 확정한 값, url은 서버가 app_metadata에 쓴 값(지웠으면 null). 그 사용자가 연주 중인 방에 participant-updated가 간다.
 * 모르는 서버면 아무것도 하지 않는다
 */
export function wsProfilePhotoChanged(wss: WebSocketServer, userId: string, url: string | null): void {
  photoChangedByServer.get(wss)?.(userId, url)
}

export function initializeWebSocket(
  server: HttpServer | HttpsServer,
  supabase: SupabaseClient | null,
  options: WsOptions = {},
): WebSocketServer {
  const env = options.env ?? process.env
  const deps: WsDeps = { ...supabaseDeps(supabase, { writeParticipantCounts: options.writeParticipantCounts ?? true }), ...options.deps }
  const limits: WsLimits = { ...DEFAULT_LIMITS, ...options.limits }
  // 연결 수명(접속 상한·속도 제한·처리 대기 상한·auth 버킷)은 signaling/connection이 소유한다
  const connection = createConnection(limits, deps.verifyToken)
  const scryptGate = options.scryptGate ?? defaultScryptGate

  // 서버 인스턴스별 상태
  const insecureDevMode = isInsecureDevMode(deps.hasBackend, env)
  // S2(docs/server-architecture.md 3절): 상태 소유 모듈. S3: 메시지 처리는 signaling/dispatch 표의 handle*가 한다
  const registry = createRegistry()
  const { allClients, hasRoom } = registry
  const roomMeta = createRoomMeta(deps, insecureDevMode)
  const requests = createRequests()
  const capacity = createCapacity(registry, limits)
  const password = createPassword(limits, scryptGate)
  const performers = createPerformers(roomMeta, insecureDevMode)
  const metronome = createMetronome(registry, roomMeta, deps, limits)
  const backing = createBacking(registry, deps)
  const paMix = createPaMix(registry, roomMeta, deps, limits, insecureDevMode, options.paMixClock)
  const nativeSession = createNativeSession(registry, env, options.relaySender)
  const participantTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const resume = createResume(registry)
  // 프로필 사진(P2-32): http 주소는 로컬 개발 서버(NODE_ENV=development)에서만 받는다
  const profilePhotos = createProfilePhotos(registry, { allowHttp: env.NODE_ENV === 'development', bases: options.avatarUrlBases })

  /**
   * 공용 서비스 객체 하나 (S3). 모든 연결의 ctx.svc가 이 객체를 가리킨다(복사하지 않음).
   * 상태 맵은 위에서 만든 객체 그대로다 — svc를 거쳐도 같은 Map이다.
   */
  const svc: SignalingServices = {
    env, deps, limits, insecureDevMode,
    registry, roomMeta, requests, capacity, password, performers, metronome, backing, paMix, nativeSession, resume, profilePhotos,
    participantTimers, verifyAuth: connection.verifyAuth,
  }

  // maxPayload 초과 시 ws가 연결을 1009로 끊는다
  const wss = new WebSocketServer({ server, maxPayload: MAX_MESSAGE_BYTES })
  activityByServer.set(wss, () => registry.activityCounts(resume.isSuspended))
  backingByServer.set(wss, backing)
  paFlushByServer.set(wss, paMix.flush)
  instrumentCountsByServer.set(wss, registry.instrumentCounts)
  photoChangedByServer.set(wss, profilePhotos.onChanged)

  if (insecureDevMode) {
    console.warn('[WS][SECURITY] INSECURE dev mode (NODE_ENV=development, ALLOW_INSECURE_WS=1, no Supabase): tokens are not verified; each connection is logged in as dev-<clientId> and the server picks the host (client userId/isHost are ignored).')
  } else if (!deps.hasBackend) {
    console.warn('[WS][SECURITY] Supabase not configured - all clients are anonymous viewers.')
  }

  // ---------- heartbeat (L4) ----------

  const heartbeat = setInterval(() => {
    const now = Date.now()
    capacity.sweep(now)
    performers.sweep(now)
    connection.sweep()
    roomMeta.sweep(now, hasRoom)
    paMix.sweep(now, resume.isSuspended)
    profilePhotos.sweep(now)
    for (const c of allClients()) {
      if (resume.isSuspended(c.id)) continue // 이미 끊긴 연결 (재개 대기)
      if (!c.conn.isAlive) {
        console.log(`[WS] ${c.id.slice(0, 8)} heartbeat timeout - terminating`)
        c.conn.ws.terminate()
        continue
      }
      c.conn.isAlive = false
      try {
        c.conn.ws.ping()
      } catch {
        // 무시
      }
    }
  }, limits.heartbeatMs)
  heartbeat.unref?.()

  // ---------- 전체 송신 대기열 상한 (#184 리뷰 L) ----------
  const bufferWatch = setInterval(() => {
    let total = 0
    for (const ws of wss.clients) total += ws.bufferedAmount
    if (total <= limits.maxTotalBufferedBytes) return
    const heavy = [...wss.clients].filter(ws => ws.bufferedAmount > 0).sort((a, b) => b.bufferedAmount - a.bufferedAmount)
    for (const ws of heavy) {
      if (total <= limits.maxTotalBufferedBytes) break
      total -= ws.bufferedAmount
      console.warn(`[WS] total send buffer over ${limits.maxTotalBufferedBytes} bytes - terminating a connection holding ${ws.bufferedAmount}`)
      ws.terminate()
    }
  }, 1000)
  bufferWatch.unref?.()

  wss.on('close', () => {
    clearInterval(heartbeat)
    clearInterval(bufferWatch)
    for (const t of participantTimers.values()) clearTimeout(t)
    resume.clearTimers()
    paMix.clearTimers()
  })

  wss.on('error', (err) => {
    console.error('[WS] server error:', err.message)
  })

  wss.on('connection', (ws, req) => connection.onConnection(svc, wss.clients.size, ws, req))

  return wss
}
