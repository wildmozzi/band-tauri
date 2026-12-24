/**
 * 관객 PA 세션 — 가짜 엔진·가짜 시그널링으로 본다(설계 audience-pa-design 8절의 앱 쪽 시험): 구독 순서·거부 뒤 재시도, 방송 시작
 * (구독 → 적용 → offer)·유지·실제 정지, 엔진 재시작·피어 재접속 뒤 다시 적용, 내 조작의 메아리·2초 되돌리기, 연결이 바뀔 때.
 * 규칙 자체(순수 함수)는 paLogic.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MixBroadcaster, MixSource, type MixSourceDeps, type PeerConnectionLike } from './mixBridge'
import { PA_ACCESS_LOST_NOTICE, PA_ACK_TIMEOUT_MS, PA_MASTER, PA_RATE_LIMITED_NOTICE, PA_RATE_RETRY_MS, PA_RESUBSCRIBE_MS, PA_SEND_BURST, PA_START_WAIT_MS, PA_UNDELIVERED_NOTICE } from './paLogic'
import { PaSession } from './paSession'
import type { PaChannel } from './paView'

const flush = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve()
}
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const last = <T,>(list: T[]): T | undefined => list[list.length - 1]

const ch = (over: Partial<PaChannel> = {}) => ({ gain: 1, pan: 0, muted: false, ...over })

interface StateOver {
  epoch?: string
  rev?: number
  canControl?: boolean
  ackOp?: number
  master?: number
  channels?: Record<string, PaChannel>
  broadcaster?: string | null
}
/** 서버가 보내는 모양의 `pa-mix-state` */
const state = (o: StateOver = {}) => ({
  type: 'pa-mix-state',
  epoch: o.epoch ?? 'e1',
  rev: o.rev ?? 1,
  canControl: o.canControl ?? false,
  ackOp: o.ackOp ?? 0,
  master: { gain: o.master ?? 1 },
  channels: Object.entries(o.channels ?? { me: ch(), B: ch() }).map(([peerId, c]) => ({ peerId, ...c })),
  ...(o.canControl ? { broadcaster: o.broadcaster ?? null } : {}),
})
const rejected = (reason: string) => ({ type: 'error', code: 'pa-subscribe-rejected', reason, message: 'x' })

