// @vitest-environment node
// SignalingClient(#308 M3) 단위 시험 — React 없이 가짜 WebSocket·가짜 타이머로 연결 수명을 본다.
// Provider와 같이 도는 배선·재연결 시나리오는 reconnect.test.tsx·reconnectUx.test.tsx가 그대로 본다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeWebSocket } from '../../../shared/test/fakeWebSocket'
import { AUTH_FALLBACK_MS, CONNECT_TIMEOUT_MS, createSignalingClient, type SignalingHandlers, type SignalStatus } from './signalingClient'
import { IDLE_PING_MS, PONG_TIMEOUT_MS } from './reconnectPolicy'

const last = <T,>(a: T[]): T => a[a.length - 1]

function setup(opts: { token?: string | null; inRoom?: boolean } = {}) {
  const statuses: SignalStatus[] = []
  const ids: (string | null)[] = []
  const auth: (boolean | null)[] = []
  const events: string[] = []
  let inRoom = opts.inRoom ?? true
  const handlers: SignalingHandlers = {
    onWelcome: (id) => events.push(`welcome:${id}`),
    onReady: (id, resumed) => events.push(`ready:${id}:${resumed}`),
    onMessage: (p) => events.push(`msg:${p.type}`),
    onClosed: () => events.push('closed'),
    onGaveUp: () => events.push('gaveUp'),
    onIdentityLost: (cause) => events.push(`identityLost:${cause}`),
    isInRoom: () => inRoom,
    getJoinMessage: () => ({ type: 'join', roomId: 'r1' }),
    getRoomId: () => 'r1',
  }
  const client = createSignalingClient({
    createSocket: () => new FakeWebSocket('ws://test') as unknown as WebSocket,
    getAccessToken: async () => (opts.token === undefined ? 'tok' : opts.token),
    handlers: () => handlers,
    setStatus: (s) => statuses.push(s),
    setClientId: (id) => ids.push(id),
    setAuthenticated: (a) => auth.push(a),
  })
  return { client, statuses, ids, auth, events, setInRoom: (v: boolean) => (inRoom = v) }
}

/** 소켓을 열고 토큰 대기(Promise)를 흘려 auth를 보내게 한다 */
async function openAndAuth(ws = FakeWebSocket.last()) {
  ws.open()
  await vi.advanceTimersByTimeAsync(0)
  return ws
}

