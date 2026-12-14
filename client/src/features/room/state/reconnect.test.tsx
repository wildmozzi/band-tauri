// @vitest-environment jsdom
// P1-15 재연결 통합: 실제 useSignaling + RoomProvider에 가짜 WebSocket·가짜 타이머.
// 서버 세션 유예(30초) 안의 단절은 세션 재개로 이어 붙이고(엔진 유지), 예산(35초)을 넘기면 포기 안내 + 엔진 정지.
import { act, cleanup, render } from '@testing-library/react'
import { useContext } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PerformSession } from '../../../native/performSession'

const h = vi.hoisted(() => {
  const state = {
    phase: 'idle', instrument: null, sessionId: null, error: null, stats: null, inputMuted: false, relayError: null, metronome: null,
  }
  const session = {
    getState: () => state,
    subscribe: () => () => {},
    handleSignal: () => false,
    welcome: async () => {},
    connectionLost: () => {},
    stop: async () => {},
    performerAppeared: () => {},
    peerGone: () => {},
    clearError: () => {},
    setPeerGain: () => {},
    setInputMuted: () => {},
    setHostMetronome: async () => true,
    updateInstrument: () => {},
    dispose: () => {},
  }
  /** 설정하면 getSession이 이 Promise가 풀릴 때까지 기다린다 (토큰 대기 중 닫힘 재현) */
  const auth = {
    tokenGate: null as Promise<void> | null,
    anonymous: false,
    /** 구독 중인 인증 이벤트 콜백 */
    listeners: new Set<(event: string, session: unknown) => void>(),
    /** 이 탭에서 로그아웃을 처리하는 중(auth isSigningOutHere) */
    signingOutHere: false,
  }
  return { session, auth }
})

vi.mock('../../auth', () => ({ useAuth: () => ({ user: null }), isSigningOutHere: () => h.auth.signingOutHere }))
vi.mock('../../settings', () => {
  const settings = { setEngineInUse: () => {}, issues: [], stopTest: async () => {}, config: {} }
  return { useAudioSettings: () => settings }
})
vi.mock('../../../native/updaterGate', () => ({ setUpdaterInRoom: () => {} }))
vi.mock('../../../native/useNativeSession', () => ({
  useNativeSession: () => ({ session: h.session as unknown as PerformSession }),
}))
// 엔진 믹스 소스·관람 방송 (Provider는 runtimeLoader.createMixBridge로 만든다)
vi.mock('../../../native/runtimeLoader', () => ({
  createMixBridge: () => ({
    mixSource: { invalidate() {}, resume() {} },
    broadcaster: { stop() {}, start: async () => {}, syncViewers() {}, hasPeer: () => false },
  }),
}))
// 로그인 상태 (토큰이 있어야 resumeClientId를 보낸다)
vi.mock('../../../shared/lib/supabaseClient', () => ({
  supabase: {
    auth: {
      getSession: async () => {
        if (h.auth.tokenGate) await h.auth.tokenGate
        return { data: { session: h.auth.anonymous ? null : { access_token: 'tok' } } }
      },
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        h.auth.listeners.add(cb)
        return { data: { subscription: { unsubscribe: () => h.auth.listeners.delete(cb) } } }
      },
    },
  },
}))

import { RoomProvider } from './RoomProvider'
import { RoomRuntimeContext, useRoomConnection, type RoomActions } from './roomHooks'
import type { RoomSessionStore } from './roomSessionStore'
import { MAX_BUSY_RETRIES } from './signalReducer'
import { DUPLICATE_CONNECTION_CLOSE_REASON, IDLE_PING_MS, PONG_TIMEOUT_MS, STALE_CLOSE_CODE } from './reconnectPolicy'
import { FakeWebSocket } from '../../../shared/test/fakeWebSocket'

const AUTH_FALLBACK_MS = 2000 // useSignaling과 같은 값

const last = () => FakeWebSocket.last()
const allSent = () => FakeWebSocket.allSent()
const flush = () => act(() => vi.advanceTimersByTimeAsync(0))
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

let store: RoomSessionStore
let actions: RoomActions
function Grab() {
  const runtime = useContext(RoomRuntimeContext)!
  store = runtime.store
  actions = runtime.actions
  useRoomConnection()
  return null
}

/** 서버가 연결을 받아들이고 인증까지 끝냄. resumed면 이전 세션을 이어 붙인 것처럼 응답 */
async function accept(ws: FakeWebSocket, opts: { resumeAs?: string; pong?: boolean } = {}) {
  await act(async () => {
    ws.open()
    ws.recv({ type: 'welcome', clientId: `tmp${FakeWebSocket.instances.length}` })
  })
  await flush() // getAccessToken → auth 전송
  const auth = ws.sent.find((m) => m.type === 'auth')
  expect(auth).toBeDefined()
  await act(async () => {
    if (opts.resumeAs) {
      ws.recv({ type: 'welcome', clientId: opts.resumeAs, resumed: true })
      ws.recv({ type: 'auth-result', authenticated: true, resumed: true })
    } else {
      ws.recv({ type: 'auth-result', authenticated: true })
    }
  })
  // ready 직후의 pong 지원 확인 ping
  if (opts.pong !== false && ws.sent.some((m) => m.type === 'ping')) await act(async () => ws.recv({ type: 'pong' }))
  return auth!
}

/** 방에 들어가 있는 상태(clientId c1)를 만든다 */
async function enterRoom() {
  const ws = last()
  await act(async () => {
    ws.open()
    ws.recv({ type: 'welcome', clientId: 'c1' })
  })
  await flush()
  await act(async () => ws.recv({ type: 'auth-result', authenticated: true }))
  await act(async () => ws.recv({ type: 'pong' }))
  act(() => actions.joinRoom('r1'))
  await act(async () => ws.recv({ type: 'room-state', peerIds: ['c1'], participants: [], isHost: false }))
  expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(1)
  return ws
}

