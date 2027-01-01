import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MixLevels } from './engineApi'
import { LEVELS_CHANNEL, parseLevelFrame, peerTag } from './levelFrame'
import {
  LEVELS_HINT_MS,
  LEVELS_MAX_BUFFERED_BYTES,
  MixBroadcaster,
  MixSource,
  MixSourceReleasedError,
  MixSubscribeError,
  RECONCILE_AFTER_MISMATCHES,
  RESUBSCRIBE_BACKOFF_MAX_MS,
  RESUBSCRIBE_BACKOFF_MS,
  SUBSCRIBE_TIMEOUT_MS,
  UNSUBSCRIBE_TIMEOUT_MS,
  buildWorkletSource,
  createMixRing,
  levelFrameSender,
  type MixGraph,
  type MixSourceDeps,
  type MixTapView,
  type PeerConnectionLike,
} from './mixBridge'

/**
 * 가짜 타이머로 시간을 ms만큼 흘린다(P3-29). 실제 sleep은 부하에 따라 타이머가 몰려 돌고, setTimeout(단조 시계)과
 * Date.now()(벽시계)가 1ms 어긋나 시간 판정 시험이 가끔 실패했다. 가짜 타이머는 둘을 같은 시계로 움직인다.
 */
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** 타이머를 쓰는 describe 안에서 부른다 */
function useFakeClock() {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
}
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

/** 인터리브 스테레오 청크, 값 = 시작값부터 1씩 증가 (L/R 같은 값) */
function chunk(frames: number, start = 0): Float32Array {
  const c = new Float32Array(frames * 2)
  for (let i = 0; i < frames; i++) {
    c[i * 2] = start + i
    c[i * 2 + 1] = start + i
  }
  return c
}

describe('createMixRing (L4)', () => {
  const N = 128
  it('prebuffer 전에는 무음, 이후 순서대로 출력', () => {
    const ring = createMixRing(1000, 300, 600, 50)
    const L = new Float32Array(N)
    const R = new Float32Array(N)
    ring.push(chunk(200, 1))
    ring.pull(L, R)
    expect(L.every((v) => v === 0)).toBe(true)
    ring.push(chunk(200, 201))
    ring.pull(L, R)
    expect(L[0]).toBe(1)
    expect(L[127]).toBe(128)
    expect(R[5]).toBe(6)
  })

  it('넘치면 한 번에 목표 수위(prebuffer)로 줄인다 → 지연이 최대치에 고정되지 않음', () => {
    const ring = createMixRing(1000, 300, 600, 50)
    ring.push(chunk(700, 0))
    expect(ring.size()).toBe(300)
    expect(ring.stats().trims).toBe(1)
    const L = new Float32Array(N)
    ring.pull(L, new Float32Array(N))
    // 가장 오래된 400개를 버렸으므로 400부터
    expect(L[0]).toBe(400)
  })

  it('언더런 후에는 다시 prebuffer까지 채운 뒤 재생', () => {
    const ring = createMixRing(1000, 300, 600, 300)
    ring.push(chunk(300))
    const L = new Float32Array(N)
    const R = new Float32Array(N)
    ring.pull(L, R)
    ring.pull(L, R)
    ring.pull(L, R) // 남은 44 < 128 → 언더런
    expect(ring.stats().underruns).toBe(1)
    expect(L.every((v) => v === 0)).toBe(true)
  })

  it('드리프트 보정: 수위가 낮으면 블록당 1샘플 덜 쓰고, 높으면 1샘플 더 쓴다', () => {
    const low = createMixRing(2000, 400, 1500, 50)
    low.push(chunk(400))
    const L = new Float32Array(N)
    const R = new Float32Array(N)
    low.pull(L, R) // 400 → 272: 정상
    low.pull(L, R) // 272 < 350 → 127만 소비
    expect(low.stats().stretched).toBe(1)
    expect(low.size()).toBe(272 - 127)

    const high = createMixRing(2000, 400, 1500, 50)
    high.push(chunk(1000))
    high.pull(L, R) // 1000 > 450 → 129 소비
    expect(high.stats().skipped).toBe(1)
    expect(high.size()).toBe(1000 - 129)
    // 출력은 여전히 단조 증가 (끊김 없이 1샘플만 건너뜀)
    for (let i = 1; i < N; i++) expect(L[i]).toBeGreaterThan(L[i - 1])
  })

  it('워크릿 소스는 자체 완결: 문자열로 평가해도 링이 동작', () => {
    let registered: unknown = null
    class FakeProcessor {
      port = { onmessage: null as ((e: { data: unknown }) => void) | null }
    }
    const factory = new Function('AudioWorkletProcessor', 'registerProcessor', buildWorkletSource())
    factory(FakeProcessor, (_name: string, cls: unknown) => { registered = cls })
    const Proc = registered as new (o: unknown) => FakeProcessor & { process(i: unknown, o: Float32Array[][]): boolean }
    const proc = new Proc({ processorOptions: { capacityFrames: 1000, prebufferFrames: 100, highWaterFrames: 600, driftFrames: 900 } })
    proc.port.onmessage!({ data: chunk(200, 1) })
    const out = [[new Float32Array(N), new Float32Array(N)]]
    expect(proc.process([], out)).toBe(true)
    expect(out[0][0][0]).toBe(1)
    expect(out[0][1][9]).toBe(10)
  })
})

class FakeGraphDeps implements MixSourceDeps {
  graphs: { closed: boolean; pushed: number }[] = []
  subscribes = 0
  unsubscribes = 0
  /** 구독·해제에 실려 온 구독 번호(부른 순서대로) */
  subscribeIds: number[] = []
  unsubscribeIds: number[] = []
  holdGraph = false
  graphFail = false
  /** true면 구독 해제의 답이 오지 않는다(answerUnsubscribes()를 부를 때까지) */
  holdUnsubscribe = false
  /** 구독마다 넘긴 청크 콜백(엔진이 20 ms마다 부르는 자리) — 옛 구독의 것도 남겨 둔다 */
  onChunks: ((samples: Float32Array) => void)[] = []
  /** 마지막 구독이 넘긴 레벨 콜백(엔진이 100 ms마다 부르는 자리) */
  onLevels: ((levels: MixLevels) => void) | null = null
  private releaseGraph: (() => void) | null = null
  private heldUnsubscribes: (() => void)[] = []
  /** true면 구독의 답이 오지 않는다(finishSubscribe()를 부를 때까지) */
  holdSubscribe = false
  private releaseSubscribe: (() => void) | null = null
  finishSubscribe() {
    this.releaseSubscribe?.()
  }
  finishGraph() {
    this.releaseGraph?.()
  }
  /** 답이 오지 않던 구독 해제들의 답이 뒤늦게 온다 */
  answerUnsubscribes() {
    for (const answer of this.heldUnsubscribes.splice(0)) answer()
  }
  async createGraph(): Promise<MixGraph> {
    if (this.holdGraph) await new Promise<void>((r) => { this.releaseGraph = r })
    if (this.graphFail) throw new Error('addModule failed')
    const g = { closed: false, pushed: 0 }
    this.graphs.push(g)
    return {
      stream: { id: `s${this.graphs.length}`, getAudioTracks: () => [{}] } as unknown as MediaStream,
      push: () => { g.pushed++ },
      resume: () => {},
      close: async () => { g.closed = true },
    }
  }
  async subscribe(id: number, onChunk: (samples: Float32Array) => void, onLevels?: (levels: MixLevels) => void) {
    this.subscribes++
    this.subscribeIds.push(id)
    this.onChunks.push(onChunk)
    this.onLevels = onLevels ?? null
    if (this.holdSubscribe) await new Promise<void>((r) => { this.releaseSubscribe = r })
  }
  async unsubscribe(id: number) {
    this.unsubscribes++
    this.unsubscribeIds.push(id)
    if (this.holdUnsubscribe) await new Promise<void>((r) => { this.heldUnsubscribes.push(r) })
  }
}