function setup() {
  const world = { open: true, paMonitor: false, failGain: 0, clock: 0 }
  /** 엔진 커맨드 순서대로 */
  const engineCalls: string[] = []
  const sent: Record<string, unknown>[] = []
  const engine = {
    setPaGain: async (peerId: string | null, gain: number, muted: boolean, pan?: number) => {
      if (world.failGain > 0) {
        world.failGain--
        throw 'engine-peer-unknown: x'
      }
      engineCalls.push(`gain:${peerId}:${gain}:${muted}:${pan}`)
    },
    setPaMaster: async (gain: number) => void engineCalls.push(`master:${gain}`),
    setPaMonitor: async (enabled: boolean) => void engineCalls.push(`monitor:${enabled}`),
    resetPa: async () => void engineCalls.push('reset'),
    stats: async () => ({ paMonitor: world.paMonitor }),
  }
  const pa = new PaSession(engine, { send: (p) => sent.push(p), isOpen: () => world.open }, { now: () => world.clock })
  const types = () => sent.map((m) => m.type)
  /** 연결하고 엔진을 띄워 descriptor를 보낸 연주자 */
  const performing = (id = 'me') => {
    pa.connected(id, false)
    pa.sessionSent('start-performing', undefined)
    pa.sessionSent('native-descriptor', undefined)
  }
  return { pa, world, engineCalls, sent, types, performing }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('구독 순서', () => {
  it('descriptor를 보내기 전에는 구독하지 않고(방송을 시작해도, room-state가 와도), 보낸 직후에 구독한다', async () => {
    const { pa, types } = setup()
    pa.connected('me', false)
    void pa.broadcastStarted()
    pa.roomState()
    expect(types()).toEqual([])
    pa.sessionSent('start-performing', undefined)
    expect(types()).toEqual([])
    // 특정 피어에게만 보낸 descriptor(회신)는 서버에 엔진을 알린 것이 아니다
    pa.sessionSent('native-descriptor', 'B')
    expect(types()).toEqual([])
    pa.sessionSent('native-descriptor', undefined)
    expect(types()).toEqual(['pa-mix-subscribe'])
  })

  it('방송 중이면 room-state(세션 재개·재연결)마다 다시 구독해 끊긴 사이 바뀐 값을 받는다', async () => {
    const { pa, types, performing, engineCalls } = setup()
    performing()
    void pa.broadcastStarted()
    pa.handleSignal(state({ rev: 3, channels: { me: ch(), B: ch({ gain: 0.5 }) } }))
    pa.engineChanged(['B'])
    await flush()
    // 유예 동안 죽은 소켓으로 간 변경(rev 4)은 받지 못했다 — 재개(같은 clientId) 뒤 room-state에서 다시 구독한다
    pa.connected('me', true)
    pa.roomState()
    expect(types()).toEqual(['pa-mix-subscribe', 'pa-mix-subscribe'])
    pa.handleSignal(state({ rev: 4, channels: { me: ch(), B: ch({ gain: 0.5, muted: true }) } }))
    await flush()
    expect(last(engineCalls)).toBe('gain:B:0.5:true:0')
  })

  it('서버 재시작(새 clientId): room-state에서는 구독하지 않고, 엔진을 다시 열어 descriptor를 보낸 뒤에 구독한다', () => {
    const { pa, types, performing } = setup()
    performing()
    void pa.broadcastStarted()
    expect(types()).toEqual(['pa-mix-subscribe'])
    pa.connected('me2', false)
    pa.roomState()
    expect(types()).toEqual(['pa-mix-subscribe'])
    pa.sessionSent('start-performing', undefined)
    pa.sessionSent('native-descriptor', undefined)
    expect(types()).toEqual(['pa-mix-subscribe', 'pa-mix-subscribe'])
  })

  it('엔진을 내렸다고 알린 뒤(native-leave)에는 다음 descriptor까지 구독하지 않는다', () => {
    const { pa, types, performing } = setup()
    performing()
    pa.sessionSent('native-leave', undefined)
    void pa.broadcastStarted()
    pa.roomState()
    expect(types()).toEqual([])
  })

  it('방송 중이 아닌데 room-state를 받으면, 해제를 서버에 전하지 못했을 때만 구독 해제를 보낸다', () => {
    const { pa, types, performing, world } = setup()
    performing()
    pa.roomState()
    expect(types()).toEqual([])
    void pa.broadcastStarted()
    // 소켓이 죽은 채 방송이 실제로 멈췄다(재연결 포기 등): 해제를 보낼 수 없다
    world.open = false
    pa.broadcastStopped()
    expect(types()).toEqual(['pa-mix-subscribe'])
    world.open = true
    pa.connected('me', true)
    pa.roomState()
    expect(types()).toEqual(['pa-mix-subscribe', 'pa-mix-unsubscribe'])
    pa.roomState()
    expect(types()).toHaveLength(2)
  })
})

describe('구독 거부(pa-subscribe-rejected)', () => {
  it('값이 없고 탭을 닫지 않는다 — 권한자의 화면 상태는 그대로다', () => {
    const { pa, performing } = setup()
    performing()
    pa.handleSignal({ type: 'pa-mix-access', canControl: true })
    pa.handleSignal(state({ canControl: true, rev: 5, master: 2 }))
    void pa.broadcastStarted()
    expect(pa.handleSignal(rejected('not-performing'))).toBe(true)
    expect(pa.getView()).toMatchObject({ canControl: true, rev: 5, master: 2 })
  })

  it('일부러 먼저 보낸 구독이 거부돼도, 엔진 재시작(descriptor) 뒤 다시 구독해 값을 받는다', async () => {
    const { pa, types, performing, engineCalls } = setup()
    performing()
    void pa.broadcastStarted()
    pa.handleSignal(rejected('engine-off'))
    await advance(PA_RESUBSCRIBE_MS * 2)
    expect(types()).toEqual(['pa-mix-subscribe']) // engine-off는 시간으로 다시 묻지 않는다
    pa.sessionSent('native-descriptor', undefined)
    expect(types()).toEqual(['pa-mix-subscribe', 'pa-mix-subscribe'])
    pa.handleSignal(state({ master: 0.5 }))
    await flush()
    expect(engineCalls).toContain('master:0.5')
  })

  it('not-broadcaster: 연주자 목록이 바뀔 때와 5초 뒤 한 번 다시 구독한다', async () => {
    const { pa, types, performing } = setup()
    performing()
    pa.performersChanged()
    void pa.broadcastStarted()
    expect(types()).toHaveLength(1)
    pa.handleSignal(rejected('not-broadcaster'))
    pa.performersChanged()
    expect(types()).toHaveLength(2)
    await advance(PA_RESUBSCRIBE_MS)
    expect(types()).toHaveLength(3)
    // 또 거부돼도 타이머로는 다시 하지 않는다(리뷰 #350 L2) — 연주자 목록이 바뀌면 다시 한다
    pa.handleSignal(rejected('not-broadcaster'))
    await advance(PA_RESUBSCRIBE_MS * 3)
    expect(types()).toHaveLength(3) // 5초 뒤는 한 번뿐
    pa.performersChanged()
    expect(types()).toHaveLength(4)
    // 받아들여지면 연주자 변경에 더 구독하지 않는다
    pa.handleSignal(state())
    pa.performersChanged()
    expect(types()).toHaveLength(4)
  })

  it('거부되면 방송 시작은 기다리지 않고 기본 믹스로 간다', async () => {
    const { pa, performing } = setup()
    performing()
    let started = false
    void pa.broadcastStarted().then(() => { started = true })
    pa.handleSignal(rejected('not-broadcaster'))
    await flush()
    expect(started).toBe(true)
  })
})

describe('방송 시작·유지·실제 정지', () => {
  it('시작: 구독 → 상태가 오면 엔진에 넣은 뒤 끝난다', async () => {
    const { pa, performing, engineCalls, types } = setup()
    performing()
    pa.engineChanged(['B'])
    let started = false
    void pa.broadcastStarted().then(() => { started = true })
    expect(types()).toEqual(['pa-mix-subscribe'])
    await advance(100)
    expect(started).toBe(false)
    pa.handleSignal(state({ master: 0.5, channels: { me: ch({ pan: 1 }), B: ch({ gain: 0.25, muted: true }) } }))
    await flush()
    expect(started).toBe(true)
    expect(engineCalls).toEqual(['master:0.5', 'gain:null:1:false:1', 'gain:B:0.25:true:0'])
  })

  it('300 ms 안에 오지 않으면 기본 믹스로 시작하고, 뒤에 온 값은 오는 대로 넣는다', async () => {
    const { pa, performing, engineCalls } = setup()
    performing()
    let started = false
    void pa.broadcastStarted().then(() => { started = true })
    await advance(PA_START_WAIT_MS - 1)
    expect(started).toBe(false)
    await advance(1)
    expect(started).toBe(true)
    expect(engineCalls).toEqual([])
    pa.handleSignal(state({ master: 0.5 }))
    await flush()
    expect(engineCalls).toContain('master:0.5')
  })

  it('권한자인 방송 담당은 값을 이미 갖고 있어 기다리지 않는다 — 그래도 다시 구독은 한다', async () => {
    const { pa, performing, types } = setup()
    performing()
    pa.handleSignal(state({ canControl: true }))
    let started = false
    void pa.broadcastStarted().then(() => { started = true })
    await flush()
    expect(started).toBe(true)
    expect(types()).toEqual(['pa-mix-subscribe'])
  })

  it('방송 유지 중(WS가 끊김): engine_reset_pa·pa-mix-unsubscribe가 나가지 않고 PA 값이 그대로다', async () => {
    const { pa, performing, engineCalls, types, world } = setup()
    performing()
    pa.engineChanged(['B'])
    void pa.broadcastStarted()
    pa.handleSignal(state({ channels: { me: ch(), B: ch({ gain: 0.5 }) } }))
    await flush()
    const before = [...engineCalls]
    // 끊겼다: isBroadcaster는 false가 되지만 방송 효과는 stop을 부르지 않는다(JoinLifecycle.holdsBroadcast) — PA 세션은 아무것도 모른다
    world.open = false
    pa.roomState()
    pa.performersChanged()
    pa.engineChanged(['B'])
    await advance(10_000)
    expect(engineCalls).toEqual(before)
    expect(types()).toEqual(['pa-mix-subscribe'])
    expect(pa.peerPa('B')).toEqual({ gain: 0.5, muted: false, pan: 0 })
    // 재개되면 다시 구독한다
    world.open = true
    pa.connected('me', true)
    pa.roomState()
    expect(types()).toEqual(['pa-mix-subscribe', 'pa-mix-subscribe'])
    expect(engineCalls).toEqual(before)
  })

  it('실제 정지: 구독을 풀고, 권한 없는 담당은 값을 버리고 엔진을 기본값으로 돌린다', async () => {
    const { pa, performing, engineCalls, types } = setup()
    performing()
    void pa.broadcastStarted()
    pa.handleSignal(state({ master: 0.5 }))
    await flush()
    pa.broadcastStopped()
    await flush()
    expect(types()).toEqual(['pa-mix-subscribe', 'pa-mix-unsubscribe'])
    expect(last(engineCalls)).toBe('reset')
    expect(pa.peerPa('B')).toBeNull()
    // 멈춘 뒤 늦게 온 구독자용 상태는 버린다
    pa.handleSignal(state({ rev: 2, master: 3 }))
    await flush()
    expect(last(engineCalls)).toBe('reset')
    // 이미 멈춘 방송을 또 멈춰도 아무 일도 없다
    pa.broadcastStopped()
    expect(types()).toHaveLength(2)
  })

  it('실제 정지: 권한자는 값을 계속 갖고 엔진에도 둔다(들어 볼 수 있어야 한다)', async () => {
    const { pa, performing, engineCalls } = setup()
    performing()
    pa.handleSignal(state({ canControl: true, master: 0.5 }))
    void pa.broadcastStarted()
    await flush()
    pa.broadcastStopped()
    await flush()
    expect(engineCalls).not.toContain('reset')
    expect(pa.getView()).toMatchObject({ canControl: true, master: 0.5 })
  })

  it('장치 재시작(정지 → 시작)에서 권한 없는 담당은 다시 구독해 받는다', async () => {
    const { pa, performing, engineCalls, types } = setup()
    performing()
    pa.engineChanged(['B'])
    void pa.broadcastStarted()
    pa.handleSignal(state({ channels: { me: ch(), B: ch({ gain: 0.5 }) } }))
    await flush()
    // 엔진이 다시 시작한다: 방송은 정지 → (새 descriptor) → 시작으로 지나간다
    pa.engineChanged([])
    pa.broadcastStopped()
    pa.sessionSent('native-descriptor', undefined)
    engineCalls.length = 0
    let started = false
    void pa.broadcastStarted().then(() => { started = true })
    expect(types()).toEqual(['pa-mix-subscribe', 'pa-mix-unsubscribe', 'pa-mix-subscribe'])
    pa.handleSignal(state({ channels: { me: ch(), B: ch({ gain: 0.5 }) } }))
    await flush()
    expect(started).toBe(true)
    // 피어가 다시 붙을 때 값을 같이 넘기고(engine_add_peer의 pa), 붙은 뒤에도 넣는다
    expect(pa.peerPa('B')).toEqual({ gain: 0.5, muted: false, pan: 0 })
    pa.engineChanged(['B'])
    await flush()
    expect(engineCalls).toContain('gain:B:0.5:false:0')
  })

  it('MixBroadcaster에 걸었을 때: 구독 → 엔진 적용 → offer 순서이고, 멈추면 구독 해제가 나간다', async () => {
    const { pa, performing, engineCalls, sent } = setup()
    performing()
    const log: string[] = []
    const deps: MixSourceDeps = {
      subscribe: async () => {},
      unsubscribe: async () => {},
      createGraph: async () => ({ stream: { getAudioTracks: () => [{}] } as unknown as MediaStream, push() {}, resume: async () => {}, close() {} }),
    } as unknown as MixSourceDeps
    const pc = () => ({
      connectionState: 'new', signalingState: 'stable', remoteDescription: null, onicecandidate: null, onconnectionstatechange: null,
      addTransceiver: () => ({}), createOffer: async () => ({ type: 'offer', sdp: 'v=0\r\n' }), setLocalDescription: async () => {},
      setRemoteDescription: async () => {}, addIceCandidate: async () => {}, close() {},
    }) as unknown as PeerConnectionLike
    const b = new MixBroadcaster(new MixSource(deps), (p) => {
      sent.push(p)
      log.push(p.type)
    }, undefined, { createPeerConnection: pc, onStart: () => pa.broadcastStarted(), onStop: () => pa.broadcastStopped() })

    const starting = b.start(['v1'])
    await advance(50)
    expect(sent.map((m) => m.type)).toEqual(['pa-mix-subscribe'])
    pa.handleSignal(state({ master: 0.5 }))
    engineCalls.push = ((orig) => (...items: string[]) => {
      log.push(...items)
      return orig(...items)
    })(engineCalls.push.bind(engineCalls))
    await starting
    await flush()
    expect(log).toEqual(['master:0.5', 'gain:null:1:false:0', 'offer'])
    b.stop()
    await flush()
    expect(last(sent.map((m) => m.type))).toBe('pa-mix-unsubscribe')
    expect(last(engineCalls)).toBe('reset')
    // 멈춘 방송을 또 멈춰도(퇴장·언마운트 정리) 한 번뿐이다
    b.stop()
    expect(sent.filter((m) => m.type === 'pa-mix-unsubscribe')).toHaveLength(1)
  })
})

describe('엔진 적용', () => {
  it('피어 재접속·실패한 적용은 그 피어가 다시 붙을 때 다시 넣는다', async () => {
    const { pa, performing, engineCalls, world } = setup()
    performing()
    void pa.broadcastStarted()
    world.failGain = 2 // 내 입력·B 모두 실패(그새 엔진이 멈춤 등)
    pa.engineChanged(['B'])
    pa.handleSignal(state({ channels: { me: ch(), B: ch({ gain: 0.5 }) } }))
    await flush()
    expect(engineCalls).toEqual(['master:1'])
    pa.engineChanged(['B'])
    await flush()
    expect(engineCalls).toEqual(['master:1', 'gain:null:1:false:0', 'gain:B:0.5:false:0'])
  })

  it('붙일 피어의 PA 값은 gain·pan을 모두 준다 — 받은 값이 없으면 null(엔진 기본값)', () => {
    const { pa, performing } = setup()
    performing()
    expect(pa.peerPa('B')).toBeNull()
    void pa.broadcastStarted()
    pa.handleSignal(state({ channels: { me: ch(), B: ch({ gain: 0.5, pan: -0.25, muted: true }) } }))
    expect(pa.peerPa('B')).toEqual({ gain: 0.5, muted: true, pan: -0.25 })
    expect(pa.peerPa('nobody')).toBeNull()
  })

  it('방을 나가면 값·권한을 버리고 엔진을 기본값으로 돌린다', async () => {
    const { pa, performing, engineCalls } = setup()
    performing()
    pa.handleSignal(state({ canControl: true, master: 2 }))
    pa.setListening(true)
    pa.leftRoom()
    await flush()
    expect(last(engineCalls)).toBe('reset')
    expect(pa.getView()).toMatchObject({ canControl: false, epoch: null, listening: false })
  })
})

describe('조작(권한자)', () => {
  function controller() {
    const s = setup()
    s.performing()
    s.pa.handleSignal({ type: 'pa-mix-access', canControl: true })
    s.pa.handleSignal(state({ canControl: true }))
    s.pa.engineChanged(['B'])
    return s
  }

  it('내 화면·엔진에 바로 넣고 서버에 바뀐 값만 보낸다', async () => {
    const { pa, sent, engineCalls } = controller()
    await flush()
    engineCalls.length = 0
    expect(pa.set('B', { gain: 0.5 })).toBe(true)
    await flush()
    expect(sent).toEqual([{ type: 'pa-mix-set', op: 1, target: { peerId: 'B' }, gain: 0.5 }])
    expect(engineCalls).toEqual(['gain:B:0.5:false:0'])
    expect(pa.getView()).toMatchObject({ channels: { B: { gain: 0.5 } }, lastOp: { B: 1 } })
    pa.set(PA_MASTER, { gain: 2 })
    expect(last(sent)).toEqual({ type: 'pa-mix-set', op: 2, target: 'master', gain: 2 })
  })

  it('채널마다 50 ms에 한 번, 마지막 값만 보낸다', async () => {
    const { pa, sent, world } = controller()
    pa.set('B', { gain: 0.9 })
    pa.set('B', { gain: 0.8 })
    pa.set('B', { pan: 0.5 })
    pa.set('B', { gain: 0.7 })
    expect(sent).toHaveLength(1)
    world.clock += 50
    await advance(50)
    expect(sent).toHaveLength(2)
    // 번호는 보내는 순서대로 붙는다
    expect(sent[1]).toEqual({ type: 'pa-mix-set', op: 2, target: { peerId: 'B' }, gain: 0.7, pan: 0.5 })
    expect(pa.getView().lastOp).toEqual({ B: 2 })
  })

  it('50 ms 자리를 기다리는 조작은 다른 채널의 확인(더 높은 ackOp)에 지워지지 않고 마지막 값이 나간다(리뷰 #350 M1)', async () => {
    const s = setup()
    s.performing()
    s.pa.handleSignal(state({ canControl: true, channels: { A: ch(), B: ch() } }))
    s.pa.engineChanged(['A', 'B'])
    const { pa, sent, world, engineCalls } = s
    pa.set('A', { gain: 0.5 }) // 바로 나간다
    world.clock += 10
    await advance(10)
    pa.set('A', { gain: 0.4 }) // 50 ms 자리 대기
    world.clock += 10
    await advance(10)
    pa.set('B', { gain: 0.5 }) // 바로 나간다
    expect(sent.map((m) => m.op)).toEqual([1, 2])
    // B의 메아리가 먼저 온다(서버의 A는 아직 0.5)
    pa.handleSignal(state({ canControl: true, rev: 3, ackOp: 2, channels: { A: ch({ gain: 0.5 }), B: ch({ gain: 0.5 }) } }))
    await flush()
    expect(pa.getView().channels.A.gain).toBe(0.4)
    expect(engineCalls.filter((c) => c.startsWith('gain:A'))).toEqual(['gain:A:1:false:0', 'gain:A:0.5:false:0', 'gain:A:0.4:false:0'])
    world.clock += 30
    await advance(30)
    expect(last(sent)).toEqual({ type: 'pa-mix-set', op: 3, target: { peerId: 'A' }, gain: 0.4 })
    pa.handleSignal(state({ canControl: true, rev: 4, ackOp: 3, channels: { A: ch({ gain: 0.4 }), B: ch({ gain: 0.5 }) } }))
    expect(pa.getView()).toMatchObject({ channels: { A: { gain: 0.4 } }, lastOp: {}, notice: null })
    // 확인됐으므로 2초 뒤에도 되돌리지 않는다
    await advance(PA_ACK_TIMEOUT_MS)
    expect(pa.getView()).toMatchObject({ channels: { A: { gain: 0.4 } }, notice: null })
  })

  it('보내지 못한 채 2초가 지나면(자리를 기다리는 동안 끊겼다) 되돌리고 알린다', async () => {
    const { pa, sent, world } = controller()
    pa.set('B', { gain: 0.9 })
    pa.set('B', { gain: 0.8 })
    world.open = false
    await advance(PA_ACK_TIMEOUT_MS + 100)
    expect(pa.getView()).toMatchObject({ channels: { B: { gain: 1 } }, lastOp: {}, notice: PA_UNDELIVERED_NOTICE })
    expect(sent.filter((m) => m.type === 'pa-mix-set').length).toBeLessThanOrEqual(2)
  })

  it('음소거 켬 → 끔 뒤 첫 조작의 메아리(ackOp 1)가 와도 화면·엔진이 "끔"을 유지하고, ackOp가 따라잡으면 서버 값을 따른다', async () => {
    const { pa, engineCalls, world } = controller()
    pa.set('B', { muted: true })
    world.clock += 60
    pa.set('B', { muted: false })
    await flush()
    engineCalls.length = 0
    pa.handleSignal(state({ canControl: true, rev: 2, ackOp: 1, channels: { me: ch({ gain: 0.5 }), B: ch({ muted: true }) } }))
    await flush()
    expect(pa.getView().channels.B.muted).toBe(false)
    // 다른 채널은 바로 적용된다
    expect(engineCalls).toEqual(['gain:null:0.5:false:0'])
    pa.handleSignal(state({ canControl: true, rev: 3, ackOp: 2, channels: { me: ch({ gain: 0.5 }), B: ch() } }))
    expect(pa.getView().lastOp).toEqual({})
    // 확인됐으므로 2초 뒤에 되돌리지 않는다
    await advance(PA_ACK_TIMEOUT_MS)
    expect(pa.getView().notice).toBeNull()
  })

  it('2초 안에 확인이 없으면 그 채널을 서버 값으로 되돌리고 알린다', async () => {
    const { pa, engineCalls } = controller()
    pa.set('B', { gain: 0.5 })
    await advance(PA_ACK_TIMEOUT_MS - 1)
    expect(pa.getView().channels.B.gain).toBe(0.5)
    await advance(1)
    expect(pa.getView()).toMatchObject({ channels: { B: { gain: 1 } }, lastOp: {}, notice: PA_UNDELIVERED_NOTICE })
    expect(last(engineCalls)).toBe('gain:B:1:false:0')
    pa.dismissNotice()
    expect(pa.getView().notice).toBeNull()
  })

  it('끊긴 동안과 권한이 없을 때는 조작을 받지 않는다 — "관객 소리 듣기"는 끊겨도 된다', async () => {
    const { pa, sent, world, engineCalls } = controller()
    world.open = false
    expect(pa.set('B', { gain: 0.5 })).toBe(false)
    expect(pa.reset()).toBe(false)
    expect(sent).toEqual([])
    pa.setListening(true)
    await flush()
    expect(last(engineCalls)).toBe('monitor:true')
    expect(pa.getView().listening).toBe(true)

    const viewer = setup()
    viewer.performing()
    expect(viewer.pa.set('B', { gain: 0.5 })).toBe(false)
    viewer.pa.setListening(true)
    expect(viewer.pa.getView().listening).toBe(false)
  })

  it('초기화: pa-mix-reset을 보내고 화면·엔진이 기본값이 된다', async () => {
    const { pa, sent, engineCalls } = controller()
    pa.handleSignal(state({ canControl: true, rev: 2, master: 2, channels: { me: ch(), B: ch({ gain: 0.5, muted: true }) } }))
    await flush()
    engineCalls.length = 0
    expect(pa.reset()).toBe(true)
    await flush()
    expect(sent).toEqual([{ type: 'pa-mix-reset', op: 1 }])
    expect(engineCalls).toEqual(['master:1', 'gain:B:1:false:0'])
    pa.handleSignal(state({ canControl: true, rev: 3, ackOp: 1 }))
    expect(pa.getView()).toMatchObject({ master: 1, lastOp: {} })
  })

  it('채널 넷과 전체 음량을 4초 동안 같이 움직여도 서버 버킷(초당 40, 순간 60)을 넘지 않고, 마지막 값이 모두 나간다(재리뷰 N1)', async () => {
    const s = setup()
    s.performing()
    const ids = ['A', 'B', 'C', 'D']
    const channels = Object.fromEntries(ids.map((id) => [id, ch()]))
    s.pa.handleSignal(state({ canControl: true, channels }))
    const { pa, sent, world } = s
    // 서버의 전용 버킷을 그대로 흉내 낸다: 넘치면 버린다(그리고 100 ms에 한 번만 알린다 — 여기서는 버린 수만 센다)
    let tokens = 60
    let dropped = 0
    let seen = 0
    const serve = (ms: number) => {
      tokens = Math.min(60, tokens + (ms * 40) / 1000)
      for (; seen < sent.length; seen++) {
        if (tokens >= 1) tokens -= 1
        else dropped++
      }
    }
    const targets = [...ids, PA_MASTER]
    const step = 10
    for (let t = 0; t < 4000; t += step) {
      // 확인이 오지 않으면 2초 뒤 되돌린다 — 서버가 받은 만큼 확인해 준다
      if (t % 500 === 0) pa.handleSignal(state({ canControl: true, rev: 2 + t, ackOp: sent.length, channels }))
      for (const key of targets) pa.set(key, { gain: 1 - t / 4000 })
      world.clock += step
      await advance(step)
      serve(step)
    }
    // 손을 뗀 뒤: 미뤄 둔 마지막 값이 모두 나간다
    for (let i = 0; i < 50; i++) {
      world.clock += step
      await advance(step)
      serve(step)
    }
    expect(dropped).toBe(0)
    // 처음의 여유분(PA_SEND_BURST)을 빼면 초당 32개 — 4.5초 동안 서버 한도(초당 40)보다 적다
    expect(sent.length).toBeLessThanOrEqual(PA_SEND_BURST + Math.ceil(4.5 * 32))
    expect(sent.length).toBeGreaterThan(100)
    const finalGain = 1 - 3990 / 4000
    for (const key of targets) {
      const mine = sent.filter((m) => (key === PA_MASTER ? m.target === PA_MASTER : (m.target as { peerId?: string }).peerId === key))
      expect(last(mine)!.gain).toBe(finalGain)
    }
    // 번호는 보낸 순서 그대로다
    expect(sent.map((m) => m.op)).toEqual(sent.map((_, i) => i + 1))
    expect(pa.getView().notice).toBeNull()
  })

  it('pa-rate-limited: 되돌리지 않고 마지막 값을 200 ms 뒤 한 번 더 보낸다', async () => {
    const { pa, sent } = controller()
    pa.set('B', { gain: 0.5 })
    pa.handleSignal({ type: 'error', code: 'pa-rate-limited', message: 'x' })
    pa.handleSignal({ type: 'error', code: 'pa-rate-limited', message: 'x' })
    expect(pa.getView().channels.B.gain).toBe(0.5)
    await advance(PA_RATE_RETRY_MS)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual({ type: 'pa-mix-set', op: 2, target: { peerId: 'B' }, gain: 0.5, pan: 0, muted: false })
  })

  it('pa-rate-limited: 늦게 전달된다고 알리고, 밀린 조작이 모두 확인되면 안내를 지운다', async () => {
    const { pa } = controller()
    pa.set('B', { gain: 0.5 })
    pa.handleSignal({ type: 'error', code: 'pa-rate-limited', message: 'x' })
    expect(pa.getView().notice).toBe(PA_RATE_LIMITED_NOTICE)
    // 끄는 동안에는 안내가 깜박이지 않는다
    pa.set('B', { gain: 0.4 })
    expect(pa.getView().notice).toBe(PA_RATE_LIMITED_NOTICE)
    await advance(PA_RATE_RETRY_MS)
    pa.handleSignal(state({ canControl: true, rev: 2, ackOp: 2, channels: { me: ch(), B: ch({ gain: 0.4 }) } }))
    expect(pa.getView()).toMatchObject({ notice: null, lastOp: {} })
  })

  it('갖고 있던 권한을 잃으면 탭이 닫힌 이유를 알리고(닫을 수 있다), 권한이 돌아오면 지운다 — 권한이 없던 사람에게는 알리지 않는다', () => {
    const { pa } = controller()
    pa.handleSignal({ type: 'error', code: 'pa-not-allowed', message: 'x' })
    expect(pa.getView()).toMatchObject({ canControl: false, channels: {}, notice: PA_ACCESS_LOST_NOTICE })
    pa.handleSignal({ type: 'pa-mix-access', canControl: true })
    expect(pa.getView().notice).toBeNull()
    pa.handleSignal({ type: 'pa-mix-access', canControl: false })
    pa.dismissNotice()
    expect(pa.getView().notice).toBeNull()
    const other = setup()
    other.performing()
    other.pa.handleSignal({ type: 'error', code: 'pa-not-allowed', message: 'x' })
    expect(other.pa.getView().notice).toBeNull()
  })

  it('pa-rate-limited: 서버가 버린 조작보다 높은 번호가 확인돼도 그 채널의 값을 다시 보낸다(리뷰 #350 M1)', async () => {
    const s = setup()
    s.performing()
    s.pa.handleSignal(state({ canControl: true, channels: { A: ch(), B: ch() } }))
    const { pa, sent } = s
    pa.set('A', { gain: 0.5 }) // op 1 — 서버가 버린다
    pa.set(PA_MASTER, { gain: 2 }) // op 2 — 통과한다
    pa.handleSignal({ type: 'error', code: 'pa-rate-limited', message: 'x' })
    pa.handleSignal(state({ canControl: true, rev: 2, ackOp: 2, master: 2, channels: { A: ch(), B: ch() } }))
    expect(pa.getView()).toMatchObject({ master: 2, channels: { A: { gain: 0.5 } } })
    await advance(PA_RATE_RETRY_MS)
    expect(sent.slice(2)).toEqual([
      { type: 'pa-mix-set', op: 3, target: { peerId: 'A' }, gain: 0.5, pan: 0, muted: false },
      { type: 'pa-mix-set', op: 4, target: PA_MASTER, gain: 2 },
    ])
    pa.handleSignal(state({ canControl: true, rev: 4, ackOp: 4, master: 2, channels: { A: ch({ gain: 0.5 }), B: ch() } }))
    expect(pa.getView().lastOp).toEqual({})
  })

  it('pa-invalid·pa-unknown-channel: 보낸 뒤 확인 안 된 조작을 서버 값으로 되돌린다', async () => {
    const { pa, world } = controller()
    pa.set('B', { gain: 0.5 })
    expect(pa.handleSignal({ type: 'error', code: 'pa-unknown-channel', message: 'x' })).toBe(true)
    expect(pa.getView()).toMatchObject({ channels: { B: { gain: 1 } }, lastOp: {} })
    world.clock += 50
    pa.set('B', { gain: 0.5 })
    expect(pa.handleSignal({ type: 'error', code: 'pa-invalid', message: 'x' })).toBe(true)
    expect(pa.getView().channels.B.gain).toBe(1)
    // 되돌린 조작의 2초 타이머는 남지 않는다
    await advance(PA_ACK_TIMEOUT_MS)
    expect(pa.getView().notice).toBeNull()
  })

  it('거부는 아직 보내지 않은 다른 채널의 값을 버리지 않는다 — 그 값은 제때 나간다(리뷰 #350 L5)', async () => {
    const { pa, sent, world } = controller()
    pa.set('me', { gain: 0.5 }) // 자리를 쓴다
    world.clock += 10
    pa.set('me', { gain: 0.6 }) // 50 ms 자리 대기
    pa.set('B', { gain: 0.5 }) // 바로 나간다 — 그 순간 B가 나갔다
    pa.handleSignal({ type: 'error', code: 'pa-unknown-channel', message: 'x' })
    expect(pa.getView()).toMatchObject({ channels: { B: { gain: 1 }, me: { gain: 0.6 } } })
    world.clock += 40
    await advance(40)
    expect(last(sent)).toEqual({ type: 'pa-mix-set', op: 3, target: { peerId: 'me' }, gain: 0.6 })
  })

  it('자리를 기다리는 동안 그 채널이 사라지면(연주자가 나갔다) 보내지 않는다', async () => {
    const { pa, sent, world } = controller()
    pa.set('B', { gain: 0.5 })
    pa.set('B', { gain: 0.6 })
    pa.handleSignal(state({ canControl: true, rev: 2, ackOp: 1, channels: { me: ch() } }))
    world.clock += 50
    await advance(50)
    expect(sent.filter((m) => m.type === 'pa-mix-set')).toHaveLength(1)
    await advance(PA_ACK_TIMEOUT_MS)
    expect(pa.getView()).toMatchObject({ lastOp: {}, notice: null })
  })

  it('pa-not-allowed·pa-mix-access false: 탭을 닫고(값을 버리고) 엔진을 기본값으로 돌린다', async () => {
    for (const lost of [{ type: 'error', code: 'pa-not-allowed', message: 'x' }, { type: 'pa-mix-access', canControl: false }]) {
      const { pa, engineCalls } = controller()
      pa.set('B', { gain: 0.5 })
      expect(pa.handleSignal(lost)).toBe(true)
      await flush()
      expect(pa.getView()).toMatchObject({ canControl: false, epoch: null, channels: {}, lastOp: {} })
      expect(last(engineCalls)).toBe('reset')
      // 되돌리기 타이머도 남지 않는다 — 안내는 탭이 닫힌 이유뿐이다
      await advance(PA_ACK_TIMEOUT_MS)
      expect(pa.getView().notice).toBe(PA_ACCESS_LOST_NOTICE)
    }
  })

  it('권한을 잃어도 방송 중이면 값은 계속 받아 엔진에 넣는다(화면에는 없다)', async () => {
    const { pa, engineCalls } = controller()
    void pa.broadcastStarted()
    pa.handleSignal({ type: 'pa-mix-access', canControl: false })
    pa.handleSignal(state({ rev: 2, master: 0.5 }))
    await flush()
    expect(engineCalls).not.toContain('reset')
    expect(last(engineCalls)).toBe('master:0.5')
    expect(pa.getView()).toMatchObject({ canControl: false, channels: {} })
  })

  it('새 연결(새 clientId)의 welcome 뒤 op가 1부터이고 기록이 비어 서버 값이 적용된다 — 세션 재개에서는 기록이 남는다', async () => {
    const { pa, sent } = controller()
    pa.set('B', { gain: 0.5 })
    pa.connected('me', true) // 재개: 그대로
    expect(pa.getView().lastOp).toEqual({ B: 1 })
    pa.connected('me2', false)
    expect(pa.getView().lastOp).toEqual({})
    pa.handleSignal(state({ canControl: true, rev: 9, ackOp: 0, channels: { me2: ch(), B: ch({ gain: 0.7 }) } }))
    expect(pa.getView().channels.B.gain).toBe(0.7)
    pa.set('B', { gain: 0.6 })
    expect(last(sent)).toMatchObject({ type: 'pa-mix-set', op: 1 })
    // 옛 연결의 되돌리기 타이머가 새 조작을 건드리지 않는다
    await advance(PA_ACK_TIMEOUT_MS - 1)
    expect(pa.getView().channels.B.gain).toBe(0.6)
  })

  it('확인 안 된 채널이 있어도 다른 epoch의 상태가 이긴다', () => {
    const { pa } = controller()
    pa.set('B', { gain: 0.5 })
    pa.handleSignal(state({ canControl: true, epoch: 'e2', rev: 1, channels: { me: ch(), B: ch({ gain: 0.3 }) } }))
    expect(pa.getView()).toMatchObject({ epoch: 'e2', channels: { B: { gain: 0.3 } }, lastOp: {} })
  })
})

describe('관객 소리 듣기', () => {
  it('화면이 뜰 때 엔진(engine_stats.paMonitor)에 표시를 맞춘다', async () => {
    const { pa, world, engineCalls } = setup()
    world.paMonitor = true
    pa.syncListening()
    await flush()
    expect(pa.getView().listening).toBe(true)
    // 표시만 맞춘다 — 엔진에 다시 명령하지 않는다
    expect(engineCalls).toEqual([])
    pa.setListening(false)
    await flush()
    expect(engineCalls).toEqual(['monitor:false'])
  })
})

describe('모르는 메시지', () => {
  it('PA가 아닌 메시지·에러는 처리하지 않는다', () => {
    const { pa } = setup()
    expect(pa.handleSignal({ type: 'room-state' })).toBe(false)
    expect(pa.handleSignal({ type: 'error', code: 'rate-limited' })).toBe(false)
    expect(pa.handleSignal({ type: 'pa-mix-state', epoch: 1 })).toBe(true) // 모양이 틀린 상태는 버린다
  })
})

describe('리뷰 #350 Low', () => {
  it('L1: 방송 중 권한을 잃으면 "관객 소리 듣기"를 끈다(값은 구독자로 엔진에 남는다)', async () => {
    const { pa, performing, engineCalls } = setup()
    performing()
    pa.engineChanged(['B'])
    void pa.broadcastStarted()
    pa.handleSignal(state({ canControl: true, channels: { me: ch(), B: ch({ gain: 0.5 }) } }))
    pa.setListening(true)
    await flush()
    expect(pa.getView().listening).toBe(true)
    pa.handleSignal({ type: 'pa-mix-access', canControl: false })
    await flush()
    expect(pa.getView()).toMatchObject({ canControl: false, listening: false })
    expect(last(engineCalls)).toBe('monitor:false')
    expect(engineCalls).not.toContain('reset')
    expect(pa.peerPa('B')).toEqual({ gain: 0.5, muted: false, pan: 0 })
  })

  it('L3: 재개가 아닌 새 연결에서 권한을 갖고 있었으면 room-state 뒤 한 번 물어, 거부되면 탭을 닫는다', async () => {
    const { pa, types } = setup()
    pa.connected('me', false)
    pa.roomState()
    expect(types()).toEqual([]) // 권한을 가진 적 없으면 묻지 않는다
    pa.handleSignal(state({ canControl: true }))
    // 세션 재개(같은 clientId)는 묻지 않는다
    pa.connected('me', true)
    pa.roomState()
    expect(types()).toEqual([])
    // 새 연결: 서버는 권한이 없어진 사람에게 아무것도 보내지 않는다
    pa.connected('me2', false)
    expect(pa.getView().canControl).toBe(true)
    pa.roomState()
    pa.roomState()
    expect(types()).toEqual(['pa-mix-get'])
    pa.handleSignal({ type: 'error', code: 'pa-not-allowed', message: 'x' })
    expect(pa.getView().canControl).toBe(false)
  })

  it('L3: 새 연결에서 서버가 먼저 상태를 보냈으면(권한이 그대로다) 묻지 않는다', () => {
    const { pa, types } = setup()
    pa.connected('me', false)
    pa.handleSignal(state({ canControl: true }))
    pa.connected('me2', false)
    pa.handleSignal(state({ canControl: true, epoch: 'e2' }))
    pa.roomState()
    expect(types()).toEqual([])
  })

  it('L4: 세션이 연결보다 늦게 만들어져도 내 채널이 엔진의 내 입력에 들어간다', async () => {
    const engineCalls: string[] = []
    const pa = new PaSession({
      setPaGain: async (peerId, gain, muted, pan) => void engineCalls.push(`gain:${peerId}:${gain}:${muted}:${pan}`),
      setPaMaster: async (gain) => void engineCalls.push(`master:${gain}`),
      setPaMonitor: async () => {},
      resetPa: async () => {},
      stats: async () => ({ paMonitor: false }),
    }, { send: () => {}, isOpen: () => true, selfId: () => 'me' })
    pa.handleSignal(state({ canControl: true, channels: { me: ch({ gain: 0.5 }), B: ch() } }))
    await flush()
    expect(engineCalls).toEqual(['master:1', 'gain:null:0.5:false:0'])
  })
})

describe('화면이 뜰 때 듣기 표시 맞춤', () => {
  it('엔진이 통계를 주지 않아도(null·옛 엔진) 오류 없이 그대로 둔다', async () => {
    const pa = new PaSession({
      setPaGain: async () => {},
      setPaMaster: async () => {},
      setPaMonitor: async () => {},
      resetPa: async () => {},
      stats: async () => null as unknown as { paMonitor: boolean },
    }, { send: () => {}, isOpen: () => true })
    pa.syncListening()
    await flush()
    expect(pa.getView().listening).toBe(false)
  })
})