/** 새로 만들어지는 연결을 계속 실패시키며 ms만큼 진행. 실패시킨 연결 수를 돌려준다 */
async function failFor(ms: number) {
  const until = Date.now() + ms
  let failed = 0
  while (Date.now() < until) {
    const n = FakeWebSocket.instances.length
    await advance(100)
    if (FakeWebSocket.instances.length > n) {
      act(() => last().fail())
      failed++
    }
  }
  return failed
}

let stopSpy: ReturnType<typeof vi.spyOn>
let welcomeSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers()
  FakeWebSocket.reset()
  h.auth.tokenGate = null
  h.auth.anonymous = false
  vi.stubGlobal('WebSocket', FakeWebSocket)
  stopSpy = vi.spyOn(h.session, 'stop')
  welcomeSpy = vi.spyOn(h.session, 'welcome')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  render(
    <MemoryRouter>
      <RoomProvider>
        <Grab />
      </RoomProvider>
    </MemoryRouter>,
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('WS 재연결 (시간 예산)', () => {
  it('25초 동안 연결이 실패하다 성공하면 세션을 재개한다 — resumeClientId, 엔진 정지 0회, 재입장 1회', async () => {
    const first = await enterRoom()
    const sentBefore = allSent().length
    act(() => first.fail())
    const failed = await failFor(25_000)
    expect(failed).toBeGreaterThanOrEqual(6) // 0.5, 1, 2, 4, 4, 4 … 초 백오프
    expect(store.getSnapshot().connection.signalStatus).not.toBe('gave-up')

    // 다음 시도는 성공 (서버 유예 30초 안)
    const n = FakeWebSocket.instances.length
    while (FakeWebSocket.instances.length === n) await advance(100)
    const auth = await accept(last(), { resumeAs: 'c1' })

    expect(auth).toMatchObject({ type: 'auth', accessToken: 'tok', resumeClientId: 'c1' })
    const joinsAfter = allSent().slice(sentBefore).filter((m) => m.type === 'join')
    expect(joinsAfter).toHaveLength(1)
    expect(joinsAfter[0]).toMatchObject({ roomId: 'r1', isRejoin: true })
    expect(stopSpy).not.toHaveBeenCalled()
    expect(welcomeSpy).toHaveBeenLastCalledWith('c1', true)
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', clientId: 'c1', currentRoomId: 'r1' })
  })

  it('35초를 넘기면 포기: signalStatus=gave-up, 엔진 정지, 더 이상 연결하지 않는다', async () => {
    const first = await enterRoom()
    act(() => first.fail())
    await failFor(36_000)
    expect(store.getSnapshot().connection.signalStatus).toBe('gave-up')
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(stopSpy).toHaveBeenCalledWith({ notify: false })
    const n = FakeWebSocket.instances.length
    await advance(60_000)
    expect(FakeWebSocket.instances.length).toBe(n)
  })

  it('열리기만 하고 ready가 안 되는 연결은 예산을 리셋하지 않는다', async () => {
    const first = await enterRoom()
    act(() => first.fail())
    const until = Date.now() + 36_000
    while (Date.now() < until) {
      const n = FakeWebSocket.instances.length
      await advance(100)
      if (FakeWebSocket.instances.length > n) {
        const ws = last()
        act(() => ws.open()) // 열리자마자
        act(() => ws.fail()) // 죽는 서버 (재시작 중)
      }
    }
    expect(store.getSnapshot().connection.signalStatus).toBe('gave-up')
  })

  it('15초 침묵 → ping, 5초 무응답 → close(4000) → 재연결', async () => {
    const ws = await enterRoom()
    const pingsBefore = ws.sent.filter((m) => m.type === 'ping').length
    await advance(IDLE_PING_MS - 100)
    expect(ws.sent.filter((m) => m.type === 'ping')).toHaveLength(pingsBefore)
    await advance(100)
    expect(ws.sent.filter((m) => m.type === 'ping')).toHaveLength(pingsBefore + 1)
    expect(ws.closedWith).toBeNull()
    await advance(PONG_TIMEOUT_MS)
    expect(ws.closedWith).toBe(STALE_CLOSE_CODE)

    // 비정상 닫힘이므로 재연결하고, 세션을 재개한다 (엔진 유지)
    const n = FakeWebSocket.instances.length
    await advance(1000)
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    const auth = await accept(last(), { resumeAs: 'c1' })
    expect(auth.resumeClientId).toBe('c1')
    expect(stopSpy).not.toHaveBeenCalled()
  })

  it('ping에 pong이 오면 연결을 유지한다', async () => {
    const ws = await enterRoom()
    for (let i = 0; i < 3; i++) {
      await advance(IDLE_PING_MS)
      await act(async () => ws.recv({ type: 'pong' }))
    }
    await advance(PONG_TIMEOUT_MS)
    expect(ws.closedWith).toBeNull()
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('pong을 모르는 구 서버면 침묵만으로 닫지 않는다', async () => {
    const ws = last()
    await act(async () => {
      ws.open()
      ws.recv({ type: 'welcome', clientId: 'c1' })
    })
    await flush()
    await act(async () => ws.recv({ type: 'auth-result', authenticated: true })) // 이후 pong 없음
    act(() => actions.joinRoom('r1'))
    await advance((IDLE_PING_MS + PONG_TIMEOUT_MS) * 3)
    expect(ws.closedWith).toBeNull()
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('반쯤 열린 연결: close()가 onclose를 부르지 않아도 수신 없음 판정 즉시 재연결하고, 늦은 옛 onclose는 무시한다', async () => {
    FakeWebSocket.halfOpen = true
    const ws = await enterRoom()
    const lateOnclose = ws.onclose!
    await advance(IDLE_PING_MS + PONG_TIMEOUT_MS)
    expect(ws.closedWith).toBe(STALE_CLOSE_CODE)
    expect(ws.readyState).toBe(FakeWebSocket.CLOSING) // 브라우저는 아직 onclose를 보내지 않음
    expect(ws.onclose).toBeNull()
    expect(store.getSnapshot().connection.signalStatus).toBe('idle')

    // 첫 백오프(0.5초 ±20%) 안에 새 연결
    const n = FakeWebSocket.instances.length
    await advance(600)
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    await accept(last(), { resumeAs: 'c1' })
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', clientId: 'c1' })

    // 브라우저 닫기 핸드셰이크 타임아웃 뒤 늦게 도착한 옛 onclose
    act(() => lateOnclose({ code: 1006 }))
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', clientId: 'c1', currentRoomId: 'r1' })
    await advance(5_000)
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    expect(stopSpy).not.toHaveBeenCalled()
  })

  // 지터(±20%)에 따라 재연결 소켓이 생기는 시각이 달라진다. 양 끝과 가운데를 고정해 모두 확인한다
  it.each([0, 0.5, 0.999])('토큰을 기다리는 사이 닫힌 연결은 ready로 보지 않는다 — auth 미전송, 예산 리셋 없음 → 35초 뒤 포기 (지터 난수 %s)', async (r) => {
    vi.spyOn(Math, 'random').mockReturnValue(r)
    const first = await enterRoom()
    const readyCalls = welcomeSpy.mock.calls.length
    act(() => first.fail())
    const t0 = Date.now()
    const dropped: FakeWebSocket[] = []
    let gaveUpAt: number | null = null
    // 새로 생긴 소켓은 advance 도중 생긴 것까지 빠짐없이 토큰 대기 중에 닫는다. 포기할 때까지 (상한 60초)
    let handled = FakeWebSocket.instances.length
    while (gaveUpAt === null && Date.now() - t0 < 60_000) {
      await advance(100)
      while (gaveUpAt === null && handled < FakeWebSocket.instances.length) {
        const ws = FakeWebSocket.instances[handled++]
        let release!: () => void
        h.auth.tokenGate = new Promise<void>((res) => (release = res))
        act(() => ws.open()) // getSession 대기 중
        act(() => ws.fail()) // 그 사이 닫힘
        dropped.push(ws)
        if (store.getSnapshot().connection.signalStatus === 'gave-up') gaveUpAt = Date.now()
        release()
        h.auth.tokenGate = null
        await flush()
        await advance(AUTH_FALLBACK_MS) // fallback이 걸렸다면 여기서 ready (그동안 생긴 새 소켓은 다음 차례에 처리)
      }
    }
    expect(store.getSnapshot().connection.signalStatus).toBe('gave-up')
    // 예산은 첫 닫힘부터 35초. 리셋됐다면 훨씬 늦게 포기한다. 여유는 새 소켓을 처리하기까지의 지연(fallback 대기 + 폴링 간격)
    expect(gaveUpAt! - t0).toBeGreaterThanOrEqual(35_000)
    expect(gaveUpAt! - t0).toBeLessThanOrEqual(35_000 + AUTH_FALLBACK_MS + 100)
    expect(dropped.length).toBeGreaterThanOrEqual(3)
    for (const ws of dropped) expect(ws.sent.filter((m) => m.type === 'auth')).toHaveLength(0)
    expect(welcomeSpy.mock.calls.length).toBe(readyCalls) // onReady 없음
  })

  it('서버 유예가 지나 새 clientId를 받으면(resumed:false) 엔진을 새 id로 한 번 재시작하고 재입장한다', async () => {
    const first = await enterRoom()
    const sentBefore = allSent().length
    const welcomesBefore = welcomeSpy.mock.calls.length
    act(() => first.fail())
    const n = FakeWebSocket.instances.length
    while (FakeWebSocket.instances.length === n) await advance(100)
    const auth = await accept(last()) // 서버가 재개하지 않음 → 새 id
    expect(auth.resumeClientId).toBe('c1') // 재개는 요청했다
    const newId = `tmp${FakeWebSocket.instances.length}`
    const welcomesAfter = welcomeSpy.mock.calls.slice(welcomesBefore)
    expect(welcomesAfter).toEqual([[newId, false]])
    expect(stopSpy).not.toHaveBeenCalled()
    const joinsAfter = allSent().slice(sentBefore).filter((m) => m.type === 'join')
    expect(joinsAfter).toHaveLength(1)
    expect(joinsAfter[0]).toMatchObject({ roomId: 'r1', isRejoin: true })
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', clientId: newId })
  })

  it('침묵 판정은 pong이 아닌 모든 수신(파싱 실패 포함)으로도 리셋된다', async () => {
    const ws = await enterRoom()
    const pings = () => ws.sent.filter((m) => m.type === 'ping').length
    const before = pings()
    await advance(IDLE_PING_MS - 1000)
    await act(async () => ws.recv({ type: 'peer-joined', peerId: 'x' }))
    await advance(IDLE_PING_MS - 1000)
    await act(async () => ws.recvRaw('not json'))
    await advance(IDLE_PING_MS - 1000)
    expect(pings()).toBe(before)
    await advance(1000)
    expect(pings()).toBe(before + 1)
  })

  it('언마운트하면 타이머가 남지 않는다 (연결 유지 중)', async () => {
    await enterRoom()
    await advance(IDLE_PING_MS) // idle → pong 대기 타이머까지 무장
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    cleanup()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('언마운트하면 타이머가 남지 않는다 (재연결 대기 중)', async () => {
    const first = await enterRoom()
    act(() => first.fail()) // 재연결 타이머 대기
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    cleanup()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('포기 뒤 다시 입장 (P1-15b)', () => {
  /** 35초 넘게 실패시켜 gave-up을 만든다 */
  async function giveUp() {
    const first = await enterRoom()
    act(() => first.fail())
    await failFor(36_000)
    expect(store.getSnapshot().connection.signalStatus).toBe('gave-up')
  }

  it('다시 입장: 새로고침 없이 새 연결 1개 → 재개 요청 없는 auth → 일반 입장 join 1회(isRejoin 없음) → 연결됨', async () => {
    await giveUp()
    const n = FakeWebSocket.instances.length
    const sentBefore = allSent().length
    act(() => actions.reenterRoom())
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connecting', currentRoomId: 'r1', roomJoined: false })

    const auth = await accept(last())
    expect(auth.resumeClientId).toBeUndefined()
    const joins = allSent().slice(sentBefore).filter((m) => m.type === 'join')
    expect(joins).toHaveLength(1)
    expect(joins[0]).toMatchObject({ roomId: 'r1' })
    expect(joins[0].isRejoin).toBeUndefined()
    await act(async () => last().recv({ type: 'room-state', peerIds: ['x'], participants: [], isHost: false }))
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', currentRoomId: 'r1', roomJoined: true })

    // 연결이 살아 있으면 다시 눌러도 아무것도 하지 않는다
    act(() => actions.reenterRoom())
    expect(FakeWebSocket.instances.length).toBe(n + 1)
  })

  it('다시 입장한 연결이 또 실패하면 예산을 처음부터 다시 쓴다 (즉시 포기하지 않음)', async () => {
    await giveUp()
    act(() => actions.reenterRoom())
    act(() => last().fail())
    expect(store.getSnapshot().connection.signalStatus).not.toBe('gave-up')
    await failFor(20_000)
    expect(store.getSnapshot().connection.signalStatus).not.toBe('gave-up')
    await failFor(16_000)
    expect(store.getSnapshot().connection.signalStatus).toBe('gave-up')
  })

  it('첫 연결에서 ready 전에 입장하면 join은 1회뿐이다 (ready에서 rejoin을 덧보내지 않는다)', async () => {
    const ws = last()
    await act(async () => {
      ws.open()
      ws.recv({ type: 'welcome', clientId: 'c1' })
    })
    act(() => actions.joinRoom('r1')) // 열렸지만 auth 전 — 큐에 들어간다
    await flush()
    await act(async () => ws.recv({ type: 'auth-result', authenticated: true }))
    expect(ws.sent.filter((m) => m.type === 'join')).toEqual([expect.not.objectContaining({ isRejoin: true })])
    expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(1)
  })

  it('포기 상태가 아니면 다시 입장은 아무것도 하지 않는다', async () => {
    await enterRoom()
    const n = FakeWebSocket.instances.length
    act(() => actions.reenterRoom())
    expect(FakeWebSocket.instances.length).toBe(n)
  })

  it('포기한 채 방을 나가면 다음 입장을 위해 시그널링을 다시 연다', async () => {
    await giveUp()
    const n = FakeWebSocket.instances.length
    act(() => actions.leaveRoom())
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    await accept(last())
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', currentRoomId: null })
  })

  it('방 안에서 서버가 정상 닫힘(1000)으로 끊으면 재연결하지 않고 포기 안내로 넘긴다 (엔진 정지)', async () => {
    const ws = await enterRoom()
    const n = FakeWebSocket.instances.length
    act(() => ws.serverClose(1000))
    expect(store.getSnapshot().connection.signalStatus).toBe('gave-up')
    expect(stopSpy).toHaveBeenCalledWith({ notify: false })
    await advance(10_000)
    expect(FakeWebSocket.instances.length).toBe(n)
  })
})

/** 새 연결이 생길 때까지 진행 */
async function nextSocket() {
  const n = FakeWebSocket.instances.length
  while (FakeWebSocket.instances.length === n) await advance(100)
  return last()
}
const joinsSince = (n: number) => allSent().slice(n).filter((m) => m.type === 'join')

describe('로그아웃·계정 전환 (PR #268)', () => {
  const emit = (event: string, userId: string | null) =>
    act(async () => h.auth.listeners.forEach((cb) => cb(event, userId ? { access_token: `tok-${userId}`, user: { id: userId } } : null)))
  afterEach(() => { h.auth.anonymous = false })

  it('로그아웃하면 leave를 보내고 엔진을 멈추고 연결을 버린 뒤, 재개 없이 익명으로 새로 연결한다', async () => {
    const stop = vi.spyOn(h.session, 'stop')
    await emit('INITIAL_SESSION', 'u1')
    const ws = await enterRoom()
    stop.mockClear()
    const n = FakeWebSocket.instances.length
    h.auth.anonymous = true
    await emit('SIGNED_OUT', null)

    expect(ws.sent.filter((m) => m.type === 'leave')).toHaveLength(1)
    expect(ws.closedWith).toBe(1000)
    expect(stop).toHaveBeenCalledWith({ notify: false })
    expect(store.getSnapshot().connection).toMatchObject({ currentRoomId: null, roomJoined: false, clientId: null })
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    const auth = await accept(last())
    expect(auth).toEqual({ type: 'auth', accessToken: null })
    expect(last().sent.some((m) => m.type === 'join')).toBe(false)
    stop.mockRestore()
  })

  it('이 탭에서 고르지 않은 로그아웃(만료·다른 탭)으로 방에서 나오면 이유를 남긴다 (P2-34 ⑤)', async () => {
    await emit('INITIAL_SESSION', 'u1')
    await enterRoom()
    h.auth.anonymous = true
    await emit('SIGNED_OUT', null)
    expect(store.getSnapshot().local.sessionEnded).toBe('signed-out')
    // 다른 방에 들어가면 안내를 내린다
    await accept(last())
    act(() => actions.joinRoom('r2'))
    expect(store.getSnapshot().local.sessionEnded).toBeNull()
  })

  it('어느 경로의 로그아웃이든 기억한 방 비밀번호를 지운다 (P2-34 ③)', async () => {
    await emit('INITIAL_SESSION', 'u1')
    await enterRoom()
    sessionStorage.setItem('band:room-pw:r1', 'pw-1')
    sessionStorage.setItem('band:room-pw:r9', 'pw-9')
    h.auth.anonymous = true
    await emit('SIGNED_OUT', null) // 다른 탭·만료 (이 탭의 signOut 밖)
    expect(sessionStorage.getItem('band:room-pw:r1')).toBeNull()
    expect(sessionStorage.getItem('band:room-pw:r9')).toBeNull()
  })

  describe('메모리 녹음 (#293 리뷰 M-1)', () => {
    const rec = (id: string) => ({ id, blob: new Blob(), url: `blob:${id}`, timestamp: 0, duration: 1, mimeType: 'audio/webm' })
    const recordings = () => store.getSnapshot().recording.recordings
    let revoke: ReturnType<typeof vi.fn>
    const original = URL.revokeObjectURL
    beforeEach(() => {
      revoke = vi.fn()
      URL.revokeObjectURL = revoke as unknown as typeof URL.revokeObjectURL
    })
    afterEach(() => {
      URL.revokeObjectURL = original
    })

    it('로그아웃하면(방 안) 녹음을 비우고 URL을 놓는다 — 같은 탭의 다음 계정에 보이지 않는다', async () => {
      await emit('INITIAL_SESSION', 'u1')
      await enterRoom()
      act(() => store.patch('recording', { recordings: [rec('a'), rec('b')] }))
      h.auth.anonymous = true
      await emit('SIGNED_OUT', null)
      expect(recordings()).toEqual([])
      expect(revoke.mock.calls.map((c) => c[0])).toEqual(['blob:a', 'blob:b'])
      h.auth.anonymous = false
      await accept(last())
      await emit('SIGNED_IN', 'u2')
      expect(recordings()).toEqual([])
    })

    it('방 밖에서 로그아웃해도, 계정이 바뀌어도 비운다', async () => {
      await emit('INITIAL_SESSION', 'u1')
      await enterRoom()
      act(() => actions.leaveRoom())
      act(() => store.patch('recording', { recordings: [rec('a')] }))
      await emit('SIGNED_IN', 'u2') // 계정 전환(방 밖)
      expect(recordings()).toEqual([])
      act(() => store.patch('recording', { recordings: [rec('b')] }))
      h.auth.anonymous = true
      await emit('SIGNED_OUT', null)
      expect(recordings()).toEqual([])
      expect(revoke.mock.calls.map((c) => c[0])).toEqual(['blob:a', 'blob:b'])
    })

    it('보통 퇴장은 녹음을 남긴다 (로그아웃까지)', async () => {
      await emit('INITIAL_SESSION', 'u1')
      await enterRoom()
      act(() => store.patch('recording', { recordings: [rec('a')] }))
      act(() => actions.leaveRoom())
      expect(recordings().map((r) => r.id)).toEqual(['a'])
      expect(revoke).not.toHaveBeenCalled()
    })
  })

  it('이 탭의 로그아웃·방 밖에서의 로그아웃은 안내하지 않는다, 계정 전환은 switched', async () => {
    await emit('INITIAL_SESSION', 'u1')
    await enterRoom()
    h.auth.signingOutHere = true
    h.auth.anonymous = true
    await emit('SIGNED_OUT', null)
    h.auth.signingOutHere = false
    expect(store.getSnapshot().local.sessionEnded).toBeNull()

    await emit('SIGNED_IN', 'u3') // 방 밖: 안내 없음
    expect(store.getSnapshot().local.sessionEnded).toBeNull()
    h.auth.anonymous = false
    await accept(last())
    act(() => actions.joinRoom('r1'))
    await act(async () => last().recv({ type: 'room-state', peerIds: [], participants: [], isHost: false }))
    await emit('SIGNED_IN', 'u4')
    expect(store.getSnapshot().local.sessionEnded).toBe('switched')
  })

  it('계정이 바뀌면 새 토큰을 옛 연결에 보내지 않고 새 연결로 인증한다', async () => {
    await emit('INITIAL_SESSION', 'u1')
    const ws = await enterRoom()
    const authsBefore = ws.sent.filter((m) => m.type === 'auth').length
    await emit('SIGNED_IN', 'u2')
    expect(ws.sent.filter((m) => m.type === 'auth')).toHaveLength(authsBefore)
    expect(ws.closedWith).toBe(1000)
    expect((await accept(last())).resumeClientId).toBeUndefined()
  })

  it('같은 사용자의 토큰 갱신·익명의 로그인은 연결을 버리지 않는다', async () => {
    await emit('INITIAL_SESSION', null)
    const ws = await enterRoom()
    const n = FakeWebSocket.instances.length
    await emit('SIGNED_IN', 'u1')
    await emit('TOKEN_REFRESHED', 'u1')
    expect(FakeWebSocket.instances.length).toBe(n)
    expect(ws.closedWith).toBeNull()
    expect(store.getSnapshot().connection.currentRoomId).toBe('r1')
  })

  it('재연결 대기 중 로그아웃하면 옛 clientId로 재개하지 않는다', async () => {
    await emit('INITIAL_SESSION', 'u1')
    const ws = await enterRoom()
    act(() => ws.fail())
    h.auth.anonymous = true
    await emit('SIGNED_OUT', null)
    expect(await accept(last())).toEqual({ type: 'auth', accessToken: null })
    expect(store.getSnapshot().connection.currentRoomId).toBeNull()
    const n = FakeWebSocket.instances.length
    await advance(10_000)
    expect(FakeWebSocket.instances.length).toBe(n) // 남은 재연결 타이머 없음
  })

  it('재개 응답을 기다리는 중 로그아웃하면 그 연결에 leave를 보내고 닫는다', async () => {
    await emit('INITIAL_SESSION', 'u1')
    const ws = await enterRoom()
    act(() => ws.fail())
    await advance(1000)
    const retry = last()
    await act(async () => {
      retry.open()
      retry.recv({ type: 'welcome', clientId: 'tmp' })
    })
    await flush()
    expect(retry.sent.map((m) => m.type)).toEqual(['auth'])
    h.auth.anonymous = true
    await emit('SIGNED_OUT', null)
    expect(retry.sent.map((m) => m.type)).toEqual(['auth', 'leave'])
    expect(retry.closedWith).toBe(1000)
  })
})

describe('방 조회가 "없음"이라고 할 때 (P2-34 ①)', () => {
  it('바로 떠나지 않고 join을 다시 보내, 서버가 room-state로 답하면 세션을 그대로 둔다', async () => {
    const ws = await enterRoom()
    const leaves = () => ws.sent.filter((m) => m.type === 'leave').length
    act(() => actions.confirmRoomGone('r1'))
    const joins = ws.sent.filter((m) => m.type === 'join')
    expect(joins).toHaveLength(2)
    expect(joins[1]).toMatchObject({ roomId: 'r1', isRejoin: true })
    // 답을 기다리는 동안 또 불러도 다시 보내지 않는다
    act(() => actions.confirmRoomGone('r1'))
    expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(2)
    await act(async () => ws.recv({ type: 'room-state', peerIds: ['c1'], participants: [], isHost: false }))
    expect(leaves()).toBe(0)
    expect(store.getSnapshot().connection).toMatchObject({ currentRoomId: 'r1', roomJoined: true })
    // 늦게 온 room-not-found(다른 원인)는 이제 이 확인의 답이 아니다 — 입장 거부로만 다룬다
  })

  it('서버도 room-not-found로 답하면 떠난다', async () => {
    const ws = await enterRoom()
    act(() => actions.confirmRoomGone('r1'))
    await act(async () => ws.recv({ type: 'error', code: 'room-not-found', message: '방을 찾을 수 없습니다.' }))
    expect(ws.sent.filter((m) => m.type === 'leave')).toHaveLength(1)
    expect(store.getSnapshot().connection).toMatchObject({ currentRoomId: null, joinError: null })
  })

  it('서버의 방 조회가 잠깐 실패하면(room-unavailable) 화면을 바꾸지 않고 다시 묻는다', async () => {
    const ws = await enterRoom()
    act(() => actions.confirmRoomGone('r1'))
    await act(async () => ws.recv({ type: 'error', code: 'room-unavailable', roomId: 'r1', retryAfterMs: 1000, message: 'x' }))
    expect(store.getSnapshot().connection).toMatchObject({ currentRoomId: 'r1', roomJoined: true, joinError: null })
    await advance(2000)
    expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(3)
    await act(async () => ws.recv({ type: 'error', code: 'room-not-found', message: 'x' }))
    expect(store.getSnapshot().connection.currentRoomId).toBeNull()
  })

  it('방 조회 실패로 재시도를 다 써도 살아 있는 세션은 그대로 두고, 다음 "없음"은 다시 묻는다 (#293 리뷰 L-2)', async () => {
    const ws = await enterRoom()
    const joins = () => ws.sent.filter((m) => m.type === 'join').length
    act(() => actions.confirmRoomGone('r1'))
    for (let i = 0; i <= MAX_BUSY_RETRIES; i++) {
      await act(async () => ws.recv({ type: 'error', code: 'room-unavailable', roomId: 'r1', retryAfterMs: 1000, message: 'x' }))
      await advance(2000)
    }
    expect(joins()).toBe(2 + MAX_BUSY_RETRIES)
    expect(store.getSnapshot().connection).toMatchObject({ currentRoomId: 'r1', roomJoined: true, joinError: null })
    expect(ws.sent.some((m) => m.type === 'leave')).toBe(false)
    // 확인이 끝났으므로 다음 "없음" 조회는 다시 join으로 묻고, 늦게 온 방 상태는 평소대로 받는다
    act(() => actions.confirmRoomGone('r1'))
    expect(joins()).toBe(3 + MAX_BUSY_RETRIES)
    await act(async () => ws.recv({ type: 'room-state', peerIds: ['c1'], participants: [], isHost: false }))
    expect(store.getSnapshot().connection).toMatchObject({ currentRoomId: 'r1', roomJoined: true, joinError: null })
  })

  it('다른 답(password-busy 소진)으로 끝나도 확인 상태를 풀고 오류 화면을 띄우지 않는다', async () => {
    const ws = await enterRoom()
    act(() => actions.confirmRoomGone('r1'))
    for (let i = 0; i <= MAX_BUSY_RETRIES; i++) {
      await act(async () => ws.recv({ type: 'error', code: 'password-busy', roomId: 'r1', retryAfterMs: 500, message: 'x' }))
      await advance(1000)
    }
    expect(store.getSnapshot().connection).toMatchObject({ currentRoomId: 'r1', roomJoined: true, joinError: null })
    const n = ws.sent.filter((m) => m.type === 'join').length
    act(() => actions.confirmRoomGone('r1'))
    expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(n + 1)
  })

  it('재연결 중이면 ready 때의 rejoin 답으로 정한다', async () => {
    const ws = await enterRoom()
    act(() => ws.fail())
    act(() => actions.confirmRoomGone('r1'))
    await advance(1000)
    await accept(last())
    expect(last().sent.filter((m) => m.type === 'join')).toHaveLength(1)
    await act(async () => last().recv({ type: 'error', code: 'room-not-found', message: 'x' }))
    expect(store.getSnapshot().connection.currentRoomId).toBeNull()
    expect(ws).not.toBe(last())
  })
})

describe('다른 창·기기에 밀려남 (P1-15b 리뷰 M-1)', () => {
  async function replaced() {
    const ws = await enterRoom()
    act(() => ws.serverClose(1000, DUPLICATE_CONNECTION_CLOSE_REASON))
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'replaced', currentRoomId: 'r1' })
  }

  it('서버가 중복 연결 사유로 닫으면 replaced: 엔진 정지, 자동 재연결 없음', async () => {
    await replaced()
    expect(stopSpy).toHaveBeenCalledWith({ notify: false })
    const n = FakeWebSocket.instances.length
    await advance(60_000)
    expect(FakeWebSocket.instances.length).toBe(n)
    expect(store.getSnapshot().connection.signalStatus).toBe('replaced')
  })

  it('replaced에서 다시 입장하면 새 연결 1개 → 재개 요청 없음 → 일반 입장 join 1회', async () => {
    await replaced()
    const n = FakeWebSocket.instances.length
    const sentBefore = allSent().length
    act(() => actions.reenterRoom())
    act(() => actions.reenterRoom()) // 연타
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    const auth = await accept(last())
    expect(auth.resumeClientId).toBeUndefined()
    const joins = joinsSince(sentBefore)
    expect(joins).toHaveLength(1)
    expect(joins[0]).toMatchObject({ roomId: 'r1' })
    expect(joins[0].isRejoin).toBeUndefined()
  })

  it('replaced로 방을 나가면 다음 입장을 위해 시그널링을 다시 연다', async () => {
    await replaced()
    const n = FakeWebSocket.instances.length
    act(() => actions.leaveRoom())
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    await accept(last())
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', currentRoomId: null })
  })
})

describe('재연결 중 퇴장 (P1-15b 리뷰 M-2)', () => {
  it('재연결 대기 중(포기 전) 방을 나가면 바로 새 연결을 열고, 다른 방에 입장하면 그 방 join만 1회', async () => {
    const first = await enterRoom()
    act(() => first.fail()) // 백오프 타이머 대기 중
    expect(store.getSnapshot().connection.signalStatus).toBe('idle')
    const n = FakeWebSocket.instances.length
    const sentBefore = allSent().length
    act(() => actions.leaveRoom())
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    const auth = await accept(last())
    expect(auth.resumeClientId).toBeUndefined() // 옛 방 세션을 이어 붙이지 않는다
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', currentRoomId: null })
    // 대기하던 재연결 타이머가 연결을 또 열지 않는다
    await advance(10_000)
    expect(FakeWebSocket.instances.length).toBe(n + 1)

    act(() => actions.joinRoom('r2'))
    const joins = joinsSince(sentBefore)
    expect(joins).toHaveLength(1)
    expect(joins[0]).toMatchObject({ roomId: 'r2' })
    expect(joins[0].isRejoin).toBeUndefined()
    expect(store.getSnapshot().connection.joinFeedback).not.toContain('시그널링 서버에 연결 중')
  })

  it('재연결 시도가 연결 중일 때 나가면 소켓을 더 만들지 않고, 그 연결이 ready가 되면 leave를 보낸다 (join 없음)', async () => {
    const first = await enterRoom()
    act(() => first.fail())
    const ws = await nextSocket() // CONNECTING, 재개 요청 예정
    const n = FakeWebSocket.instances.length
    act(() => actions.leaveRoom())
    expect(FakeWebSocket.instances.length).toBe(n)
    await accept(ws, { resumeAs: 'c1' })
    expect(ws.sent.filter((m) => m.type === 'leave')).toHaveLength(1)
    expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(0)
    expect(store.getSnapshot().connection).toMatchObject({ signalStatus: 'connected', currentRoomId: null })
  })

  it('방 밖에서 끊긴 연결은 자동으로 다시 열지 않고, ensureSignaling이 한 번만 다시 연다', async () => {
    const ws = last()
    await accept(ws)
    act(() => ws.fail())
    await advance(10_000)
    expect(FakeWebSocket.instances).toHaveLength(1)
    act(() => actions.ensureSignaling())
    act(() => actions.ensureSignaling())
    expect(FakeWebSocket.instances).toHaveLength(2)
    await accept(last())
    expect(store.getSnapshot().connection.signalStatus).toBe('connected')
  })
})

describe('auth fallback 경로의 join 횟수 (P1-15b 리뷰 Low-1)', () => {
  it('첫 입장: auth-result 없이 진행하면 join 1회, auth-required 거부 뒤 늦은 auth-result에서 1회 재전송', async () => {
    const ws = last()
    await act(async () => {
      ws.open()
      ws.recv({ type: 'welcome', clientId: 'c1' })
    })
    act(() => actions.joinRoom('r1')) // auth 전 — 큐
    await flush()
    expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(0)
    await advance(AUTH_FALLBACK_MS)
    expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(1)
    await act(async () => ws.recv({ type: 'error', code: 'auth-required', rejectedType: 'join' }))
    await act(async () => ws.recv({ type: 'auth-result', authenticated: true }))
    const joins = ws.sent.filter((m) => m.type === 'join')
    expect(joins).toHaveLength(2)
    expect(joins.every((j) => j.roomId === 'r1')).toBe(true)
  })

  it('재연결: auth-result 없이 진행해도 rejoin 1회', async () => {
    const first = await enterRoom()
    act(() => first.fail())
    const ws = await nextSocket()
    await act(async () => {
      ws.open()
      ws.recv({ type: 'welcome', clientId: 'c2' })
    })
    await flush()
    expect(ws.sent.filter((m) => m.type === 'join')).toHaveLength(0)
    await advance(AUTH_FALLBACK_MS)
    const joins = ws.sent.filter((m) => m.type === 'join')
    expect(joins).toHaveLength(1)
    expect(joins[0]).toMatchObject({ roomId: 'r1', isRejoin: true })
  })
})

describe('다시 입장 연타·누수 (P1-15b 리뷰 Low-2)', () => {
  async function giveUp() {
    const first = await enterRoom()
    act(() => first.fail())
    await failFor(36_000)
    expect(store.getSnapshot().connection.signalStatus).toBe('gave-up')
  }

  it('포기 뒤 연결 전에 다시 입장을 두 번 눌러도 소켓 1개·join 1회', async () => {
    await giveUp()
    const n = FakeWebSocket.instances.length
    const sentBefore = allSent().length
    act(() => {
      actions.reenterRoom()
      actions.reenterRoom()
    })
    act(() => actions.reenterRoom())
    expect(FakeWebSocket.instances.length).toBe(n + 1)
    await accept(last())
    expect(joinsSince(sentBefore)).toHaveLength(1)
    await advance(10_000)
    expect(FakeWebSocket.instances.length).toBe(n + 1)
  })

  it('다시 입장 직후(연결 중) 언마운트하면 타이머가 남지 않는다', async () => {
    await giveUp()
    act(() => actions.reenterRoom())
    expect(vi.getTimerCount()).toBeGreaterThan(0) // 연결 시간 제한
    cleanup()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('다시 입장한 연결이 열리고 인증 대기 중에 언마운트해도 타이머가 남지 않는다', async () => {
    await giveUp()
    act(() => actions.reenterRoom())
    await act(async () => last().open())
    await flush() // auth 전송 + fallback 타이머
    cleanup()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('익명 관람자 세션 재개 (P2-18c)', () => {
  it('익명 auth-result의 재개 토큰을 기억했다가 재연결 auth에 clientId·토큰·방으로 싣고, 재개되면 새 토큰으로 바꾼다', async () => {
    h.auth.anonymous = true
    const ws = last()
    await act(async () => {
      ws.open()
      ws.recv({ type: 'welcome', clientId: 'a1' })
    })
    await flush()
    expect(ws.sent.find((m) => m.type === 'auth')).toMatchObject({ type: 'auth' })
    await act(async () => ws.recv({ type: 'auth-result', authenticated: false, userId: null, resumeToken: 't1' }))
    await act(async () => ws.recv({ type: 'pong' }))
    act(() => actions.joinRoom('r1'))
    await act(async () => ws.recv({ type: 'room-state', peerIds: ['a1'], participants: [], isHost: false }))

    act(() => ws.fail())
    await advance(1000)
    const next = last()
    expect(next).not.toBe(ws)
    await act(async () => {
      next.open()
      next.recv({ type: 'welcome', clientId: 'tmp' })
    })
    await flush()
    expect(next.sent.find((m) => m.type === 'auth')).toEqual({ type: 'auth', resumeClientId: 'a1', resumeToken: 't1', resumeRoomId: 'r1' })
    await act(async () => {
      next.recv({ type: 'welcome', clientId: 'a1', resumed: true })
      next.recv({ type: 'auth-result', authenticated: false, userId: null, resumed: true, resumeToken: 't2' })
    })
    expect(welcomeSpy).toHaveBeenLastCalledWith('a1', true)
    // 회전된 토큰(t2)으로 다음 재개를 요청한다
    act(() => next.fail())
    await advance(1000)
    const third = last()
    await act(async () => {
      third.open()
      third.recv({ type: 'welcome', clientId: 'tmp2' })
    })
    await flush()
    expect(third.sent.find((m) => m.type === 'auth')).toEqual({ type: 'auth', resumeClientId: 'a1', resumeToken: 't2', resumeRoomId: 'r1' })
  })

  it('페이지를 내리면(새로고침·탭 닫기) 연결을 1000으로 닫아 서버가 익명을 유예하지 않게 한다(#228 리뷰 M-1), bfcache 보관이면 두지 않는다', async () => {
    const ws = await enterRoom()
    const hide = (persisted: boolean) => {
      const e = new Event('pagehide') as Event & { persisted: boolean }
      Object.defineProperty(e, 'persisted', { value: persisted })
      window.dispatchEvent(e)
    }
    act(() => hide(true))
    expect(ws.closedWith).toBeNull()
    act(() => hide(false))
    expect(ws.closedWith).toBe(1000)
  })
})