describe('MixSource', () => {
  it('lease 참조 카운트: 마지막 release에서 구독 해제', async () => {
    const deps = new FakeGraphDeps()
    const src = new MixSource(deps)
    const a = await src.acquire()
    const b = await src.acquire()
    expect(deps.subscribes).toBe(1)
    a.release()
    a.release() // 중복 release 무시
    expect(src.refCount).toBe(1)
    b.release()
    await flush()
    expect(deps.unsubscribes).toBe(1)
    expect(deps.graphs[0].closed).toBe(true)
  })

  it('M5: 여는 도중 모두 release되면 열린 뒤 바로 닫는다 (구독 누수 없음)', async () => {
    const deps = new FakeGraphDeps()
    deps.holdGraph = true
    const src = new MixSource(deps)
    const p = src.acquire()
    await flush()
    // acquire를 기다리는 쪽이 아직 lease가 없으므로 invalidate로 시뮬레이션하지 않고 refs만 0으로 만든다
    src.invalidate()
    deps.finishGraph()
    await expect(p).rejects.toThrow()
    await flush()
    expect(deps.subscribes).toBe(0)
    expect(deps.graphs[0].closed).toBe(true)
    expect(src.active).toBe(false)
  })

  it('M4: invalidate 후 다음 acquire는 새로 구독하고, 이전 lease의 release는 무시', async () => {
    const deps = new FakeGraphDeps()
    const src = new MixSource(deps)
    const old = await src.acquire()
    src.invalidate()
    await flush()
    expect(deps.unsubscribes).toBe(1)
    const fresh = await src.acquire()
    expect(deps.subscribes).toBe(2)
    expect(fresh.stream).not.toBe(old.stream)
    old.release()
    expect(src.refCount).toBe(1)
    expect(src.active).toBe(true)
  })

  it('L5: 그래프 생성 실패는 전파되고 참조를 남기지 않는다', async () => {
    const deps = new FakeGraphDeps()
    deps.graphFail = true
    const src = new MixSource(deps)
    await expect(src.acquire()).rejects.toThrow('addModule failed')
    expect(src.refCount).toBe(0)
  })
})

describe('MixSource — 구독 해제의 답이 오지 않을 때', () => {
  useFakeClock()
  const chunk = () => new Float32Array(4)
  const levels: MixLevels = { seq: 0, t: 0, self: [0, 0], peers: {} } as unknown as MixLevels
  let warn: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => warn.mockRestore())

  it('시한이 지나면 해제된 것으로 보고 그래프를 닫는다(넘길 때마다 몇 번째인지 알린다)', async () => {
    const deps = new FakeGraphDeps()
    deps.holdUnsubscribe = true
    const src = new MixSource(deps)
    const lease = await src.acquire()
    lease.release()
    await advance(UNSUBSCRIBE_TIMEOUT_MS - 1)
    expect(deps.unsubscribes).toBe(1)
    expect(deps.graphs[0].closed).toBe(false)
    await advance(1)
    expect(deps.graphs[0].closed).toBe(true)
    expect(src.active).toBe(false)
    expect(src.refCount).toBe(0)
    expect(warn).toHaveBeenCalledTimes(1)

    expect(warn.mock.calls[0][0]).toContain('(1번째)')

    // 두 번째도 넘어가고, 또 알린다
    const again = src.acquire()
    await advance(0)
    ;(await again).release()
    await advance(UNSUBSCRIBE_TIMEOUT_MS)
    expect(deps.graphs[1].closed).toBe(true)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[1][0]).toContain('(2번째)')
  })

  it('답이 제때 오면 기다리지 않고 닫는다(알리지 않는다)', async () => {
    const deps = new FakeGraphDeps()
    const src = new MixSource(deps)
    ;(await src.acquire()).release()
    await advance(0)
    expect(deps.graphs[0].closed).toBe(true)
    expect(warn).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0) // 시한 타이머를 남기지 않는다
  })

  it('해제를 기다리는 동안의 acquire는 시한 뒤에 한 번만 구독하고 열린다', async () => {
    const deps = new FakeGraphDeps()
    deps.holdUnsubscribe = true
    const src = new MixSource(deps)
    ;(await src.acquire()).release()
    let opened: Awaited<ReturnType<MixSource['acquire']>> | null = null
    void src.acquire().then((l) => { opened = l })
    await advance(UNSUBSCRIBE_TIMEOUT_MS - 1)
    // 엔진이 해제를 구독보다 먼저 받도록, 해제가 끝나기(시한) 전에는 구독을 보내지 않는다
    expect(deps.subscribes).toBe(1)
    expect(opened).toBeNull()
    await advance(1)
    expect(opened).not.toBeNull()
    expect(deps.subscribes).toBe(2)
    expect(src.active).toBe(true)
    expect(src.refCount).toBe(1)
    expect(deps.graphs[0].closed).toBe(true)
    expect(deps.graphs[1].closed).toBe(false)
  })

  it('옛 구독으로 계속 오는 청크·레벨은 닫힌 그래프에도 새 그래프에도 가지 않는다', async () => {
    const deps = new FakeGraphDeps()
    deps.holdUnsubscribe = true
    const src = new MixSource(deps)
    const got: MixLevels[] = []
    src.onLevels = (l) => got.push(l)
    const first = await src.acquire()
    const staleLevels = deps.onLevels!
    deps.onChunks[0](chunk())
    staleLevels(levels)
    expect(deps.graphs[0].pushed).toBe(1)
    expect(got).toHaveLength(1)

    first.release()
    // 해제를 보낸 순간부터(답을 기다리는 동안에도) 버린다
    deps.onChunks[0](chunk())
    staleLevels(levels)
    await advance(UNSUBSCRIBE_TIMEOUT_MS)
    const second = src.acquire()
    await advance(0)
    await second
    deps.onChunks[0](chunk())
    staleLevels(levels)
    expect(deps.graphs[0].pushed).toBe(1)
    expect(deps.graphs[1].pushed).toBe(0)
    expect(got).toHaveLength(1)
    // 새 구독의 것은 간다
    deps.onChunks[1](chunk())
    deps.onLevels!(levels)
    expect(deps.graphs[1].pushed).toBe(1)
    expect(got).toHaveLength(2)
  })

  it('시한을 넘긴 답이 새 구독 뒤에 와도 다시 구독하지 않는다 — 해제는 제 구독 번호로 가서 새 구독을 끊지 못한다', async () => {
    const deps = new FakeGraphDeps()
    deps.holdUnsubscribe = true
    const src = new MixSource(deps)
    ;(await src.acquire()).release()
    await advance(UNSUBSCRIBE_TIMEOUT_MS)
    deps.holdUnsubscribe = false
    const p = src.acquire()
    await advance(0)
    await p
    expect(deps.subscribes).toBe(2)
    deps.answerUnsubscribes()
    await advance(UNSUBSCRIBE_TIMEOUT_MS * 3)
    expect(deps.subscribes).toBe(2)
    expect(deps.unsubscribes).toBe(1)
    // 해제는 닫은 구독의 번호로 갔다. 번호는 구독마다 다르고 0이 아니다
    expect(deps.unsubscribeIds).toEqual([deps.subscribeIds[0]])
    expect(deps.subscribeIds[1]).not.toBe(deps.subscribeIds[0])
    expect(deps.subscribeIds.every((id) => Number.isSafeInteger(id) && id > 0)).toBe(true)
    expect(src.active).toBe(true)
    // 새 구독의 것은 그대로 받는다
    deps.onChunks[0](chunk())
    expect(deps.graphs[1].pushed).toBe(0)
    deps.onChunks[1](chunk())
    expect(deps.graphs[1].pushed).toBe(1)
  })

  it('시한을 넘긴 답이 와도 그 뒤로 구독한 적이 없으면 아무것도 하지 않는다', async () => {
    const deps = new FakeGraphDeps()
    deps.holdUnsubscribe = true
    const src = new MixSource(deps)
    ;(await src.acquire()).release()
    await advance(UNSUBSCRIBE_TIMEOUT_MS)
    deps.answerUnsubscribes()
    await advance(0)
    expect(deps.subscribes).toBe(1)
    expect(src.active).toBe(false)
  })

  it('여는 중에 해제돼 닫는 길도 시한 뒤에 끝난다 — 다음 acquire가 그 열기에 매이지 않는다', async () => {
    const deps = new FakeGraphDeps()
    deps.holdUnsubscribe = true
    const src = new MixSource(deps)
    deps.holdSubscribe = true
    // 구독의 답을 기다리는 동안 엔진이 멈춘다(invalidate): 열기는 구독의 답이 온 뒤 스스로 해제하고 닫는다
    const p = src.acquire()
    const failed = expect(p).rejects.toThrow(MixSourceReleasedError)
    await advance(0)
    expect(deps.subscribes).toBe(1)
    src.invalidate()
    deps.finishSubscribe()
    await advance(UNSUBSCRIBE_TIMEOUT_MS - 1)
    expect(deps.unsubscribes).toBe(1)
    await advance(1)
    await failed
    expect(deps.graphs[0].closed).toBe(true)
    deps.holdSubscribe = false
    const next = src.acquire()
    await advance(0)
    const lease = await next
    expect(deps.subscribes).toBe(2)
    expect(src.active).toBe(true)
    lease.release()
  })

  it('엔진 정지(invalidate)도 시한 뒤에 그래프를 닫고, 다음 acquire가 새로 구독한다', async () => {
    const deps = new FakeGraphDeps()
    deps.holdUnsubscribe = true
    const src = new MixSource(deps, { unsubscribeTimeoutMs: 50 })
    const old = await src.acquire()
    src.invalidate()
    await advance(50)
    expect(deps.graphs[0].closed).toBe(true)
    const fresh = src.acquire()
    await advance(0)
    expect((await fresh).stream).not.toBe(old.stream)
    expect(deps.subscribes).toBe(2)
  })
})