beforeEach(() => {
  FakeWebSocket.reset()
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('SignalingClient', () => {
  it('auth-result 전에 보낸 메시지는 큐에 있다가 ready 뒤 보낸다', async () => {
    const t = setup()
    t.client.start()
    t.client.send({ type: 'join', roomId: 'r1' }) // CONNECTING → 큐
    const ws = await openAndAuth()
    expect(ws.sent).toEqual([{ type: 'auth', accessToken: 'tok' }])
    ws.recv({ type: 'welcome', clientId: 'c1' })
    ws.recv({ type: 'auth-result', authenticated: true })
    expect(ws.sent.map((m) => m.type)).toEqual(['auth', 'ping', 'join'])
    expect(t.events).toEqual(['welcome:c1', 'ready:c1:false'])
    expect(t.statuses).toEqual(['connecting', 'connected'])
    expect(t.ids).toEqual(['c1'])
    expect(t.auth).toEqual([true])
    expect(t.client.isOpen()).toBe(true)
  })

  it('auth-result가 없으면(구 서버) AUTH_FALLBACK_MS 뒤 그냥 ready', async () => {
    const t = setup()
    t.client.start()
    const ws = await openAndAuth()
    ws.recv({ type: 'welcome', clientId: 'c1' })
    await vi.advanceTimersByTimeAsync(AUTH_FALLBACK_MS - 1)
    expect(t.events).not.toContain('ready:c1:false')
    await vi.advanceTimersByTimeAsync(1)
    expect(t.events).toContain('ready:c1:false')
  })

  it('연결이 CONNECT_TIMEOUT_MS 안에 열리지 않으면 닫고 재연결한다', async () => {
    const t = setup()
    t.client.start()
    const first = FakeWebSocket.last()
    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS)
    expect(first.closedWith).not.toBeNull()
    expect(t.events).toEqual(['closed'])
    await vi.advanceTimersByTimeAsync(5000)
    expect(FakeWebSocket.instances.length).toBe(2)
  })

  it('끊기면 이전 clientId로 재개를 요청하고 resumed를 onReady로 알린다', async () => {
    const t = setup()
    t.client.start()
    let ws = await openAndAuth()
    ws.recv({ type: 'welcome', clientId: 'c1' })
    ws.recv({ type: 'auth-result', authenticated: true })
    ws.fail()
    expect(last(t.statuses)).toBe('idle')
    expect(last(t.ids)).toBeNull()
    await vi.advanceTimersByTimeAsync(5000)
    ws = await openAndAuth()
    expect(ws.sent[0]).toEqual({ type: 'auth', accessToken: 'tok', resumeClientId: 'c1' })
    ws.recv({ type: 'welcome', clientId: 'c1', resumed: true })
    ws.recv({ type: 'auth-result', authenticated: true, resumed: true })
    expect(last(t.events)).toBe('ready:c1:true')
  })

  it('pong을 주는 서버에서 수신이 없으면 소켓을 버리고 바로 재연결한다', async () => {
    const t = setup()
    t.client.start()
    const ws = await openAndAuth()
    ws.recv({ type: 'welcome', clientId: 'c1' })
    ws.recv({ type: 'auth-result', authenticated: true })
    ws.recv({ type: 'pong' })
    FakeWebSocket.halfOpen = true
    await vi.advanceTimersByTimeAsync(IDLE_PING_MS + PONG_TIMEOUT_MS)
    expect(ws.closedWith).toBe(4000)
    expect(t.events).toContain('closed')
    await vi.advanceTimersByTimeAsync(5000)
    expect(FakeWebSocket.instances.length).toBe(2)
  })

  it('pong을 한 번도 안 준 서버(구 서버)는 수신이 없어도 닫지 않는다', async () => {
    const t = setup()
    t.client.start()
    const ws = await openAndAuth()
    ws.recv({ type: 'welcome', clientId: 'c1' })
    ws.recv({ type: 'auth-result', authenticated: true })
    await vi.advanceTimersByTimeAsync((IDLE_PING_MS + PONG_TIMEOUT_MS) * 3)
    expect(ws.closedWith).toBeNull()
    expect(t.events).not.toContain('closed')
  })

  it('중복 연결 사유로 닫히면 replaced, 방 안 정상 닫힘이면 gave-up — 재연결하지 않는다', async () => {
    const t = setup()
    t.client.start()
    let ws = await openAndAuth()
    ws.serverClose(1000, 'Duplicate connection')
    expect(last(t.statuses)).toBe('replaced')
    expect(last(t.events)).toBe('gaveUp')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeWebSocket.instances.length).toBe(1)

    t.client.restart()
    ws = await openAndAuth()
    ws.serverClose(1000)
    expect(last(t.statuses)).toBe('gave-up')
  })

  it('방 밖에서는 끊겨도 재연결하지 않고, restart는 재개 없이 새로 연다', async () => {
    const t = setup({ inRoom: false })
    t.client.start()
    let ws = await openAndAuth()
    ws.recv({ type: 'welcome', clientId: 'c1' })
    ws.recv({ type: 'auth-result', authenticated: true })
    ws.fail()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeWebSocket.instances.length).toBe(1)
    t.client.restart()
    ws = await openAndAuth()
    expect(ws.sent[0]).toEqual({ type: 'auth', accessToken: 'tok' })
    t.client.restart() // 연결이 살아 있으면 아무것도 안 함
    expect(FakeWebSocket.instances.length).toBe(2)
  })

  it('익명 재개 토큰: 받은 clientId로 재개를 요청하고 hasAnonResume이 참', async () => {
    const t = setup({ token: null })
    t.client.start()
    let ws = await openAndAuth()
    ws.recv({ type: 'welcome', clientId: 'a1' })
    ws.recv({ type: 'auth-result', authenticated: false, resumeToken: 'rt1' })
    expect(t.client.hasAnonResume()).toBe(true)
    ws.fail()
    expect(t.client.hasAnonResume()).toBe(true) // onClosed 안에서도 마지막 clientId 기준
    await vi.advanceTimersByTimeAsync(5000)
    ws = await openAndAuth()
    expect(ws.sent[0]).toEqual({ type: 'auth', resumeClientId: 'a1', resumeToken: 'rt1', resumeRoomId: 'r1' })
  })

  it('auth-required로 거부된 join은 auth-result 뒤 다시 보낸다', async () => {
    const t = setup()
    t.client.start()
    const ws = await openAndAuth()
    ws.recv({ type: 'welcome', clientId: 'c1' })
    await vi.advanceTimersByTimeAsync(AUTH_FALLBACK_MS) // 구 서버 fallback으로 먼저 ready
    ws.recv({ type: 'error', code: 'auth-required', rejectedType: 'join' })
    ws.recv({ type: 'auth-result', authenticated: true })
    expect(ws.sent.filter((m) => m.type === 'join')).toEqual([{ type: 'join', roomId: 'r1' }])
    expect(t.events.filter((e) => e.startsWith('msg:'))).toEqual([])
  })

  it('계정이 바뀌면 onIdentityLost 뒤 연결을 버리고 재개 없이 새로 연다. 같은 사용자 토큰 갱신은 재인증만', async () => {
    const t = setup()
    t.client.authChanged('INITIAL_SESSION', 'u1', 'tok')
    t.client.start()
    const ws = await openAndAuth()
    ws.recv({ type: 'welcome', clientId: 'c1' })
    ws.recv({ type: 'auth-result', authenticated: true })
    t.client.authChanged('TOKEN_REFRESHED', 'u1', 'tok2')
    expect(last(ws.sent)).toEqual({ type: 'auth', accessToken: 'tok2' })
    t.client.authChanged('SIGNED_IN', 'u2', 'tok3')
    expect(t.events.slice(-2)).toEqual(['identityLost:switched', 'closed'])
    expect(ws.closedWith).toBe(1000)
    const next = await openAndAuth()
    expect(next.sent[0]).toEqual({ type: 'auth', accessToken: 'tok' }) // resumeClientId 없음
  })

  it('pageHidden은 열린 연결을 1000으로 닫고, dispose 뒤에는 재연결·재시작하지 않는다', async () => {
    const t = setup()
    t.client.start()
    const ws = await openAndAuth()
    t.client.pageHidden()
    expect(ws.closedWith).toBe(1000)
    t.client.dispose()
    t.client.restart()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeWebSocket.instances.length).toBe(1)
    expect(t.client.isOpen()).toBe(false)
  })

  it('CONNECTING 중 dispose: 나중에 열리면 1000으로 닫고 이벤트·재연결이 더 없다 (StrictMode 이중 마운트)', async () => {
    const t = setup()
    t.client.start()
    const ws = FakeWebSocket.last()
    t.client.dispose()
    const before = { statuses: [...t.statuses], events: [...t.events] }
    ws.open()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ws.closedWith).toBe(1000)
    expect(ws.sent).toEqual([]) // auth도 보내지 않는다
    expect(t.statuses).toEqual(before.statuses)
    expect(t.events).toEqual(before.events)
    expect(FakeWebSocket.instances.length).toBe(1)
  })

  it('수신 없음으로 버린 소켓의 늦은 onclose는 새 연결을 건드리지 않는다', async () => {
    const t = setup()
    t.client.start()
    const old = await openAndAuth()
    old.recv({ type: 'welcome', clientId: 'c1' })
    old.recv({ type: 'auth-result', authenticated: true })
    old.recv({ type: 'pong' })
    FakeWebSocket.halfOpen = true
    await vi.advanceTimersByTimeAsync(IDLE_PING_MS + PONG_TIMEOUT_MS)
    expect(old.closedWith).toBe(4000)
    FakeWebSocket.halfOpen = false
    await vi.advanceTimersByTimeAsync(5000)
    const next = await openAndAuth()
    next.recv({ type: 'welcome', clientId: 'c1', resumed: true })
    next.recv({ type: 'auth-result', authenticated: true, resumed: true })
    const closedCount = t.events.filter((e) => e === 'closed').length
    const statusCount = t.statuses.length
    old.serverClose(1006) // 옛 소켓에 뒤늦게 닫힘이 온다 (핸들러는 이미 떼어 둠)
    expect(t.events.filter((e) => e === 'closed').length).toBe(closedCount)
    expect(t.statuses.length).toBe(statusCount)
    expect(t.client.isOpen()).toBe(true)
    await vi.advanceTimersByTimeAsync(IDLE_PING_MS - 1) // 재연결 예약도 없다(수신 없음 판정 전까지)
    expect(FakeWebSocket.instances.length).toBe(2)
  })
})
