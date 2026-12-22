/**
 * PerformRelay 단위 시험 — 세션 없이 가짜 host(통로·조회)만으로. 세션에 붙었을 때의 동작(재시작·정지와의 순서)은
 * performSession.test.ts의 "릴레이 토큰" 절이 바깥 API로 본다.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineStats, RelayConfig, RelayStats } from './engineApi'
import { PerformRelay, type PerformRelayHost } from './performRelay'

const token = 'A'.repeat(70)
const relayMsg = (ssrc: number, expiresIn = 120) => ({ type: 'relay-token', token, addr: 'relay.example.com:3478', ssrc, expiresAt: 1_700_000_000, expiresIn })
const statsWith = (state: RelayStats['state']) =>
  ({ relay: { state, addr: '1.2.3.4:3478', rttMs: 20, txKbps: 100, overBudget: false } }) as unknown as EngineStats

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function setup() {
  const clock = { now: 0 }
  const world = { running: true, gen: 1, fail: null as string | null }
  const configs: (RelayConfig | null)[] = []
  const sent: string[] = []
  const errors: (string | null)[] = []
  let queue: Promise<unknown> = Promise.resolve()
  const host: PerformRelayHost = {
    send: (p) => sent.push(p.type),
    isRunning: () => world.running,
    generation: () => world.gen,
    enqueue: (fn) => {
      const run = queue.then(fn, fn)
      queue = run.catch(() => {})
      return run
    },
    onError: (e) => errors.push(e),
  }
  const engine = {
    setRelay: async (relay: RelayConfig | null) => {
      if (world.fail) throw world.fail
      configs.push(relay)
    },
  }
  const relay = new PerformRelay(engine, host, { retryMs: 20, now: () => clock.now })
  return { relay, clock, world, configs, sent, errors }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('PerformRelay 토큰 받기', () => {
  it('엔진이 뜬 뒤 내 ssrc의 토큰만 엔진에 넘긴다', async () => {
    const { relay, configs } = setup()
    relay.handleSignal(relayMsg(1)) // engineStarted 전: ssrc를 모른다
    relay.engineStarted(1)
    relay.handleSignal(relayMsg(2))
    relay.handleSignal(relayMsg(1))
    await flush()
    expect(configs).toEqual([{ addr: 'relay.example.com:3478', token, expiresInSec: 120 }])
    relay.stopped()
  })

  it('엔진이 돌지 않으면 받지 않고, 정지하면 ssrc를 잊는다', async () => {
    const { relay, world, configs } = setup()
    relay.engineStarted(1)
    world.running = false
    relay.handleSignal(relayMsg(1))
    world.running = true
    relay.stopped()
    relay.handleSignal(relayMsg(1))
    await flush()
    expect(configs).toEqual([])
  })

  it('큐에서 기다리는 사이 세대가 바뀌면(정지·재시작) 엔진에 넘기지 않는다', async () => {
    const { relay, world, configs, errors } = setup()
    relay.engineStarted(1)
    relay.handleSignal(relayMsg(1))
    world.gen++
    await flush()
    expect(configs).toEqual([])
    expect(errors).toEqual([])
    relay.stopped()
  })

  it('설정 실패 사유를 알리고, 다음 성공에서 한 번 지운다. 실패가 없었으면 알리지 않는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { relay, world, errors } = setup()
    relay.engineStarted(1)
    relay.handleSignal(relayMsg(1))
    await flush()
    expect(errors).toEqual([])
    world.fail = '허용되지 않는 릴레이 주소'
    relay.handleSignal(relayMsg(1))
    await flush()
    expect(errors).toEqual(['허용되지 않는 릴레이 주소'])
    world.fail = null
    relay.handleSignal(relayMsg(1))
    relay.handleSignal(relayMsg(1))
    await flush()
    expect(errors).toEqual(['허용되지 않는 릴레이 주소', null])
    relay.stopped()
  })

  it('정지는 실패 사유를 잊는다(세션이 같은 때 지운다) — 다음 엔진의 첫 성공에서 다시 알리지 않는다', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { relay, world, errors } = setup()
    relay.engineStarted(1)
    world.fail = 'x'
    relay.handleSignal(relayMsg(1))
    await flush()
    relay.stopped()
    world.fail = null
    relay.engineStarted(2)
    relay.handleSignal(relayMsg(2))
    await flush()
    expect(errors).toEqual(['x'])
    relay.stopped()
  })
})

describe('PerformRelay 갱신 요청', () => {
  it('만료 60초 전에 요청하고 응답이 없으면 retryMs마다 다시, 정지하면 멈춘다', async () => {
    vi.useFakeTimers()
    const { relay, sent } = setup()
    relay.engineStarted(1)
    relay.handleSignal(relayMsg(1, 120))
    await vi.advanceTimersByTimeAsync(59_999)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(40)
    expect(sent).toHaveLength(3)
    relay.stopped()
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual(['relay-token-request', 'relay-token-request', 'relay-token-request'])
  })

  it('엔진이 멈춘 뒤 울린 타이머는 요청하지 않고 다시 걸지도 않는다', async () => {
    vi.useFakeTimers()
    const { relay, world, sent } = setup()
    relay.engineStarted(1)
    relay.handleSignal(relayMsg(1, 120))
    world.running = false
    await vi.advanceTimersByTimeAsync(200_000)
    expect(sent).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  // L1(#308): 요청 간격은 주입한 시계로 잰다 — 벽시계(Date.now)를 돌리지 않아도 시험할 수 있다
  it('expired/unreachable 통계면 바로 요청하되 주입한 시계로 retryMs에 한 번까지', () => {
    vi.useFakeTimers()
    const { relay, clock, sent } = setup()
    relay.engineStarted(1)
    relay.onStats(statsWith('bound'))
    relay.onStats(statsWith('rejected')) // 거절(정원 등)은 새 토큰으로 풀리지 않는다
    expect(sent).toHaveLength(0)
    relay.onStats(statsWith('unreachable'))
    expect(sent).toHaveLength(1)
    clock.now = 19
    relay.onStats(statsWith('expired'))
    expect(sent).toHaveLength(1)
    clock.now = 20
    relay.onStats(statsWith('expired'))
    expect(sent).toHaveLength(2)
    relay.stopped()
  })

  it('정지하면 요청 간격 제한도 처음으로 — 새 엔진의 첫 보고에서 바로 요청한다', () => {
    vi.useFakeTimers()
    const { relay, sent } = setup()
    relay.engineStarted(1)
    relay.onStats(statsWith('unreachable'))
    relay.stopped()
    relay.engineStarted(2)
    relay.onStats(statsWith('unreachable')) // 시계는 그대로(0ms 지남)
    expect(sent).toHaveLength(2)
    relay.stopped()
  })

  it('dispose는 걸린 타이머를 지운다', () => {
    vi.useFakeTimers()
    const { relay } = setup()
    relay.engineStarted(1)
    relay.handleSignal(relayMsg(1))
    expect(vi.getTimerCount()).toBe(1)
    relay.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })
})