/**
 * 호출마다 답을 따로 쥐는 가짜 엔진(리뷰 #393 M1): 구독·해제를 부른 순서대로 적어 두고, handle(i)를 부르면 엔진이 그 호출을 처리하고
 * 답한다(apply(i)는 처리만 — 답을 잃은 경우, answer(i)는 답만). 엔진처럼 구독은 앞의 탭을 끝내고 제 것을 세우고, 해제는 **그 번호가
 * 지금 구독일 때만** 탭을 끝낸다. emit()은 지금 탭으로 청크를 보내고, poll()은 지금 구독 번호를 담은 통계를 보는 쪽에 돌린다
 */
class FakeEngine implements MixSourceDeps {
  graphs: { closed: boolean; pushed: number }[] = []
  calls: { kind: 'subscribe' | 'unsubscribe'; id: number; onChunk?: (samples: Float32Array) => void; answer: () => void; fail: (err: unknown) => void; handled: boolean }[] = []
  /** 엔진의 지금 구독 */
  tap: { id: number; onChunk: (samples: Float32Array) => void } | null = null
  /** false면 엔진이 꺼져 있다(통계의 mixTap이 null) */
  running = true
  watchers = new Set<(stats: MixTapView) => void>()
  async createGraph(): Promise<MixGraph> {
    const g = { closed: false, pushed: 0 }
    this.graphs.push(g)
    return { stream: { id: `s${this.graphs.length}` } as unknown as MediaStream, push: () => { g.pushed++ }, resume: () => {}, close: async () => { g.closed = true } }
  }
  private record(kind: 'subscribe' | 'unsubscribe', id: number, onChunk?: (samples: Float32Array) => void): Promise<void> {
    return new Promise((answer, fail) => { this.calls.push({ kind, id, onChunk, answer, fail, handled: false }) })
  }
  subscribe = (id: number, onChunk: (samples: Float32Array) => void) => this.record('subscribe', id, onChunk)
  unsubscribe = (id: number) => this.record('unsubscribe', id)
  watchStats = (onStats: (stats: MixTapView) => void) => {
    this.watchers.add(onStats)
    return () => { this.watchers.delete(onStats) }
  }
  /** 엔진이 i번째 호출을 처리한다(답은 하지 않는다) */
  apply(i: number) {
    const call = this.calls[i]
    if (call.kind === 'subscribe') this.tap = { id: call.id, onChunk: call.onChunk! }
    else if (this.tap?.id === call.id) this.tap = null
  }
  /** i번째 호출의 답이 온다 */
  answer(i: number, error?: unknown) {
    const call = this.calls[i]
    call.handled = true
    if (error === undefined) call.answer()
    else call.fail(error)
  }
  /** 엔진이 i번째 호출을 처리하고 답한다(error를 주면 처리하지 않고 거절한다) */
  handle(i: number, error?: unknown) {
    if (error === undefined) this.apply(i)
    this.answer(i, error)
  }
  /** 답을 받지 못한 채 떠 있는 호출 수 */
  get pending() {
    return this.calls.filter((c) => !c.handled).length
  }
  get kinds() {
    return this.calls.map((c) => c.kind[0]).join('')
  }
  emit() {
    this.tap?.onChunk(new Float32Array(4))
  }
  /** 통계 폴링 한 번 */
  poll(times = 1) {
    for (let i = 0; i < times; i++) {
      const stats: MixTapView = { mixTap: this.running ? { subscriptionId: this.tap?.id ?? 0 } : null }
      for (const w of [...this.watchers]) w(stats)
    }
  }
}

