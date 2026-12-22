// JoinLifecycle 단위 시험 (#308 H3) — React·WebSocket 없이 진짜 스토어 + 가짜 host.
// reconnect.test.tsx(실제 useSignaling + RoomProvider)의 입장·재입장·재연결 시나리오를 이벤트 순서로 고정한다.
// 연결 수명(예산·백오프·ping)은 useSignaling의 것이라 여기서는 그 결과 이벤트(ready·closed·gaveUp)만 넣는다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rooms = vi.hoisted(() => ({ remembered: [] as [string, string][] }))
vi.mock('../../rooms', async (original) => ({
  ...(await original<typeof import('../../rooms')>()),
  rememberRoomPassword: (roomId: string, password: string) => void rooms.remembered.push([roomId, password]),
}))

import { createFakePerformSession, FAKE_PERFORM_IDLE_STATE, type FakePerformSession } from '../../../native/testing/fakePerformSession'
import { createJoinLifecycle, type JoinLifecycle, type JoinLifecycleHost } from './joinLifecycle'
import { initialRoomState, RoomSessionStore } from './roomSessionStore'
import { MAX_BUSY_RETRIES, reduceRoomSignal, type RoomEffect } from './signalReducer'
import type { SignalPayload, SignalStatus } from './useSignaling'

interface Rig {
  store: RoomSessionStore
  lifecycle: JoinLifecycle
  session: FakePerformSession
  sent: SignalPayload[]
  /** host가 받은 호출(방송·관람·믹서·시그널링 다시 열기)과 세션 호출을 순서대로 */
  calls: string[]
  /** 리듀서가 돌려준 효과 중 Provider가 실행할 것(입장 쪽이 아닌 것) */
  otherEffects: RoomEffect[]
  env: { open: boolean; userId: string | null; anonResume: boolean; wasBroadcaster: boolean; hasViewer: boolean }
  /** RoomProvider의 메시지 분배와 같은 순서: 사라짐 확인의 답 → 리듀서 → 스토어 → 효과 */
  recv(p: SignalPayload): void
  joins(): SignalPayload[]
  count(call: string): number
  setStatus(status: SignalStatus): void
}

function rig(): Rig {
  const store = new RoomSessionStore(initialRoomState())
  const session = createFakePerformSession()
  const sent: SignalPayload[] = []
  const calls: string[] = []
  const otherEffects: RoomEffect[] = []
  const env = { open: true, userId: 'u1' as string | null, anonResume: false, wasBroadcaster: false, hasViewer: false }
  vi.spyOn(session, 'welcome').mockImplementation(async (id, resumed) => void calls.push(`welcome:${id}:${resumed}`))
  vi.spyOn(session, 'connectionLost').mockImplementation(() => void calls.push('connectionLost'))
  vi.spyOn(session, 'stop').mockImplementation(async (opts) => void calls.push(`stop:${opts?.notify}`))
  vi.spyOn(session, 'clearError').mockImplementation(() => void calls.push('clearError'))
  const host: JoinLifecycleHost = {
    send: (p) => void sent.push(p),
    isOpen: () => env.open,
    restartSignaling: () => void calls.push('restartSignaling'),
    userId: () => env.userId,
    canResume: () => !!env.userId || env.anonResume,
    wasBroadcaster: () => env.wasBroadcaster,
    session: () => session,
    stopBroadcast: () => void calls.push('stopBroadcast'),
    closeViewers: () => void calls.push('closeViewers'),
    hasViewer: () => env.hasViewer,
    resetRoomMedia: () => void calls.push('resetRoomMedia'),
  }
  const lifecycle = createJoinLifecycle(store, host)
  const recv = (p: SignalPayload) => {
    if (lifecycle.handleGoneCheckReply(p)) return
    const result = reduceRoomSignal(store.getSnapshot(), p, {
      selfId: store.getSnapshot().connection.clientId,
      ...lifecycle.signalContext(p),
      now: () => 0,
      random: () => 0.5,
      makeChatId: (sender, ts) => `${sender}-${ts}`,
    })
    store.update(result.patch)
    for (const e of result.effects) {
      if (!lifecycle.runEffect(e)) otherEffects.push(e)
    }
  }
  return {
    store, lifecycle, session, sent, calls, otherEffects, env, recv,
    joins: () => sent.filter((m) => m.type === 'join'),
    count: (call) => calls.filter((c) => c === call).length,
    setStatus: (signalStatus) => store.patch('connection', { signalStatus }),
  }
}

