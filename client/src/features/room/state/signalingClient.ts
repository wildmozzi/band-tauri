/**
 * 시그널링 WebSocket 클라이언트 (설계 5절, #308 M3) — React 없는 컨트롤러. `useSignaling`이 하나 만들어 잇고 상태를 미러한다.
 *
 * - 연결 직후 `{ type: 'auth', accessToken }`(Supabase 세션 토큰, 비로그인이면 토큰 없음 → 서버가 익명 관람자로 처리)을 보낸다.
 * - 서버의 `auth-result`가 오기 전 보내는 메시지는 큐에 쌓았다가 보낸다(서버가 auth 전 메시지를 거부함).
 *   auth를 모르는 구 서버 호환을 위해 AUTH_FALLBACK_MS 안에 응답이 없으면 그냥 진행한다.
 * - 비정상 종료 시 방에 있었다면 시간 예산(첫 단절부터 35초, 서버 세션 유예 30초 + 여유) 안에서 백오프로 재연결한다.
 *   판단은 reconnectPolicy(순수), 타이머는 이 클라이언트가 가진다. 예산을 넘기면 signalStatus='gave-up' + onGaveUp.
 * - 수신 없음 감지: 15초 동안 아무 메시지도 없으면 ping, 5초 안에 응답이 없으면 그 소켓을 버리고(close(4000)) 바로 재연결한다
 *   (반쯤 열린 연결의 늦은 onclose를 기다리지 않는다).
 *   서버가 pong을 지원하는지는 ready 직후 보내는 ping으로 확인하고, 한 번도 pong을 못 받았으면(구 서버) 닫지 않는다.
 * - 포기(gave-up) 뒤에는 `restart()`로 새로고침 없이 다시 연결한다(예산 리셋, 세션 재개 요청 없음 — 새 입장).
 *   방 안에서 정상 닫힘(1000/1005)이라 재연결하지 않는 경우도 화면이 갇히지 않게 gave-up으로 본다(P1-15b).
 *   단, 서버가 중복 연결 사유('Duplicate connection')로 닫았으면 replaced로 구분한다(다른 창·기기에서 입장함).
 * - 세션 재개: 재연결 auth에 이전 clientId(resumeClientId)를 싣는다. 로그인 사용자는 JWT로, 익명 관람자는 서버가 익명 auth-result에
 *   준 1회용 resumeToken + 지금 방(resumeRoomId)으로 증명한다(P2-18c, anonResume.ts).
 * - 방 밖에서는 끊겨도 재연결하지 않는다. 방을 나갈 때·다음 입장 때 연결이 없으면 `restart()`로 다시 연다.
 *
 * - 로그아웃(다른 탭·세션 만료 포함)·계정 전환: 방을 떠나고(onIdentityLost) 앞사람으로 인증된 연결을 버린 뒤 재개 없이 새로 연다.
 *   서버는 연결의 신원을 바꾸지 않으므로(재인증은 같은 사용자만) 연결을 끊어야 앞사람 신원이 사라진다.
 *
 * 신뢰 규칙: 중계 메시지의 `from`/`oderId`는 서버가 붙인 값만 쓴다. 클라이언트가 보낸 from/isHost/userId는 서버가 무시하며,
 * 이 클라이언트도 다른 클라이언트가 보낸 그런 필드를 권한 판단 근거로 쓰지 않는다.
 *
 * 클래스가 아니라 클로저다: 웹 첫 화면 묶음에 실리고, 클래스 필드 이름은 빌드가 줄이지 못한다(JoinLifecycle과 같은 이유, 문서 4절).
 */
import { IDLE_PING_MS, PONG_TIMEOUT_MS, ReconnectBudget, STALE_CLOSE_CODE } from './reconnectPolicy'
import { anonResumeAuth, type AnonResume } from './anonResume'

/**
 * - gave-up: 재연결 예산(35초)을 다 써서 포기함 — 화면은 "다시 입장" 안내
 * - replaced: 같은 사용자가 다른 창·기기로 같은 방에 들어와 서버가 이 연결을 닫음 — 자동 재연결하지 않는다(상대를 밀어내므로)
 */
export type SignalStatus = 'idle' | 'connecting' | 'connected' | 'error' | 'gave-up' | 'replaced'
export type SignalPayload = Record<string, unknown> & { type: string }
export type IdentityLostCause = 'signed-out' | 'switched'

