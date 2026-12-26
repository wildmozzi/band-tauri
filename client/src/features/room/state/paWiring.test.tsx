// @vitest-environment jsdom
// 관객 PA(P2-30)가 RoomProvider에 붙었을 때: 진짜 관객 PA 세션(가짜 엔진)에 Provider가 일을 알리는 길을 본다 —
// 스토어 미러, descriptor 뒤 구독, 실제 방송 시작·유지(WS 끊김)·정지, 구독 거부, 개인 믹서와 분리, 퇴장.
// 세션 자체의 규칙은 native/paSession.test.ts·paLogic.test.ts.
import { act, cleanup, render } from '@testing-library/react'
import { useContext, useEffect } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignalPayload } from './useSignaling'

const h = await vi.hoisted(async () => {
  const { createFakePerformSession } = await import('../../../native/testing/fakePerformSession')
  return {
    session: createFakePerformSession(),
    /** RoomProvider가 연주 세션에 넘긴 환경(send·peerPa) */
    env: null as null | { send(p: Record<string, unknown> & { type: string }): void; peerPa?(peerId: string): unknown },
    signaling: {
      handlers: null as null | { onMessage(p: SignalPayload): void; onReady(id: string, resumed: boolean): void; onClosed(): void },
      send: vi.fn(),
      open: true,
    },
    /** 엔진 PA 커맨드 순서대로 */
    engine: [] as string[],
    /** 가짜 방송: 진짜처럼 실제 시작·정지에만 알린다 */
    broadcast: { active: false, starts: 0, stops: 0 },
  }
})

vi.mock('../../auth', () => ({ useAuth: () => ({ user: null }), isSigningOutHere: () => false, profilePhotoOf: () => '' }))
vi.mock('../../settings', () => {
  const settings = { setEngineInUse: () => {}, issues: [], stopTest: async () => {}, config: {} }
  return { useAudioSettings: () => settings }
})
vi.mock('../../../native/updaterGate', () => ({ setUpdaterInRoom: () => {} }))
vi.mock('../../../native/useNativeSession', () => ({
  useNativeSession: (env: NonNullable<typeof h.env>) => {
    h.env = env
    return { session: h.session }
  },
}))
vi.mock('../../../native/runtimeLoader', async () => {
  const { PaSession } = await import('../../../native/paSession')
  return {
    createMixBridge: (_send: unknown, _count: unknown, hooks: { onStart?: () => unknown; onStop?: () => void }) => ({
      mixSource: { invalidate() {}, resume() {} },
      broadcaster: {
        start: async () => {
          if (h.broadcast.active) return
          h.broadcast.active = true
          h.broadcast.starts++
          await hooks.onStart?.()
        },
        stop: () => {
          if (!h.broadcast.active) return
          h.broadcast.active = false
          h.broadcast.stops++
          hooks.onStop?.()
        },
        syncViewers() {},
        hasPeer: () => false,
      },
    }),
    createPaSession: (host: ConstructorParameters<typeof PaSession>[1]) => {
      const pa = new PaSession({
        setPaGain: async (peerId, gain, muted, pan) => void h.engine.push(`gain:${peerId}:${gain}:${muted}:${pan}`),
        setPaMaster: async (gain) => void h.engine.push(`master:${gain}`),
        setPaMonitor: async (enabled) => void h.engine.push(`monitor:${enabled}`),
        resetPa: async () => void h.engine.push('reset'),
        stats: async () => ({ paMonitor: false }),
      }, host)
      return () => pa
    },
  }
})
vi.mock('./useSignaling', async (importOriginal) => {
  const { useRef } = await import('react')
  return {
    ...(await importOriginal<object>()),
    useSignaling: (handlers: NonNullable<typeof h.signaling.handlers>) => {
      h.signaling.handlers = handlers
      const clientIdRef = useRef<string | null>('me')
      return { clientIdRef, send: h.signaling.send, isOpen: () => h.signaling.open, authenticated: null, restart: () => {}, hasAnonResume: () => false }
    },
  }
})

import { createQueryWrapper } from '../../../shared/test/queryWrapper'
import { RoomProvider } from './RoomProvider'
import { RoomRuntimeContext, type RoomActions } from './roomHooks'
import type { RoomSessionStore } from './roomSessionStore'

let store: RoomSessionStore
let actions: RoomActions
function Grab() {
  const rt = useContext(RoomRuntimeContext)!
  useEffect(() => {
    store = rt.store
    actions = rt.actions
  }, [rt])
  return null
}