describe('MixSource — 엔진 호출은 한 줄로 가고, 해제는 구독 번호로 간다', () => {
  useFakeClock()
  let warn: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => warn.mockRestore())
  const warned = (text: string) => warn.mock.calls.some((args: unknown[]) => String(args[0]).includes(text))
  /** 구독 하나(calls[0])를 열고 해제의 답(calls[1])이 시한을 넘기게 한 뒤, 다시 열어 둔다(calls[2] — 답은 아직) */
  const lateSetup = async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const first = src.acquire()
    await advance(0)
    engine.handle(0)
    ;(await first).release()
    await advance(UNSUBSCRIBE_TIMEOUT_MS) // calls[1] = 해제: 답이 오지 않는다
    const second = src.acquire()
    await advance(0)
    expect(engine.kinds).toBe('sus')
    return { engine, src, second }
  }
  /** 열려 있는 믹스 소스 하나(calls[0] = 구독, 답이 왔다) */
  const opened = async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const p = src.acquire()
    await advance(0)
    engine.handle(0)
    return { engine, src, lease: await p }
  }

  it('떠 있는 호출은 언제나 하나뿐이다(닫고 열기를 겹쳐도)', async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const leases = [src.acquire()]
    await advance(0)
    engine.handle(0)
    ;(await leases[0]).release()
    const again = src.acquire() // 해제(1)의 답을 기다리는 중
    await advance(0)
    expect([engine.kinds, engine.pending]).toEqual(['su', 1])
    engine.handle(1)
    await advance(0)
    expect([engine.kinds, engine.pending]).toEqual(['sus', 1])
    engine.handle(2)
    ;(await again).release()
    await advance(0)
    expect([engine.kinds, engine.pending]).toEqual(['susu', 1])
    // 해제는 제가 닫는 구독의 번호로 간다
    expect([engine.calls[1].id, engine.calls[3].id]).toEqual([engine.calls[0].id, engine.calls[2].id])
    expect(engine.calls[2].id).not.toBe(engine.calls[0].id)
  })

  it('해제의 답을 기다리느라 줄에 서 있던 구독은, 그사이 닫히면 보내지 않는다', async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const first = src.acquire()
    await advance(0)
    engine.handle(0)
    ;(await first).release()
    const again = src.acquire() // 그래프를 만들고, 구독은 해제(1) 뒤에 선다
    const failed = expect(again).rejects.toThrow(MixSourceReleasedError)
    await advance(0)
    src.invalidate()
    engine.handle(1)
    await failed
    await advance(UNSUBSCRIBE_TIMEOUT_MS)
    expect(engine.kinds).toBe('su')
    expect(engine.graphs.map((g) => g.closed)).toEqual([true, true])
  })

  it('엔진이 해제를 새 구독 뒤에 받아도(순서 뒤집힘) 새 구독은 끊기지 않는다 — 다시 구독하지 않는다', async () => {
    const { engine, src, second } = await lateSetup()
    engine.handle(2) // 새 구독이 먼저 처리된다
    const lease = await second
    engine.handle(1) // 그 뒤에 옛 해제: 번호가 지금 구독이 아니라 아무 일도 없다
    await advance(UNSUBSCRIBE_TIMEOUT_MS * 3)
    engine.poll(5)
    await advance(0)
    expect(engine.kinds).toBe('sus')
    expect(engine.pending).toBe(0)
    expect(src.active).toBe(true)
    engine.emit()
    expect(engine.graphs.map((g) => g.pushed)).toEqual([0, 1]) // 새 그래프가 소리를 받는다
    lease.release()
    await advance(0)
    expect(engine.calls[3]).toMatchObject({ kind: 'unsubscribe', id: engine.calls[2].id })
  })

  it('구독의 답이 오지 않으면 시한 뒤 그 열기는 실패하고 줄이 풀린다 — 버린 구독은 제 번호로 해제한다', async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const first = src.acquire()
    const failed = expect(first).rejects.toThrow(MixSubscribeError)
    await advance(SUBSCRIBE_TIMEOUT_MS - 1)
    expect([engine.kinds, src.refCount]).toEqual(['s', 1])
    await advance(1)
    await failed
    expect(warned('믹스 구독의 답이')).toBe(true)
    expect(engine.graphs[0].closed).toBe(true)
    expect([src.active, src.refCount]).toEqual([false, 0])
    // 엔진이 그 구독을 세웠는지 모른다: 제 번호로 해제를 보낸다
    expect(engine.kinds).toBe('su')
    expect(engine.calls[1].id).toBe(engine.calls[0].id)
    // 엔진은 구독을 세웠고 답만 잃었다: 해제가 그것을 끝낸다. 버린 구독으로 온 청크는 어디에도 가지 않는다
    engine.apply(0)
    engine.emit()
    expect(engine.graphs[0].pushed).toBe(0)
    engine.handle(1)
    expect(engine.tap).toBeNull()
    // 다음 열기는 그 구독에 매이지 않는다
    const next = src.acquire()
    await advance(0)
    expect(engine.kinds).toBe('sus')
    engine.handle(2)
    await next
    engine.emit()
    expect(engine.graphs[1].pushed).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('버린 구독이 해제보다 늦게 엔진에 서면, 늦게 온 그 답을 보고 한 번 더 제 번호로 해제한다', async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const failed = expect(src.acquire()).rejects.toThrow(MixSubscribeError)
    await advance(SUBSCRIBE_TIMEOUT_MS)
    await failed
    engine.handle(1) // 해제가 먼저 닿는다: 아직 선 구독이 없어 아무 일도 없다
    await advance(0)
    engine.handle(0) // 그 뒤에 구독이 서고, 답이 늦게 온다
    await advance(0)
    expect(engine.kinds).toBe('suu')
    expect(engine.calls[2].id).toBe(engine.calls[0].id)
    engine.handle(2)
    await advance(0)
    expect(engine.tap).toBeNull()
    expect(engine.watchers.size).toBe(0) // 살아 있을 수 있는 구독이 없으면 통계를 보지 않는다
    // 늦은 답이 거절이면(엔진이 꺼져 있었다) 해제를 더 보내지 않는다
    const again = expect(src.acquire()).rejects.toThrow(MixSubscribeError)
    await advance(SUBSCRIBE_TIMEOUT_MS)
    await again
    engine.handle(4)
    engine.answer(3, 'engine-not-running')
    await advance(0)
    expect(engine.kinds).toBe('suusu')
    expect(engine.watchers.size).toBe(0)
  })

  it('버린 구독이 새 구독 뒤에 엔진에 서면(답은 끝내 오지 않는다) 통계로 알아채 다시 구독한다', async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const failed = expect(src.acquire()).rejects.toThrow(MixSubscribeError)
    await advance(SUBSCRIBE_TIMEOUT_MS)
    await failed
    engine.handle(1) // 버린 구독(0)의 해제: 아직 서지 않아 아무 일도 없다
    const second = src.acquire()
    await advance(0)
    engine.handle(2)
    const lease = await second
    engine.apply(0) // 버린 구독이 이제야 엔진에 서서 새 구독(2)을 밀어낸다
    engine.emit()
    expect(engine.graphs[1].pushed).toBe(0) // 방송이 조용하다
    engine.poll(RECONCILE_AFTER_MISMATCHES - 1)
    await advance(0)
    expect(engine.kinds).toBe('sus') // 한 번 어긋난 것으로는 고치지 않는다
    engine.poll()
    await advance(0)
    expect(engine.kinds).toBe('suss')
    expect(warned('다시 구독합니다')).toBe(true)
    engine.handle(3)
    await advance(0)
    engine.emit()
    expect(engine.graphs[1].pushed).toBe(1)
    engine.poll(5)
    await advance(0)
    expect(engine.kinds).toBe('suss') // 맞으면 더 하지 않는다
    lease.release()
    await advance(0)
    expect(engine.calls[4]).toMatchObject({ kind: 'unsubscribe', id: engine.calls[3].id })
  })

  it('해제 요청이 엔진에 닿지 않았으면(답도 없다) 통계에 남은 제 구독을 보고 해제를 다시 보낸다', async () => {
    const { engine, src, lease } = await opened()
    lease.release()
    await advance(UNSUBSCRIBE_TIMEOUT_MS) // calls[1] = 해제: 엔진에 닿지 않았다
    expect(engine.graphs[0].closed).toBe(true)
    expect(engine.tap?.id).toBe(engine.calls[0].id) // 엔진은 아직 그 구독으로 보낸다
    engine.poll(RECONCILE_AFTER_MISMATCHES)
    await advance(0)
    expect(engine.kinds).toBe('suu')
    expect(engine.calls[2].id).toBe(engine.calls[0].id)
    expect(warned('엔진에 남아 있습니다')).toBe(true)
    engine.poll(5) // 보낸 해제가 떠 있는 동안은 또 보내지 않는다
    await advance(0)
    expect(engine.kinds).toBe('suu')
    engine.handle(2)
    await advance(0)
    expect(engine.tap).toBeNull()
    engine.poll(5)
    await advance(0)
    expect(engine.kinds).toBe('suu')
    expect(engine.watchers.size).toBe(0)
    expect(src.active).toBe(false)
  })

  it('구독 중에 엔진의 구독이 사라지면(탭 스레드가 죽음 등) 다시 구독하고, 실패하면 간격을 늘려 가며 또 한다(알림은 한 번씩)', async () => {
    const { engine, src } = await opened()
    const warnings = (text: string) => warn.mock.calls.filter((args: unknown[]) => String(args[0]).includes(text)).length
    /** 통계가 0.1초마다 오는 채로 ms만큼 지난다 */
    const pollFor = async (ms: number) => {
      for (let t = 0; t < ms; t += 100) {
        await advance(100)
        engine.poll()
      }
      await advance(0)
    }
    engine.tap = null
    engine.poll(RECONCILE_AFTER_MISMATCHES)
    await advance(0)
    expect(engine.kinds).toBe('ss')
    // 실패가 이어지면 다음 시도까지 1 · 2 · 4 … 초, 상한 30초. 그 전에는 통계가 아무리 와도 보내지 않는다
    let sent = 1
    for (const wait of [1, 2, 4, 8, 16, 30, 30].map((s) => s * RESUBSCRIBE_BACKOFF_MS)) {
      expect(wait).toBeLessThanOrEqual(RESUBSCRIBE_BACKOFF_MAX_MS)
      engine.handle(sent, 'engine-thread-failed')
      await pollFor(wait - 100)
      expect(engine.calls.length, `${wait} ms가 지나기 전`).toBe(sent + 1)
      await pollFor(100)
      sent++
      expect(engine.calls.length, `${wait} ms 뒤`).toBe(sent + 1)
      expect(engine.pending).toBe(1)
    }
    expect(engine.kinds).toBe('s'.repeat(9))
    expect(src.active).toBe(true)
    // 시도마다 알리지 않는다: 처음 보낼 때 한 번, 처음 실패했을 때 한 번
    expect([warnings('다시 구독합니다'), warnings('다시 구독 실패')]).toEqual([1, 1])
    // 성공하면 처음으로 돌아간다: 그 뒤 다시 사라지면 바로 보내고, 다시 알린다
    engine.handle(sent)
    await advance(0)
    engine.emit()
    expect(engine.graphs[0].pushed).toBe(1)
    engine.poll(5)
    await advance(0)
    expect(engine.calls.length).toBe(sent + 1)
    engine.tap = null
    engine.poll(RECONCILE_AFTER_MISMATCHES)
    await advance(0)
    expect(engine.calls.length).toBe(sent + 2)
    expect(warnings('다시 구독합니다')).toBe(2)
  })

  // P3-22b ⑲의 전제: 화면이 받고 있고 엔진에도 살아 있는 구독 위에는 새 구독을 걸지 않는다 — 그래서 "새 구독이 실패하면 앞의
  // 구독으로 되돌아가기"가 필요 없다(mixSource.ts `subscribe`의 주석). 이 시험이 깨지는 변경은 그 되돌아가기를 같이 넣어야 한다
  it('엔진의 구독이 지금 구독이면 다시 구독하지 않는다 — 통계가 아무리 와도, 둘째 lease를 얻어도, 엔진 호출이 없고 청크가 이어진다', async () => {
    const { engine, src, lease } = await opened()
    const second = await src.acquire() // 녹음이 방송의 구독을 같이 쓴다
    for (let i = 0; i < 20; i++) {
      engine.poll()
      await advance(500)
      engine.emit()
    }
    expect(engine.kinds).toBe('s')
    expect(engine.graphs[0].pushed).toBe(20)
    lease.release()
    engine.poll(5)
    await advance(0)
    engine.emit()
    expect([engine.kinds, engine.graphs[0].pushed]).toEqual(['s', 21]) // lease가 남아 있는 동안은 그대로
    second.release()
    await advance(0)
    expect(engine.kinds).toBe('su')
  })

  it('다시 구독이 실패해 기다리는 중에 닫고 새로 열면 그 기다림은 없어진다', async () => {
    const { engine, src, lease } = await opened()
    engine.tap = null
    engine.poll(RECONCILE_AFTER_MISMATCHES)
    await advance(0)
    engine.handle(1, 'engine-thread-failed')
    await advance(0)
    lease.release() // 구독이 비어 있어 해제는 가지 않는다
    const again = src.acquire()
    await advance(0)
    expect(engine.kinds).toBe('sss')
    engine.handle(2)
    await again
    engine.tap = null // 새로 연 구독이 사라진다: 앞의 기다림(1초)과 상관없이 바로 다시 구독한다
    engine.poll(RECONCILE_AFTER_MISMATCHES)
    await advance(0)
    expect(engine.kinds).toBe('ssss')
  })

  it('통계 한 장이 우리 호출보다 먼저 떠난 옛것이어도 고치지 않는다 — 호출이 떠 있는 동안과 그 직후 한 장은 세지 않는다', async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const p = src.acquire()
    await advance(0)
    engine.poll(5) // 구독이 가는 중: 엔진에는 아직 구독이 없다
    await advance(0)
    expect(engine.kinds).toBe('s')
    const stale: MixTapView = { mixTap: { subscriptionId: 0 } }
    engine.handle(0)
    await p
    for (const w of engine.watchers) w(stale) // 구독 전에 떠난 통계가 답 뒤에 닿는다
    engine.poll()
    for (const w of engine.watchers) w(stale)
    engine.poll()
    await advance(0)
    expect(engine.kinds).toBe('s')
    expect(src.active).toBe(true)
    // 어긋난 한 장 뒤에 우리 호출이 지나갔으면(닫고 다시 엶) 처음부터 다시 센다: 그 뒤의 옛 통계 한 장으로 고치지 않는다
    for (const w of engine.watchers) w(stale)
    ;(await p).release()
    const again = src.acquire()
    await advance(0)
    engine.handle(1)
    await advance(0)
    engine.handle(2)
    await again
    for (const w of engine.watchers) w(stale)
    await advance(0)
    expect(engine.kinds).toBe('sus')
  })

  it('버린 구독이 뒤늦게 엔진에 서고 그 답이 끝내 오지 않으면, 통계에서 찾아 제 번호로 해제한다 — 그동안에도 남의 구독은 건드리지 않는다', async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    const failed = expect(src.acquire()).rejects.toThrow(MixSubscribeError)
    await advance(SUBSCRIBE_TIMEOUT_MS)
    await failed
    engine.handle(1) // 해제가 먼저 닿는다: 아직 선 구독이 없어 아무 일도 없다
    await advance(0)
    // 답을 받지 못한 구독은 통계에 없어도 잊지 않는다(뒤늦게 설 수 있다). 그동안 엔진에 남의 구독이 있어도 건드리지 않는다
    engine.poll(3)
    engine.tap = { id: 7, onChunk: () => {} }
    engine.poll(5)
    await advance(0)
    expect(engine.kinds).toBe('su')
    engine.apply(0) // 이제야 선다(답은 오지 않는다)
    engine.poll(RECONCILE_AFTER_MISMATCHES)
    await advance(0)
    expect(engine.kinds).toBe('suu')
    expect(engine.calls[2].id).toBe(engine.calls[0].id)
    engine.handle(2)
    await advance(0)
    expect(engine.tap).toBeNull()
    expect(src.active).toBe(false)
  })

  it('남의 구독(내가 보낸 적 없는 번호)과 꺼진 엔진은 건드리지 않는다', async () => {
    const { engine, src, lease } = await opened()
    const mine = engine.tap!
    engine.tap = { id: 7, onChunk: () => {} } // 다른 믹스 소스의 구독이 엔진에 있다
    engine.poll(5)
    await advance(0)
    expect(engine.kinds).toBe('s')
    engine.tap = mine
    engine.running = false // 엔진이 꺼졌다(통계의 mixTap이 null)
    engine.poll(5)
    await advance(0)
    expect(engine.kinds).toBe('s')
    engine.running = true
    lease.release()
    await advance(0)
    engine.handle(1)
    await advance(0)
    expect(engine.watchers.size).toBe(0)
    // 닫힌 뒤: 남의 구독이 있어도 해제를 보내지 않는다(통계를 보지도 않는다)
    engine.tap = { id: 7, onChunk: () => {} }
    engine.poll(5)
    await advance(0)
    expect(engine.kinds).toBe('su')
    expect(src.active).toBe(false)
  })

  it('통계는 엔진에 살아 있을 수 있는 내 구독이 있는 동안만 본다', async () => {
    const engine = new FakeEngine()
    const src = new MixSource(engine)
    expect(engine.watchers.size).toBe(0)
    const p = src.acquire()
    await advance(0)
    expect(engine.watchers.size).toBe(1)
    engine.handle(0)
    ;(await p).release()
    await advance(0)
    expect(engine.watchers.size).toBe(1) // 해제의 답을 기다리는 중
    engine.handle(1)
    await advance(0)
    expect(engine.watchers.size).toBe(0)
    // 해제의 답이 끝내 오지 않았어도, 엔진이 꺼지면(통계의 mixTap이 null) 그만 본다
    const q = src.acquire()
    await advance(0)
    engine.handle(2)
    ;(await q).release()
    await advance(UNSUBSCRIBE_TIMEOUT_MS)
    expect(engine.watchers.size).toBe(1)
    engine.running = false
    engine.poll()
    expect(engine.watchers.size).toBe(0)
  })
})