export const AUTH_FALLBACK_MS = 2000
/** 연결 시도가 이 시간 안에 열리지 않으면 닫고 다음 시도로 (재연결 예산을 한 시도에 다 쓰지 않게) */
export const CONNECT_TIMEOUT_MS = 8000

/** WebSocket.readyState (전역 WebSocket을 보지 않게 숫자로) */
const CONNECTING = 0
const OPEN = 1

export interface SignalingHandlers {
  /** welcome 수신 (clientId 갱신). 세션 재개 시에는 임시 id → 재개된 id 순으로 두 번 온다 */
  onWelcome?: (clientId: string) => void
  /**
   * 연결당 한 번, 인증이 끝나 메시지를 보낼 수 있게 된 시점(auth-result 또는 구 서버 fallback).
   * resumed=true면 서버가 이전 세션(같은 clientId, 방·연주 상태)을 이어 붙였다.
   * 재연결이면 여기서 rejoin을 보낸다.
   */
  onReady?: (clientId: string, resumed: boolean) => void
  onMessage: (payload: SignalPayload) => void
  /** 연결 종료 (재연결 여부와 무관) */
  onClosed: () => void
  /** 재연결 예산을 다 써서 포기했거나 다른 창·기기에 밀려남 (이때 엔진을 멈춘다. 그 전 단절 구간에서는 엔진 유지) */
  onGaveUp?: () => void
  /**
   * 로그인 신원이 사라지거나 바뀜: 곧 이 연결을 버린다. 그 전에 방을 떠난다(leave 전송·엔진 정지).
   * cause: signed-out = 로그인이 없어짐(이 탭의 로그아웃, 다른 탭의 로그아웃, 세션 만료·갱신 실패), switched = 다른 계정으로 바뀜
   */
  onIdentityLost?: (cause: IdentityLostCause) => void
  /** 방에 있는지 (재연결 판단용) */
  isInRoom: () => boolean
  /** auth-required로 거부된 join을 다시 보내기 위한 현재 join 메시지 */
  getJoinMessage: () => SignalPayload | null
  /** 지금 방 id (익명 세션 재개 요청의 resumeRoomId, P2-18c). 없으면 익명 재개를 요청하지 않는다 */
  getRoomId?: () => string | null
}

/** 클라이언트가 쓰는 WebSocket의 부분 (시험은 shared/test/fakeWebSocket을 넣는다) */
export type SignalSocket = Pick<WebSocket, 'readyState' | 'send' | 'close' | 'onopen' | 'onclose' | 'onmessage' | 'onerror'>

export interface SignalingClientOptions {
  /** 서버 주소로 새 연결을 연다 */
  createSocket: () => SignalSocket
  /** 지금 세션 토큰 (비로그인·실패면 null) */
  getAccessToken: () => Promise<string | null>
  /** 최신 핸들러 (훅이 렌더마다 바꾼다) */
  handlers: () => SignalingHandlers
  /** 화면에 보일 값이 바뀜 — 훅이 스토어·React 상태로 옮긴다 */
  setStatus: (status: SignalStatus) => void
  setClientId: (clientId: string | null) => void
  setAuthenticated: (authenticated: boolean | null) => void
  /** 재연결 예산의 벽시계 (기본 Date.now). 타이머는 전역 setTimeout — 시험은 가짜 타이머로 돌린다 */
  now?: () => number
}

export interface SignalingClient {
  /** 첫 연결을 연다 */
  start: () => void
  /** 페이지를 내림(pagehide, bfcache 보관 아님): 열린 연결을 1000으로 닫는다 */
  pageHidden: () => void
  /** auth 완료 전이면 큐에 넣고, 연결이 없으면 버린다 */
  send: (payload: SignalPayload) => void
  isOpen: () => boolean
  /** 익명인데 마지막 clientId로 받은 재개 토큰이 있다(P2-18c) */
  hasAnonResume: () => boolean
  /** 연결이 없을 때 예산을 리셋하고 재개 없는 새 연결을 연다. 연결(시도)이 살아 있으면 아무것도 하지 않는다 */
  restart: () => void
  /** 인증 이벤트(supabase onAuthStateChange): 신원이 바뀌면 연결을 버리고 새로 열고, 토큰 갱신이면 재인증한다 */
  authChanged: (event: string, userId: string | null, accessToken: string | undefined) => void
  dispose: () => void
}