const flush = () => act(async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve()
})
const message = (p: SignalPayload) => act(() => h.signaling.handlers!.onMessage(p))
const last = <T,>(list: T[]): T | undefined => list[list.length - 1]
const sentTypes = () => h.signaling.send.mock.calls.map(([p]) => (p as { type: string }).type).filter((t) => t.startsWith('pa-'))
const ch = (gain = 1, muted = false, pan = 0) => ({ gain, muted, pan })
const paState = (o: { rev?: number; canControl?: boolean; master?: number; channels?: Record<string, ReturnType<typeof ch>>; ackOp?: number } = {}) => ({
  type: 'pa-mix-state',
  epoch: 'e1',
  rev: o.rev ?? 1,
  canControl: o.canControl ?? false,
  ackOp: o.ackOp ?? 0,
  master: { gain: o.master ?? 1 },
  channels: Object.entries(o.channels ?? { me: ch(), a: ch() }).map(([peerId, c]) => ({ peerId, ...c })),
  ...(o.canControl ? { broadcaster: null } : {}),
})
const roomState = { type: 'room-state', peerIds: ['a', 'v'], participants: [{ oderId: 'a', isPerforming: true, instrument: 'bass' }], isHost: false }

/** 방에 들어가 연주를 시작한다(엔진이 뜨고 descriptor를 보냈다) — 연주자 a보다 id가 앞서지 않으므로 방장일 때만 방송 담당이다 */
async function perform(isHost: boolean) {
  act(() => {
    h.signaling.handlers!.onReady('me', false)
    // 진짜 시그널링은 연결되면 스토어에 내 clientId를 적는다(여기서는 가짜라 직접)
    store.patch('connection', { clientId: 'me', signalStatus: 'connected' })
    actions.joinRoom('r1', isHost)
  })
  message({ ...roomState, isHost })
  act(() => h.session.set({ phase: 'running', instrument: 'guitar', sessionId: 'me', stats: { peers: [{ peerId: 'a', level: 0 }], inputLevel: 0 } }))
  act(() => {
    h.env!.send({ type: 'start-performing', instrument: 'guitar' })
    h.env!.send({ type: 'native-descriptor', descriptor: {} })
  })
  await flush()
}

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  h.signaling.send.mockClear()
  h.signaling.open = true
  h.engine.length = 0
  Object.assign(h.broadcast, { active: false, starts: 0, stops: 0 })
  h.session.set({ phase: 'idle', instrument: null, stats: null })
  render(
    <MemoryRouter>
      <RoomProvider>
        <Grab />
      </RoomProvider>
    </MemoryRouter>,
    { wrapper: createQueryWrapper().wrapper },
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('관객 PA — RoomProvider 연결', () => {
  it('권한자: 서버가 준 상태가 스토어 pa 슬라이스에 미러되고, 조작이 서버·엔진으로 나간다', async () => {
    act(() => actions.joinRoom('r1', true))
    message({ ...roomState, isHost: true })
    expect(store.getSnapshot().pa.canControl).toBe(false)
    message({ type: 'pa-mix-access', canControl: true })
    message(paState({ canControl: true, rev: 3, master: 0.5, channels: { a: ch(0.5, true) } }))
    expect(store.getSnapshot().pa).toMatchObject({ canControl: true, epoch: 'e1', rev: 3, master: 0.5, channels: { a: { gain: 0.5, muted: true } } })
    act(() => void actions.pa()!.set('a', { gain: 2 }))
    expect(h.signaling.send).toHaveBeenLastCalledWith({ type: 'pa-mix-set', op: 1, target: { peerId: 'a' }, gain: 2 })
    expect(store.getSnapshot().pa).toMatchObject({ channels: { a: { gain: 2 } }, lastOp: { a: 1 } })
  })

  it('방송 담당: descriptor를 보낸 뒤 방송 시작에서 구독하고, 받은 값을 엔진에 넣는다 — 권한이 없으면 화면(스토어)에는 없다', async () => {
    await perform(true)
    expect(store.getSnapshot().derived.isBroadcaster).toBe(true)
    expect(h.broadcast.starts).toBe(1)
    expect(sentTypes()).toEqual(['pa-mix-subscribe'])
    message(paState({ master: 0.5, channels: { me: ch(), a: ch(0.25, true, -1) } }))
    await flush()
    expect(h.engine).toEqual(['master:0.5', 'gain:null:1:false:0', 'gain:a:0.25:true:-1'])
    expect(store.getSnapshot().pa).toMatchObject({ canControl: false, epoch: null, channels: {} })
    // 피어를 (다시) 붙일 때 같이 넘길 값: gain과 pan 모두
    expect(h.env!.peerPa!('a')).toEqual({ gain: 0.25, muted: true, pan: -1 })
    expect(h.env!.peerPa!('nobody')).toBeNull()
  })

  it('방송 담당이 아닌 연주자는 구독하지 않는다', async () => {
    await perform(false)
    expect(store.getSnapshot().derived.isBroadcaster).toBe(false)
    expect(sentTypes()).toEqual([])
    expect(h.engine).toEqual([])
  })

  it('방송 유지 중(WS가 끊겨 isBroadcaster가 false): 방송도 PA도 멈추지 않고, 재개 뒤 room-state에서 다시 구독한다', async () => {
    await perform(true)
    message(paState({ channels: { me: ch(), a: ch(0.5) } }))
    await flush()
    const engineBefore = [...h.engine]
    // 끊김: 시그널링이 clientId를 비운다 → isBroadcaster=false
    act(() => {
      h.signaling.open = false
      h.signaling.handlers!.onClosed()
      store.patch('connection', { clientId: null, signalStatus: 'connecting' })
    })
    await flush()
    expect(store.getSnapshot().derived.isBroadcaster).toBe(false)
    expect(h.broadcast.stops).toBe(0)
    expect(h.engine).toEqual(engineBefore)
    expect(sentTypes()).toEqual(['pa-mix-subscribe'])
    // 같은 clientId로 재개
    act(() => {
      h.signaling.open = true
      store.patch('connection', { clientId: 'me', signalStatus: 'connected' })
      h.signaling.handlers!.onReady('me', true)
    })
    message({ ...roomState, isHost: true })
    await flush()
    expect(h.broadcast.stops).toBe(0)
    expect(sentTypes()).toEqual(['pa-mix-subscribe', 'pa-mix-subscribe'])
    expect(h.engine).toEqual(engineBefore)
  })

  it('연주를 멈추면(실제 방송 정지) 구독을 풀고 엔진 PA를 기본값으로 돌린다', async () => {
    await perform(true)
    message(paState({ master: 0.5 }))
    await flush()
    await act(async () => {
      await actions.stopPerforming()
    })
    await flush()
    expect(h.broadcast.stops).toBe(1)
    expect(sentTypes()).toEqual(['pa-mix-subscribe', 'pa-mix-unsubscribe'])
    expect(last(h.engine)).toBe('reset')
  })

  it('구독 거부(pa-subscribe-rejected)는 권한자의 탭을 닫지 않고, 연주자 목록이 바뀌면 다시 구독한다', async () => {
    await perform(true)
    message({ type: 'pa-mix-access', canControl: true })
    message(paState({ canControl: true, rev: 2 }))
    message({ type: 'error', code: 'pa-subscribe-rejected', reason: 'not-broadcaster', message: 'x' })
    expect(store.getSnapshot().pa).toMatchObject({ canControl: true, rev: 2 })
    expect(store.getSnapshot().derived.isBroadcaster).toBe(true)
    h.signaling.send.mockClear()
    message({ type: 'participant-left', oderId: 'v' })
    expect(sentTypes()).toEqual(['pa-mix-subscribe'])
    // 권한 거부는 탭을 닫는다
    message({ type: 'error', code: 'pa-not-allowed', message: 'x' })
    expect(store.getSnapshot().pa.canControl).toBe(false)
  })

  it('개인 믹서 조작(피어 음량·좌우·음소거, 전체 음량, 모니터링)은 pa-mix-set·engine_set_pa_*를 부르지 않는다', async () => {
    await perform(true)
    message({ type: 'pa-mix-access', canControl: true })
    message(paState({ canControl: true }))
    await flush()
    h.engine.length = 0
    h.signaling.send.mockClear()
    const pa = store.getSnapshot().pa
    act(() => {
      actions.setMixVolume('a', 0.2)
      actions.setMixPan('a', -1)
      actions.setMixMuted('a', true)
      actions.setMasterVolume(0.3)
      actions.toggleMasterMute()
      actions.setMonitor(true, 0.5)
    })
    await flush()
    expect(h.engine).toEqual([])
    expect(sentTypes()).toEqual([])
    expect(store.getSnapshot().pa).toBe(pa)
  })

  it('방을 나가면 pa 슬라이스를 비우고 엔진 PA를 기본값으로 돌린다 — 재연결에서는 비우지 않는다', async () => {
    act(() => actions.joinRoom('r1', true))
    message({ ...roomState, isHost: true })
    message(paState({ canControl: true, rev: 5, master: 2 }))
    act(() => {
      h.signaling.handlers!.onClosed()
      h.signaling.handlers!.onReady('me', true)
    })
    expect(store.getSnapshot().pa).toMatchObject({ canControl: true, rev: 5 })
    act(() => actions.leaveRoom())
    await flush()
    expect(store.getSnapshot().pa).toMatchObject({ canControl: false, epoch: null, master: 1, channels: {} })
    expect(last(h.engine)).toBe('reset')
  })
})