const ROOM_STATE: SignalPayload = { type: 'room-state', peerIds: ['c1'], participants: [], isHost: false }
const conn = (r: Rig) => r.store.getSnapshot().connection
const last = <T,>(items: T[]): T | undefined => items[items.length - 1]

/** 첫 연결이 ready(c1)가 되고 r1에 들어가 서버 확인(room-state)까지 받은 상태 */
function entered(password?: string): Rig {
  const r = rig()
  r.store.patch('connection', { signalStatus: 'connected', clientId: 'c1' })
  r.lifecycle.ready('c1', false)
  r.lifecycle.join('r1', false, password)
  r.recv(ROOM_STATE)
  return r
}

/** 끊김: 시그널링은 clientId를 먼저 비우고 onClosed를 부른다 */
function drop(r: Rig) {
  r.store.patch('connection', { signalStatus: 'error', clientId: null })
  r.lifecycle.closed()
}

/** 재연결된 연결이 ready가 됨 */
function reconnect(r: Rig, id: string, resumed: boolean) {
  r.store.patch('connection', { signalStatus: 'connected', clientId: id })
  r.lifecycle.ready(id, resumed)
}

beforeEach(() => {
  vi.useFakeTimers()
  rooms.remembered.length = 0
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('입장', () => {
  it('연결이 없으면 보내지 않고 안내만 남긴다', () => {
    const r = rig()
    r.env.open = false
    r.lifecycle.join('r1')
    expect(r.sent).toEqual([])
    expect(conn(r)).toMatchObject({ currentRoomId: null, joinFeedback: '시그널링 서버에 연결 중입니다. 잠시 후 다시 시도해주세요.' })
  })

  it('join 1회(isRejoin 없음) — 방·방장·비밀번호를 싣고, 서버 확인(room-state)에서 입력한 비밀번호를 기억한다', () => {
    const r = rig()
    r.lifecycle.join('r1', true, 'pw')
    expect(r.sent).toEqual([{ type: 'join', roomId: 'r1', nickname: '', isHost: true, userId: 'u1', password: 'pw' }])
    expect(conn(r)).toMatchObject({ currentRoomId: 'r1', roomJoined: false, isRoomHost: true, joinFeedback: '룸 입장 시도 중...' })
    r.recv(ROOM_STATE)
    expect(conn(r)).toMatchObject({ roomJoined: true, joinError: null })
    expect(rooms.remembered).toEqual([['r1', 'pw']])
  })

  it('첫 연결에서 ready 전에 입장하면 join은 1회뿐이다 (ready에서 rejoin을 덧보내지 않는다)', () => {
    const r = rig()
    r.lifecycle.join('r1')
    r.lifecycle.ready('c1', false)
    expect(r.joins()).toHaveLength(1)
    expect(r.calls).toEqual(['welcome:c1:false'])
  })

  it('새 입장은 앞 방의 음소거(마스터·내 입력)와 앞 세션이 끝난 이유 안내를 내린다', () => {
    const r = rig()
    r.store.patch('mixer', { masterMuted: true })
    r.store.patch('local', { sessionEnded: 'signed-out' })
    r.session.set({ inputMuted: true })
    const unmute = vi.spyOn(r.session, 'setInputMuted')
    r.lifecycle.join('r1')
    expect(r.store.getSnapshot().mixer.masterMuted).toBe(false)
    expect(r.store.getSnapshot().local.sessionEnded).toBeNull()
    expect(unmute).toHaveBeenCalledWith(false)
  })

  it('비밀번호 제출: 그 비밀번호로 join을 다시 보낸다 — 방 밖이거나 빈 값이면 아무것도 하지 않는다', () => {
    const r = rig()
    r.lifecycle.submitPassword('pw')
    expect(r.sent).toEqual([])
    r.lifecycle.join('r1')
    r.recv({ type: 'error', code: 'password-required', roomId: 'r1' })
    expect(conn(r).joinError?.code).toBe('password-required')
    r.lifecycle.submitPassword('')
    expect(r.joins()).toHaveLength(1)
    r.lifecycle.submitPassword('pw')
    expect(r.joins()[1]).toMatchObject({ roomId: 'r1', password: 'pw' })
    expect(conn(r)).toMatchObject({ joinError: null, joinFeedback: '룸 입장 시도 중...' })
  })

  it('틀린 비밀번호는 재연결용 사본에서도 지운다 — 다음 join에 싣지 않는다', () => {
    const r = rig()
    r.lifecycle.join('r1', false, 'bad')
    r.recv({ type: 'error', code: 'password-invalid', roomId: 'r1' })
    expect(r.otherEffects).toContainEqual({ type: 'forget-password', roomId: 'r1' })
    r.lifecycle.retryJoin()
    expect(r.joins()[1]).not.toHaveProperty('password')
  })

  it('수동 재시도: 같은 조건으로 join, 연결이 없으면 안내만', () => {
    const r = rig()
    r.lifecycle.retryJoin()
    expect(r.sent).toEqual([])
    r.lifecycle.join('r1', false, 'pw')
    r.recv({ type: 'error', code: 'room-full', roomId: 'r1' })
    r.lifecycle.retryJoin()
    expect(r.joins()).toHaveLength(2)
    expect(r.joins()[1]).toMatchObject({ roomId: 'r1', password: 'pw' })
    expect(conn(r).joinError).toBeNull()
    r.env.open = false
    r.lifecycle.retryJoin()
    expect(r.joins()).toHaveLength(2)
    expect(conn(r).joinFeedback).toBe('시그널링 서버에 연결 중입니다. 잠시 후 다시 시도해주세요.')
  })

  it('같은 폴백 알림은 입장마다 한 번 — 퇴장·새 입장 뒤에는 다시 알린다', () => {
    const r = entered()
    expect(r.lifecycle.fallbackNoticeOnce('기본 장치로 시작')).toBe('기본 장치로 시작')
    expect(r.lifecycle.fallbackNoticeOnce('기본 장치로 시작')).toBeNull()
    expect(r.lifecycle.fallbackNoticeOnce(null)).toBeNull()
    r.lifecycle.leave()
    r.lifecycle.join('r1')
    expect(r.lifecycle.fallbackNoticeOnce('기본 장치로 시작')).toBe('기본 장치로 시작')
  })
})

describe('일시 오류 자동 재시도 (password-busy·room-unavailable)', () => {
  const busy: SignalPayload = { type: 'error', code: 'password-busy', roomId: 'r1', retryAfterMs: 1000 }

  it('서버가 준 간격 뒤 같은 조건으로 join을 다시 보내고, 횟수를 다 쓰면 멈춘다', () => {
    const r = rig()
    r.lifecycle.join('r1', false, 'pw')
    for (let i = 0; i < MAX_BUSY_RETRIES; i++) {
      r.recv(busy)
      expect(conn(r).joinError).toMatchObject({ code: 'password-busy', autoRetry: true })
      vi.advanceTimersByTime(1000)
      expect(r.joins()).toHaveLength(2 + i)
    }
    expect(r.joins()[MAX_BUSY_RETRIES]).toMatchObject({ roomId: 'r1', password: 'pw' })
    r.recv(busy)
    expect(conn(r).joinError).toMatchObject({ autoRetry: false })
    vi.advanceTimersByTime(60_000)
    expect(r.joins()).toHaveLength(1 + MAX_BUSY_RETRIES)
  })

  it('수동 재시도는 자동 재시도 횟수를 처음부터 다시 쓴다 (#189 리뷰 L-6)', () => {
    const r = rig()
    r.lifecycle.join('r1')
    for (let i = 0; i <= MAX_BUSY_RETRIES; i++) {
      r.recv(busy)
      vi.advanceTimersByTime(1000)
    }
    expect(conn(r).joinError).toMatchObject({ autoRetry: false })
    r.lifecycle.retryJoin()
    r.recv(busy)
    expect(conn(r).joinError).toMatchObject({ autoRetry: true })
  })

  it('예약된 재시도는 그사이 방을 나갔거나 연결이 없으면 보내지 않고, dispose 뒤에는 돌지 않는다', () => {
    const r = rig()
    r.lifecycle.join('r1')
    r.recv(busy)
    r.lifecycle.leave()
    vi.advanceTimersByTime(5000)
    expect(r.joins()).toHaveLength(1)

    r.lifecycle.join('r2')
    r.recv({ ...busy, roomId: 'r2' })
    r.env.open = false
    vi.advanceTimersByTime(5000)
    expect(r.joins()).toHaveLength(2)

    r.env.open = true
    r.recv({ ...busy, roomId: 'r2' })
    r.lifecycle.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('입장이 확인되면(room-state) 예약과 횟수를 지운다', () => {
    const r = rig()
    r.lifecycle.join('r1')
    r.recv(busy)
    r.recv(ROOM_STATE)
    expect(vi.getTimerCount()).toBe(0)
    expect(r.lifecycle.signalContext({ type: 'x' }).busyRetryCount).toBe(0)
  })
})

describe('재연결', () => {
  it('방 안에서 끊겼다 돌아오면 rejoin 1회(isRejoin, 같은 비밀번호) — 엔진은 멈추지 않고 welcome만 받는다', () => {
    const r = entered('pw')
    drop(r)
    expect(r.calls).toContain('connectionLost')
    expect(conn(r).peers).toEqual([])
    reconnect(r, 'c1', true)
    expect(r.joins()).toHaveLength(2)
    expect(r.joins()[1]).toEqual({ type: 'join', roomId: 'r1', nickname: '', isHost: false, userId: 'u1', password: 'pw', isRejoin: true })
    expect(r.calls.filter((c) => c.startsWith('stop'))).toEqual([])
    expect(last(r.calls)).toBe('welcome:c1:true')
  })

  it('서버 유예가 지나 새 clientId를 받아도(resumed:false) 재입장은 1회, 세션에는 새 id를 넘긴다', () => {
    const r = entered()
    drop(r)
    reconnect(r, 'c2', false)
    expect(r.joins()).toHaveLength(2)
    expect(r.joins()[1]).toMatchObject({ isRejoin: true })
    expect(last(r.calls)).toBe('welcome:c2:false')
  })

  it('방 밖에서 끊긴 연결이 돌아오면 join을 보내지 않는다', () => {
    const r = rig()
    r.lifecycle.ready('c1', false)
    drop(r)
    reconnect(r, 'c2', false)
    expect(r.joins()).toEqual([])
  })

  it('재입장 응답을 기다리는 동안만 rejoining이다 — room-state가 오면 푼다', () => {
    const r = entered()
    expect(r.lifecycle.signalContext({ type: 'x' }).rejoining).toBe(false)
    drop(r)
    reconnect(r, 'c1', true)
    expect(r.lifecycle.signalContext({ type: 'x' }).rejoining).toBe(true)
    r.recv(ROOM_STATE)
    expect(r.lifecycle.signalContext({ type: 'x' }).rejoining).toBe(false)
  })

  it('재개 직후 room-state 하나에서만 내 연주 상태를 서버와 맞춘다 (#180 리뷰 M-1)', () => {
    const r = entered()
    drop(r)
    reconnect(r, 'c1', true)
    expect(r.lifecycle.signalContext({ type: 'chat' }).verifySelfPerforming).toBe(true)
    expect(r.lifecycle.signalContext(ROOM_STATE).verifySelfPerforming).toBe(true)
    expect(r.lifecycle.signalContext(ROOM_STATE).verifySelfPerforming).toBe(false)
    // 재개가 아닌 재입장은 보지 않는다
    drop(r)
    reconnect(r, 'c2', false)
    expect(r.lifecycle.signalContext(ROOM_STATE).verifySelfPerforming).toBe(false)
  })

  it('재입장이 거부되면(자리를 잃음) 재연결 뒤 거부로 표시하고 엔진·방송·관람을 멈춘다', () => {
    const r = entered()
    drop(r)
    reconnect(r, 'c2', false)
    r.recv({ type: 'error', code: 'password-required', roomId: 'r1' })
    expect(conn(r).joinError).toMatchObject({ code: 'password-required', afterReconnect: true })
    expect(r.otherEffects).toEqual(expect.arrayContaining([{ type: 'stop-broadcast' }, { type: 'stop-session' }]))
    expect(r.lifecycle.signalContext({ type: 'x' }).rejoining).toBe(false)
  })

  it('재입장 중 방 조회가 잠깐 실패하면(room-unavailable) 화면을 두고 rejoin 그대로 다시 보낸다 (#189 리뷰 H-1)', () => {
    const r = entered()
    drop(r)
    reconnect(r, 'c1', true)
    r.recv({ type: 'error', code: 'room-unavailable', roomId: 'r1', retryAfterMs: 1000 })
    expect(conn(r)).toMatchObject({ roomJoined: true, joinError: null })
    vi.advanceTimersByTime(1000)
    expect(r.joins()).toHaveLength(3)
    expect(r.joins()[2]).toMatchObject({ isRejoin: true })
  })
})

describe('끊긴 동안 관람 수신·방송 유지 (P2-18, #195)', () => {
  it('재개할 수 있는 관람자는 수신을 유지하고, 같은 id로 재개되면 닫지 않는다', () => {
    const r = entered()
    r.env.hasViewer = true
    drop(r)
    reconnect(r, 'c1', true)
    expect(r.count('closeViewers')).toBe(0)
  })

  it('유지해 두었어도 새 id로 돌아오면(재개 실패) 닫는다', () => {
    const r = entered()
    r.env.hasViewer = true
    drop(r)
    expect(r.count('closeViewers')).toBe(0)
    reconnect(r, 'c2', false)
    expect(r.count('closeViewers')).toBe(1)
  })

  it('재개 수단이 없으면(익명, 재개 토큰 없음) 끊길 때 바로 닫고, 토큰이 있으면 유지한다', () => {
    const r = entered()
    r.env.hasViewer = true
    r.env.userId = null
    drop(r)
    expect(r.count('closeViewers')).toBe(1)

    const anon = entered()
    anon.env.hasViewer = true
    anon.env.userId = null
    anon.env.anonResume = true
    drop(anon)
    expect(anon.count('closeViewers')).toBe(0)
  })

  /** 내가 방송 담당(연주 중, 혼자 연주자)인 방 */
  function broadcasting(): Rig {
    const r = entered()
    r.store.patch('connection', { peers: ['v1'] })
    r.store.update({ perform: { ...FAKE_PERFORM_IDLE_STATE, phase: 'running', instrument: 'guitar' } })
    expect(r.store.getSnapshot().derived.isBroadcaster).toBe(true)
    r.env.wasBroadcaster = true
    return r
  }

  it('방송 담당은 끊겨도 방송과 관람자 목록을 유지하고, 같은 id로 재개되면 멈추지 않는다', () => {
    const r = broadcasting()
    drop(r)
    expect(r.lifecycle.holdsBroadcast()).toBe(true)
    expect(conn(r).peers).toEqual(['v1'])
    reconnect(r, 'c1', true)
    expect(r.lifecycle.holdsBroadcast()).toBe(false)
    expect(r.count('stopBroadcast')).toBe(0)
  })

  it('새 id로 돌아오면 방송을 멈추기만 한다 — 다시 offer는 엔진 재시작 뒤 방송 효과가 한다 (#195 리뷰 L-1)', () => {
    const r = broadcasting()
    drop(r)
    reconnect(r, 'c2', false)
    expect(r.count('stopBroadcast')).toBe(1)
    expect(r.lifecycle.holdsBroadcast()).toBe(false)
  })

  it('같은 id로 재개돼도 그사이 연주가 멈췄으면(담당이 아님) 방송을 멈춘다', () => {
    const r = broadcasting()
    drop(r)
    r.store.update({ perform: FAKE_PERFORM_IDLE_STATE })
    reconnect(r, 'c1', true)
    expect(r.count('stopBroadcast')).toBe(1)
  })

  it('연주 중단은 유지해 둔 방송을 놓는다', () => {
    const r = broadcasting()
    drop(r)
    r.lifecycle.dropBroadcastHold()
    expect(r.lifecycle.holdsBroadcast()).toBe(false)
    reconnect(r, 'c1', true)
    expect(r.count('stopBroadcast')).toBe(0)
  })

  it('방송 담당이 아니면 끊길 때 관람자 목록을 비운다', () => {
    const r = entered()
    r.store.patch('connection', { peers: ['v1'] })
    drop(r)
    expect(r.lifecycle.holdsBroadcast()).toBe(false)
    expect(conn(r).peers).toEqual([])
  })
})

describe('포기·밀려남 뒤 다시 입장 (P1-15b)', () => {
  /** 방 안에서 끊긴 뒤 재연결 예산을 넘겨 포기(또는 밀려남) */
  function gaveUp(status: SignalStatus = 'gave-up'): Rig {
    const r = entered('pw')
    r.env.hasViewer = true
    drop(r)
    r.setStatus(status)
    r.env.open = false
    r.lifecycle.gaveUp()
    return r
  }

  it('포기: 엔진을 알림 없이 멈추고 방송·관람 수신을 닫는다 — 방 id는 남는다', () => {
    const r = gaveUp()
    expect(r.calls.slice(-3)).toEqual(['stopBroadcast', 'closeViewers', 'stop:false'])
    expect(conn(r).currentRoomId).toBe('r1')
  })

  it('다시 입장: 방 안 상태를 비우고 시그널링을 다시 열어, ready에서 일반 입장 join 1회(isRejoin 없음, 비밀번호 그대로)', () => {
    const r = gaveUp()
    r.store.update({ roster: { a: { peerId: 'a', instrument: 'guitar', nickname: 'A', isHost: false } } })
    r.lifecycle.reenter()
    expect(r.count('restartSignaling')).toBe(1)
    expect(conn(r)).toMatchObject({ currentRoomId: 'r1', peers: [], roomJoined: false, joinError: null, joinFeedback: '룸 입장 시도 중...' })
    expect(r.store.getSnapshot().roster).toEqual({})
    expect(r.joins()).toHaveLength(1)
    r.env.open = true
    reconnect(r, 'c9', false)
    expect(r.joins()).toHaveLength(2)
    expect(r.joins()[1]).toEqual({ type: 'join', roomId: 'r1', nickname: '', isHost: false, userId: 'u1', password: 'pw' })
    // 일반 입장이라 거부돼도 "재연결 뒤 거부"가 아니다
    expect(r.lifecycle.signalContext({ type: 'x' }).rejoining).toBe(false)
  })

  it('연결 전에 다시 입장을 두 번 눌러도, 그 연결이 또 끊겨도 join은 ready마다 1회·일반 입장이다', () => {
    const r = gaveUp()
    r.lifecycle.reenter()
    r.lifecycle.reenter()
    // 다시 입장으로 연 연결이 ready 전에 끊김: 일반 입장 그대로 (rejoin으로 바꾸지 않는다)
    drop(r)
    r.setStatus('connecting')
    r.env.open = true
    reconnect(r, 'c9', false)
    expect(r.joins()).toHaveLength(2)
    expect(r.joins()[1]).not.toHaveProperty('isRejoin')
  })

  it('포기·밀려남 상태가 아니면 다시 입장은 아무것도 하지 않는다', () => {
    const r = entered()
    r.lifecycle.reenter()
    drop(r)
    r.lifecycle.reenter()
    expect(r.count('restartSignaling')).toBe(0)
    expect(conn(r).roomJoined).toBe(true)
  })

  it('밀려난(replaced) 뒤에도 같은 길로 다시 입장한다', () => {
    const r = gaveUp('replaced')
    r.lifecycle.reenter()
    r.env.open = true
    reconnect(r, 'c9', false)
    expect(r.joins()).toHaveLength(2)
    expect(r.joins()[1]).not.toHaveProperty('isRejoin')
  })
})

describe('퇴장', () => {
  it('leave를 보내고 엔진·방송·관람·믹서를 정리하고 방 상태를 비운 뒤, 시그널링이 없으면 다시 열게 한다', () => {
    const r = entered('pw')
    r.store.update({ chat: [{ id: 'x', peerId: 'a', nickname: 'A', message: 'hi', timestamp: 1 }], miniPlayer: { active: true } })
    r.calls.length = 0
    r.lifecycle.leave()
    expect(last(r.sent)).toEqual({ type: 'leave' })
    expect(r.calls).toEqual(['stopBroadcast', 'stop:false', 'clearError', 'closeViewers', 'resetRoomMedia', 'restartSignaling'])
    const s = r.store.getSnapshot()
    expect(s.connection).toMatchObject({ currentRoomId: null, roomJoined: false, joinError: null, isRoomHost: false, peers: [], joinFeedback: '' })
    expect(s.chat).toEqual([])
    expect(s.miniPlayer.active).toBe(false)
    // 비밀번호 사본도 비운다: 다음 방 join에 싣지 않는다
    r.lifecycle.join('r2')
    expect(last(r.joins())).not.toHaveProperty('password')
  })

  it('이미 나왔으면 leave를 다시 보내지 않고 연결만 살려 둔다', () => {
    const r = entered()
    r.lifecycle.leave()
    const sent = r.sent.length
    r.calls.length = 0
    r.lifecycle.leave()
    expect(r.sent).toHaveLength(sent)
    expect(r.calls).toEqual(['restartSignaling'])
  })

  it('재연결 대기 중 나가면 돌아온 연결에 rejoin을 보내지 않고, 다른 방에 들어가면 그 방 join만 1회 (P1-15b 리뷰 M-2)', () => {
    const r = entered()
    drop(r)
    r.lifecycle.leave()
    reconnect(r, 'c2', false)
    expect(r.joins()).toHaveLength(1)
    r.lifecycle.join('r2')
    expect(r.joins()).toHaveLength(2)
    expect(r.joins()[1]).toMatchObject({ roomId: 'r2' })
    expect(r.joins()[1]).not.toHaveProperty('isRejoin')
  })

  it('나간 뒤 늦게 온 room-state는 방 밖에 입장 완료 상태를 남기지 않는다', () => {
    const r = entered()
    r.lifecycle.leave()
    r.recv(ROOM_STATE)
    expect(conn(r)).toMatchObject({ currentRoomId: null, roomJoined: false })
  })
})

describe('방 조회가 "없음"이라고 할 때 (P2-34 ①)', () => {
  const unavailable: SignalPayload = { type: 'error', code: 'room-unavailable', roomId: 'r1', retryAfterMs: 1000 }
  const notFound: SignalPayload = { type: 'error', code: 'room-not-found' }

  it('바로 떠나지 않고 rejoin으로 묻는다 — 기다리는 동안 또 불러도 다시 보내지 않고, room-state면 세션을 그대로 둔다', () => {
    const r = entered()
    r.lifecycle.confirmGone('r1')
    expect(r.joins()).toHaveLength(2)
    expect(r.joins()[1]).toMatchObject({ roomId: 'r1', isRejoin: true })
    r.lifecycle.confirmGone('r1')
    expect(r.joins()).toHaveLength(2)
    r.recv(ROOM_STATE)
    expect(r.sent.some((m) => m.type === 'leave')).toBe(false)
    expect(conn(r)).toMatchObject({ currentRoomId: 'r1', roomJoined: true })
    // 확인이 끝났다: 늦게 온 room-not-found는 이 확인의 답이 아니라 입장 거부로만 다룬다
    r.recv(notFound)
    expect(conn(r)).toMatchObject({ currentRoomId: 'r1', joinError: { code: 'room-not-found' } })
  })

  it('다른 방 id는 무시한다', () => {
    const r = entered()
    r.lifecycle.confirmGone('other')
    expect(r.joins()).toHaveLength(1)
  })

  it('서버도 room-not-found로 답하면 떠난다', () => {
    const r = entered()
    r.lifecycle.confirmGone('r1')
    r.recv(notFound)
    expect(r.sent.filter((m) => m.type === 'leave')).toHaveLength(1)
    expect(conn(r)).toMatchObject({ currentRoomId: null, joinError: null })
  })

  it('서버의 방 조회가 잠깐 실패하면(room-unavailable) 화면을 바꾸지 않고 다시 묻는다', () => {
    const r = entered()
    r.lifecycle.confirmGone('r1')
    r.recv(unavailable)
    expect(conn(r)).toMatchObject({ currentRoomId: 'r1', roomJoined: true, joinError: null })
    vi.advanceTimersByTime(2000)
    expect(r.joins()).toHaveLength(3)
    expect(r.joins()[2]).toMatchObject({ isRejoin: true })
    r.recv(notFound)
    expect(conn(r).currentRoomId).toBeNull()
  })

  it('재시도를 다 써도 살아 있는 세션은 그대로 두고, 다음 "없음"은 다시 묻는다 (#293 리뷰 L-2)', () => {
    const r = entered()
    r.lifecycle.confirmGone('r1')
    for (let i = 0; i <= MAX_BUSY_RETRIES; i++) {
      r.recv(unavailable)
      vi.advanceTimersByTime(2000)
    }
    expect(r.joins()).toHaveLength(2 + MAX_BUSY_RETRIES)
    expect(conn(r)).toMatchObject({ currentRoomId: 'r1', roomJoined: true, joinError: null })
    expect(r.sent.some((m) => m.type === 'leave')).toBe(false)
    expect(r.lifecycle.signalContext({ type: 'x' })).toMatchObject({ rejoining: false, busyRetryCount: 0 })
    r.lifecycle.confirmGone('r1')
    expect(r.joins()).toHaveLength(3 + MAX_BUSY_RETRIES)
    r.recv(ROOM_STATE)
    expect(conn(r)).toMatchObject({ currentRoomId: 'r1', roomJoined: true, joinError: null })
  })

  it('다른 답(password-busy 소진)으로 끝나도 확인 상태를 풀고 오류 화면을 띄우지 않는다', () => {
    const r = entered()
    r.lifecycle.confirmGone('r1')
    for (let i = 0; i <= MAX_BUSY_RETRIES; i++) {
      r.recv({ type: 'error', code: 'password-busy', roomId: 'r1', retryAfterMs: 500 })
      vi.advanceTimersByTime(1000)
    }
    expect(conn(r)).toMatchObject({ currentRoomId: 'r1', roomJoined: true, joinError: null })
    const n = r.joins().length
    r.lifecycle.confirmGone('r1')
    expect(r.joins()).toHaveLength(n + 1)
  })

  it('재연결 중이면 따로 보내지 않고 ready 때의 rejoin 답으로 정한다', () => {
    const r = entered()
    drop(r)
    r.env.open = false
    r.lifecycle.confirmGone('r1')
    expect(r.joins()).toHaveLength(1)
    r.env.open = true
    reconnect(r, 'c1', true)
    expect(r.joins()).toHaveLength(2)
    r.recv(notFound)
    expect(conn(r).currentRoomId).toBeNull()
  })

  it('보낸 뒤 끊기면 그 답은 재연결 rejoin이 받고, 그 rejoin의 일시 오류는 평소대로(재연결 재시도) 다룬다', () => {
    const r = entered()
    r.lifecycle.confirmGone('r1')
    drop(r)
    reconnect(r, 'c1', true)
    r.recv(unavailable)
    // 평소 처리(리듀서)가 재시도를 예약했다 — 화면은 그대로
    expect(conn(r)).toMatchObject({ roomJoined: true, joinError: null })
    vi.advanceTimersByTime(2000)
    expect(last(r.joins())).toMatchObject({ isRejoin: true })
    r.recv(notFound)
    expect(conn(r).currentRoomId).toBeNull()
  })

  it('포기했거나 밀려났으면 서버에 물을 길이 없으므로 바로 떠난다, 포기하면 기다리던 확인도 푼다', () => {
    for (const status of ['gave-up', 'replaced'] as const) {
      const r = entered()
      r.setStatus(status)
      r.lifecycle.confirmGone('r1')
      expect(conn(r).currentRoomId).toBeNull()
      expect(r.joins()).toHaveLength(1)
    }
    const r = entered()
    r.lifecycle.confirmGone('r1')
    drop(r)
    r.lifecycle.gaveUp()
    r.setStatus('gave-up')
    // 확인이 풀렸으므로 다시 부르면 처리한다(바로 떠남)
    r.lifecycle.confirmGone('r1')
    expect(conn(r).currentRoomId).toBeNull()
  })
})