export function createSignalingClient(o: SignalingClientOptions): SignalingClient {
  const h = o.handlers
  const now = o.now ?? Date.now
  const setStatus = o.setStatus
  type Timer = ReturnType<typeof setTimeout> | null
  const clearTimer = (t: Timer) => {
    if (t) clearTimeout(t)
  }
  let ws: SignalSocket | null = null
  let disposed = false
  let ready = false
  let queue: SignalPayload[] = []
  let rejectedJoin = false
  let resumed = false
  let clientId: string | null = null
  /** 마지막으로 받은 clientId (연결이 끊겨도 유지). 재연결 시 resumeClientId로 보내 세션 재개를 요청 */
  let lastClientId: string | null = null
  /** 익명 재개 토큰 (P2-18c). 페이지 메모리에만 둔다(새로고침은 재개하지 않음 — anonResume.ts) */
  let anonResume: AnonResume | null = null
  /** 마지막 인증 이벤트의 사용자 id (첫 이벤트 전 undefined) */
  let authUserId: string | null | undefined
  let reconnectTimer: Timer = null
  let authTimer: Timer = null
  let connectTimer: Timer = null
  let idleTimer: Timer = null
  let pongTimer: Timer = null
  const budget = new ReconnectBudget()
  /** 이 서버가 ping에 pong으로 답한 적이 있는지 (없으면 구 서버로 보고 수신 없음으로 닫지 않는다) */
  let serverPongs = false

  const rawSend = (s: SignalSocket, payload: SignalPayload) => {
    if (s.readyState === OPEN) s.send(JSON.stringify(payload))
  }
  const setId = (id: string | null) => {
    clientId = id
    o.setClientId(id)
  }
  const detach = (s: SignalSocket) => {
    s.onopen = s.onclose = s.onmessage = s.onerror = null
  }

  const clearLiveness = () => {
    clearTimer(idleTimer)
    clearTimer(pongTimer)
    idleTimer = pongTimer = null
  }
  /** 메시지를 받을 때마다 호출: 15초 침묵 → ping → 5초 무응답 → close(4000) */
  const armLiveness = (s: SignalSocket) => {
    clearLiveness()
    idleTimer = setTimeout(() => {
      idleTimer = null
      if (disposed || ws !== s) return
      rawSend(s, { type: 'ping' })
      pongTimer = setTimeout(() => {
        pongTimer = null
        if (disposed || ws !== s) return
        if (serverPongs) {
          console.warn(`[WS] ${(IDLE_PING_MS + PONG_TIMEOUT_MS) / 1000}초 동안 수신 없음 — 연결을 버리고 재연결`)
          abandonStale(s)
        } else {
          armLiveness(s)
        }
      }, PONG_TIMEOUT_MS)
    }, IDLE_PING_MS)
  }

  /** 이 연결의 인증·연결 시간 초과·생존 확인 타이머를 지운다 (재연결 타이머는 남긴다) */
  const clearConnTimers = () => {
    clearTimer(authTimer)
    clearTimer(connectTimer)
    authTimer = connectTimer = null
    clearLiveness()
  }
  /** 연결이 없어진 뒤의 상태: 큐를 버리고 clientId·인증 판정을 비우고 onClosed */
  const closedState = () => {
    ready = false
    queue = []
    setId(null)
    o.setAuthenticated(null)
    h().onClosed()
  }

  /** 재연결하지 않고 끝냄 — 화면은 "다시 입장" 안내(gave-up) 또는 밀려남(replaced) */
  const gaveUp = (status: 'gave-up' | 'replaced') => {
    setStatus(status)
    h().onGaveUp?.()
  }

  /** 현재 연결(ws)이 닫힘 — onclose 또는 수신 없음 판정. 상태를 정리하고 재연결 여부를 정한다 */
  const handleClosed = (code: number, reason?: string) => {
    clearConnTimers()
    setStatus('idle')
    closedState()

    const decision = budget.onClosed({ code, reason, now: now(), inRoom: h().isInRoom() })
    if (decision.action === 'retry') {
      console.log(`[WS] 재연결 시도 ${budget.attemptCount} (${decision.delayMs}ms 뒤, 닫힘 코드 ${code})`)
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        if (!disposed && h().isInRoom()) connect()
      }, decision.delayMs)
    } else if (decision.action === 'replaced') {
      console.warn('[WS] 다른 창·기기에서 같은 방에 입장 — 이 연결은 종료, 재연결하지 않음')
      gaveUp('replaced')
    } else if (decision.action === 'give-up') {
      console.warn('[WS] 재연결 예산 초과 — 포기')
      gaveUp('gave-up')
    } else if (h().isInRoom()) {
      // 방 안에서 정상 닫힘(서버가 1000/1005로 닫음): 재연결하지 않으므로 "다시 입장" 안내로 넘긴다
      console.warn(`[WS] 방 안에서 정상 닫힘(${code}) — 재연결하지 않음`)
      gaveUp('gave-up')
    }
  }

  /**
   * 수신 없음 판정: 소켓을 버리고 닫힘 처리를 바로 한다.
   * 반쯤 열린 연결에서 close()는 닫기 핸드셰이크만 시작하고, Chromium(WebView2 포함)은 서버의 close 프레임을
   * 핸드셰이크 타임아웃(약 60초)까지 기다린 뒤에야 onclose를 보낸다. 그걸 기다리면 재연결이 서버 유예(30초)를 넘긴다.
   * 그래서 핸들러를 떼고 ws를 비운 뒤 닫힘 처리를 직접 하고, close()는 뒷정리로만 부른다.
   */
  const abandonStale = (s: SignalSocket) => {
    detach(s)
    ws = null
    handleClosed(STALE_CLOSE_CODE)
    s.close(STALE_CLOSE_CODE, 'stale')
  }

  const markReady = (s: SignalSocket) => {
    if (ready) return
    ready = true
    clearTimer(authTimer)
    budget.onReady()
    // pong 지원 확인 (구 서버는 무시한다)
    if (!serverPongs) rawSend(s, { type: 'ping' })
    const queued = queue
    queue = []
    queued.forEach((p) => rawSend(s, p))
    if (clientId) h().onReady?.(clientId, resumed)
  }

  const connect = () => {
    if (import.meta.env.DEV) console.log('[WS] Connecting')
    setStatus('connecting')
    ready = false
    rejectedJoin = false
    resumed = false
    // 새 연결의 welcome이 덮어쓰기 전에 이전 clientId를 잡아둔다
    const resumeClientId = lastClientId
    const s = o.createSocket()
    ws = s
    connectTimer = setTimeout(() => {
      connectTimer = null
      if (s.readyState === CONNECTING) s.close()
    }, CONNECT_TIMEOUT_MS)

    s.onopen = () => {
      clearTimer(connectTimer)
      connectTimer = null
      if (disposed) return
      // 예산은 ready에서만 리셋한다(열리자마자 닫히는 서버 재시작 폭주 방지)
      setStatus('connected')
      armLiveness(s)
      void o.getAccessToken().then((accessToken) => {
        // 토큰을 기다리는 사이 닫혔으면 auth fallback을 걸지 않는다(죽은 연결을 ready로 보고 재연결 예산을 리셋하지 않게)
        if (disposed || ws !== s || s.readyState !== OPEN) return
        // auth는 큐를 거치지 않고 바로 보낸다.
        // 로그인 상태면 이전 clientId로 세션 재개 요청 (서버가 같은 사용자 + 30초 이내일 때만 재개, welcome에 resumed:true)
        // 익명이면 그 clientId로 받은 재개 토큰과 지금 방으로 재개 요청(P2-18c, 서버가 토큰·방·유예시간을 확인)
        const anon = accessToken ? null : anonResumeAuth(resumeClientId, h().getRoomId?.() ?? null, anonResume)
        rawSend(s, accessToken && resumeClientId
          ? { type: 'auth', accessToken, resumeClientId }
          : anon ?? { type: 'auth', accessToken })
        authTimer = setTimeout(() => {
          if (!ready && ws === s && s.readyState === OPEN) {
            console.warn('[WS] auth-result 없음 — 구 서버로 보고 진행')
            markReady(s)
          }
        }, AUTH_FALLBACK_MS)
      })
    }

    s.onerror = () => {
      if (!disposed) setStatus('error')
    }

    s.onclose = (event) => {
      // 버린 소켓(수신 없음 판정)의 늦은 onclose는 무시한다. 타이머도 이미 새 연결의 것이므로 건드리지 않는다
      if (disposed || ws !== s) return
      handleClosed(event.code, event.reason)
    }

    s.onmessage = (event) => {
      if (disposed) return
      armLiveness(s)
      let payload: SignalPayload
      try {
        const parsed = JSON.parse(event.data)
        if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') return
        payload = parsed
      } catch {
        return
      }

      if (payload.type === 'pong') {
        serverPongs = true
        return
      }
      if (payload.type === 'welcome' && typeof payload.clientId === 'string') {
        lastClientId = payload.clientId
        setId(payload.clientId)
        if (payload.resumed === true) resumed = true
        h().onWelcome?.(payload.clientId)
        return
      }
      if (payload.type === 'auth-result') {
        o.setAuthenticated(payload.authenticated === true)
        if (payload.resumed === true) resumed = true
        // 익명 재개 토큰(P2-18c): 받을 때마다 새 것(이전 것은 서버에서 무효). 로그인 사용자로 판정되면 지운다
        if (payload.authenticated !== true && typeof payload.resumeToken === 'string' && clientId) {
          anonResume = { clientId, token: payload.resumeToken }
        } else if (payload.authenticated === true) {
          anonResume = null
        }
        const wasReady = ready
        markReady(s)
        // fallback으로 먼저 보낸 join이 auth-required로 거부됐으면 다시 보낸다
        if (wasReady && rejectedJoin) {
          rejectedJoin = false
          const join = h().getJoinMessage()
          if (join) rawSend(s, join)
        }
        return
      }
      if (payload.type === 'error' && payload.code === 'auth-required') {
        if (payload.rejectedType === 'join') rejectedJoin = true
        return
      }
      try {
        h().onMessage(payload)
      } catch (err) {
        console.error('[WS] 메시지 처리 실패:', payload.type, err)
      }
    }
  }

  /** 앞사람으로 인증된 연결을 버리고 재개 없이 새로 연다 */
  const dropIdentity = () => {
    if (disposed) return
    clearTimer(reconnectTimer)
    reconnectTimer = null
    budget.reset()
    lastClientId = null
    anonResume = null
    const s = ws
    if (s) {
      detach(s)
      ws = null
      clearConnTimers()
      if (s.readyState === OPEN) {
        // 인증·재개 응답을 기다리던 중이면 leave가 큐에 있다가 버려진다: 서버는 순서대로 처리하므로 바로 보낸다
        if (!ready) rawSend(s, { type: 'leave' })
        s.close(1000, 'signed-out')
      } else if (s.readyState === CONNECTING) {
        s.onopen = () => s.close(1000)
      }
      closedState()
    }
    console.log('[WS] 로그인 신원이 바뀜 — 새 연결')
    connect()
  }

  return {
    start: connect,
    pageHidden: () => {
      if (ws && ws.readyState === OPEN) ws.close(1000, 'page-unload')
    },
    send: (payload) => {
      if (!ws || ws.readyState !== OPEN) {
        if (ws && ws.readyState === CONNECTING) queue.push(payload)
        return
      }
      if (!ready) {
        queue.push(payload)
        return
      }
      rawSend(ws, payload)
    },
    isOpen: () => ws?.readyState === OPEN,
    hasAnonResume: () => anonResume !== null && anonResume.clientId === lastClientId,
    restart: () => {
      if (disposed) return
      if (ws && (ws.readyState === CONNECTING || ws.readyState === OPEN)) return
      clearTimer(reconnectTimer)
      reconnectTimer = null
      budget.reset()
      // 서버 세션은 이미 정리됐다: 재개를 요청하지 않는 새 입장
      lastClientId = null
      console.log('[WS] 다시 연결 (사용자 요청)')
      connect()
    },
    authChanged: (event, userId, accessToken) => {
      const prev = authUserId
      authUserId = userId
      if (prev && prev !== userId) {
        // 새 사용자 토큰을 옛 연결에 보내지 않는다
        h().onIdentityLost?.(userId === null ? 'signed-out' : 'switched')
        dropIdentity()
        return
      }
      if ((event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') && accessToken && ws) {
        rawSend(ws, { type: 'auth', accessToken })
      }
    },
    dispose: () => {
      disposed = true
      clearTimer(reconnectTimer)
      clearTimer(authTimer)
      clearTimer(connectTimer)
      clearLiveness()
      const s = ws
      ws = null
      if (s) {
        if (s.readyState === OPEN) s.close(1000)
        else if (s.readyState === CONNECTING) s.onopen = () => s.close(1000)
      }
    },
  }
}
