import { describe, expect, it, vi } from 'vitest'
import { engineStatsFixture, metronomeStatsFixture } from './testing/engineStats'
import type { EngineConfig, EngineStats, LocalDescriptor, MetronomeConfig, PeerPa, PeerStats, RelayConfig, RelayStats } from './engineApi'
import type { BackingEngine } from './backingEngine'
import type { BackingHttp } from './backingSession'
import { DEFAULT_ENGINE_CONFIG } from './engineConfig'
import {
  DESCRIPTOR_INVALID_MESSAGE,
  DEVICE_RECOVERING_MESSAGE,
  DEVICE_RESET_RECOVERING_MESSAGE,
  isEngineDescriptorErrorCode,
  performErrorFromCode,
} from './performSignals'
import {
  DEVICE_LOST_FAILED_MESSAGE,
  DEVICE_LOST_REPEAT_MESSAGE,
  DEVICE_RECOVERED_DEFAULT_MESSAGE,
  DEVICE_RECOVERED_MESSAGE,
  DEVICE_RESET_RECOVERED_MESSAGE,
  DEVICE_RESET_REPEAT_MESSAGE,
  DEVICE_RESET_FAILED_MESSAGE,
  KEY_CONFLICT_MESSAGE,
  KEY_CONFLICT_REPEAT_MESSAGE,
} from './performMessages'
import { deviceResetFailedMessage } from './deviceRecovery'
import {
  PerformSession,
  type EngineBackend,
  type PerformSessionOptions,
  type SignalOut,
} from './performSession'

const desc = (ssrc: number): LocalDescriptor => ({ ssrc, key: `k${ssrc}`, candidates: [{ kind: 'lan', addr: '10.0.0.1:5000' }] })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const last = <T,>(a: T[]): T => a[a.length - 1]
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const stats = (running: boolean): EngineStats => engineStatsFixture({ running, estLatencyMs: 10 })

class FakeEngine implements EngineBackend {
  calls: string[] = []
  active = 0
  maxActive = 0
  /** 다음 start를 수동으로 끝내고 싶으면 true */
  holdStart = false
  /** 통계 응답을 붙잡는다(느린 engine_stats, #214 리뷰 L4) — `releaseStats`로 푼다 */
  holdStats = false
  releaseStats: (() => void) | null = null
  private release: (() => void) | null = null
  peerStats: PeerStats[] = []
  startFail: string | null = null
  /** 다음 start n번을 실패시킨다(장치 분실 재시작 시험) */
  startFailures = 0
  startConfigs: EngineConfig[] = []
  deviceLost = false
  deviceReset = false
  streamFailed = false
  addPeerFailures = 0
  running = false
  ssrc = 1
  statsRunning = true
  relayConfigs: RelayConfig[] = []
  relayFail: string | null = null
  relayStats: RelayStats | null = null

  private async track<T>(name: string, fn: () => Promise<T>): Promise<T> {
    this.calls.push(name)
    this.active++
    this.maxActive = Math.max(this.maxActive, this.active)
    try {
      return await fn()
    } finally {
      this.active--
    }
  }
  finishStart() {
    this.release?.()
  }
  start(config: EngineConfig, peerId: string) {
    return this.track(`start:${peerId}`, async () => {
      this.startConfigs.push(config)
      if (this.holdStart) await new Promise<void>((r) => { this.release = r })
      if (this.startFail) throw this.startFail
      if (this.startFailures > 0) {
        this.startFailures--
        throw 'device not found'
      }
      if (this.running) throw 'already running'
      this.running = true
      return desc(this.ssrc++)
    })
  }
  stop() {
    return this.track('stop', async () => {
      this.running = false
      return null
    })
  }
  /** 피어별 마지막 entryLeadMs(진단 3-3) */
  entryLeads = new Map<string, number | null | undefined>()
  /** 피어별 마지막 관객 PA 처음 값(P2-30) */
  peerPas = new Map<string, PeerPa | null | undefined>()
  addPeer(peerId: string, _descriptor?: LocalDescriptor, entryLeadMs?: number | null, pa?: PeerPa | null) {
    this.entryLeads.set(peerId, entryLeadMs)
    this.peerPas.set(peerId, pa)
    return this.track(`add:${peerId}`, async () => {
      if (this.addPeerFailures > 0) {
        this.addPeerFailures--
        throw 'bind race'
      }
      return null
    })
  }
  removePeer(peerId: string) {
    return this.track(`remove:${peerId}`, async () => null)
  }
  setRelay(relay: RelayConfig | null) {
    return this.track(`relay:${relay ? `${relay.addr}:${relay.token.slice(0, 4)}` : 'null'}`, async () => {
      if (relay) this.relayConfigs.push(relay)
      if (this.relayFail) throw this.relayFail
      return null
    })
  }
  setPeerGain(peerId: string, gain: number, muted: boolean, pan?: number) {
    return this.track(`gain:${peerId}:${gain}:${muted}:${pan}`, async () => null)
  }
  setInputMuted(muted: boolean) {
    return this.track(`mute:${muted}`, async () => null)
  }
  setMonitor(enabled: boolean, gain: number) {
    return this.track(`monitor:${enabled}:${gain}`, async () => null)
  }
  setMasterGain(gain: number) {
    return this.track(`master:${gain}`, async () => null)
  }
  metronomeConfigs: MetronomeConfig[] = []
  /** true면 다음 setMetronome 응답을 releaseMetro()까지 늦춘다 */
  holdMetro = false
  releaseMetro: () => void = () => {}
  setMetronome(c: MetronomeConfig) {
    return this.track(`metro:${c.running}:${c.refPeerId ?? 'self'}`, async () => {
      if (this.holdMetro) {
        this.holdMetro = false
        await new Promise<void>((r) => { this.releaseMetro = r })
      }
      this.metronomeConfigs.push(c)
      // 엔진처럼 bars는 있을 때만 싣는다
      return { running: c.running, bpm: c.bpm, beatsPerBar: c.beatsPerBar, startUs: c.startUs ?? 777_000, refPeerId: c.refPeerId ?? null, ...(c.bars ? { bars: c.bars } : {}), ...(c.beatUnit === 8 ? { beatUnit: 8 as const } : {}) }
    })
  }
  /** 통계의 메트로놈 조각(P2-29: finished) */
  metroStats: EngineStats['metronome'] = metronomeStatsFixture()
  stats() {
    return this.track('stats', async () => {
      if (this.holdStats) await new Promise<void>((r) => { this.releaseStats = r })
      return { ...stats(this.statsRunning), relay: this.relayStats, peers: this.peerStats, deviceLost: this.deviceLost, deviceReset: this.deviceReset, streamFailed: this.streamFailed, metronome: this.metroStats }
    })
  }
}

function setup(opts: { others?: string[]; opts?: PerformSessionOptions } = {}) {
  const engine = new FakeEngine()
  const clock = { now: 0 }
  const sent: SignalOut[] = []
  const env = { selfId: 'me' as string | null, roomId: 'room' as string | null, others: opts.others ?? [], pa: {} as Record<string, PeerPa> }
  const session = new PerformSession(engine, {
    send: (p) => sent.push(p),
    getSelfId: () => env.selfId,
    getRoomId: () => env.roomId,
    getOtherPerformers: () => env.others,
    peerPa: (peerId) => env.pa[peerId] ?? null,
  }, { retryDelaysMs: [5, 5, 5], reconnectTimeoutMs: 30, deadStatsThreshold: 2, relayRetryMs: 20, now: () => clock.now, deviceRecoveryDelaysMs: [5, 5], deviceResetRetryDelaysMs: [5, 5, 5], deviceNoticeMs: 200, ...opts.opts })
  const start = (config: EngineConfig = DEFAULT_ENGINE_CONFIG) => session.start({ instrument: 'guitar', config, nickname: 'n', isHost: false })
  const types = () => sent.map((m) => m.type + ('to' in m ? `>${m.to}` : ''))
  return { engine, sent, env, session, start, types, clock }
}

describe('PerformSession 시작/정지', () => {
  it('정상 시작: 엔진 → start-performing → descriptor 브로드캐스트', async () => {
    const { session, start, types, engine } = setup({ others: ['B'] })
    expect(await start()).toBe(true)
    expect(session.getState()).toMatchObject({ phase: 'running', instrument: 'guitar', sessionId: 'me' })
    expect(types()).toEqual(['start-performing', 'native-descriptor'])
    expect(engine.calls).toEqual(['start:me'])
  })

  it('엔진 시작 실패: idle + 에러, 아무것도 보내지 않음', async () => {
    const { session, start, sent, engine } = setup()
    engine.startFail = 'ASIO 장치 없음'
    expect(await start()).toBe(false)
    expect(session.getState().phase).toBe('idle')
    expect(session.getState().error).toContain('ASIO 장치 없음')
    expect(sent).toEqual([])
  })

  it('H2: 시작 중 stop → 시작이 끝나면 엔진을 닫고 연주 상태가 되지 않는다', async () => {
    const { session, start, sent, engine } = setup()
    engine.holdStart = true
    const p = start()
    await flush()
    expect(session.getState().phase).toBe('starting')
    await session.stop({ notify: true })
    expect(session.getState().phase).toBe('idle')
    engine.finishStart()
    expect(await p).toBe(false)
    expect(engine.calls).toEqual(['start:me', 'stop'])
    expect(engine.running).toBe(false)
    expect(sent).toEqual([])
    expect(session.getState().phase).toBe('idle')
  })

  it('H2: 시작 중 퇴장(roomId 없음) → 엔진을 닫는다', async () => {
    const { session, start, sent, engine, env } = setup()
    engine.holdStart = true
    const p = start()
    await flush()
    env.roomId = null
    engine.finishStart()
    expect(await p).toBe(false)
    expect(engine.running).toBe(false)
    expect(sent).toEqual([])
    expect(session.getState().phase).toBe('idle')
  })

  it('H2: 시작 중 clientId가 바뀌면(재연결) 엔진을 닫는다', async () => {
    const { start, engine, env, sent } = setup()
    engine.holdStart = true
    const p = start()
    await flush()
    env.selfId = 'new-id'
    engine.finishStart()
    expect(await p).toBe(false)
    expect(engine.running).toBe(false)
    expect(sent).toEqual([])
  })

  it('정지: native-leave + stop-performing 후 engine_stop (notify=false면 전송 없음)', async () => {
    const a = setup()
    await a.start()
    await a.session.stop({ notify: true })
    expect(a.types()).toEqual(['start-performing', 'native-descriptor', 'native-leave', 'stop-performing'])
    expect(last(a.engine.calls)).toBe('stop')
    const b = setup()
    await b.start()
    await b.session.stop({ notify: false })
    expect(b.types()).toEqual(['start-performing', 'native-descriptor'])
    expect(b.engine.running).toBe(false)
  })

  it('L6: 엔진 커맨드는 한 번에 하나씩 (stop 직후 start도 겹치지 않음)', async () => {
    const { session, start, engine } = setup()
    await start()
    const stopP = session.stop({ notify: false })
    const startP = start()
    await Promise.all([stopP, startP])
    expect(engine.maxActive).toBe(1)
    expect(engine.calls).toEqual(['start:me', 'stop', 'start:me'])
    expect(session.getState().phase).toBe('running')
  })
})

describe('PerformSession 서버 거부 (H3)', () => {
  for (const code of ['perform-not-approved', 'room-full-performers', 'login-required']) {
    it(`${code} → 연주 상태 롤백 + 메시지, stop-performing은 보내지 않음`, async () => {
      const { session, start, types, engine } = setup()
      await start()
      expect(session.handleSignal({ type: 'error', code })).toBe(true)
      await flush()
      const st = session.getState()
      expect(st.phase).toBe('idle')
      expect(st.instrument).toBeNull()
      expect(st.error).toBe(performErrorFromCode(code)!.message)
      expect(engine.running).toBe(false)
      expect(types()).toEqual(['start-performing', 'native-descriptor'])
    })
  }

  it('서버 메시지가 있으면 그 문구를 쓴다', () => {
    expect(performErrorFromCode('room-full-performers', '연주자는 최대 6명입니다.')!.message).toBe('연주자는 최대 6명입니다.')
    expect(performErrorFromCode('rate-limited')).toBeNull()
  })

  it('연주 중이 아닐 때의 거부는 메시지만 표시', async () => {
    const { session, engine } = setup()
    expect(session.handleSignal({ type: 'error', code: 'login-required' })).toBe(true)
    expect(session.getState().error).toBe('연주하려면 로그인이 필요합니다.')
    expect(engine.calls).toEqual([])
  })

  it('다른 에러 코드는 처리하지 않는다', () => {
    const { session } = setup()
    expect(session.handleSignal({ type: 'error', code: 'rate-limited' })).toBe(false)
  })
})

describe('PerformSession WS 재연결 (M6 + 세션 재개)', () => {
  it('resumed && 같은 id → 엔진 유지, 같은 descriptor 재브로드캐스트', async () => {
    const { session, start, sent, engine } = setup({ others: ['B'] })
    await start()
    const first = sent.find((m) => m.type === 'native-descriptor')!.descriptor
    session.connectionLost()
    await session.welcome('me', true)
    expect(engine.calls).toEqual(['start:me'])
    const lastMsg = last(sent)
    expect(lastMsg.type).toBe('native-descriptor')
    expect(lastMsg.to).toBeUndefined()
    expect(lastMsg.descriptor).toEqual(first)
    expect(session.getState().phase).toBe('running')
    await sleep(50) // 재연결 타이머가 취소됐는지
    expect(session.getState().phase).toBe('running')
  })

  it('재개 안 됨(새 id) → 이전 엔진 정지 후 새 id로 재시작, 같은 악기로 start-performing', async () => {
    const { session, start, sent, engine, env } = setup()
    await start()
    session.updateInstrument('drums')
    session.connectionLost()
    env.selfId = 'new'
    await session.welcome('new', false)
    expect(engine.calls).toEqual(['start:me', 'stop', 'start:new'])
    expect(session.getState()).toMatchObject({ phase: 'running', sessionId: 'new', instrument: 'drums' })
    const starts = sent.filter((m) => m.type === 'start-performing')
    expect(last(starts).instrument).toBe('drums')
    // 이전 연결로 native-leave/stop-performing을 보내지 않음
    expect(sent.some((m) => m.type === 'stop-performing')).toBe(false)
  })

  it('resumed라도 id가 다르면 재시작', async () => {
    const { session, start, engine, env } = setup()
    await start()
    env.selfId = 'other'
    await session.welcome('other', true)
    expect(engine.calls).toEqual(['start:me', 'stop', 'start:other'])
  })

  it('재연결이 시간 안에 안 되면 연주를 정지하고 안내', async () => {
    const { session, start, engine } = setup()
    await start()
    session.connectionLost()
    await sleep(60)
    expect(session.getState().phase).toBe('idle')
    expect(session.getState().error).toContain('연결이 끊겨')
    expect(engine.running).toBe(false)
  })

  it('연주 중이 아니면 welcome은 아무것도 하지 않는다', async () => {
    const { session, engine } = setup()
    await session.welcome('me', false)
    expect(engine.calls).toEqual([])
  })
})

