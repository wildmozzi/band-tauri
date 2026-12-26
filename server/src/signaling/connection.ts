import type { IncomingMessage } from 'http'
import type { RawData, WebSocket } from 'ws'
import type { VerifiedUser } from '../lib/auth'
import { v4 as uuidv4 } from 'uuid'
import { ipBucket } from '../lib/roomPassword'
import { AUTH_RATE_LIMITED, cachedTokenVerifier } from './auth'
import { dispatch, type ConnCtx, type SignalingServices } from './dispatch'
import { handleLeave } from './membership'
import { AUTH_TIMEOUT_MS, MAX_PENDING_MESSAGES, MAX_PENDING_RELAY_BYTES, MAX_PENDING_RELAY_MESSAGES, MAX_RELAY_MESSAGE_BYTES, type Msg } from './protocol'
import { TokenBucket } from './rateLimit'
import { send } from './registry'
import { suspendOnClose } from './resume'
import type { Client, Env, WsDeps, WsLimits } from './types'
import { RELAY_MESSAGE_TYPES, takeRelayMessage } from './viewerRelay'

/**
 * 연결 수명 (설계 docs/server-architecture.md 2.1절 A, 계층 4): 접속 상한·인증 대기·속도 제한·처리 대기 상한·순차 체인·끊김 정리.
 * 조립부(services/wsService)가 createConnection을 한 번 부르고 wss의 'connection'마다 onConnection을 건다.
 * 이 모듈이 IP별 동시 연결 수(connectionsPerIp)와 IP별 auth 버킷(authIpBuckets)을 소유한다(2.2절).
 */

export function clientIp(req: IncomingMessage, env: Env): string {
  // fly.io 프록시 뒤에서는 Fly-Client-IP가 실제 클라이언트 IP (fly 밖에서는 위조 가능하므로 사용 안 함)
  if (env.FLY_APP_NAME) {
    const h = req.headers['fly-client-ip']
    const v = Array.isArray(h) ? h[0] : h
    if (v) return v
  }
  return req.socket.remoteAddress || 'unknown'
}

/** 수신 프레임 원문 바이트(ws RawData: Buffer | ArrayBuffer | Buffer[]) */
function rawBytes(raw: RawData): number {
  if (Buffer.isBuffer(raw)) return raw.length
  if (Array.isArray(raw)) return raw.reduce((a, b) => a + b.length, 0)
  return raw.byteLength
}

/** 받아들이지 않는 연결: 닫힘 코드는 보내되(클라이언트가 사유를 안다) 상대가 close에 답하지 않아도 곧 끊는다.
 *  close만 하면 ws가 최대 30초 wss.clients에 남겨 전체 정원을 차지한다(#187 리뷰 L) */
const REJECT_TERMINATE_MS = 1000
function rejectConnection(ws: WebSocket, code: number, reason: string) {
  ws.close(code, reason)
  setTimeout(() => ws.terminate(), REJECT_TERMINATE_MS).unref?.()
}

/** 처리 대기 카운터 묶음 (Client.conn의 일부). 일반 메시지와 관람 중계는 따로 센다 */
export type PendingCounters = Pick<Client['conn'], 'pending' | 'pendingRelay' | 'pendingRelayBytes'>

/**
 * 처리 대기 자리 잡기. 'ok'면 카운터를 올렸고, 체인이 끝날 때 같은 (relay, bytes)로 release를 한 번 불러야 한다.
 * - 관람 중계는 처리 대기 상한(MAX_PENDING_MESSAGES)에 세지 않는다: 방송 담당이 관람자 여럿에게 offer·ICE를 한꺼번에 보내면
 *   한 번 읽기에 100개를 넘어 1008로 끊겼다(서버 부하 발굴). 대신 중계 전용 대기 상한(개수·원문 바이트, #215 리뷰 H1)을 쓴다
 *   → 'relay-full'(호출자가 끊지 않고 버린다).
 * - 일반 메시지가 상한이면 'full'(호출자가 1008로 끊는다).
 */
export function admit(c: PendingCounters, relay: boolean, bytes: number): 'ok' | 'relay-full' | 'full' {
  if (relay) {
    if (c.pendingRelay >= MAX_PENDING_RELAY_MESSAGES || c.pendingRelayBytes + bytes > MAX_PENDING_RELAY_BYTES) return 'relay-full'
    c.pendingRelay++
    c.pendingRelayBytes += bytes
    return 'ok'
  }
  if (c.pending >= MAX_PENDING_MESSAGES) return 'full'
  c.pending++
  return 'ok'
}