class FakeLevelsChannel {
  readyState: RTCDataChannelState = 'connecting'
  bufferedAmount = 0
  sent: Uint8Array[] = []
  closed = false
  constructor(readonly label: string, readonly init: RTCDataChannelInit | undefined) {}
  send(data: Uint8Array) {
    if (this.readyState !== 'open') throw new Error('InvalidStateError')
    this.sent.push(data)
  }
  close() {
    this.closed = true
    this.readyState = 'closed'
  }
}

class FakePc {
  static all: FakePc[] = []
  /** createDataChannel이 실패하는 환경 흉내 */
  static noDataChannel = false
  connectionState: RTCPeerConnectionState = 'new'
  signalingState: RTCSignalingState = 'stable'
  remoteDescription: RTCSessionDescription | null = null
  closed = false
  /** 부른 순서(채널이 offer보다 먼저인지) */
  calls: string[] = []
  channels: FakeLevelsChannel[] = []
  onicecandidate: PeerConnectionLike['onicecandidate'] = null
  onconnectionstatechange: (() => void) | null = null
  constructor() {
    FakePc.all.push(this)
  }
  addTransceiver() {
    this.calls.push('addTransceiver')
    return {} as RTCRtpTransceiver
  }
  createDataChannel(label: string, init?: RTCDataChannelInit) {
    this.calls.push('createDataChannel')
    if (FakePc.noDataChannel) throw new Error('NotSupportedError')
    const channel = new FakeLevelsChannel(label, init)
    this.channels.push(channel)
    return channel as unknown as RTCDataChannel
  }
  async createOffer() {
    this.calls.push('createOffer')
    return { type: 'offer' as const, sdp: 'v=0\r\n' }
  }
  async setLocalDescription() {
    this.signalingState = 'have-local-offer'
  }
  async setRemoteDescription(d: RTCSessionDescriptionInit) {
    this.remoteDescription = d as RTCSessionDescription
    this.signalingState = 'stable'
  }
  async addIceCandidate() {}
  close() {
    this.closed = true
  }
  connect() {
    this.connectionState = 'connected'
    this.onconnectionstatechange?.()
  }
}