describe('PerformSession 피어/엔진 상태', () => {
  it('M1: add_peer 실패를 백오프로 재시도해 결국 등록', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.addPeerFailures = 2
    session.handleSignal({ type: 'native-descriptor', from: 'B', descriptor: desc(50) })
    // 백오프 타이머는 실시간이라 CI 부하에서 60ms 고정 대기는 간헐 실패했다 — 조건이 맞을 때까지 기다린다.
    await vi.waitFor(() => expect(engine.calls.filter((c) => c === 'add:B')).toHaveLength(3), { timeout: 3000, interval: 10 })
    expect(session.peers).toEqual(['B'])
  })

  it('M1: 재시도 중 피어가 나가면 재시도 중단', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.addPeerFailures = 5
    session.handleSignal({ type: 'native-descriptor', from: 'B', descriptor: desc(50) })
    await flush()
    session.peerGone('B')
    await sleep(40)
    expect(engine.calls.filter((c) => c === 'add:B')).toHaveLength(1)
  })

  it('L7: engine_stats.running=false가 연속되면 정지 + 다른 사람에게 알림', async () => {
    const { session, start, engine, types } = setup()
    await start()
    engine.statsRunning = false
    await session.pollStats()
    expect(session.getState().phase).toBe('running')
    await session.pollStats()
    expect(session.getState().phase).toBe('idle')
    expect(session.getState().error).toContain('엔진이 멈췄')
    expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
  })

  it('#214 L4: 통계 응답이 느리면 다음 틱은 건너뛴다(요청 1개만, 같은 표본을 두 번 세지 않음)', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.statsRunning = false
    engine.holdStats = true
    const first = session.pollStats()
    await flush()
    // 응답 전 틱 3번: 새 요청을 보내지 않는다
    await session.pollStats()
    await session.pollStats()
    await session.pollStats()
    expect(engine.calls.filter((c) => c === 'stats')).toHaveLength(1)
    engine.holdStats = false
    engine.releaseStats?.()
    await first
    // running=false 표본은 한 번만 셌다(임계 2): 아직 연주 중
    expect(session.getState().phase).toBe('running')
    await session.pollStats()
    expect(engine.calls.filter((c) => c === 'stats')).toHaveLength(2)
    expect(session.getState().phase).toBe('idle')
  })

  it('P2-30: 피어를 붙일 때 그 연주자의 관객 PA 값(gain·pan)을 같이 넘긴다 — 엔진 재시작 뒤 다시 붙일 때도, 값이 없으면 null', async () => {
    const { session, start, engine, env } = setup({ others: ['B', 'C'] })
    env.pa.B = { gain: 0.5, muted: true, pan: -0.25 }
    await start()
    session.handleSignal({ type: 'native-descriptor', from: 'B', descriptor: desc(50) })
    session.handleSignal({ type: 'native-descriptor', from: 'C', descriptor: desc(60) })
    await flush()
    expect(Object.fromEntries(engine.peerPas)).toEqual({ B: { gain: 0.5, muted: true, pan: -0.25 }, C: null })
    // 새 clientId로 엔진을 다시 연 뒤(피어별 PA 값이 사라졌다) 다시 붙일 때는 그때의 값
    env.pa.B = { gain: 2, muted: false, pan: 1 }
    engine.peerPas.clear()
    env.selfId = 'me2'
    await session.welcome('me2', false)
    session.handleSignal({ type: 'native-descriptor', from: 'B', descriptor: desc(50) })
    await flush()
    expect(engine.peerPas.get('B')).toEqual({ gain: 2, muted: false, pan: 1 })
  })

  it('P1-20: 연주 시작 → 첫 피어 소리 = (add_peer 시각 − 시작) + 엔진 firstAudioMs, 가장 빠른/늦은 피어', async () => {
    const { session, start, engine, clock } = setup({ others: ['B'] })
    clock.now = 1000
    await start()
    clock.now = 1400 // 서버 왕복 뒤 B의 descriptor
    session.handleSignal({ type: 'native-descriptor', from: 'B', descriptor: desc(50) })
    await flush()
    clock.now = 61_000 // 시작 뒤에 들어온 C: 그 사람의 입장부터 잰다
    session.handleSignal({ type: 'native-descriptor', from: 'C', descriptor: desc(60) })
    await flush()
    const ps = (peerId: string, firstAudioMs: number | null) => ({ peerId, state: 'connected', path: 'lan', firstAudioMs }) as PeerStats
    engine.peerStats = [ps('B', null), ps('C', null)]
    await session.pollStats()
    expect(session.getState().firstAudio).toEqual({ firstMs: null, lastMs: null, heard: 0, total: 2 })
    engine.peerStats = [ps('B', 350), ps('C', 200)]
    await session.pollStats()
    expect(session.getState().firstAudio).toEqual({ firstMs: 200, lastMs: 750, heard: 2, total: 2 })
    // 진단(GOAL 3-3): 입장 → add_peer를 엔진에 넘긴다 — B는 연주 시작부터 400ms. 뒤에 온 C는 내 쪽에서 입장 구간을 모르므로 null(#250 M1)
    expect(Object.fromEntries(engine.entryLeads)).toEqual({ B: 400, C: null })
    await session.stop()
    expect(session.getState().firstAudio).toBeNull()
  })

  /** 엔진이 장치를 잃었다: 통계가 deviceLost를 2번 연속 보고해야 재시작한다(디바운스) */
  async function loseDevice(session: PerformSession, engine: FakeEngine) {
    engine.statsRunning = false
    engine.deviceLost = true
    engine.running = false
    await session.pollStats()
    await session.pollStats()
    // 다시 연 엔진은 정상 통계를 낸다
    engine.statsRunning = true
    engine.deviceLost = false
  }

  it('장치 분실(deviceLost): 정지하지 않고 엔진만 같은 설정으로 다시 열고 안내한다 — 서버에 연주 중단을 알리지 않는다', async () => {
    const { session, start, engine, types, sent } = setup({ others: ['B'] })
    await start()
    const sentBefore = sent.length
    await loseDevice(session, engine)
    expect(session.getState().deviceNotice).toBe(DEVICE_RECOVERING_MESSAGE)
    // 재시작하는 동안 연주자 상태(악기)를 유지한다 — 화면이 관람자로 바뀌지 않는다 (#208 리뷰 M-1)
    expect(session.getState()).toMatchObject({ phase: 'restarting', instrument: 'guitar', error: null })
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(session.getState()).toMatchObject({ error: null, instrument: 'guitar', deviceNotice: DEVICE_RECOVERED_MESSAGE })
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(2)
    expect(engine.startConfigs[1]).toEqual(DEFAULT_ENGINE_CONFIG)
    // 연주 중단(native-leave·stop-performing) 없이 다시 알리기만: start-performing + 새 descriptor
    const after = types().slice(sentBefore)
    expect(after).not.toContain('stop-performing')
    expect(after).not.toContain('native-leave')
    expect(after).toEqual(['start-performing', 'native-descriptor'])
    // 성공 안내는 잠시 뒤 사라진다
    await vi.waitFor(() => expect(session.getState().deviceNotice).toBeNull())
  })

  /** 엔진이 드라이버 리셋 요청을 디바운스해 deviceReset(+deviceLost)을 보고한다(P1-11). 풀리지 않는 값이라 한 번의 통계로 재시작한다 */
  async function driverReset(session: PerformSession, engine: FakeEngine) {
    engine.statsRunning = false
    engine.deviceLost = true
    engine.deviceReset = true
    engine.running = false
    await session.pollStats()
    engine.statsRunning = true
    engine.deviceLost = false
    engine.deviceReset = false
  }

  it('드라이버 리셋 요청(deviceReset): 첫 통계에서 엔진만 다시 열고 "드라이버 설정이 바뀌어" 안내 — 서버에 연주 중단을 알리지 않는다 (P1-11)', async () => {
    const { session, start, engine, types, sent } = setup({ others: ['B'] })
    await start()
    const sentBefore = sent.length
    await driverReset(session, engine)
    expect(session.getState()).toMatchObject({ phase: 'restarting', instrument: 'guitar', deviceNotice: DEVICE_RESET_RECOVERING_MESSAGE })
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(session.getState()).toMatchObject({ error: null, deviceNotice: DEVICE_RESET_RECOVERED_MESSAGE })
    expect(engine.startConfigs[1]).toEqual(DEFAULT_ENGINE_CONFIG)
    const after = types().slice(sentBefore)
    expect(after).toEqual(['start-performing', 'native-descriptor'])
    await vi.waitFor(() => expect(session.getState().deviceNotice).toBeNull())
  })

  it('드라이버 리셋 재시작은 장치 분실과 따로, 더 넉넉한 상한(60초에 8번)으로 센다 — 넘으면 정지(무한 재시작 방지, #261 리뷰 M1)', async () => {
    const { session, start, engine, clock } = setup()
    await start()
    // 장치 분실 3번(그 상한 끝까지) 뒤에도 리셋은 따로 센다 — 버퍼를 여러 번 맞춰 보는 것으로 끊기지 않는다
    for (let i = 0; i < 3; i++) {
      clock.now += 1000
      await loseDevice(session, engine)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    }
    for (let i = 0; i < 8; i++) {
      clock.now += 1000
      await driverReset(session, engine)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    }
    expect(session.getState().error).toBeNull()
    clock.now += 1000
    await driverReset(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    expect(session.getState().error).toBe(DEVICE_RESET_REPEAT_MESSAGE)
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(1 + 3 + 8)
  })

  it('드라이버 리셋 상한은 60초 창이다 — 오래된 리셋은 빠진다 (#261 리뷰 M1)', async () => {
    const { session, start, engine, clock } = setup({ opts: { deviceResetMaxRecoveries: 2 } })
    await start()
    for (const dt of [1000, 1000, 61_000, 1000]) {
      clock.now += dt
      await driverReset(session, engine)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    }
    expect(session.getState().error).toBeNull()
    clock.now += 1000
    await driverReset(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    expect(session.getState().error).toBe(DEVICE_RESET_REPEAT_MESSAGE)
  })

  const CHOSEN = { ...DEFAULT_ENGINE_CONFIG, inputDriver: 'asio' as const, outputDriver: 'asio' as const, inputDevice: 'asio:Focusrite USB ASIO', outputDevice: 'asio:Focusrite USB ASIO' }

  it('드라이버 리셋 재시작: 드라이버가 잠깐 열리지 않아도 같은 장치로 다시 시도해 성공한다 — 기본 장치로 넘어가지 않는다 (#261 재리뷰 M1)', async () => {
    const { session, start, engine, types, sent } = setup()
    await start(CHOSEN)
    const sentBefore = sent.length
    engine.startFailures = 2 // 리셋 직후 두 번은 드라이버가 아직 재설정 중
    const errors: (string | null)[] = []
    session.subscribe((st) => errors.push(st.error))
    await driverReset(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    // 시작 1 + 실패 2 + 성공 1 — 모두 쓰던 장치 그대로
    expect(engine.startConfigs).toHaveLength(4)
    for (const c of engine.startConfigs) expect(c).toEqual(CHOSEN)
    expect(session.getState()).toMatchObject({ error: null, deviceNotice: DEVICE_RESET_RECOVERED_MESSAGE })
    expect(errors.every((e) => e === null)).toBe(true) // 실패한 시도는 오류로 보이지 않는다
    expect(types().slice(sentBefore)).toEqual(['start-performing', 'native-descriptor']) // 서버에 연주 중단을 알리지 않았다
  })

  it('드라이버 리셋 재시작이 모두 실패하면 다른 장치로 바꾸지 않고 정지·안내한다 — 다음 시작·재시작도 쓰던 장치 (#261 재리뷰 M1)', async () => {
    const { session, start, engine, types } = setup()
    await start(CHOSEN)
    engine.startFailures = 3 // 시도 상한(3번)까지 전부 실패
    await driverReset(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    expect(session.getState().error).toBe(deviceResetFailedMessage('device not found'))
    expect(session.getState().error).toContain(DEVICE_RESET_FAILED_MESSAGE)
    expect(session.getState().deviceNotice ?? null).toBeNull()
    expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
    // 기본 장치(null)로 연 시도가 하나도 없다: 시작 1 + 시도 3, 그 뒤로 더 시도하지 않는다
    await sleep(30)
    expect(engine.startConfigs).toHaveLength(4)
    for (const c of engine.startConfigs) expect(c).toEqual(CHOSEN)
    // lastStart가 그대로다: 사용자가 같은 설정으로 다시 시작한 뒤의 장치 분실 재시작 첫 시도도 쓰던 장치로 연다
    expect(await start(CHOSEN)).toBe(true)
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(last(engine.startConfigs)).toEqual(CHOSEN)
  })

  describe('재시도 대기 중의 정지(#263 리뷰 L-4) — 가짜 타이머로 순서를 고정한다', () => {
    const OTHER = { ...CHOSEN, bufferSize: 256 }

    it('재시도 대기 중 stop(): 그 뒤로 엔진을 다시 열지 않는다', async () => {
      vi.useFakeTimers()
      try {
        const { session, start, engine, types } = setup({ opts: { deviceResetRetryDelaysMs: [50, 50, 50] } })
        await start(CHOSEN)
        await driverReset(session, engine)
        await vi.advanceTimersByTimeAsync(10) // 재시작 앞 정지가 끝나고 첫 대기(50ms) 안
        expect(session.getState().phase).toBe('restarting')
        await session.stop()
        expect(session.getState()).toMatchObject({ phase: 'idle', error: null })
        expect(session.getState().deviceNotice ?? null).toBeNull()
        await vi.advanceTimersByTimeAsync(1000) // 남은 대기가 모두 지나도
        expect(engine.startConfigs).toHaveLength(1)
        expect(session.getState().phase).toBe('idle')
        expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing']) // 재시작 중 정지는 서버에도 알린다
      } finally {
        vi.useRealTimers()
      }
    })

    it('대기 중 정지 → 다른 설정으로 다시 시작 → 새 리셋: 깨어난 옛 반복문이 옛 설정으로 끼어들지 않는다', async () => {
      vi.useFakeTimers()
      try {
        const { session, start, engine } = setup({ opts: { deviceResetRetryDelaysMs: [50, 50, 50] } })
        await start(CHOSEN)
        await driverReset(session, engine) // 옛 반복문: t=0에 첫 대기(50ms) 시작
        await vi.advanceTimersByTimeAsync(10)
        await session.stop()
        expect(await start(OTHER)).toBe(true) // 사용자가 설정을 바꿔 다시 시작
        await driverReset(session, engine) // 새 반복문: t=10에 첫 대기 시작(t=60에 깬다) — recoveringDevice가 다시 true
        expect(session.getState().phase).toBe('restarting')
        expect(engine.startConfigs).toEqual([CHOSEN, OTHER])

        await vi.advanceTimersByTimeAsync(45) // t=55: 옛 반복문만 깼다 — 제 세대가 아니라 그만둔다
        expect(engine.startConfigs).toEqual([CHOSEN, OTHER])
        expect(session.getState().phase).toBe('restarting') // 새 재시작은 그대로 진행 중

        await vi.advanceTimersByTimeAsync(10) // t=65: 새 반복문이 새 설정으로 한 번 연다
        expect(engine.startConfigs).toEqual([CHOSEN, OTHER, OTHER])
        expect(session.getState()).toMatchObject({ phase: 'running', error: null, deviceNotice: DEVICE_RESET_RECOVERED_MESSAGE })

        await vi.advanceTimersByTimeAsync(1000) // 옛 반복문의 남은 시도가 뒤늦게 나오지 않는다
        expect(engine.startConfigs).toEqual([CHOSEN, OTHER, OTHER])
        expect(session.getState().phase).toBe('running')
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('드라이버 리셋 재시작 시도 수·간격은 장치 분실과 따로다(기본 5번·대기 합 8초) (#261 재리뷰 M1)', async () => {
    const { session, start, engine } = setup({ opts: { deviceResetRetryDelaysMs: [1, 1, 1, 1, 1], deviceRecoveryDelaysMs: [1] } })
    await start(CHOSEN)
    engine.startFailures = 4
    await driverReset(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(engine.startConfigs).toHaveLength(6) // 장치 분실 사다리(1번)가 아니라 리셋 사다리(5번)
    for (const c of engine.startConfigs) expect(c).toEqual(CHOSEN)
  })

  it('리셋과 장치 분실이 겹칠 때: 리셋 재시작 중 장치가 사라져도 기본 장치로 넘어가지 않고, 그 뒤의 진짜 장치 분실은 기존 폴백을 탄다 (#261 재리뷰 M1)', async () => {
    const { session, start, engine, clock } = setup()
    await start(CHOSEN)
    // ① deviceLost와 deviceReset이 함께 온다(엔진 계약) → 리셋 사다리. 장치가 실제로 사라져 전부 실패
    engine.startFail = 'ASIO 장치를 찾을 수 없습니다'
    await driverReset(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    expect(session.getState().error).toBe(deviceResetFailedMessage('ASIO 장치를 찾을 수 없습니다'))
    expect(engine.startConfigs.every((c) => c.inputDevice === CHOSEN.inputDevice && c.outputDevice === CHOSEN.outputDevice)).toBe(true)
    // ② 다시 시작한 뒤 리셋 재시작 성공 → 이어서 진짜 장치 분실: 같은 장치 1번 실패 뒤 기본 장치(#208 동작 유지)
    engine.startFail = null
    expect(await start(CHOSEN)).toBe(true)
    clock.now += 1000
    await driverReset(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(last(engine.startConfigs)).toEqual(CHOSEN)
    engine.startFailures = 1
    clock.now += 1000
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(last(engine.startConfigs)).toMatchObject({ inputDevice: null, outputDevice: null })
    expect(session.getState().deviceNotice).toBe(DEVICE_RECOVERED_DEFAULT_MESSAGE)
  })

  it('장치 분실 재시작 중에 본 deviceReset은 그 재시작이 끝난 뒤 리셋 사다리로 처리된다(같은 장치만) (#261 재리뷰 M1)', async () => {
    const { session, start, engine } = setup()
    await start(CHOSEN)
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    const before = engine.startConfigs.length
    engine.startFailures = 2
    await driverReset(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(engine.startConfigs.slice(before)).toHaveLength(3)
    for (const c of engine.startConfigs.slice(before)) expect(c).toEqual(CHOSEN)
  })

  it('deviceLost가 한 번 보이고 곧 풀리면(콜백 순간 정지) 재시작하지 않는다 (#208 리뷰 L-1)', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.statsRunning = false
    engine.deviceLost = true
    await session.pollStats()
    engine.statsRunning = true
    engine.deviceLost = false
    await session.pollStats()
    engine.statsRunning = false
    engine.deviceLost = true
    await session.pollStats() // 연속이 아니므로 다시 1번째
    await sleep(30)
    expect(session.getState().phase).toBe('running')
    expect(session.getState().deviceNotice ?? null).toBeNull()
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(1)
  })

  it('장치 분실: 지정한 장치를 다시 열지 못하면 기본 장치로 다시 시작하고, 실패한 시도의 오류는 보이지 않는다', async () => {
    const { session, start, engine } = setup()
    const chosen = { ...DEFAULT_ENGINE_CONFIG, inputDevice: 'usb-in', outputDevice: 'usb-out', channels: 1 as const, inputChannels: [1] as [number] }
    await start(chosen)
    engine.startFailures = 1 // 같은 장치로는 실패(USB 분리)
    const errors: (string | null)[] = []
    session.subscribe((st) => errors.push(st.error))
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(engine.startConfigs[1]).toMatchObject({ inputDevice: 'usb-in', outputDevice: 'usb-out' })
    expect(engine.startConfigs[2]).toMatchObject({ inputDevice: null, outputDevice: null, inputChannels: [0] })
    expect(session.getState().deviceNotice).toBe(DEVICE_RECOVERED_DEFAULT_MESSAGE)
    // 첫 시도 실패("오디오 엔진 시작 실패")는 재시작 중 안내와 함께 보이지 않는다 (#208 리뷰 L-4)
    expect(errors.every((e) => e === null)).toBe(true)
  })

  it('장치 분실: 재시작이 모두 실패하면 정지하고 서버에 알리며 안내한다', async () => {
    const { session, start, engine, types } = setup()
    await start()
    engine.startFailures = 5
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().error).toBe(DEVICE_LOST_FAILED_MESSAGE))
    expect(session.getState()).toMatchObject({ phase: 'idle', deviceNotice: null })
    expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
  })

  it('장치 분실이 짧은 시간에 반복되면(상한 초과) 다시 시작하지 않고 정지한다', async () => {
    const { session, start, engine, clock } = setup()
    await start()
    for (let i = 0; i < 3; i++) {
      clock.now += 1000
      await loseDevice(session, engine)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    }
    clock.now += 1000
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    expect(session.getState().error).toBe(DEVICE_LOST_REPEAT_MESSAGE)
  })

  it('장치 분실 재시작 중에 사용자가 멈추면 재시작을 그만두고 서버에 연주 중단을 알린다', async () => {
    const { session, start, engine, types } = setup()
    await start()
    await loseDevice(session, engine)
    expect(session.getState().phase).toBe('restarting')
    await session.stop()
    await sleep(30)
    expect(session.getState()).toMatchObject({ phase: 'idle', deviceNotice: null })
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(1)
    // 재시작 중에도 서버는 연주자로 알고 있었다 → 사용자의 중단은 알린다
    expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
  })

  it('장치 분실 재시작 중의 사용자 연주 시작은 무시된다 — 재시작이 그 엔진을 끄고 옛 설정으로 다시 열던 경합 (#208 리뷰 M-1)', async () => {
    const { session, start, engine } = setup()
    await start()
    await loseDevice(session, engine)
    expect(await session.start({ instrument: 'drums', config: DEFAULT_ENGINE_CONFIG, nickname: 'n', isHost: false })).toBe(false)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    // 시작은 재시작 하나뿐(사용자 시작이 엔진을 열었다 닫히지 않음)
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(2)
    expect(session.getState().instrument).toBe('guitar')
  })

  it('재시작 중 사용자가 멈추면 기억해 둔 방장 메트로놈을 지운다 — 다음 재시작이 옛 BPM을 저절로 켜지 않는다 (#208 리뷰 L-2)', async () => {
    const { session, start, engine, sent } = setup()
    await start()
    await session.setHostMetronome(true, 100, 4)
    await loseDevice(session, engine)
    await session.stop()
    await sleep(30)
    // 다시 시작한 뒤 ssrc 충돌 재시작이 일어나도 메트로놈을 켜지 않는다
    await start()
    const metroBefore = sent.filter((m) => m.type === 'metronome').length
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(3))
    await flush()
    expect(sent.filter((m) => m.type === 'metronome').length).toBe(metroBefore)
    expect(session.getState().metronome ?? null).toBeNull()
  })

  it('장치 분실 재시작 중 시그널링이 재개(같은 id)되면 엔진을 따로 다시 열지 않는다 — 재시작이 한 번만 연다 (#208 재리뷰 L-6)', async () => {
    const { session, start, engine } = setup({ others: ['B'] })
    await start()
    await loseDevice(session, engine)
    expect(session.getState().phase).toBe('restarting')
    await session.welcome('me', true)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    await sleep(30)
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toEqual(['start:me', 'start:me'])
    expect(engine.calls.filter((c) => c === 'stop').length).toBeLessThanOrEqual(1)
  })

  it('장치 분실 재시작 중 새 clientId로 다시 붙으면 재시작이 새 id로 연다(한 번만) (#208 재리뷰 L-6)', async () => {
    const { session, start, engine, env } = setup()
    await start()
    await loseDevice(session, engine)
    env.selfId = 'me2'
    await session.welcome('me2', false)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    await sleep(30)
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toEqual(['start:me', 'start:me2'])
    expect(session.getState().sessionId).toBe('me2')
  })

  it('ssrc 충돌 재시작이 엔진을 열지 못하면 정지하고 서버에 연주 중단을 알린다 (#208 재리뷰 L-7)', async () => {
    const { session, start, engine, types } = setup()
    await start()
    engine.startFailures = 1
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    expect(session.getState().error).toContain('오디오 엔진 시작 실패')
    expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
  })

  it('엔진 시작이 취소되면(engine-start-cancelled) 내려가기만 하고 실패 문구는 없다 (#346 리뷰 L1)', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.startFail = 'engine-start-cancelled: 엔진 시작이 취소되었습니다'
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    expect(session.getState().error).toBeNull()
  })

  it('새 clientId 재시작이 성공하면 연주 중단을 알리지 않는다', async () => {
    const { session, start, engine, types, env } = setup()
    await start()
    env.selfId = 'me2'
    await session.welcome('me2', false)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    expect(types()).not.toContain('stop-performing')
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toEqual(['start:me', 'start:me2'])
  })

  it('복구되지 않는 스트림 오류(streamFailed)는 장치 분실과 달리 지금처럼 정지한다', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.statsRunning = false
    engine.deviceLost = true
    engine.streamFailed = true
    await session.pollStats()
    await session.pollStats()
    expect(session.getState().phase).toBe('idle')
    expect(session.getState().error).toContain('엔진이 멈췄')
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(1)
  })

  it('stats가 정상이면 상태에 반영', async () => {
    const { session, start } = setup()
    await start()
    await session.pollStats()
    expect(session.getState().stats?.running).toBe(true)
  })

  it('L2: 피어 pan과 입력 뮤트를 엔진에 전달, 재시작 시 뮤트 유지', async () => {
    const { session, start, engine } = setup()
    session.setInputMuted(true)
    expect(engine.calls).toEqual([]) // 연주 전에는 상태만
    await start()
    await flush()
    session.setPeerGain('B', 0.5, false, -0.3)
    await flush()
    expect(engine.calls).toEqual(['start:me', 'mute:true', 'gain:B:0.5:false:-0.3'])
  })

  it('멈춘 사이 푼 입력 뮤트는 다음 시작 때 엔진에도 푼다 (엔진 제어값은 껐다 켜도 남는다, #268)', async () => {
    const { session, start, engine } = setup()
    await start()
    session.setInputMuted(true)
    await session.stop()
    session.setInputMuted(false)
    engine.calls.length = 0
    await start()
    await new Promise((r) => setTimeout(r, 0))
    expect(engine.calls).toEqual(['start:me', 'mute:false'])
  })

  it('모니터링·마스터 볼륨: 연주 전에는 기억만, 엔진이 뜨면 맞추고 연주 중 바꾸면 큐로 보낸다 (#308 M1)', async () => {
    const { session, start, engine } = setup()
    session.setMonitor(true, 1.5) // 0~1로 자른다
    session.setMasterGain(0.4)
    expect(engine.calls).toEqual([])
    await start()
    await flush()
    session.setMasterGain(0)
    session.setMonitor(false, 0.5)
    await flush()
    expect(engine.calls).toEqual(['start:me', 'monitor:true:1', 'master:0.4', 'master:0', 'monitor:false:0.5'])
  })

  it('멈춘 사이 바꾼 모니터링·마스터 볼륨은 다음 시작 때 엔진에 맞춘다 (#308 M1)', async () => {
    const { session, start, engine } = setup()
    session.setMonitor(true, 0.8)
    session.setMasterGain(1)
    await start()
    await session.stop()
    session.setMonitor(false, 0.8)
    session.setMasterGain(0.2)
    engine.calls.length = 0
    await start()
    await flush()
    expect(engine.calls).toEqual(['start:me', 'monitor:false:0.8', 'master:0.2'])
  })

  it('시작하는 동안(starting) 바꾼 모니터링·마스터 볼륨은 엔진이 뜰 때 마지막 값으로 맞춘다 (#308 M1 리뷰 L1)', async () => {
    const { session, start, engine } = setup()
    session.setMonitor(false, 1)
    session.setMasterGain(1)
    engine.holdStart = true
    const p = start()
    await flush()
    expect(session.getState().phase).toBe('starting')
    session.setMonitor(true, 0.7)
    session.setMasterGain(0.5)
    session.setMasterGain(0)
    engine.finishStart()
    expect(await p).toBe(true)
    await flush()
    expect(engine.calls).toEqual(['start:me', 'monitor:true:0.7', 'master:0'])
  })

  it('엔진 재시작(restart — ssrc-conflict) 뒤 모니터링·마스터 볼륨을 다시 맞추고, 재시작 중 바꾼 값을 쓴다 (#308 M1 리뷰 L1)', async () => {
    const { session, start, engine } = setup()
    session.setMonitor(true, 0.8)
    session.setMasterGain(0.6)
    await start()
    await flush()
    engine.calls.length = 0
    engine.holdStart = true
    session.handleSignal({ type: 'error', code: 'ssrc-conflict', message: 'x' })
    for (let i = 0; i < 5; i++) await flush()
    expect(session.getState().phase).toBe('restarting')
    session.setMasterGain(0.3) // 재시작 중: 기억만
    expect(engine.calls).toEqual(['stop', 'start:me'])
    engine.finishStart()
    for (let i = 0; i < 5; i++) await flush()
    expect(session.getState().phase).toBe('running')
    expect(engine.calls).toEqual(['stop', 'start:me', 'monitor:true:0.8', 'master:0.3'])
  })

  it('연주 중이 아닐 때 받은 descriptor는 무시', () => {
    const { session, engine } = setup()
    session.handleSignal({ type: 'native-descriptor', from: 'B', descriptor: desc(5) })
    expect(engine.calls).toEqual([])
  })
})

describe('PerformSession 릴레이 토큰 (P1-4b)', () => {
  const token = 'A'.repeat(70)
  const relayMsg = (ssrc: number, expiresAt: number, t = token) => ({ type: 'relay-token', token: t, addr: 'relay.example.com:3478', ssrc, expiresAt })

  it('내 ssrc의 relay-token → engine_set_relay(addr, token)', async () => {
    const { session, start, engine } = setup()
    await start() // ssrc 1
    expect(session.handleSignal(relayMsg(1, Math.floor(Date.now() / 1000) + 120))).toBe(true)
    await flush()
    expect(engine.calls).toEqual(['start:me', 'relay:relay.example.com:3478:AAAA'])
  })

  it('다른 ssrc(재시작 전 엔진)·잘못된 형식·연주 전 토큰은 무시', async () => {
    const { session, start, engine } = setup()
    const exp = Math.floor(Date.now() / 1000) + 120
    expect(session.handleSignal(relayMsg(1, exp))).toBe(true) // 시작 전
    await start()
    session.handleSignal(relayMsg(99, exp))
    session.handleSignal(relayMsg(1, exp, 'short'))
    session.handleSignal({ type: 'relay-token', token, addr: 'no-port', ssrc: 1, expiresAt: exp })
    await flush()
    expect(engine.calls).toEqual(['start:me'])
  })

  it('PC 시계가 서버보다 5분 느려도 받은 시각 + expiresIn 기준으로 갱신을 예약하고, 엔진에 남은 수명을 넘긴다(M1)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_700_000_000_000))
    try {
      const { session, start, types, engine } = setup()
      await start()
      const serverNow = Math.floor(Date.now() / 1000) + 300 // 서버 시계가 5분 앞섬
      const bindKey = 'dsPT7PwIjk-PvXGuvL37EQcCgsdLqHGzNu7BaF_9QbE'
      session.handleSignal({ ...relayMsg(1, serverNow + 120), expiresIn: 120, serverNow, bindKey })
      await flush()
      expect(engine.relayConfigs[0].expiresInSec).toBe(120)
      expect(engine.relayConfigs[0].bindKey).toBe(bindKey) // Bind MAC 키(2.1.1)를 엔진에 넘긴다
      // 만료 60초 전 = 받은 뒤 60초 (내 시계로 계산했다면 360초 뒤 → 이미 만료)
      await vi.advanceTimersByTimeAsync(59_999)
      expect(types()).not.toContain('relay-token-request')
      await vi.advanceTimersByTimeAsync(1)
      expect(types().filter((t) => t === 'relay-token-request')).toHaveLength(1)
      await session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('엔진 릴레이가 expired/unreachable이면 바로 새 토큰을 요청(간격 제한)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_700_000_000_000))
    try {
      const { session, start, types, engine } = setup()
      await start()
      session.handleSignal({ ...relayMsg(1, Math.floor(Date.now() / 1000) + 120), expiresIn: 120 })
      const requests = () => types().filter((t) => t === 'relay-token-request').length
      engine.relayStats = { state: 'bound', addr: '1.2.3.4:3478', rttMs: 20, txKbps: 100, overBudget: false, autoOpus: false }
      await session.pollStats()
      expect(requests()).toBe(0)
      engine.relayStats = { ...engine.relayStats, state: 'unreachable' }
      await session.pollStats()
      expect(requests()).toBe(1)
      await session.pollStats()
      expect(requests()).toBe(1) // relayRetryMs(20ms) 안에는 한 번만
      await vi.advanceTimersByTimeAsync(20)
      expect(requests()).toBe(2) // 응답 없음 → 재시도 타이머
      engine.relayStats = { ...engine.relayStats, state: 'rejected' }
      await vi.advanceTimersByTimeAsync(5)
      const before = requests()
      await session.pollStats()
      expect(requests()).toBe(before) // 거절(정원 등)은 새 토큰으로 풀리지 않는다
      await session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('engine_set_relay 실패 사유를 상태로 보관하고, 성공하면 지운다(L5)', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.relayFail = '허용되지 않는 릴레이 주소'
    session.handleSignal({ ...relayMsg(1, Math.floor(Date.now() / 1000) + 120), expiresIn: 120 })
    for (let i = 0; i < 3; i++) await flush()
    expect(session.getState().relayError).toBe('허용되지 않는 릴레이 주소')
    engine.relayFail = null
    session.handleSignal({ ...relayMsg(1, Math.floor(Date.now() / 1000) + 120), expiresIn: 120 })
    for (let i = 0; i < 3; i++) await flush()
    expect(session.getState().relayError).toBeNull()
    await session.stop()
  })

  // PerformRelay.stopped()는 실패 사유 사본을 알리지 않고 지운다 — 세션의 정지가 같은 때 relayError를 지우는 것이 짝이다(#313 리뷰 L-1)
  it('릴레이 설정 실패 사유는 정지하면 지워진다', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.relayFail = '허용되지 않는 릴레이 주소'
    session.handleSignal({ ...relayMsg(1, Math.floor(Date.now() / 1000) + 120), expiresIn: 120 })
    for (let i = 0; i < 3; i++) await flush()
    expect(session.getState().relayError).toBe('허용되지 않는 릴레이 주소')
    await session.stop()
    expect(session.getState().relayError).toBeNull()
  })

  it('릴레이 설정 실패 사유는 엔진 재시작(restarting) 때도 지워지고, 새 엔진에서 남아 있지 않다', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.relayFail = '허용되지 않는 릴레이 주소'
    session.handleSignal({ ...relayMsg(1, Math.floor(Date.now() / 1000) + 120), expiresIn: 120 })
    for (let i = 0; i < 3; i++) await flush()
    expect(session.getState().relayError).toBe('허용되지 않는 릴레이 주소')
    const seen: (string | null | undefined)[] = []
    const off = session.subscribe((s) => { if (s.phase === 'restarting') seen.push(s.relayError) })
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    for (let i = 0; i < 5; i++) await flush()
    off()
    expect(session.getState().phase).toBe('running')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every((e) => e === null)).toBe(true) // 재시작 앞 정지에서 이미 지웠다
    expect(session.getState().relayError).toBeNull()
    // 새 엔진(ssrc 2)의 첫 성공은 지울 것이 없고, 다시 실패하면 그 사유가 보인다(사본도 같이 지워졌다)
    engine.relayFail = '다른 사유'
    session.handleSignal({ ...relayMsg(2, Math.floor(Date.now() / 1000) + 120), expiresIn: 120 })
    for (let i = 0; i < 3; i++) await flush()
    expect(session.getState().relayError).toBe('다른 사유')
    await session.stop()
  })

  it('만료 60초 전(짧은 수명이면 절반)에 relay-token-request, 응답이 없으면 다시 요청, 새 토큰이 오면 다시 예약', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_700_000_000_000))
    try {
      const { session, start, types } = setup()
      await start()
      const now = Math.floor(Date.now() / 1000)
      session.handleSignal(relayMsg(1, now + 60)) // 옛 서버(expiresIn 없음): 내 시계로 60초 → 절반(30초) 지점
      await vi.advanceTimersByTimeAsync(29_999)
      expect(types()).not.toContain('relay-token-request')
      await vi.advanceTimersByTimeAsync(1)
      expect(types().filter((t) => t === 'relay-token-request')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(20) // relayRetryMs
      expect(types().filter((t) => t === 'relay-token-request')).toHaveLength(2)
      // 새 토큰 → 재시도 중단, 새 만료 기준으로 예약
      session.handleSignal(relayMsg(1, Math.floor(Date.now() / 1000) + 120))
      await vi.advanceTimersByTimeAsync(59_000) // 새 토큰 120초 → 60초 뒤 갱신
      expect(types().filter((t) => t === 'relay-token-request')).toHaveLength(2)
      // 정지하면 타이머도 멈춘다
      await session.stop()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(types().filter((t) => t === 'relay-token-request')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('ssrc-conflict → 엔진을 새 ssrc로 재시작(native-leave 없이), 연주 상태 유지', async () => {
    const { session, start, engine, types } = setup()
    await start()
    expect(session.handleSignal({ type: 'error', code: 'ssrc-conflict', message: 'x' })).toBe(true)
    for (let i = 0; i < 5; i++) await flush()
    expect(engine.calls).toEqual(['start:me', 'stop', 'start:me'])
    expect(session.getState().phase).toBe('running')
    expect(types()).not.toContain('native-leave')
    // 새 엔진(ssrc 2)의 토큰만 받는다
    session.handleSignal(relayMsg(1, Math.floor(Date.now() / 1000) + 120))
    session.handleSignal(relayMsg(2, Math.floor(Date.now() / 1000) + 120))
    await flush()
    expect(engine.calls.filter((c) => c.startsWith('relay:'))).toHaveLength(1)
  })

  it('key-conflict(P1-1c) → 새 키로 재시작하고 사용자에게 알린다, 짧은 시간에 반복되면 정지', async () => {
    const { session, start, engine, types } = setup()
    await start()
    expect(session.handleSignal({ type: 'error', code: 'key-conflict', message: 'x' })).toBe(true)
    for (let i = 0; i < 5; i++) await flush()
    expect(engine.calls).toEqual(['start:me', 'stop', 'start:me'])
    expect(session.getState().phase).toBe('running')
    expect(session.getState().error).toBe(KEY_CONFLICT_MESSAGE)
    expect(types()).not.toContain('native-leave')

    // 바로 또 오면 재시작을 반복하지 않고 멈춘다
    session.handleSignal({ type: 'error', code: 'key-conflict' })
    for (let i = 0; i < 5; i++) await flush()
    expect(session.getState().phase).toBe('idle')
    expect(session.getState().error).toBe(KEY_CONFLICT_REPEAT_MESSAGE)
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(2)
  })

  // L1(#308): 30초 판정은 주입한 시계로 잰다(벽시계 Date.now가 아니라)
  it('key-conflict가 30초 뒤에 또 오면 반복이 아니다 → 다시 재시작', async () => {
    const { session, start, engine, clock } = setup()
    await start()
    session.handleSignal({ type: 'error', code: 'key-conflict' })
    for (let i = 0; i < 5; i++) await flush()
    clock.now += 30_000
    session.handleSignal({ type: 'error', code: 'key-conflict' })
    for (let i = 0; i < 5; i++) await flush()
    expect(session.getState().phase).toBe('running')
    expect(session.getState().error).toBe(KEY_CONFLICT_MESSAGE)
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(3)

    clock.now += 29_999 // 방금 재시작한 때부터 다시 잰다
    session.handleSignal({ type: 'error', code: 'key-conflict' })
    for (let i = 0; i < 5; i++) await flush()
    expect(session.getState().phase).toBe('idle')
    expect(session.getState().error).toBe(KEY_CONFLICT_REPEAT_MESSAGE)
  })

  // L1(#308): 즉시 요청의 간격도 주입한 시계로 — 타이머를 기다리지 않고 통계만으로 다시 요청하는 길
  it('릴레이 즉시 요청 간격(relayRetryMs)은 세션 시계로 잰다', async () => {
    vi.useFakeTimers()
    try {
      const { session, start, types, engine, clock } = setup()
      await start()
      const requests = () => types().filter((t) => t === 'relay-token-request').length
      engine.relayStats = { state: 'expired', addr: '1.2.3.4:3478', rttMs: 20, txKbps: 100, overBudget: false, autoOpus: false }
      await session.pollStats()
      clock.now += 19
      await session.pollStats()
      expect(requests()).toBe(1)
      clock.now += 1
      await session.pollStats()
      expect(requests()).toBe(2)
      await session.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('key-conflict 반복 판정은 사용자가 다시 시작하면 초기화된다(PR #48 L2)', async () => {
    const { session, start, engine } = setup()
    await start()
    session.handleSignal({ type: 'error', code: 'key-conflict' })
    for (let i = 0; i < 5; i++) await flush()
    expect(session.getState().phase).toBe('running')

    // 사용자가 직접 정지했다가 30초 안에 다시 시작: 새 세션의 첫 충돌은 '반복'이 아니다 → 재시작
    await session.stop()
    expect(await start()).toBe(true)
    session.handleSignal({ type: 'error', code: 'key-conflict' })
    for (let i = 0; i < 5; i++) await flush()
    expect(session.getState().phase).toBe('running')
    expect(session.getState().error).toBe(KEY_CONFLICT_MESSAGE)
    expect(engine.calls.filter((c) => c.startsWith('start:'))).toHaveLength(4)
  })

  it('descriptor-invalid → 엔진을 정지하고(연주자 자리도 내려놓음) 안내(PR #48 L3)', async () => {
    const { session, start, engine, types } = setup()
    await start()
    expect(session.handleSignal({ type: 'error', code: 'descriptor-invalid' })).toBe(true)
    for (let i = 0; i < 5; i++) await flush()
    expect(engine.calls).toEqual(['start:me', 'stop'])
    expect(session.getState().phase).toBe('idle')
    expect(session.getState().error).toBe(DESCRIPTOR_INVALID_MESSAGE)
    expect(types()).toContain('native-leave')
    expect(types()).toContain('stop-performing')
  })

  it('descriptor-invalid를 idle에서 받으면 안내만', async () => {
    const { session, engine } = setup()
    expect(session.handleSignal({ type: 'error', code: 'descriptor-invalid' })).toBe(true)
    await flush()
    expect(engine.calls).toEqual([])
    expect(session.getState().error).toBe(DESCRIPTOR_INVALID_MESSAGE)
  })

  it('엔진 descriptor 거부 코드는 연주 거부가 아니다(방송 유지 판단용)', () => {
    for (const code of ['ssrc-conflict', 'key-conflict', 'descriptor-invalid']) {
      expect(isEngineDescriptorErrorCode(code)).toBe(true)
      expect(performErrorFromCode(code)).toBeNull()
    }
    expect(isEngineDescriptorErrorCode('perform-not-approved')).toBe(false)
  })
})

describe('PerformSession 공유 메트로놈 (P2-3)', () => {
  const state = { running: true, bpm: 100, beatsPerBar: 3, startUs: 5_000_000 }

  it('방장: 엔진 계획의 startUs를 방에 알리고, 정지도 알린다', async () => {
    const { session, start, sent, engine } = setup({ others: ['B'] })
    expect(await session.setHostMetronome(true, 120, 4)).toBe(false) // 엔진 전에는 불가
    await start()
    expect(await session.setHostMetronome(true, 999, 0)).toBe(true)
    expect(engine.metronomeConfigs[0]).toEqual({ running: true, bpm: 300, beatsPerBar: 1 })
    expect(last(sent)).toEqual({ type: 'metronome', state: { running: true, bpm: 300, beatsPerBar: 1, startUs: 777_000 } })
    expect(session.getState().metronome).toEqual({ running: true, bpm: 300, beatsPerBar: 1, leaderId: null, planId: expect.any(Number) })
    await session.setHostMetronome(false, 300, 1)
    expect(last(sent)).toMatchObject({ type: 'metronome', state: { running: false } })
    expect(session.getState().metronome).toBeNull()
  })

  it('따르는 쪽: 방장 계획을 refPeerId=from으로 적용하고, 엔진 전에 받은 것은 시작 후 적용', async () => {
    const { session, start, engine } = setup({ others: ['H'] })
    expect(session.handleSignal({ type: 'metronome', from: 'H', state })).toBe(true)
    expect(engine.metronomeConfigs).toHaveLength(0)
    expect(session.getState().metronome).toEqual({ running: true, bpm: 100, beatsPerBar: 3, leaderId: 'H' })
    await start()
    await flush()
    expect(engine.metronomeConfigs).toEqual([{ ...state, refPeerId: 'H' }])
    // 잘못된 메시지는 무시
    session.handleSignal({ type: 'metronome', from: 'H', state: { ...state, bpm: 5 } })
    session.handleSignal({ type: 'metronome', state })
    await flush()
    expect(engine.metronomeConfigs).toHaveLength(1)
  })

  it('방장이 사라지면(native-leave) 클릭을 멈춘다', async () => {
    const { session, start, engine } = setup({ others: ['H'] })
    await start()
    session.handleSignal({ type: 'metronome', from: 'H', state })
    session.handleSignal({ type: 'native-leave', from: 'H' })
    await flush()
    expect(last(engine.metronomeConfigs)).toMatchObject({ running: false })
    expect(session.getState().metronome).toBeNull()
  })

  it('방장 엔진만 재시작(ssrc-conflict)되면 정지를 먼저 알리고, 새 엔진에서 같은 BPM으로 새 박 0을 알린다(PR #36 M1)', async () => {
    const { session, start, sent, engine } = setup({ others: ['B'] })
    await start()
    await session.setHostMetronome(true, 90, 3)
    sent.length = 0
    session.handleSignal({ type: 'error', code: 'ssrc-conflict', message: 'x' })
    for (let i = 0; i < 8; i++) await flush()
    expect(engine.calls.filter((c) => c === 'stop' || c.startsWith('start:'))).toEqual(['start:me', 'stop', 'start:me'])
    const metros = sent.filter((m) => m.type === 'metronome')
    expect(metros).toHaveLength(2)
    expect(metros[0]).toMatchObject({ state: { running: false, bpm: 90, beatsPerBar: 3 } })
    expect(metros[1]).toEqual({ type: 'metronome', state: { running: true, bpm: 90, beatsPerBar: 3, startUs: 777_000 } })
    // 정지 알림은 새 descriptor보다 먼저, 새 계획은 그 뒤
    const order = sent.map((m) => m.type)
    expect(order.indexOf('metronome')).toBeLessThan(order.indexOf('native-descriptor'))
    expect(order.lastIndexOf('metronome')).toBeGreaterThan(order.indexOf('native-descriptor'))
    expect(last(engine.metronomeConfigs)).toEqual({ running: true, bpm: 90, beatsPerBar: 3 })
    expect(session.getState().metronome).toEqual({ running: true, bpm: 90, beatsPerBar: 3, leaderId: null, planId: expect.any(Number) })
  })

  it('박 단위 8(P2-31): 방장은 엔진·방에 beatUnit을 싣고 재시작에도 잇는다, 따르는 쪽은 그대로 적용한다', async () => {
    const { session, start, sent, engine } = setup({ others: ['B'] })
    await start()
    await session.setHostMetronome(true, 120, 6, null, 8)
    expect(last(engine.metronomeConfigs)).toEqual({ running: true, bpm: 120, beatsPerBar: 6, beatUnit: 8 })
    expect(last(sent)).toEqual({ type: 'metronome', state: { running: true, bpm: 120, beatsPerBar: 6, startUs: 777_000, beatUnit: 8 } })
    expect(session.getState().metronome).toMatchObject({ beatsPerBar: 6, beatUnit: 8 })
    // 4는 옛 모양 그대로(싣지 않음)
    await session.setHostMetronome(true, 120, 4, null, 4)
    expect(last(engine.metronomeConfigs)).toEqual({ running: true, bpm: 120, beatsPerBar: 4 })
    expect(last(sent)).toEqual({ type: 'metronome', state: { running: true, bpm: 120, beatsPerBar: 4, startUs: 777_000 } })
    // 엔진 재시작 뒤 새 박 0도 같은 박자표
    await session.setHostMetronome(true, 120, 12, null, 8)
    sent.length = 0
    session.handleSignal({ type: 'error', code: 'ssrc-conflict', message: 'x' })
    for (let i = 0; i < 8; i++) await flush()
    expect(last(sent.filter((m) => m.type === 'metronome'))).toEqual({ type: 'metronome', state: { running: true, bpm: 120, beatsPerBar: 12, startUs: 777_000, beatUnit: 8 } })

    const f = setup({ others: ['H'] })
    await f.start()
    f.session.handleSignal({ type: 'metronome', from: 'H', state: { ...state, beatsPerBar: 7, beatUnit: 8 } })
    await flush()
    expect(last(f.engine.metronomeConfigs)).toEqual({ ...state, beatsPerBar: 7, beatUnit: 8, refPeerId: 'H' })
    expect(f.session.getState().metronome).toMatchObject({ beatsPerBar: 7, beatUnit: 8, leaderId: 'H' })
  })

  it('따르는 쪽 엔진 재시작은 방장 메트로놈을 건드리지 않는다', async () => {
    const { session, start, sent } = setup({ others: ['H'] })
    await start()
    session.handleSignal({ type: 'metronome', from: 'H', state })
    sent.length = 0
    session.handleSignal({ type: 'error', code: 'ssrc-conflict', message: 'x' })
    for (let i = 0; i < 8; i++) await flush()
    expect(sent.filter((m) => m.type === 'metronome')).toHaveLength(0)
  })

  it('서버가 방장이 아니라고 거부하면 내 클릭도 끄고 에러를 보여 준다', async () => {
    const { session, start, engine } = setup()
    await start()
    await session.setHostMetronome(true, 120, 4)
    expect(session.handleSignal({ type: 'error', code: 'metronome-host-only' })).toBe(true)
    await flush()
    expect(last(engine.metronomeConfigs)).toMatchObject({ running: false })
    expect(session.getState()).toMatchObject({ metronome: null, error: '메트로놈은 방장만 조작할 수 있습니다.' })
    expect(session.getState().phase).toBe('running')
  })
})

describe('PerformSession 정한 마디만 울리기 (P2-29)', () => {
  // 300BPM 1박자 1마디: 끝 알림 = 시작 여유 1000ms + (1 − 0.5) × 200ms = 1100ms 뒤
  const END_MS = 1100
  const metros = (sent: SignalOut[]) => sent.filter((m) => m.type === 'metronome')

  it('방장: bars를 엔진과 방에 알리고, 마지막 박 뒤에 스스로 정지를 알린다', async () => {
    vi.useFakeTimers()
    try {
      const { session, start, sent, engine } = setup({ others: ['B'] })
      await start()
      expect(await session.setHostMetronome(true, 300, 1, 1)).toBe(true)
      expect(engine.metronomeConfigs[0]).toEqual({ running: true, bpm: 300, beatsPerBar: 1, bars: 1 })
      expect(last(sent)).toEqual({ type: 'metronome', state: { running: true, bpm: 300, beatsPerBar: 1, startUs: 777_000, bars: 1 } })
      expect(session.getState().metronome).toEqual({ running: true, bpm: 300, beatsPerBar: 1, leaderId: null, planId: expect.any(Number), bars: 1 })
      await vi.advanceTimersByTimeAsync(END_MS - 10)
      expect(metros(sent)).toHaveLength(1)
      expect(session.getState().metronome?.running).toBe(true)
      await vi.advanceTimersByTimeAsync(20)
      // 정지: bars 없는 옛 모양 그대로(옛 앱·옛 서버도 이 알림으로 멈춘다)
      expect(last(metros(sent))).toEqual({ type: 'metronome', state: { running: false, bpm: 300, beatsPerBar: 1, startUs: 777_000 } })
      expect(last(engine.metronomeConfigs)).toEqual({ running: false, bpm: 300, beatsPerBar: 1 })
      expect(session.getState().metronome).toBeNull()
      await vi.advanceTimersByTimeAsync(5000)
      expect(metros(sent)).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('방장: 끝나기 전에 다시 켜거나 끄면 앞 계획의 정지 알림은 나가지 않는다', async () => {
    vi.useFakeTimers()
    try {
      const { session, start, sent } = setup()
      await start()
      await session.setHostMetronome(true, 300, 1, 1)
      await vi.advanceTimersByTimeAsync(500)
      // 계속 울리는 계획으로 바꿈: 정지 알림 없음
      await session.setHostMetronome(true, 300, 1)
      expect(last(sent)).toEqual({ type: 'metronome', state: { running: true, bpm: 300, beatsPerBar: 1, startUs: 777_000 } })
      await vi.advanceTimersByTimeAsync(5000)
      expect(metros(sent)).toHaveLength(2)
      expect(session.getState().metronome?.running).toBe(true)
      // 제한 계획을 켰다가 바로 끔: 정지는 한 번만
      await session.setHostMetronome(true, 300, 1, 2)
      await session.setHostMetronome(false, 300, 1)
      await vi.advanceTimersByTimeAsync(5000)
      expect(metros(sent)).toHaveLength(4)
      // 연주를 멈추면 타이머도 지운다
      await session.setHostMetronome(true, 300, 1, 1)
      await session.stop()
      const n = sent.length
      await vi.advanceTimersByTimeAsync(5000)
      expect(sent).toHaveLength(n)
    } finally {
      vi.useRealTimers()
    }
  })

  it('방장: 겹친 두 호출 — 앞 계획(마디 제한)의 정지 타이머가 뒤 계획(계속 울림)을 끊지 않는다(PR #294 M-1)', async () => {
    vi.useFakeTimers()
    try {
      const { session, start, sent, engine } = setup()
      await start()
      // 메트로놈 칸에서 2마디 시작(엔진 응답이 늦다) → 바로 녹음 카운트인 + "녹음 중에도 클릭"(계속 울림)
      engine.holdMetro = true
      const a = session.setHostMetronomePlan(true, 300, 1, 1)
      const b = session.setHostMetronomePlan(true, 120, 4)
      await vi.advanceTimersByTimeAsync(0)
      engine.releaseMetro()
      const [ta, tb] = await Promise.all([a, b])
      expect(ta?.planId).not.toBeNull()
      expect(tb?.planId).not.toBe(ta?.planId)
      expect(session.getState().metronome).toMatchObject({ running: true, bpm: 120, planId: tb?.planId })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(metros(sent).map((m) => (m.state as { running: boolean }).running)).toEqual([true, true])
      expect(session.getState().metronome?.running).toBe(true)
      expect(session.getState().metronomeFinishedPlanId ?? null).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('방장: 앞 계획이 끝날 즈음 새 계획을 켜도 새 계획은 끊기지 않는다(PR #294 재리뷰 Low)', async () => {
    vi.useFakeTimers()
    try {
      const { session, start, sent, engine } = setup()
      await start()
      await session.setHostMetronome(true, 300, 1, 1) // 끝 타이머 1100ms
      await vi.advanceTimersByTimeAsync(1000)
      engine.holdMetro = true
      const b = session.setHostMetronomePlan(true, 120, 4) // 줄 앞에서 엔진 응답을 기다린다
      await vi.advanceTimersByTimeAsync(500) // 그사이 앞 계획의 타이머가 울린다
      engine.releaseMetro()
      const tb = await b
      await vi.advanceTimersByTimeAsync(5000)
      expect(metros(sent).map((m) => (m.state as { running: boolean }).running)).toEqual([true, true])
      expect(session.getState().metronome).toMatchObject({ running: true, bpm: 120, planId: tb?.planId })
    } finally {
      vi.useRealTimers()
    }
  })

  it('방장: 겹친 두 마디 제한 계획 — 앞 계획(빠름)의 타이머는 뒤 계획을 끊지 않고, 뒤 계획의 끝에서만 정지한다', async () => {
    vi.useFakeTimers()
    try {
      const { session, start, sent, engine } = setup()
      await start()
      engine.holdMetro = true
      const a = session.setHostMetronome(true, 300, 1, 1) // 끝 1100ms
      const b = session.setHostMetronomePlan(true, 60, 1, 2) // 끝 1000 + 1.5 × 1000 = 2500ms
      await vi.advanceTimersByTimeAsync(0)
      engine.releaseMetro()
      await a
      const tb = await b
      await vi.advanceTimersByTimeAsync(2400)
      expect(metros(sent)).toHaveLength(2)
      expect(session.getState().metronome?.running).toBe(true)
      await vi.advanceTimersByTimeAsync(200)
      expect(last(metros(sent))).toMatchObject({ state: { running: false, bpm: 60 } })
      // 정상 종료는 그 계획 번호로 남는다(녹음 카운트인이 "다 셈"과 "끊김"을 구분)
      expect(session.getState().metronomeFinishedPlanId).toBe(tb?.planId)
      expect(session.getState().metronome).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('방장: 서버가 거부하면 끝 알림도 지운다', async () => {
    vi.useFakeTimers()
    try {
      const { session, start, sent } = setup()
      await start()
      await session.setHostMetronome(true, 300, 1, 1)
      session.handleSignal({ type: 'error', code: 'metronome-host-only' })
      await vi.advanceTimersByTimeAsync(5000)
      expect(metros(sent)).toHaveLength(1)
      expect(session.getState().metronome).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('방장 엔진 재시작: 정한 마디만 울리던 계획(카운트인)은 같은 계획(startUs·마디 수)으로 새 엔진에 다시 건다(P2-29 후속)', async () => {
    const { session, start, sent, engine } = setup({ others: ['B'] })
    await start()
    await session.setHostMetronome(true, 90, 3, 2)
    sent.length = 0
    session.handleSignal({ type: 'error', code: 'ssrc-conflict', message: 'x' })
    for (let i = 0; i < 8; i++) await flush()
    expect(session.getState().phase).toBe('running')
    // 정지를 알리고, 엔진 시계가 이어지므로 같은 startUs로 다시 건다 — 남은 박만 원래 자리에 울린다
    expect(metros(sent)).toEqual([
      { type: 'metronome', state: { running: false, bpm: 90, beatsPerBar: 3, startUs: 0 } },
      { type: 'metronome', state: { running: true, bpm: 90, beatsPerBar: 3, startUs: 777_000, bars: 2 } },
    ])
    expect(engine.metronomeConfigs[1]).toEqual({ running: true, bpm: 90, beatsPerBar: 3, bars: 2, startUs: 777_000 })
    expect(session.getState().metronome).toMatchObject({ bars: 2, leaderId: null })
    await session.stop()
  })

  it('따르는 쪽: bars를 엔진에 넘기고, 엔진이 다 울렸다고 하면 화면에서 내린다', async () => {
    const { session, start, engine, sent } = setup({ others: ['H'] })
    await start()
    const state = { running: true, bpm: 100, beatsPerBar: 3, startUs: 5_000_000, bars: 2 }
    session.handleSignal({ type: 'metronome', from: 'H', state })
    await flush()
    expect(engine.metronomeConfigs).toEqual([{ ...state, refPeerId: 'H' }])
    expect(session.getState().metronome).toEqual({ running: true, bpm: 100, beatsPerBar: 3, leaderId: 'H', bars: 2 })
    const report = { ...state, refPeerId: 'H', synced: true } as NonNullable<EngineStats['metronome']>
    // 아직 울리는 중, 다른 계획(옛 통계)의 finished는 무시
    engine.metroStats = { ...report, finished: false }
    await session.pollStats()
    engine.metroStats = { ...report, startUs: 1, finished: true }
    await session.pollStats()
    expect(session.getState().metronome?.running).toBe(true)
    // 이 계획을 다 울림
    engine.metroStats = { ...report, finished: true }
    await session.pollStats()
    expect(session.getState().metronome).toBeNull()
    // 따르는 쪽은 아무것도 알리지 않는다(방장만 메트로놈을 조작한다)
    expect(metros(sent)).toHaveLength(0)
    // 방장의 정지 알림이 뒤에 와도 그대로
    session.handleSignal({ type: 'metronome', from: 'H', state: { ...state, running: false } })
    expect(session.getState().metronome).toBeNull()
  })

  it('옛 방장·옛 서버(bars 없음): 끝없는 계획으로 따르고 finished를 보지 않는다, 잘못된 bars는 버린다', async () => {
    const { session, start, engine } = setup({ others: ['H'] })
    await start()
    const state = { running: true, bpm: 100, beatsPerBar: 3, startUs: 5_000_000 }
    session.handleSignal({ type: 'metronome', from: 'H', state })
    await flush()
    expect(engine.metronomeConfigs).toEqual([{ ...state, refPeerId: 'H' }])
    expect(session.getState().metronome).toEqual({ running: true, bpm: 100, beatsPerBar: 3, leaderId: 'H' })
    engine.metroStats = { ...state, refPeerId: 'H', synced: true, finished: true } as NonNullable<EngineStats['metronome']>
    await session.pollStats()
    expect(session.getState().metronome?.running).toBe(true)
    for (const bars of [0, 1.5, 1000, '2']) session.handleSignal({ type: 'metronome', from: 'H', state: { ...state, bpm: 60, bars } })
    await flush()
    expect(engine.metronomeConfigs).toHaveLength(1)
    expect(session.getState().metronome?.bpm).toBe(100)
  })
})

describe('PerformSession 음원 함께 재생 연결 (P2-38)', () => {
  const state = { type: 'backing-state', seq: 1, track: { trackId: 't1', title: '', source: 'stems', stems: ['mix'], durationFrames: 100 }, transport: { playing: false, posFrames: 0, startUs: null, refPeerId: null }, stemsOn: { mix: true }, by: {}, ready: {} }

  function backingSetup() {
    const engine = new FakeEngine() as FakeEngine & { backing: BackingEngine }
    const calls: string[] = []
    const note = (name: string) => vi.fn(async () => { calls.push(name); return null as never })
    engine.backing = {
      begin: note('begin'), loadStem: note('load'), commit: vi.fn(async (trackId) => ({ trackId, stems: ['mix'], durationFrames: 100, memoryBytes: 1 })),
      unload: note('unload'), setTransport: note('transport'), plan: note('plan'), setStems: note('stems'), setGain: note('gain'),
      convertBegin: note('cb'), convertPush: note('cp'), convertOpen: note('co'), convertStart: note('cs'), convertStatus: note('ct'), convertFinish: note('cf'), convertCancel: note('cc'),
    }
    const sent: SignalOut[] = []
    let room: string | null = 'room'
    const http: BackingHttp = {
      upload: async () => ({ trackId: 'x' }), fromStems: async () => ({ trackId: 'x' }),
      urls: async () => [{ name: 'mix', url: 'u', bytes: 1 }], download: async () => new Uint8Array(1),
    }
    const session = new PerformSession(engine, {
      send: (p) => sent.push(p), getSelfId: () => 'me', getRoomId: () => room, getOtherPerformers: () => [],
      backing: { getUserId: () => 'u', http: async () => http },
    })
    return { engine, calls, sent, session, leave: () => { room = null } }
  }

  it('연주하는 동안만 화면 상태가 있고, 장치 분실로 엔진만 다시 열 때는 곡과 상태를 유지한다', async () => {
    const t = backingSetup()
    t.session.handleSignal(state)
    expect(t.session.getState().backing ?? null).toBeNull() // 연주 전에는 버린다
    await t.session.start({ instrument: 'guitar', config: DEFAULT_ENGINE_CONFIG, nickname: 'n', isHost: false })
    expect(t.session.handleSignal(state)).toBe(true)
    await sleep(5)
    expect(t.session.getState().backing?.load.status).toBe('ready')

    t.session.handleSignal({ type: 'error', code: 'ssrc-conflict' }) // 엔진만 다시 시작
    await sleep(5)
    expect(t.session.getState()).toMatchObject({ phase: 'running', backing: { load: { status: 'ready' } } })
    t.calls.length = 0
    t.session.handleSignal(state)
    await sleep(5)
    expect(t.calls).toEqual(['stems', 'transport']) // 다시 받지 않고 같은 seq라도 적용

    t.leave()
    await t.session.stop({ notify: false })
    await sleep(5)
    expect(t.session.getState().backing).toBeNull()
    expect(last(t.calls)).toBe('unload')
  })

  it('음원 거부는 음원 오류로만 남고 연주는 이어진다', async () => {
    const t = backingSetup()
    await t.session.start({ instrument: 'guitar', config: DEFAULT_ENGINE_CONFIG, nickname: 'n', isHost: false })
    expect(t.session.handleSignal({ type: 'error', code: 'backing-not-performer', message: 'm' })).toBe(true)
    expect(t.session.getState()).toMatchObject({ phase: 'running', error: null, backing: { error: { code: 'backing-not-performer' } } })
    await t.session.stop()
  })
})

describe('PerformSession 장치 재시작 경로 — 세션과 DeviceRecovery가 맞물리는 곳 (#308 H1)', () => {
  /** 통계가 deviceLost를 2번 연속 보고한다(디바운스) → 재시작 시작. 다시 연 엔진은 정상 통계를 낸다 */
  async function loseDevice(session: PerformSession, engine: FakeEngine) {
    engine.statsRunning = false
    engine.deviceLost = true
    engine.running = false
    await session.pollStats()
    await session.pollStats()
    engine.statsRunning = true
    engine.deviceLost = false
  }
  const starts = (engine: FakeEngine) => engine.calls.filter((c) => c.startsWith('start:')).length

  it('방장 메트로놈이 울리는 중 장치 분실: 정지를 먼저 알리고, 다시 연 엔진에서 같은 BPM·박자로 새 박 0을 알린다', async () => {
    const { session, start, sent, engine } = setup({ others: ['B'] })
    await start()
    await session.setHostMetronome(true, 90, 3)
    sent.length = 0
    await loseDevice(session, engine)
    // 재시작 앞 정지: 따르는 쪽이 옛 startUs로 계속 돌지 않게 정지부터 알린다. 연주 중단은 알리지 않는다
    expect(sent).toEqual([{ type: 'metronome', state: { running: false, bpm: 90, beatsPerBar: 3, startUs: 0 } }])
    expect(session.getState()).toMatchObject({ phase: 'restarting', metronome: null })
    await vi.waitFor(() => expect(session.getState().metronome).toMatchObject({ running: true, bpm: 90, beatsPerBar: 3, leaderId: null }))
    expect(session.getState()).toMatchObject({ phase: 'running', deviceNotice: DEVICE_RECOVERED_MESSAGE })
    expect(sent.map((m) => m.type)).toEqual(['metronome', 'start-performing', 'native-descriptor', 'metronome'])
    expect(last(sent)).toEqual({ type: 'metronome', state: { running: true, bpm: 90, beatsPerBar: 3, startUs: 777_000 } })
    expect(last(engine.metronomeConfigs)).toEqual({ running: true, bpm: 90, beatsPerBar: 3 })
    await session.stop()
  })

  it('방장 메트로놈 + 장치 분실: 첫 시도가 실패해도 기억은 남아, 성공한 시도에서 한 번만 다시 켠다', async () => {
    const { session, start, sent, engine } = setup()
    await start()
    await session.setHostMetronome(true, 100, 4)
    sent.length = 0
    engine.startFailures = 1
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    await vi.waitFor(() => expect(session.getState().metronome).toMatchObject({ running: true, bpm: 100 }))
    expect(starts(engine)).toBe(3)
    const metros = sent.filter((m) => m.type === 'metronome')
    expect(metros.map((m) => (m.state as { running: boolean }).running)).toEqual([false, true])
    expect(session.getState().error).toBeNull()
    await session.stop()
  })

  it('방장 메트로놈 + 장치 재시작이 모두 실패: 새 계획을 알리지 않고 연주 중단만 알린다', async () => {
    const { session, start, sent, engine } = setup()
    await start()
    await session.setHostMetronome(true, 100, 4)
    sent.length = 0
    engine.startFailures = 99
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    expect(sent.map((m) => m.type)).toEqual(['metronome', 'native-leave', 'stop-performing'])
    expect(session.getState()).toMatchObject({ error: DEVICE_LOST_FAILED_MESSAGE, metronome: null, instrument: null, sessionId: null })
    expect(session.getState().deviceNotice ?? null).toBeNull()
  })

  it('정한 마디만 울리던 계획(카운트인)은 장치 재시작 뒤 같은 계획으로 다시 건다(P2-29 후속)', async () => {
    const { session, start, sent, engine } = setup()
    await start()
    await session.setHostMetronome(true, 120, 4, 2)
    sent.length = 0
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    await flush()
    const metros = sent.filter((m) => m.type === 'metronome')
    expect(metros.map((m) => m.state)).toEqual([
      expect.objectContaining({ running: false }),
      { running: true, bpm: 120, beatsPerBar: 4, startUs: 777_000, bars: 2 },
    ])
    await session.stop()
  })

  it('옛 세대: 재시작이 엔진을 여는 중에 사용자가 멈추면 그 엔진을 닫고, 성공 안내도 다음 시도도 없다', async () => {
    const { session, start, engine, types } = setup()
    await start()
    engine.holdStart = true
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(starts(engine)).toBe(2)) // 재시작의 엔진 시작이 진행 중
    const stopping = session.stop()
    expect(session.getState()).toMatchObject({ phase: 'idle', deviceNotice: null })
    engine.holdStart = false
    engine.finishStart()
    await stopping
    await sleep(30)
    // 늦게 뜬 엔진은 닫혔고(시작 2번 · 정지: 재시작 앞 + 버려진 엔진), 다시 열지 않는다
    expect(starts(engine)).toBe(2)
    expect(engine.running).toBe(false)
    expect(session.getState()).toMatchObject({ phase: 'idle', error: null, instrument: null })
    expect(session.getState().deviceNotice ?? null).toBeNull()
    expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
    expect(types().filter((t) => t === 'start-performing')).toHaveLength(1)
  })

  it('옛 세대: 재시작이 엔진을 여는 중에 방을 나가면(roomId 없음) 다음 시도를 하지 않고 조용히 끝난다', async () => {
    const { session, start, engine, env, types } = setup()
    await start()
    engine.holdStart = true
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(starts(engine)).toBe(2))
    const before = types().length
    env.roomId = null
    engine.holdStart = false
    engine.finishStart()
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    await sleep(30)
    expect(engine.running).toBe(false)
    expect(session.getState().error).toBe(DEVICE_LOST_FAILED_MESSAGE)
    // 방을 나간 뒤라 남은 시도는 방 없음으로 열리지 않는다(엔진 시작 없음)
    expect(starts(engine)).toBe(2)
    expect(types().slice(before)).toEqual(['native-leave', 'stop-performing'])
  })

  it('장치 분실 디바운스는 엔진이 새로 뜨면 처음부터 센다 — 재시작 앞뒤의 한 번씩은 합쳐지지 않는다', async () => {
    const { session, start, engine } = setup()
    await start()
    engine.statsRunning = false
    engine.deviceLost = true
    await session.pollStats() // 옛 엔진에서 한 번
    engine.statsRunning = true
    engine.deviceLost = false
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' }) // 엔진만 다시 시작
    await vi.waitFor(() => expect(starts(engine)).toBe(2))
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    engine.statsRunning = false
    engine.deviceLost = true
    await session.pollStats() // 새 엔진에서 한 번 — 연속 2번이 아니다
    expect(session.getState()).toMatchObject({ phase: 'running' })
    expect(session.getState().deviceNotice ?? null).toBeNull()
    await session.pollStats() // 새 엔진에서 두 번째 → 재시작
    expect(session.getState()).toMatchObject({ phase: 'restarting', deviceNotice: DEVICE_RECOVERING_MESSAGE })
    await session.stop()
  })

  it('재시작이 끝난 뒤의 ssrc 충돌 재시작은 장치 재시작과 무관하게 평소처럼 돈다(재시작 중 표시가 남지 않는다)', async () => {
    const { session, start, engine, types } = setup()
    await start()
    await loseDevice(session, engine)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    engine.startFail = 'no device'
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    // 장치 재시작 중이 아니므로 시작 실패는 오류로 보이고, 서버에 연주 중단을 알린다(#208 재리뷰 L-7)
    expect(session.getState().error).toBe('오디오 엔진 시작 실패: no device')
    expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
  })
})

describe('PerformSession 겹친 재시작 — 재시작 상태를 하나로 모으기 전의 고정 시험 (#308 H2)', () => {
  /** 통계가 deviceLost를 2번 연속 보고한다(디바운스) → 장치 재시작 시작. 다시 연 엔진은 정상 통계를 낸다 */
  async function loseDevice(session: PerformSession, engine: FakeEngine) {
    engine.statsRunning = false
    engine.deviceLost = true
    engine.running = false
    await session.pollStats()
    await session.pollStats()
    engine.statsRunning = true
    engine.deviceLost = false
  }
  const startCalls = (engine: FakeEngine) => engine.calls.filter((c) => c.startsWith('start:'))
  const count = (types: string[], type: string) => types.filter((t) => t === type).length
  const metroRunning = (sent: SignalOut[]) => sent.filter((m) => m.type === 'metronome').map((m) => (m.state as { running: boolean }).running)
  /** ssrc 충돌 재시작을 걸고, 그 재시작의 엔진 시작이 엔진 안에서 붙잡힌 데까지 간다 */
  async function ssrcRestartHeld(session: PerformSession, engine: FakeEngine) {
    engine.holdStart = true
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(startCalls(engine)).toHaveLength(2))
    expect(session.getState().phase).toBe('restarting')
  }
  const releaseStart = (engine: FakeEngine) => {
    engine.holdStart = false
    engine.finishStart()
  }

  describe('엔진 재시작 중의 장치 분실', () => {
    it('ssrc 재시작이 엔진을 여는 중에는 통계를 보지 않는다 — 장치 분실이어도 장치 재시작이 끼어들지 않고 재시작은 한 번만 연다', async () => {
      const { session, start, engine, types } = setup()
      await start()
      await ssrcRestartHeld(session, engine)
      engine.statsRunning = false
      engine.deviceLost = true
      await session.pollStats()
      await session.pollStats()
      expect(engine.calls).not.toContain('stats')
      engine.statsRunning = true
      engine.deviceLost = false
      releaseStart(engine)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
      await sleep(30)
      expect(startCalls(engine)).toEqual(['start:me', 'start:me'])
      expect(session.getState().deviceNotice ?? null).toBeNull()
      expect(session.getState().error).toBeNull()
      expect(count(types(), 'stop-performing')).toBe(0)
    })

    it('재시작 앞에 떠난 통계가 재시작 뒤에 장치 리셋을 알려도(옛 엔진의 표본) 버린다', async () => {
      const { session, start, engine } = setup()
      await start()
      engine.holdStats = true
      const polling = session.pollStats()
      await flush()
      session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
      expect(startCalls(engine)).toHaveLength(2)
      engine.holdStats = false
      engine.statsRunning = false
      engine.deviceLost = true
      engine.deviceReset = true
      engine.releaseStats?.()
      await polling
      await sleep(30)
      expect(session.getState()).toMatchObject({ phase: 'running', stats: null })
      expect(session.getState().deviceNotice ?? null).toBeNull()
      expect(startCalls(engine)).toHaveLength(2)
    })

    it('장치 재시작 중의 ssrc·key 충돌은 무시한다 — 엔진은 장치 재시작이 한 번만 열고, key 충돌 반복 판정에도 남지 않는다', async () => {
      const { session, start, engine, types } = setup()
      await start()
      await loseDevice(session, engine)
      expect(session.getState().phase).toBe('restarting')
      expect(session.handleSignal({ type: 'error', code: 'ssrc-conflict' })).toBe(true)
      expect(session.handleSignal({ type: 'error', code: 'key-conflict' })).toBe(true)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
      await sleep(30)
      expect(startCalls(engine)).toHaveLength(2)
      expect(session.getState()).toMatchObject({ error: null, deviceNotice: DEVICE_RECOVERED_MESSAGE })
      expect(count(types(), 'stop-performing')).toBe(0)
      // 무시한 key 충돌은 세지 않았다: 바로 뒤의 key 충돌은 반복(정지)이 아니라 첫 재시작이다
      session.handleSignal({ type: 'error', code: 'key-conflict' })
      await vi.waitFor(() => expect(session.getState().error).toBe(KEY_CONFLICT_MESSAGE))
      expect(session.getState().phase).toBe('running')
      expect(startCalls(engine)).toHaveLength(3)
    })

    it('장치 재시작이 엔진을 여는 중 새 clientId로 다시 붙으면: 옛 id로 뜬 엔진은 닫고(오류·알림 없이) 같은 시도를 새 id로 한 번 더 한다', async () => {
      const { session, start, engine, env, types } = setup()
      await start()
      engine.holdStart = true
      await loseDevice(session, engine)
      await vi.waitFor(() => expect(startCalls(engine)).toHaveLength(2))
      env.selfId = 'me2'
      await session.welcome('me2', false) // 장치 재시작에 맡긴다(따로 열지 않음)
      expect(startCalls(engine)).toHaveLength(2)
      releaseStart(engine)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
      await sleep(30)
      expect(startCalls(engine)).toEqual(['start:me', 'start:me', 'start:me2'])
      expect(session.getState()).toMatchObject({ sessionId: 'me2', error: null, deviceNotice: DEVICE_RECOVERED_MESSAGE })
      expect(engine.running).toBe(true)
      expect(count(types(), 'stop-performing')).toBe(0)
      expect(count(types(), 'start-performing')).toBe(2)
    })
  })

  describe('방장 메트로놈이 울리는 중의 재시작', () => {
    it('ssrc 재시작과 새 clientId 재시작이 겹쳐도 정지는 한 번, 새 엔진에서 다시 켜기도 한 번이다', async () => {
      const { session, start, engine, env, sent } = setup()
      await start()
      await session.setHostMetronome(true, 96, 3)
      sent.length = 0
      await ssrcRestartHeld(session, engine)
      env.selfId = 'me2'
      const welcomed = session.welcome('me2', false)
      releaseStart(engine)
      await welcomed
      await vi.waitFor(() => expect(session.getState().metronome).toMatchObject({ running: true, bpm: 96, beatsPerBar: 3, leaderId: null }))
      await sleep(30)
      expect(session.getState()).toMatchObject({ phase: 'running', sessionId: 'me2', error: null })
      expect(metroRunning(sent)).toEqual([false, true])
      expect(engine.metronomeConfigs.filter((c) => c.running)).toHaveLength(2) // 처음 + 다시 켜기 한 번
      expect(count(sent.map((m) => m.type), 'stop-performing')).toBe(0)
      await session.stop()
    })

    it('ssrc 재시작이 엔진을 열지 못해 멈추면 기억한 메트로놈은 버린다 — 다시 시작한 뒤의 재시작이 옛 BPM을 켜지 않는다', async () => {
      const { session, start, engine, sent } = setup()
      await start()
      await session.setHostMetronome(true, 100, 4)
      engine.startFailures = 1
      session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
      await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
      await flush()
      expect(metroRunning(sent)).toEqual([true, false])
      expect(sent.map((m) => m.type).slice(-2)).toEqual(['native-leave', 'stop-performing'])
      await start()
      sent.length = 0
      session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
      await vi.waitFor(() => expect(startCalls(engine)).toHaveLength(4))
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
      await sleep(30)
      expect(sent.filter((m) => m.type === 'metronome')).toHaveLength(0)
      expect(session.getState().metronome ?? null).toBeNull()
    })

    it('메트로놈 설정이 엔진에 걸려 있는 중 재시작: 아직 켜지지 않은 계획은 알리지도 기억하지도 않는다', async () => {
      const { session, start, engine, sent } = setup()
      await start()
      engine.holdMetro = true
      const setting = session.setHostMetronome(true, 110, 4)
      await vi.waitFor(() => expect(engine.calls).toContain('metro:true:self'))
      session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
      engine.releaseMetro()
      expect(await setting).toBe(false)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
      await sleep(30)
      expect(startCalls(engine)).toHaveLength(2)
      expect(sent.filter((m) => m.type === 'metronome')).toHaveLength(0)
      expect(session.getState().metronome ?? null).toBeNull()
      expect(session.getState().error).toBeNull()
    })

    it('장치 재시작으로 기억한 메트로놈은 모두 실패해 멈춘 뒤에는 남지 않는다 — 다시 시작한 뒤의 장치 재시작이 켜지 않는다', async () => {
      const { session, start, engine, sent } = setup()
      await start()
      await session.setHostMetronome(true, 100, 4)
      engine.startFailures = 2
      await loseDevice(session, engine)
      await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
      expect(session.getState().error).toBe(DEVICE_LOST_FAILED_MESSAGE)
      await start()
      sent.length = 0
      await loseDevice(session, engine)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
      await sleep(30)
      expect(sent.filter((m) => m.type === 'metronome')).toHaveLength(0)
      expect(session.getState().metronome ?? null).toBeNull()
      await session.stop()
    })
  })

  describe('정지 → 다시 시작 뒤의 옛 세대', () => {
    it('ssrc 재시작이 엔진을 여는 중 정지 → 다른 악기로 다시 시작: 늦게 뜬 옛 엔진은 닫고 새 시작만 연주가 된다, 옛 재시작은 아무것도 알리지 않는다', async () => {
      const { session, start, engine, types } = setup()
      await start()
      await ssrcRestartHeld(session, engine)
      const stopping = session.stop()
      expect(session.getState().phase).toBe('idle')
      const starting = session.start({ instrument: 'drums', config: DEFAULT_ENGINE_CONFIG, nickname: 'n', isHost: false })
      expect(session.getState()).toMatchObject({ phase: 'starting', instrument: 'drums' })
      releaseStart(engine)
      await stopping
      expect(await starting).toBe(true)
      await sleep(30)
      expect(session.getState()).toMatchObject({ phase: 'running', instrument: 'drums', error: null })
      expect(engine.running).toBe(true)
      expect(startCalls(engine)).toHaveLength(3)
      expect(engine.maxActive).toBe(1)
      expect(types()).toEqual([
        'start-performing', 'native-descriptor', // 처음
        'native-leave', 'stop-performing', // 사용자 정지(재시작 중에도 서버는 연주자로 안다)
        'start-performing', 'native-descriptor', // 다시 시작
      ])
    })

    it('방장 메트로놈 + ssrc 재시작이 엔진을 여는 중 정지 → 다시 시작: 옛 재시작이 기억한 메트로놈을 새 연주에 켜지 않는다', async () => {
      const { session, start, engine, sent } = setup()
      await start()
      await session.setHostMetronome(true, 100, 4)
      await ssrcRestartHeld(session, engine)
      const stopping = session.stop()
      const starting = start()
      releaseStart(engine)
      await stopping
      expect(await starting).toBe(true)
      await sleep(30)
      expect(metroRunning(sent)).toEqual([true, false])
      expect(session.getState()).toMatchObject({ phase: 'running' })
      expect(session.getState().metronome ?? null).toBeNull()
      expect(engine.metronomeConfigs.filter((c) => c.running)).toHaveLength(1)
    })

    it('장치 재시작 대기 중 정지 → 다시 시작 → ssrc 재시작이 실패: 옛 장치 재시작과 무관하게 오류를 보이고 연주 중단을 알린다', async () => {
      const { session, start, engine, types } = setup({ opts: { deviceRecoveryDelaysMs: [20, 20] } })
      await start()
      await loseDevice(session, engine)
      await session.stop()
      await start()
      engine.startFail = 'no device'
      session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
      await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
      await sleep(60) // 옛 장치 재시작의 대기가 깨어날 시간
      expect(session.getState()).toMatchObject({ phase: 'idle', error: '오디오 엔진 시작 실패: no device' })
      expect(session.getState().deviceNotice ?? null).toBeNull()
      expect(startCalls(engine)).toHaveLength(3) // 처음 · 다시 시작 · ssrc 재시작(실패) — 옛 장치 재시작은 열지 않는다
      expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
      expect(count(types(), 'stop-performing')).toBe(2)
    })
  })

  describe('다른 재시작이 기다리는 중의 재시작 실패', () => {
    it('앞 재시작(ssrc)의 엔진 시작이 실패해도 뒤 재시작(새 clientId)이 줄에 있으면 오류도 연주 중단 알림도 없다 — 뒤 재시작이 연주를 잇는다', async () => {
      const { session, start, engine, env, types } = setup()
      await start()
      await ssrcRestartHeld(session, engine)
      env.selfId = 'me2'
      const welcomed = session.welcome('me2', false)
      engine.startFailures = 1 // 붙잡힌 앞 시작만 실패
      releaseStart(engine)
      await welcomed
      await sleep(30)
      expect(session.getState()).toMatchObject({ phase: 'running', sessionId: 'me2', error: null })
      expect(startCalls(engine)).toEqual(['start:me', 'start:me', 'start:me2'])
      expect(count(types(), 'stop-performing')).toBe(0)
      expect(count(types(), 'native-leave')).toBe(0)
      expect(count(types(), 'start-performing')).toBe(2)
    })

    it('앞 재시작이 옛 id로 엔진을 띄웠으면(버려진 시작) 그 엔진을 닫고, 뒤 재시작이 새 id로 연다', async () => {
      const { session, start, engine, env, types } = setup()
      await start()
      await ssrcRestartHeld(session, engine)
      env.selfId = 'me2'
      const welcomed = session.welcome('me2', false)
      releaseStart(engine)
      await welcomed
      await sleep(30)
      expect(session.getState()).toMatchObject({ phase: 'running', sessionId: 'me2', error: null })
      expect(startCalls(engine)).toEqual(['start:me', 'start:me', 'start:me2'])
      expect(engine.calls.filter((c) => c === 'stop')).toHaveLength(2) // 재시작 앞 정지 + 버려진 엔진
      expect(engine.running).toBe(true)
      expect(count(types(), 'stop-performing')).toBe(0)
    })

    it('앞·뒤 재시작이 모두 엔진을 열지 못하면 멈추고, 연주 중단은 한 번만 알린다', async () => {
      const { session, start, engine, env, types } = setup()
      await start()
      await ssrcRestartHeld(session, engine)
      env.selfId = 'me2'
      const welcomed = session.welcome('me2', false)
      engine.startFail = 'no device'
      releaseStart(engine)
      await welcomed
      await sleep(30)
      expect(session.getState()).toMatchObject({ phase: 'idle', instrument: null, sessionId: null, error: '오디오 엔진 시작 실패: no device' })
      expect(engine.running).toBe(false)
      expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
      expect(count(types(), 'stop-performing')).toBe(1)
      expect(count(types(), 'native-leave')).toBe(1)
    })

    it('ssrc 재시작이 엔진을 멈추는 중에 새 clientId 재시작이 겹쳐도 연주는 새 id로 이어지고 연주 중단을 알리지 않는다', async () => {
      const { session, start, engine, env, types } = setup()
      await start()
      session.handleSignal({ type: 'error', code: 'ssrc-conflict' }) // 재시작 앞 정지가 줄에 있다
      env.selfId = 'me2'
      await session.welcome('me2', false)
      await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
      await sleep(30)
      expect(session.getState()).toMatchObject({ phase: 'running', sessionId: 'me2', error: null })
      expect(engine.running).toBe(true)
      expect(engine.maxActive).toBe(1)
      // 두 재시작의 순서에 따라 엔진을 한 번 또는 두 번(버려진 시작 포함) 열지만, 모두 새 id다
      expect(startCalls(engine).every((c, i) => i === 0 || c === 'start:me2')).toBe(true)
      expect(count(types(), 'stop-performing')).toBe(0)
      expect(count(types(), 'start-performing')).toBe(2)
      expect(count(types(), 'native-leave')).toBe(0)
    })

    it('ssrc 재시작이 엔진을 멈추는 중에 새 clientId 재시작이 겹치고 엔진이 열리지 않으면 멈추고 연주 중단을 알린다', async () => {
      const { session, start, engine, env, types } = setup()
      await start()
      engine.startFail = 'no device'
      session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
      env.selfId = 'me2'
      await session.welcome('me2', false)
      await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
      await sleep(30)
      expect(session.getState()).toMatchObject({ phase: 'idle', error: '오디오 엔진 시작 실패: no device' })
      expect(engine.running).toBe(false)
      expect(types().slice(-2)).toEqual(['native-leave', 'stop-performing'])
      expect(count(types(), 'stop-performing')).toBe(1)
      expect(count(types(), 'native-leave')).toBe(1)
    })
  })
})

describe('PerformSession 재시작이 남겨 둔 일 — 세션과 restartLogic이 맞물리는 곳 (#308 H2)', () => {
  const startCalls = (engine: FakeEngine) => engine.calls.filter((c) => c.startsWith('start:'))
  const count = (types: string[], type: string) => types.filter((t) => t === type).length
  async function ssrcRestart(session: PerformSession, engine: FakeEngine, starts: number) {
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(startCalls(engine)).toHaveLength(starts))
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    await flush()
  }

  it('재시작으로 다시 켠 방장 메트로놈은 한 번 쓰면 잊는다 — 그 뒤 끈 메트로놈을 다음 재시작이 켜지 않는다', async () => {
    const { session, start, engine, sent } = setup()
    await start()
    await session.setHostMetronome(true, 100, 4)
    await ssrcRestart(session, engine, 2)
    await vi.waitFor(() => expect(session.getState().metronome).toMatchObject({ running: true, bpm: 100 }))
    await session.setHostMetronome(false, 100, 4)
    sent.length = 0
    await ssrcRestart(session, engine, 3)
    await sleep(30)
    expect(sent.filter((m) => m.type === 'metronome')).toHaveLength(0)
    expect(session.getState().metronome ?? null).toBeNull()
  })

  it('재시작 실패로 연주 중단을 알린 뒤에는 밀린 알림이 없다 — 다시 시작한 뒤 재시작 중에 방을 나가도(버려진 시작) 또 알리지 않는다', async () => {
    const { session, start, engine, env, types } = setup()
    await start()
    engine.startFailures = 1
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    await flush()
    expect(count(types(), 'stop-performing')).toBe(1)
    await start()
    engine.holdStart = true
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(startCalls(engine)).toHaveLength(4))
    env.roomId = null // 재시작이 엔진을 여는 중 퇴장
    engine.holdStart = false
    engine.finishStart()
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    await sleep(30)
    expect(session.getState().error).toBeNull()
    expect(engine.running).toBe(false)
    expect(count(types(), 'stop-performing')).toBe(1)
    expect(count(types(), 'native-leave')).toBe(1)
  })

  it('겹친 재시작에서 한쪽이 실패하고 다른 쪽이 연주를 이으면 밀린 알림은 사라진다 — 뒤의 버려진 재시작이 연주 중단을 알리지 않는다', async () => {
    const { session, start, engine, env, types } = setup()
    await start()
    engine.startFailures = 1
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' }) // 재시작 앞 정지가 줄에 있다
    env.selfId = 'me2'
    await session.welcome('me2', false)
    await vi.waitFor(() => expect(session.getState().phase).toBe('running'))
    await sleep(30)
    expect(session.getState()).toMatchObject({ sessionId: 'me2', error: null })
    expect(count(types(), 'stop-performing')).toBe(0)
    const starts = startCalls(engine).length
    engine.holdStart = true
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await vi.waitFor(() => expect(startCalls(engine)).toHaveLength(starts + 1))
    env.roomId = null
    engine.holdStart = false
    engine.finishStart()
    await vi.waitFor(() => expect(session.getState().phase).toBe('idle'))
    await sleep(30)
    expect(count(types(), 'stop-performing')).toBe(0)
    expect(count(types(), 'native-leave')).toBe(0)
  })

  it('장치 재시작이 엔진을 여는 중 방을 나가면 그 시작은 버려져 곧바로 idle이 된다(재시작 중으로 남지 않는다) — 포기 안내는 그 뒤다', async () => {
    const { session, start, engine, env } = setup()
    await start()
    engine.holdStart = true
    engine.statsRunning = false
    engine.deviceLost = true
    engine.running = false
    await session.pollStats()
    await session.pollStats()
    await vi.waitFor(() => expect(startCalls(engine)).toHaveLength(2))
    const seen: { phase: string; error: string | null }[] = []
    session.subscribe((s) => seen.push({ phase: s.phase, error: s.error }))
    env.roomId = null
    engine.holdStart = false
    engine.finishStart()
    await vi.waitFor(() => expect(session.getState().error).toBe(DEVICE_LOST_FAILED_MESSAGE))
    expect(seen[0]).toEqual({ phase: 'idle', error: null })
    expect(startCalls(engine)).toHaveLength(2)
  })
})

describe('PerformSession 재시작 앞 정지 중의 사용자 정지 — 재시작이 연주를 되살리지 않는다', () => {
  const startCalls = (engine: FakeEngine) => engine.calls.filter((c) => c.startsWith('start:'))

  it('ssrc 재시작이 엔진을 멈추는 중에 사용자가 멈추면: 엔진을 다시 열지 않고 start-performing도 다시 보내지 않는다', async () => {
    const { session, start, engine, types } = setup({ others: ['B'] })
    await start()
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' }) // 재시작 앞 engine_stop이 줄에 있다
    expect(session.getState().phase).toBe('restarting')
    await session.stop()
    await sleep(30)
    expect(session.getState()).toMatchObject({ phase: 'idle', instrument: null, sessionId: null, error: null })
    expect(engine.running).toBe(false)
    expect(startCalls(engine)).toEqual(['start:me'])
    expect(types()).toEqual(['start-performing', 'native-descriptor', 'native-leave', 'stop-performing'])
  })

  it('새 clientId 재시작이 엔진을 멈추는 중에 사용자가 멈추면: 새 id로 열지 않고, 기억한 방장 메트로놈도 켜지 않는다', async () => {
    const { session, start, engine, env, sent } = setup()
    await start()
    await session.setHostMetronome(true, 100, 4)
    env.selfId = 'me2'
    const welcomed = session.welcome('me2', false)
    await session.stop()
    await welcomed
    await sleep(30)
    expect(session.getState()).toMatchObject({ phase: 'idle', error: null })
    expect(session.getState().metronome ?? null).toBeNull()
    expect(engine.running).toBe(false)
    expect(startCalls(engine)).toEqual(['start:me'])
    expect(sent.filter((m) => m.type === 'start-performing')).toHaveLength(1)
    expect(sent.filter((m) => m.type === 'metronome').map((m) => (m.state as { running: boolean }).running)).toEqual([true, false])
    expect(sent.map((m) => m.type).slice(-2)).toEqual(['native-leave', 'stop-performing'])
  })

  it('재시작이 엔진을 멈추는 중에 멈추고 다른 악기로 다시 시작하면: 사용자의 시작만 엔진을 열고, 옛 재시작은 끼어들지 않는다', async () => {
    const { session, start, engine, types } = setup()
    await start()
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    const stopping = session.stop()
    const starting = session.start({ instrument: 'drums', config: DEFAULT_ENGINE_CONFIG, nickname: 'n', isHost: false })
    await stopping
    expect(await starting).toBe(true)
    await sleep(30)
    expect(session.getState()).toMatchObject({ phase: 'running', instrument: 'drums', error: null })
    expect(startCalls(engine)).toHaveLength(2)
    expect(engine.maxActive).toBe(1)
    expect(types()).toEqual(['start-performing', 'native-descriptor', 'native-leave', 'stop-performing', 'start-performing', 'native-descriptor'])
  })

  it('알림 없는 바깥 정지(서버가 연주를 거부해 내림)가 재시작 앞 정지 중에 오면: 다시 열지 않고 서버에 아무것도 보내지 않는다', async () => {
    const { session, start, engine, types } = setup()
    await start()
    session.handleSignal({ type: 'error', code: 'ssrc-conflict' })
    await session.stop({ notify: false, error: '연주가 거부되었습니다.' })
    await sleep(30)
    expect(session.getState()).toMatchObject({ phase: 'idle', instrument: null, error: '연주가 거부되었습니다.' })
    expect(engine.running).toBe(false)
    expect(startCalls(engine)).toEqual(['start:me'])
    // 서버가 먼저 연주자에서 내렸다: 연주 중단도, 밀린 알림도 보내지 않는다
    expect(types()).toEqual(['start-performing', 'native-descriptor'])
  })

  it('key 충돌 재시작이 끝나기 전에(방장 메트로놈을 다시 켜는 중) 멈추고 다시 시작하면: 사용자가 새로 연 연주에 "새 키로 다시 시작" 안내를 붙이지 않는다', async () => {
    const { session, start, engine } = setup()
    await start()
    await session.setHostMetronome(true, 100, 4)
    engine.holdMetro = true // 재시작이 새 엔진에서 메트로놈을 다시 켜는 명령을 붙잡는다 — 재시작은 아직 끝나지 않았다
    session.handleSignal({ type: 'error', code: 'key-conflict' })
    await vi.waitFor(() => expect(engine.calls.filter((c) => c === 'metro:true:self')).toHaveLength(2))
    expect(session.getState()).toMatchObject({ phase: 'running', error: null })
    const stopping = session.stop()
    const starting = start()
    engine.releaseMetro()
    await stopping
    expect(await starting).toBe(true)
    await sleep(30)
    expect(session.getState()).toMatchObject({ phase: 'running', error: null })
    expect(session.getState().metronome ?? null).toBeNull()
    expect(startCalls(engine)).toHaveLength(3)
  })
})