/** admit('ok')의 짝: 같은 (relay, bytes)로 카운터를 내린다 */
export function release(c: PendingCounters, relay: boolean, bytes: number): void {
  if (relay) {
    c.pendingRelay--
    c.pendingRelayBytes -= bytes
  } else {
    c.pending--
  }
}

export interface Connection {
  /** svc.verifyAuth로 건다: 캐시 미스(실제 getUser)일 때만 연결별·IP별 버킷을 쓴다 (#187 리뷰 M) */
  verifyAuth: (client: Client, token: string) => Promise<VerifiedUser | null | typeof AUTH_RATE_LIMITED>
  /** 하트비트에서 부른다: 가득 찬(오래 안 쓴) IP별 auth 버킷을 지운다 */
  sweep: () => void
  /** 새 연결 하나. totalConnections는 이 연결을 포함한 wss.clients 수 */
  onConnection: (svc: SignalingServices, totalConnections: number, ws: WebSocket, req: IncomingMessage) => void
}

export function createConnection(limits: WsLimits, verifyToken: WsDeps['verifyToken']): Connection {
  // 같은 토큰의 getUser 반복·동시 호출을 한 번으로 (서버 보안 점검: auth 증폭 방지)
  const tokenVerifier = cachedTokenVerifier(verifyToken)
  /** IP(/64) → auth getUser 버킷. 하트비트가 가득 찬(오래 안 쓴) 것을 지운다 */
  const authIpBuckets = new Map<string, TokenBucket>()
  /** IP(IPv4) 또는 IPv6 /64 → 동시 연결 수. IPv6는 한 사용자가 /64를 통째로 받아 주소를 바꿔 가며 상한을 넘을 수 있어 묶는다 */
  const connectionsPerIp = new Map<string, number>()

  const verifyAuth = (client: Client, token: string): Promise<VerifiedUser | null | typeof AUTH_RATE_LIMITED> =>
    tokenVerifier(token, () => {
      const key = ipBucket(client.conn.ip)
      let bucket = authIpBuckets.get(key)
      if (!bucket) authIpBuckets.set(key, bucket = new TokenBucket(limits.authIpBurst, limits.authIpPerSec))
      return client.conn.authBucket.take() && bucket.take()
    })

  const sweep = (): void => {
    for (const [key, bucket] of authIpBuckets) if (bucket.isFull()) authIpBuckets.delete(key)
  }

  const onConnection = (svc: SignalingServices, totalConnections: number, ws: WebSocket, req: IncomingMessage): void => {
    const { env, registry, resume } = svc
    const { getClient, clientCount, hasRoom, addClient, removeClient } = registry
    // wss.clients에는 이 연결이 이미 들어 있다
    if (totalConnections > limits.maxConnections) {
      console.warn(`[WS] server full (${limits.maxConnections} connections)`)
      rejectConnection(ws, 1013, 'Server busy')
      return
    }
    const ip = clientIp(req, env)
    const ipKey = ipBucket(ip)
    const ipCount = (connectionsPerIp.get(ipKey) || 0) + 1
    if (ipCount > limits.maxConnectionsPerIp) {
      console.warn(`[WS] too many connections from ${ipKey}`)
      rejectConnection(ws, 1008, 'Too many connections')
      return
    }
    connectionsPerIp.set(ipKey, ipCount)

    // 연결 문맥 (S3). 세션 재개 시 ctx.client·ctx.id가 이전 Client로 교체되므로 모든 핸들러·콜백은 호출 시점에 ctx에서 읽는다
    const newId = uuidv4()
    const ctx: ConnCtx = {
      ws,
      ip,
      id: newId,
      client: {
        id: newId,
        conn: {
          ws,
          ip,
          chain: Promise.resolve(),
          pending: 0,
          pendingRelay: 0,
          pendingRelayBytes: 0,
          isAlive: true,
          msgBucket: new TokenBucket(limits.msgBurst, limits.msgPerSec),
          relayBucket: new TokenBucket(limits.relayMsgBurst, limits.relayMsgPerSec),
          chatBucket: new TokenBucket(limits.chatBurst, limits.chatPerSec),
          joinBucket: new TokenBucket(limits.joinBurst, limits.joinPerSec),
          authBucket: new TokenBucket(limits.authBurst, limits.authPerSec),
          leaveOwed: false,
          dropped: 0,
          lastRateLimitNotice: 0,
        },
        auth: { state: 'pending', tokenExp: null },
        resume: {},
        member: { nickname: `User${newId.slice(0, 4)}`, isHost: false },
        perform: { isPerforming: false },
        native: { active: false },
      },
      svc,
    }
    addClient(ctx.client)
    console.log(`[CONNECT] Client ${ctx.id.slice(0, 8)} connected. Total clients: ${clientCount()}`)
    send(ws, { type: 'welcome', clientId: ctx.id })

    ws.on('pong', () => { ctx.client.conn.isAlive = true })

    // 5초 내 auth가 없으면 익명 관람자로 진행
    const authTimer = setTimeout(() => {
      if (ctx.client.auth.state === 'pending') {
        ctx.client.auth.state = 'anonymous'
        console.log(`[AUTH] ${ctx.id.slice(0, 8)} no auth within ${AUTH_TIMEOUT_MS}ms - anonymous viewer`)
        send(ws, { type: 'auth-result', authenticated: false, resumeToken: resume.issueAnonToken(ctx.client) })
      }
    }, AUTH_TIMEOUT_MS)
    authTimer.unref?.()

    /** 메시지 rate limit (M3). 통과하면 true */
    const allowMessage = (msg: Msg): boolean => {
      const client = ctx.client
      if (msg.type === 'leave') return allowLeave()
      // 관객 PA 조작(P2-30)은 **권한이 확인된 연결만** 일반 버킷 대신 전용 버킷(초당 40, 순간 60 — 페이더를 끄는 동안 채널당 초당 20개가 온다).
      // 넘으면 pa-rate-limited로 알리고 다른 버림과 같이 센다(maxDropped면 1008). 권한 없는 연결(null)은 아래 일반 버킷으로 간다
      if (msg.type === 'pa-mix-set') {
        const took = svc.paMix.takeSet(client)
        if (took === true) return true
        if (took === false) {
          svc.paMix.noteRateLimited(ws, client)
          countDropped()
          return false
        }
      }
      // 관람 중계는 일반 버킷 대신 중계 버킷(방송 담당은 방 인원에 비례) — 쌍별·대상별 전달 한도는 viewerRelay에서 그대로
      let ok = RELAY_MESSAGE_TYPES.has(msg.type) ? takeRelayMessage(client, registry, limits) : client.conn.msgBucket.take()
      if (ok && msg.type === 'chat') ok = client.conn.chatBucket.take()
      if (ok && msg.type === 'join') {
        ok = client.conn.joinBucket.take()
        if (ok) client.conn.leaveOwed = true
      }
      if (ok) return true
      noteDropped(msg.type)
      return false
    }

    /**
     * leave는 입장/퇴장 버킷을 쓰지 않는다(P2-34 ②): 버려진 leave는 방에 유령 자리를 남기고(유예도 없이 연결이 살아 있는 동안 계속),
     * 클라이언트는 이미 나간 것으로 보므로 다시 보내지 않는다. 방 안이거나 통과한 join 뒤 첫 leave(아직 처리 전인 join 포함 —
     * 체인에 줄 서 있으면 roomId가 아직 없다)는 일반 버킷이 비어도 받는다. 그 밖의 leave(방 밖에서 거듭 보냄)는 일반 버킷을 따른다
     */
    const allowLeave = (): boolean => {
      const client = ctx.client
      const owed = !!client.member.roomId || client.conn.leaveOwed
      client.conn.leaveOwed = false
      const ok = client.conn.msgBucket.take()
      if (ok || owed) return true
      noteDropped('leave')
      return false
    }

    /** 버린 메시지 하나를 센다. maxDropped에 닿아 연결을 닫았으면 true */
    const countDropped = (): boolean => {
      const client = ctx.client
      client.conn.dropped++
      if (client.conn.dropped < limits.maxDropped) return false
      console.warn(`[WS] ${ctx.id.slice(0, 8)} exceeded rate limit repeatedly - closing`)
      ws.close(1008, 'Rate limit exceeded')
      return true
    }

    /** 속도 제한으로 버린 메시지 하나: dropped를 세고(maxDropped면 1008), 1초에 한 번 rate-limited로 알린다 */
    const noteDropped = (type: string): void => {
      const client = ctx.client
      if (countDropped()) return
      const now = Date.now()
      if (now - client.conn.lastRateLimitNotice > 1000) {
        client.conn.lastRateLimitNotice = now
        send(ws, { type: 'error', code: 'rate-limited', message: '메시지를 너무 많이 보냈습니다.', rejectedType: type })
      }
    }

    /**
     * 처리하지 않는 프레임(바이너리·깨진 JSON·type 없음)도 일반 버킷을 쓴다. 전에는 rate limit 앞에서 조용히 버려
     * 한 연결이 64KB 깨진 JSON을 초당 1500개씩 보내도 끊기지 않고 이벤트 루프를 수백 ms씩 막았다(서버 보안 점검).
     */
    const ignoreFrame = (): void => {
      const client = ctx.client
      if (client.conn.msgBucket.take()) return
      client.conn.dropped++
      if (client.conn.dropped >= limits.maxDropped) {
        console.warn(`[WS] ${ctx.id.slice(0, 8)} flooded invalid frames - closing`)
        ws.close(1008, 'Rate limit exceeded')
      }
    }

    ws.on('message', (raw: RawData, isBinary: boolean) => {
      if (ws.readyState !== ws.OPEN) return // 닫는 중(속도 제한 1008 등): 상대가 close를 무시하고 계속 보내도 파싱하지 않는다
      if (isBinary) return ignoreFrame()
      let msg: Msg
      try {
        const parsed: unknown = JSON.parse(raw.toString())
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return ignoreFrame()
        if (typeof (parsed as { type?: unknown }).type !== 'string') return ignoreFrame()
        msg = parsed as Msg
      } catch {
        return ignoreFrame() // JSON 파싱 실패는 무시(속도 제한에는 센다)
      }

      const relay = RELAY_MESSAGE_TYPES.has(msg.type)
      const bytes = rawBytes(raw)
      // 중계 원문 크기 상한(#215 리뷰 H1): 본문 상한(16KB)을 넘는 중계는 어차피 버려지지만, 줄에 서면 체인이 풀릴 때까지 객체째 남는다
      if (relay && bytes > MAX_RELAY_MESSAGE_BYTES) return noteDropped(msg.type)

      if (!allowMessage(msg)) return

      // 처리 대기 상한(admit 주석): 중계가 넘치면 끊지 않고 버린다(속도 제한 버림으로 세어 maxDropped면 1008). 순서는 그대로 같은 체인에서 지킨다
      const admitted = admit(ctx.client.conn, relay, bytes)
      if (admitted === 'relay-full') return noteDropped(msg.type)
      if (admitted === 'full') {
        console.warn(`[WS] ${ctx.id.slice(0, 8)} too many pending messages - closing`)
        ws.close(1008, 'Too many pending messages')
        return
      }
      // 메시지를 순차 처리 (auth 검증/DB 조회 같은 비동기 작업 중에도 순서 유지).
      // 콜백 안의 ctx.client·ctx.id는 실행 시점 값이다(원래 클로저 변수와 같음: 재개 뒤면 옛 Client)
      // 세션 재개(P1-16)로 Client가 새 연결로 넘어갔으면 옛 연결에 남은 메시지는 처리하지 않는다(conn.ws가 이 소켓이 아님)
      ctx.client.conn.chain = ctx.client.conn.chain
        .then(() => (getClient(ctx.id) === ctx.client && ctx.client.conn.ws === ws ? dispatch(ctx, msg) : undefined))
        .catch(err => console.error('[ERROR] Failed to handle message:', err))
        .finally(() => {
          // 넘어간 뒤의 옛 연결 몫은 새 연결 카운터에서 빼지 않는다
          if (ctx.client.conn.ws === ws) release(ctx.client.conn, relay, bytes)
        })
    })

    // 소켓 에러(예: maxPayload 초과 1009)를 처리하지 않으면 프로세스가 죽는다
    ws.on('error', (err) => {
      console.warn(`[WS] ${ctx.id.slice(0, 8)} socket error: ${err.message}`)
    })

    ws.on('close', (code: number) => {
      const client = ctx.client
      const id = ctx.id
      // 세션 재개(P1-16)가 이 Client를 새 연결로 가져갔다: 옛 소켓의 close는 새 연결의 타이머·유예·퇴장을 건드리지 않는다
      const takenOver = client.conn.ws !== ws
      clearTimeout(authTimer)
      if (!takenOver && client.auth.expiryTimer) clearTimeout(client.auth.expiryTimer)
      const n = (connectionsPerIp.get(ipKey) || 1) - 1
      if (n <= 0) connectionsPerIp.delete(ipKey)
      else connectionsPerIp.set(ipKey, n)

      // 이미 다른 연결로 대체/정리된 Client (중복 연결 제거, 세션 재개로 넘어감 등)
      if (takenOver || getClient(id) !== client) return

      const roomId = client.member.roomId
      console.log(`[DISCONNECT] Client ${id.slice(0, 8)} disconnected. roomId: ${roomId?.slice(0, 8) || 'none'}`)

      // 인증된 사용자(또는 재개 토큰을 받은 익명 관람자, P2-18c)가 방 안에서 끊김: 유예시간 동안 상태 유지 (참가자에게 leave 안 보냄)
      if (suspendOnClose(svc, client, code)) return

      if (roomId && hasRoom(roomId)) handleLeave(svc, client, roomId, 'close')
      client.member.roomId = undefined
      removeClient(id)
    })
  }

  return { verifyAuth, sweep, onConnection }
}