function broadcaster(opts: { timeout?: number; onStart?: () => Promise<unknown> | void; onStop?: () => void } = {}) {
  FakePc.all = []
  const deps = new FakeGraphDeps()
  const src = new MixSource(deps)
  const sent: Record<string, unknown>[] = []
  const b = new MixBroadcaster(src, (p) => sent.push(p), undefined, {
    createPeerConnection: () => new FakePc() as unknown as PeerConnectionLike,
    connectTimeoutMs: opts.timeout ?? 30,
    onStart: opts.onStart,
    onStop: opts.onStop,
  })
  return { b, src, deps, sent }
}

describe('MixBroadcaster', () => {
  useFakeClock()

  it('관람자마다 sendonly offer를 보내고 목록에서 빠지면 닫는다', async () => {
    const { b, sent } = broadcaster()
    await b.start(['v1', 'v2'])
    await flush()
    expect(sent.filter((m) => m.type === 'offer').map((m) => m.to)).toEqual(['v1', 'v2'])
    b.syncViewers(['v2'])
    expect(b.viewerIds).toEqual(['v2'])
    expect(FakePc.all[0].closed).toBe(true)
  })

  it('M3: answer가 안 와서 연결되지 않으면 시간 초과로 닫고 다음 sync에서 다시 offer', async () => {
    const { b, sent } = broadcaster({ timeout: 20 })
    await b.start(['v1'])
    await flush()
    await advance(40)
    expect(FakePc.all[0].closed).toBe(true)
    expect(b.hasPeer('v1')).toBe(false)
    b.syncViewers(['v1'])
    await flush()
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(2)
  })

  it('엔진 정지(invalidate)로 믹스 소스 열기가 취소되면 start는 오류 없이 끝나고 방송은 꺼진 채 — 다시 start하면 연다', async () => {
    const { b, deps, src, sent } = broadcaster()
    deps.holdGraph = true
    const p = b.start(['v1'])
    await flush()
    src.invalidate() // 장치 분실 재시작 등으로 엔진이 멈춤
    deps.finishGraph()
    await expect(p).resolves.toBeUndefined()
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(0)
    deps.holdGraph = false
    await b.start(['v1']) // 엔진이 다시 뜨면 방송 효과가 다시 부른다
    await flush()
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(1)
    b.stop()
  })

  it('M3: 연결되면 시간 초과로 닫지 않는다', async () => {
    const { b } = broadcaster({ timeout: 20 })
    await b.start(['v1'])
    await flush()
    FakePc.all[0].connect()
    await advance(40)
    expect(FakePc.all[0].closed).toBe(false)
  })

  it('M5: start→stop→start가 겹쳐도 lease는 하나만 남고 stop하면 0', async () => {
    const { b, src, deps } = broadcaster()
    deps.holdGraph = true
    const p1 = b.start(['v1'])
    b.stop()
    const p2 = b.start(['v1'])
    deps.finishGraph()
    await Promise.allSettled([p1, p2])
    await flush()
    expect(src.refCount).toBe(1)
    b.stop()
    await flush()
    expect(src.refCount).toBe(0)
    expect(deps.unsubscribes).toBe(1)
  })

  it('stop 이후 늦게 끝난 start는 lease를 돌려준다', async () => {
    const { b, src, deps } = broadcaster()
    deps.holdGraph = true
    const p = b.start(['v1'])
    b.stop()
    deps.finishGraph()
    await Promise.allSettled([p])
    await flush()
    expect(src.refCount).toBe(0)
    expect(b.isActive).toBe(false)
  })
})

describe('MixBroadcaster 실제 방송 시작·정지 알림(관객 PA, P2-30)', () => {
  useFakeClock()

  it('시작 알림이 끝난 뒤에 offer한다 — 이미 방송 중인 start에는 다시 알리지 않는다', async () => {
    let release: () => void = () => {}
    const log: string[] = []
    const { b, sent } = broadcaster({
      onStart: () => {
        log.push('start')
        return new Promise<void>((r) => { release = r })
      },
      onStop: () => log.push('stop'),
    })
    const p = b.start(['v1'])
    await flush()
    expect(sent).toEqual([])
    release()
    await p
    await flush()
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(1)
    await b.start(['v1', 'v2'])
    expect(log).toEqual(['start'])
  })

  it('정지 알림은 실제로 방송을 멈출 때 한 번 — 멈춰 있는 stop()(끊겨 유지 중의 정리·퇴장 연타)에는 없다', async () => {
    const log: string[] = []
    const { b } = broadcaster({ onStart: () => void log.push('start'), onStop: () => log.push('stop') })
    b.stop()
    expect(log).toEqual([])
    await b.start(['v1'])
    b.stop()
    b.stop()
    expect(log).toEqual(['start', 'stop'])
  })

  it('시작 알림을 기다리는 동안 멈추면 offer하지 않고, 시작 알림이 실패해도 방송은 시작한다', async () => {
    let release: () => void = () => {}
    const stopped = broadcaster({ onStart: () => new Promise<void>((r) => { release = r }) })
    const p = stopped.b.start(['v1'])
    await flush()
    stopped.b.stop()
    release()
    await p
    await flush()
    expect(stopped.sent).toEqual([])
    expect(stopped.src.refCount).toBe(0)

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failing = broadcaster({ onStart: () => Promise.reject(new Error('x')) })
    await failing.b.start(['v1'])
    await flush()
    expect(failing.sent.filter((m) => m.type === 'offer')).toHaveLength(1)
    vi.restoreAllMocks()
  })

  it('믹스 소스를 열지 못하면(엔진 정지 등) 정지 알림으로 되돌린다', async () => {
    const log: string[] = []
    const { b, deps, src } = broadcaster({ onStart: () => void log.push('start'), onStop: () => log.push('stop') })
    deps.holdGraph = true
    const p = b.start(['v1'])
    await flush()
    src.invalidate()
    deps.finishGraph()
    await p
    expect(log).toEqual(['start', 'stop'])
  })
})

