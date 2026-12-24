/**
 * PeerConnector 단위 시험 — 세션 없이 가짜 host(통로·조회)만으로. 세션에 붙었을 때의 동작(상태기계·재시작·정지와의 순서,
 * 첫 소리 추적)은 performSession.test.ts가 바깥 API로 본다("M1: add_peer 실패를 백오프로 재시도" 등).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LocalDescriptor, PeerPa } from './engineApi'
import { PeerConnector, type PeerConnectorHost } from './peerConnector'

const desc = (ssrc: number): LocalDescriptor => ({ ssrc, key: `key-${ssrc}`, candidates: [{ kind: 'lan', addr: '192.168.0.2:5000' }] })

const last = (log: string[]) => log[log.length - 1]

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function setup(retryDelaysMs = [10, 20, 40]) {
  const world = { gen: 1, failures: 0, lead: 123 as number | null, pa: null as PeerPa | null }
  /** 일어난 일을 순서대로 */
  const log: string[] = []
  const calls: { peerId: string; descriptor: LocalDescriptor; lead: number | null | undefined; pa?: PeerPa | null }[] = []
  let queue: Promise<unknown> = Promise.resolve()
  const host: PeerConnectorHost = {
    generation: () => world.gen,
    enqueue: (fn) => {
      const run = queue.then(fn, fn)
      queue = run.catch(() => {})
      return run
    },
    beforeAdd: (peerId) => {
      log.push(`before:${peerId}`)
      return world.lead
    },
    peerPa: () => world.pa,
    onAdded: (peerId) => log.push(`added:${peerId}`),
    onAddFailed: (peerId) => log.push(`failed:${peerId}`),
    onRetryDue: (peerId) => log.push(`retry:${peerId}`),
  }
  const engine = {
    addPeer: async (peerId: string, descriptor: LocalDescriptor, lead?: number | null, pa?: PeerPa | null) => {
      log.push(`engine:${peerId}`)
      calls.push({ peerId, descriptor, lead, ...(pa ? { pa } : {}) })
      if (world.failures > 0) {
        world.failures--
        throw new Error('add 실패')
      }
    },
  }
  const connector = new PeerConnector(engine, host, { retryDelaysMs })
  return { connector, world, log, calls }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('PeerConnector 등록', () => {
  it('큐에서 부르는 순간 세션에 알리고, 받은 entryLeadMs와 함께 엔진에 넘긴 뒤 성공을 알린다', async () => {
    const { connector, log, calls } = setup()
    connector.add('B', desc(2))
    expect(log).toEqual([]) // 큐 차례가 오기 전에는 아무것도 부르지 않는다
    await flush()
    expect(log).toEqual(['before:B', 'engine:B', 'added:B'])
    expect(calls).toEqual([{ peerId: 'B', descriptor: desc(2), lead: 123 }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('관객 PA 값(P2-30)은 큐에서 부르는 순간의 값을 같이 넘긴다 — 재시도 때도 그때의 값', async () => {
    const { connector, world, calls } = setup()
    world.failures = 1
    world.pa = { gain: 0.5, muted: true, pan: -1 }
    connector.add('B', desc(2))
    await flush()
    expect(calls[0].pa).toEqual({ gain: 0.5, muted: true, pan: -1 })
    // 실패 뒤 재시도 사이에 값이 바뀌었다
    world.pa = { gain: 2, muted: false, pan: 0.5 }
    connector.add('B', desc(2))
    await flush()
    expect(calls[1].pa).toEqual({ gain: 2, muted: false, pan: 0.5 })
  })

  it('세션이 입장 구간을 모르면 null을 넘긴다', async () => {
    const { connector, world, calls } = setup()
    world.lead = null
    connector.add('B', desc(2))
    await flush()
    expect(calls[0].lead).toBeNull()
  })

  it('큐에서 기다리는 사이 세대가 바뀌면(정지·재시작) 첫 소리 기준을 적지 않고 결과도 알리지 않는다', async () => {
    const { connector, world, log, calls } = setup()
    connector.add('B', desc(2))
    world.gen++
    await flush()
    // 엔진 호출 자체는 예전처럼 나간다(정지가 큐에서 먼저 서 있으므로 실제로는 꺼진 엔진이 거부한다)
    expect(log).toEqual(['engine:B'])
    expect(calls[0].lead).toBeNull()
  })

  it('엔진 호출 중에 세대가 바뀌면 실패해도 재시도를 걸지 않는다', async () => {
    const { connector, world, log } = setup()
    world.failures = 1
    connector.add('B', desc(2))
    await Promise.resolve() // 큐 작업 시작(beforeAdd·엔진 호출)
    world.gen++
    await flush()
    expect(log).toEqual(['before:B', 'engine:B'])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('PeerConnector 재시도', () => {
  /** 세션이 하는 것처럼: 재시도할 때가 되면 같은 descriptor로 다시 등록 */
  const retryAll = async (ctx: ReturnType<typeof setup>, peerId: string, ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    if (last(ctx.log) === `retry:${peerId}`) {
      ctx.connector.add(peerId, desc(2))
      await flush()
    }
  }

  it('실패를 알린 뒤 retryDelaysMs 간격으로 재시도할 때를 알린다', async () => {
    const ctx = setup()
    ctx.world.failures = 2
    ctx.connector.add('B', desc(2))
    await flush()
    expect(ctx.log).toEqual(['before:B', 'engine:B', 'failed:B'])
    await vi.advanceTimersByTimeAsync(9)
    expect(ctx.log).toHaveLength(3)
    await retryAll(ctx, 'B', 1)
    expect(ctx.log.slice(3)).toEqual(['retry:B', 'before:B', 'engine:B', 'failed:B'])
    await vi.advanceTimersByTimeAsync(19) // 두 번째 간격은 20ms
    expect(ctx.log).toHaveLength(7)
    await retryAll(ctx, 'B', 1)
    expect(ctx.log.slice(7)).toEqual(['retry:B', 'before:B', 'engine:B', 'added:B'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('간격을 다 쓰면 그만두고, 그 뒤 새 등록은 처음 간격부터 다시 센다', async () => {
    const ctx = setup([10, 20])
    ctx.world.failures = 3
    ctx.connector.add('B', desc(2))
    await flush()
    await retryAll(ctx, 'B', 10)
    await retryAll(ctx, 'B', 20)
    expect(ctx.log.filter((l) => l === 'failed:B')).toHaveLength(3)
    expect(vi.getTimerCount()).toBe(0) // 세 번째 실패는 재시도를 걸지 않는다
    // 상대가 새 descriptor를 보냈다: 실패하면 첫 간격(10ms)으로 다시
    ctx.world.failures = 1
    ctx.connector.add('B', desc(3))
    await flush()
    await vi.advanceTimersByTimeAsync(10)
    expect(last(ctx.log)).toBe('retry:B')
  })

  it('성공하면 시도 수를 지운다 — 다음 실패는 첫 간격부터', async () => {
    const ctx = setup()
    ctx.world.failures = 1
    ctx.connector.add('B', desc(2))
    await flush()
    await retryAll(ctx, 'B', 10) // 성공
    ctx.world.failures = 1
    ctx.connector.add('B', desc(3))
    await flush()
    await vi.advanceTimersByTimeAsync(10)
    expect(last(ctx.log)).toBe('retry:B')
  })

  it('피어가 떠나면 그 피어의 재시도만 지우고 시도 수도 처음으로', async () => {
    const ctx = setup()
    ctx.world.failures = 2
    ctx.connector.add('B', desc(2))
    ctx.connector.add('C', desc(3))
    await flush()
    expect(vi.getTimerCount()).toBe(2)
    ctx.connector.peerGone('B')
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(10)
    expect(ctx.log.filter((l) => l.startsWith('retry:'))).toEqual(['retry:C'])
    // B가 다시 와서 실패하면 첫 간격(10ms)
    ctx.world.failures = 1
    ctx.connector.add('B', desc(4))
    await flush()
    await vi.advanceTimersByTimeAsync(10)
    expect(last(ctx.log)).toBe('retry:B')
  })

  it('stopped·dispose는 걸린 재시도를 모두 지운다', async () => {
    for (const end of ['stopped', 'dispose'] as const) {
      const ctx = setup()
      ctx.world.failures = 2
      ctx.connector.add('B', desc(2))
      ctx.connector.add('C', desc(3))
      await flush()
      expect(vi.getTimerCount()).toBe(2)
      ctx.connector[end]()
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(1000)
      expect(ctx.log.some((l) => l.startsWith('retry:'))).toBe(false)
    }
  })
})