describe('MixBroadcaster 중계 속도 제한 대응(서버 부하 발굴)', () => {
  useFakeClock()

  function paced() {
    FakePc.all = []
    const deps = new FakeGraphDeps()
    const src = new MixSource(deps)
    const sent: Record<string, unknown>[] = []
    const b = new MixBroadcaster(src, (p) => sent.push(p), undefined, {
      createPeerConnection: () => new FakePc() as unknown as PeerConnectionLike,
      connectTimeoutMs: 10_000,
      relayBackoffMs: 200,
      relayPacedIntervalMs: 10,
      relayReofferDelayMs: 30,
    })
    return { b, sent }
  }

  it('rate-limited 뒤에는 중계를 일정 간격으로 늦춰 보내고, answer가 없는 관람자에게만 offer를 다시 보낸다', async () => {
    const { b, sent } = paced()
    await b.start(['v1', 'v2'])
    await flush()
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(2)
    // v1은 answer를 받았다 → 다시 offer하지 않는다
    await b.handleAnswer('v1', { type: 'answer', sdp: 'v=0\r\n' })
    b.onRelayRateLimited()
    // 늦춰 보내는 동안의 ICE는 바로 나가지 않고 줄을 선다
    FakePc.all[0].onicecandidate?.({ candidate: { toJSON: () => ({ candidate: 'c1' }) } })
    FakePc.all[0].onicecandidate?.({ candidate: { toJSON: () => ({ candidate: 'c2' }) } })
    expect(sent.filter((m) => m.type === 'ice-candidate')).toHaveLength(0)
    await advance(15)
    expect(sent.filter((m) => m.type === 'ice-candidate')).toHaveLength(1)
    await advance(60)
    expect(sent.filter((m) => m.type === 'ice-candidate')).toHaveLength(2)
    // 1회 재offer: v2만(옛 PC는 닫힘)
    const offers = sent.filter((m) => m.type === 'offer').map((m) => m.to)
    expect(offers).toEqual(['v1', 'v2', 'v2'])
    expect(FakePc.all[1].closed).toBe(true)
    expect(b.hasPeer('v1') && b.hasPeer('v2')).toBe(true)
    b.stop()
  })

  it('평소(rate-limited 없음)에는 바로 보내고, stop은 줄과 타이머를 비운다', async () => {
    const { b, sent } = paced()
    await b.start(['v1'])
    await flush()
    FakePc.all[0].onicecandidate?.({ candidate: { toJSON: () => ({ candidate: 'c1' }) } })
    expect(sent.filter((m) => m.type === 'ice-candidate')).toHaveLength(1)
    b.onRelayRateLimited()
    FakePc.all[0].onicecandidate?.({ candidate: { toJSON: () => ({ candidate: 'c2' }) } })
    b.stop()
    await advance(60)
    expect(sent.filter((m) => m.type === 'ice-candidate')).toHaveLength(1)
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(1)
  })
})

describe('MixBroadcaster 재offer 대상(#215 리뷰 M2)', () => {
  useFakeClock()

  function make(intervalMs: number) {
    FakePc.all = []
    const deps = new FakeGraphDeps()
    const src = new MixSource(deps)
    const sent: Record<string, unknown>[] = []
    const b = new MixBroadcaster(src, (p) => sent.push(p), undefined, {
      createPeerConnection: () => new FakePc() as unknown as PeerConnectionLike,
      connectTimeoutMs: 10_000,
      relayBackoffMs: 500,
      relayPacedIntervalMs: intervalMs,
      relayReofferDelayMs: 30,
    })
    return { b, sent }
  }

  it('줄에 남아 아직 보내지 않은 offer의 관람자는 다시 만들지 않는다', async () => {
    const { b, sent } = make(1000) // 줄이 1초에 하나씩만 나간다
    await b.start([])
    b.onRelayRateLimited() // 늦춰 보내기 시작
    b.syncViewers(['v1', 'v2'])
    await flush()
    await advance(60) // 재offer 시점 지남: 둘 다 줄에 있음(offerSentAt 없음)
    expect(FakePc.all).toHaveLength(2)
    expect(FakePc.all.some((pc) => pc.closed)).toBe(false)
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(0)
    b.stop()
  })

  it('알림 직전에 보낸 offer는 타이머가 Date.now() 기준 1ms 일찍 돌아도 재offer 대상이다(P3-29)', async () => {
    const { b, sent } = make(5)
    await b.start(['v1'])
    await flush()
    b.onRelayRateLimited() // offer를 보낸 같은 ms에 알림
    // 실제 환경: setTimeout(단조 시계)이 돌 때 Date.now()(벽시계)로는 relayReofferDelayMs보다 1ms 덜 지난 것으로 보일 수 있다
    vi.setSystemTime(Date.now() - 1)
    await advance(30)
    await flush()
    await advance(10) // 재offer가 늦춰 보내기 줄을 거쳐 나간다
    expect(sent.filter((m) => m.type === 'offer').map((m) => m.to)).toEqual(['v1', 'v1'])
    expect(FakePc.all[0].closed).toBe(true)
    b.stop()
  })

  it('늦춰 보내기 창 안에서 알림이 거듭 와도 재offer는 한 번뿐이다(옛 서버에서 진행이 멈추지 않게)', async () => {
    const { b, sent } = make(5)
    await b.start(['v1'])
    await flush()
    await advance(40) // offer를 보낸 지 relayReofferDelayMs가 지남
    b.onRelayRateLimited()
    await advance(60)
    await flush()
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(2) // 처음 + 재offer 1회
    for (let i = 0; i < 3; i++) {
      b.onRelayRateLimited() // 같은 창 안
      await advance(40)
    }
    await flush()
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(2)
    b.stop()
  })
})

describe('MixSource 연주자별 레벨(P2-32)', () => {
  it('누가 먼저 열었든(녹음·방송) 레벨도 같이 구독하고, 받을 곳이 있으면 넘긴다', async () => {
    const deps = new FakeGraphDeps()
    const src = new MixSource(deps)
    const lease = await src.acquire() // 녹음이 먼저 열었다 — 받을 곳이 아직 없다
    expect(deps.onLevels).not.toBeNull()
    expect(() => deps.onLevels!({ seq: 0, levels: [] })).not.toThrow()
    const got: MixLevels[] = []
    src.onLevels = (l) => got.push(l)
    deps.onLevels!({ seq: 1, levels: [{ peerId: null, level: 0.5 }] })
    expect(got).toEqual([{ seq: 1, levels: [{ peerId: null, level: 0.5 }] }])
    lease.release()
  })
})

describe('levelFrameSender: 받을 관람자가 없으면 틀을 만들지 않는다 (#376 리뷰 L5)', () => {
  const ME = 'aaaaaaaa-0000-4000-8000-00000000000a'
  it('wanted가 false인 동안은 push하지 않고, 그동안에도 내 clientId는 잡아 둔다', () => {
    let self: string | null = ME
    let wanted = false
    const frames: Uint8Array[] = []
    const push = levelFrameSender(() => self, (f) => frames.push(f), () => wanted)
    push({ seq: 1, levels: [{ peerId: null, level: 1 }] })
    expect(frames).toHaveLength(0)
    self = null // 시그널링 끊김
    wanted = true
    push({ seq: 2, levels: [{ peerId: null, level: 1 }] })
    expect(frames).toHaveLength(1)
    expect(parseLevelFrame(frames[0])!.entries.map((e) => e.tag)).toEqual([peerTag(ME)])
  })
})

describe('levelFrameSender: 엔진 레벨 묶음 → 틀(P2-32)', () => {
  const ME = 'aaaaaaaa-0000-4000-8000-00000000000a'
  const NEW_ME = 'bbbbbbbb-0000-4000-8000-00000000000b'
  const PEER = 'cccccccc-0000-4000-8000-00000000000c'

  function sender(initial: string | null) {
    let self = initial
    const frames: Uint8Array[] = []
    const push = levelFrameSender(() => self, (f) => frames.push(f))
    const last = () => parseLevelFrame(frames[frames.length - 1])!
    return { push, last, frames, setSelf: (id: string | null) => { self = id } }
  }

  it('내 입력(peerId null)에는 내 clientId의 표식을, 피어에는 그 피어의 표식을 싣는다. seq는 아래 16비트, 힌트는 45 ms', () => {
    const { push, last } = sender(ME)
    push({ seq: 65536 + 3, levels: [{ peerId: null, level: 1 }, { peerId: PEER, level: 0.5 }] })
    const frame = last()
    expect(frame.seq).toBe(3)
    expect(LEVELS_HINT_MS).toBe(45)
    expect(frame.hintMs).toBe(44) // 4 ms 단위
    expect(frame.entries.map((e) => e.tag)).toEqual([peerTag(ME), peerTag(PEER)])
    expect(frame.entries[0].level).toBe(1)
  })

  it('시그널링이 끊겨 clientId가 비어 있는 동안(방송 유지)에는 잡아 둔 내 표식을 쓴다', () => {
    const { push, last, setSelf } = sender(ME)
    push({ seq: 0, levels: [{ peerId: null, level: 1 }] })
    setSelf(null)
    push({ seq: 1, levels: [{ peerId: null, level: 1 }] })
    expect(last().entries.map((e) => e.tag)).toEqual([peerTag(ME)])
  })

  it('새 clientId로 다시 들어오면(세션 재개 실패) 그 값으로 갱신한다', () => {
    const { push, last, setSelf } = sender(ME)
    push({ seq: 0, levels: [{ peerId: null, level: 1 }] })
    setSelf(null)
    push({ seq: 1, levels: [{ peerId: null, level: 1 }] })
    setSelf(NEW_ME)
    push({ seq: 2, levels: [{ peerId: null, level: 1 }] })
    expect(last().entries.map((e) => e.tag)).toEqual([peerTag(NEW_ME)])
  })

  it('내 clientId를 한 번도 몰랐으면 내 입력은 싣지 않는다(피어는 싣는다)', () => {
    const { push, last } = sender(null)
    push({ seq: 0, levels: [{ peerId: null, level: 1 }, { peerId: PEER, level: 0.5 }] })
    expect(last().entries.map((e) => e.tag)).toEqual([peerTag(PEER)])
  })
})

describe('MixBroadcaster 레벨 데이터 채널(P2-32)', () => {
  useFakeClock()
  afterEach(() => {
    FakePc.noDataChannel = false
  })
  const frame = new Uint8Array([1, 0, 0, 1, 11, 0])

  it("offer 전에 'levels' 채널을 만든다 — 순서·재전송 없이", async () => {
    const { b } = broadcaster()
    await b.start(['v1'])
    await flush()
    const pc = FakePc.all[0]
    expect(pc.calls).toEqual(['addTransceiver', 'createDataChannel', 'createOffer'])
    expect(pc.channels[0].label).toBe(LEVELS_CHANNEL)
    expect(pc.channels[0].init).toEqual({ ordered: false, maxRetransmits: 0 })
    b.stop()
  })

  it('열린 채널에만 보낸다(아직 여는 중·닫힌 채널은 건너뛴다)', async () => {
    const { b } = broadcaster()
    await b.start(['v1', 'v2', 'v3'])
    await flush()
    const [c1, c2, c3] = FakePc.all.map((pc) => pc.channels[0])
    c1.readyState = 'open'
    c3.readyState = 'closing'
    b.pushLevels(frame)
    expect(c1.sent).toEqual([frame])
    expect(c2.sent).toEqual([])
    expect(c3.sent).toEqual([])
    b.stop()
  })

  it('hasLevelViewers: 레벨 채널이 열린 관람자가 있을 때만 true', async () => {
    const { b } = broadcaster()
    expect(b.hasLevelViewers()).toBe(false)
    await b.start(['v1'])
    await flush()
    const channel = FakePc.all[0].channels[0]
    expect(b.hasLevelViewers()).toBe(false) // 아직 열리지 않음
    channel.readyState = 'open'
    expect(b.hasLevelViewers()).toBe(true)
    b.stop()
    expect(b.hasLevelViewers()).toBe(false)
  })

  it('bufferedAmount가 틀 셋(108 B)을 넘는 채널은 그 틀을 건너뛴다(다음 틀은 다시 본다)', async () => {
    const { b } = broadcaster()
    await b.start(['slow', 'ok'])
    await flush()
    const [slow, ok] = FakePc.all.map((pc) => pc.channels[0])
    slow.readyState = ok.readyState = 'open'
    slow.bufferedAmount = LEVELS_MAX_BUFFERED_BYTES + 1
    b.pushLevels(frame)
    expect(slow.sent).toHaveLength(0)
    expect(ok.sent).toHaveLength(1)
    slow.bufferedAmount = LEVELS_MAX_BUFFERED_BYTES // 딱 그 값은 보낸다
    b.pushLevels(frame)
    expect(slow.sent).toHaveLength(1)
    expect(ok.sent).toHaveLength(2)
    b.stop()
  })

  it('관람자가 빠지거나 방송을 멈추면 채널을 닫고 더 보내지 않는다', async () => {
    const { b } = broadcaster()
    await b.start(['v1', 'v2'])
    await flush()
    const [c1, c2] = FakePc.all.map((pc) => pc.channels[0])
    c1.readyState = c2.readyState = 'open'
    b.syncViewers(['v2'])
    expect(c1.closed).toBe(true)
    b.pushLevels(frame)
    expect(c1.sent).toHaveLength(0)
    expect(c2.sent).toHaveLength(1)
    b.stop()
    expect(c2.closed).toBe(true)
    b.pushLevels(frame)
    expect(c2.sent).toHaveLength(1)
  })

  it('send가 던져도(닫히는 중) 다른 관람자에게는 간다', async () => {
    const { b } = broadcaster()
    await b.start(['v1', 'v2'])
    await flush()
    const [c1, c2] = FakePc.all.map((pc) => pc.channels[0])
    c1.readyState = c2.readyState = 'open'
    c1.send = () => { throw new Error('closing') }
    expect(() => b.pushLevels(frame)).not.toThrow()
    expect(c2.sent).toHaveLength(1)
    b.stop()
  })

  it('채널을 만들지 못해도 offer는 보낸다(소리만)', async () => {
    FakePc.noDataChannel = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { b, sent } = broadcaster()
    await b.start(['v1'])
    await flush()
    expect(sent.filter((m) => m.type === 'offer')).toHaveLength(1)
    expect(() => b.pushLevels(frame)).not.toThrow()
    b.stop()
    warn.mockRestore()
  })

  it('엔진 레벨 묶음이 틀이 되어 열린 관람자 채널로 나간다(믹스 소스 → 틀 → 채널, 스토어 없음)', async () => {
    const { b, src, deps } = broadcaster()
    src.onLevels = levelFrameSender(() => 'aaaaaaaa-0000-4000-8000-00000000000a', (f) => b.pushLevels(f))
    await b.start(['v1'])
    await flush()
    const channel = FakePc.all[0].channels[0]
    channel.readyState = 'open'
    deps.onLevels!({ seq: 7, levels: [{ peerId: null, level: 0.25 }] })
    const parsed = parseLevelFrame(channel.sent[0])!
    expect(parsed.seq).toBe(7)
    expect(parsed.entries).toHaveLength(1)
    expect(parsed.entries[0].tag).toBe(0xaaaaaaaa)
    b.stop()
  })
})
