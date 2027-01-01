/**
 * 관람자 브릿지의 믹스 소스(설계 6절, 모아 보기: mixBridge.ts).
 * 믹스 구독 + 오디오 그래프. acquire()가 주는 lease로 참조를 센다(방송과 녹음이 공유).
 * 엔진이 정지하면 invalidate()로 구독을 끊고, 다음 acquire에서 새로 구독한다.
 */
import { ENGINE_SAMPLE_RATE, engineErrorMessage, engineSubscribeMix, engineUnsubscribeMix, watchEngineStats, type EngineStats, type MixLevels } from './engineApi'
import { buildWorkletSource, RING_CAPACITY_FRAMES, RING_DRIFT_FRAMES, RING_HIGH_WATER_FRAMES, RING_PREBUFFER_FRAMES } from './mixRing'

// ============================================================================
// MixSource
// ============================================================================

export interface MixGraph {
  stream: MediaStream
  push(chunk: Float32Array): void
  resume(): void
  close(): Promise<void>
}

export interface MixSourceDeps {
  createGraph(): Promise<MixGraph>
  /**
   * `subscriptionId`: 이 구독의 번호(믹스 소스가 정한다). `onLevels`: 연주자별 레벨 묶음(P2-32, 100 ms마다) — 구독과 수명이 같다.
   * 엔진은 새 구독을 받으면 앞의 구독을 끝낸다
   */
  subscribe(subscriptionId: number, onChunk: (samples: Float32Array) => void, onLevels?: (levels: MixLevels) => void): Promise<void>
  /** 엔진의 지금 구독이 그 번호일 때만 끝낸다(아니면 아무 일도 없다) */
  unsubscribe(subscriptionId: number): Promise<unknown>
  /** 엔진 통계가 올 때마다 알린다(이미 도는 폴링에 얹는다). 돌려준 함수로 그만 본다. 없으면 맞춰 보지 않는다 */
  watchStats?(onStats: (stats: MixTapView) => void): () => void
}

/** 맞춰 보기에 쓰는 엔진 통계의 부분 */
export type MixTapView = { mixTap: Pick<NonNullable<EngineStats['mixTap']>, 'subscriptionId'> | null }

export interface MixLease {
  stream: MediaStream
  /** 여러 번 불러도 한 번만 반영. invalidate 이후의 release는 무시 */
  release(): void
}

/** Web Audio 그래프 (실제 앱용) */
async function createWebAudioGraph(): Promise<MixGraph> {
  const ctx = new AudioContext({ sampleRate: ENGINE_SAMPLE_RATE, latencyHint: 'interactive' })
  try {
    const url = URL.createObjectURL(new Blob([buildWorkletSource()], { type: 'application/javascript' }))
    try {
      await ctx.audioWorklet.addModule(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    const node = new AudioWorkletNode(ctx, 'mix-ring-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      processorOptions: {
        capacityFrames: RING_CAPACITY_FRAMES,
        prebufferFrames: RING_PREBUFFER_FRAMES,
        highWaterFrames: RING_HIGH_WATER_FRAMES,
        driftFrames: RING_DRIFT_FRAMES,
      },
    })
    const dest = ctx.createMediaStreamDestination()
    dest.channelCount = 2
    node.connect(dest)
    if (ctx.state === 'suspended') ctx.resume().catch(() => {})
    return {
      stream: dest.stream,
      // 전송(transfer)으로 복사 없이 넘긴다
      push: (samples) => node.port.postMessage(samples, [samples.buffer]),
      resume: () => {
        if (ctx.state === 'suspended') ctx.resume().catch(() => {})
      },
      close: async () => {
        node.port.postMessage({ type: 'reset' })
        node.disconnect()
        dest.stream.getTracks().forEach((t) => t.stop())
        await ctx.close().catch(() => {})
      },
    }
  } catch (err) {
    // addModule 등 실패 시 컨텍스트 누수 방지 (L5)
    await ctx.close().catch(() => {})
    throw err
  }
}

export const defaultMixSourceDeps: MixSourceDeps = {
  createGraph: createWebAudioGraph,
  subscribe: engineSubscribeMix,
  unsubscribe: engineUnsubscribeMix,
  watchStats: watchEngineStats,
}

/**
 * 여는 동안 모두 release되거나 엔진 정지로 invalidate되어 열기를 그만뒀다 — 실패가 아니라 취소다.
 * 방송은 엔진이 다시 뜨면 다시 시작한다(장치 분실 자동 재시작 등에서 흔하다)
 */
export class MixSourceReleasedError extends Error {
  constructor() {
    super('믹스 소스가 열리는 중에 해제되었습니다.')
    this.name = 'MixSourceReleasedError'
  }
}

/**
 * 구독 해제(`engine_unsubscribe_mix`)의 답을 기다리는 시한. 보통 10~90 ms에 온다. 측정에서 답이 끝내 오지 않은 실행이 있었다
 * (43실행 중 2번, 까닭 모름 — docs/overhaul/app-level-gap-2026-12-31.md). 시한이 없으면 오디오 그래프가 닫히지 않고, 여는 중에
 * 해제된 열기가 끝나지 않아 그 뒤의 방송·녹음이 모두 그 열기를 기다리며 선다.
 */
export const UNSUBSCRIBE_TIMEOUT_MS = 4000

/**
 * 구독(`engine_subscribe_mix`)의 답을 기다리는 시한. 엔진 안에서는 오래 걸릴 일이 없다(앞 구독의 탭 스레드를 250 ms까지만 기다린다 —
 * `Engine::unsubscribe_mix`). 넉넉히 잡은 것은 엔진 슬롯 락을 쥔 다른 커맨드 뒤에 설 수 있어서다. 넘기면 그 열기는 실패로 끝나고
 * (`MixSubscribeError`) 줄이 풀린다 — 전에는 답이 오지 않으면 그 뒤의 모든 방송·녹음이 앱을 다시 띄울 때까지 섰다.
 */
export const SUBSCRIBE_TIMEOUT_MS = 10_000

/**
 * 엔진 통계가 이만큼 잇달아 어긋나면(엔진 호출이 하나도 떠 있지 않은 채로) 고친다. 한 번으로 고치지 않는 까닭: 통계 한 장은
 * 우리 호출이 끝나기 전에 떠난 옛것일 수 있다. 통계 호출은 한 번에 하나만 떠 있으므로(`engineStats`) 둘째 장은 그 뒤에 떠난 것이다.
 */
export const RECONCILE_AFTER_MISMATCHES = 2

/**
 * 통계로 알아채 보낸 다시 구독이 실패하면(거절 · 시한) 다음 시도까지 이만큼 기다린다: 실패가 이어질 때마다 두 배, 상한까지.
 * 엔진이 계속 거절하는데 1초마다 끝없이 다시 보내지 않게(시도마다 Tauri 채널 둘이 생긴다). 성공하거나 닫히면 처음으로 돌아간다
 */
export const RESUBSCRIBE_BACKOFF_MS = 1000
export const RESUBSCRIBE_BACKOFF_MAX_MS = 30_000

export interface MixSourceOptions {
  /** 구독 해제 답을 기다리는 시한(ms, 기본 UNSUBSCRIBE_TIMEOUT_MS) */
  unsubscribeTimeoutMs?: number
  /** 구독 답을 기다리는 시한(ms, 기본 SUBSCRIBE_TIMEOUT_MS) */
  subscribeTimeoutMs?: number
}

/**
 * 엔진 믹스 구독 실패. 원래 오류는 `original`에 보존하고 메시지에도 넣는다.
 * 표준 Error cause(ES2022)는 지원 하한 브라우저(safari14·firefox78)에 없어 쓰지 않는다.
 */
export class MixSubscribeError extends Error {
  readonly original: unknown
  constructor(original: unknown) {
    super(`믹스 구독 실패: ${engineErrorMessage(original)}`)
    this.name = 'MixSubscribeError'
    this.original = original
  }
}

/**
 * 구독 번호. 엔진은 같은지만 본다(설계 4절 `engine_subscribe_mix`). 시각에서 시작해 하나씩 올린다 — 믹스 소스가 여럿이어도,
 * 페이지를 다시 읽어도(엔진은 그대로 돈다) 앞의 번호와 겹치지 않는다
 */
let nextSubscriptionId = Date.now()

const TIMED_OUT = Symbol('timed out')

/** 답을 시한까지만 기다린다. 넘기면 TIMED_OUT(거부하지 않는다), 답이 거부면 그대로 던진다. 타이머는 남기지 않는다 */
async function within<T>(answer: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      answer,
      new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export class MixSource {
  private graph: MixGraph | null = null
  private refs = 0
  /** invalidate마다 증가. 이전 세대의 lease/열기 결과는 버린다 */
  private epoch = 0
  private opening: Promise<MixGraph> | null = null
  /**
   * 지금 받는 구독의 번호(없으면 null). 구독을 보낼 때 정하고 닫을 때 비운다 — 엔진이 다른 구독으로 보낸 청크·레벨(해제 답이 늦거나
   * 오지 않을 때 계속 올 수 있다)은 번호가 달라 버려진다. 닫힌 그래프나 새 방송의 관람자에게 가지 않는다
   */
  private current: number | null = null
  /**
   * 엔진에 살아 있을 수 있는 내 구독의 번호: 구독을 보낼 때 넣고, 끝난 것이 확실해지면(해제의 답이 왔다 · 구독이 거절됐다 · 통계에서
   * 엔진의 지금 구독이 아니다) 뺀다. 이것이 비어 있지 않거나 그래프가 열려 있는 동안만 엔진 통계를 본다(reconcile). 남의 구독은 건드리지 않는다
   */
  private readonly alive = new Set<number>()
  /** 그 가운데 구독의 답이 아직 오지 않은 것(시한을 넘겼다) — 뒤늦게 엔진에 설 수 있으므로 통계에 없어도 빼지 않는다 */
  private readonly unanswered = new Set<number>()
  /**
   * 엔진으로 가는 호출(구독·해제)의 줄. 앞의 호출이 끝난 뒤에(답이 오거나 시한이 지난 뒤) 다음 것을 보낸다 — 두 호출이 같이 떠 있지
   * 않으므로 엔진이 순서를 뒤집어 받을 수 있는 것은 시한을 넘긴 호출뿐이고, 그것은 구독 번호가 가린다(늦게 닿은 해제는 제 번호가
   * 지금 구독이 아니면 아무 일도 하지 않는다)
   */
  private calls: Promise<void> = Promise.resolve()
  /** 줄에 서 있거나 가는 중인 호출 수 */
  private busy = 0
  /** 엔진 통계가 잇달아 어긋난 횟수(reconcile) */
  private mismatches = 0
  private stopWatching: (() => void) | null = null
  /** 통계로 알아채 보낸 다시 구독이 잇달아 실패한 횟수와, 다음 시도를 보내도 되는 시각(Date.now) */
  private resubscribeFailures = 0
  private resubscribeNotBefore = 0
  /** 답이 시한을 넘긴 횟수(알림에 적는다) */
  private timeouts = 0
  private readonly unsubscribeTimeoutMs: number
  private readonly subscribeTimeoutMs: number
  /**
   * 연주자별 레벨 묶음을 받을 곳(P2-32 — 관람 방송이 관람자에게 보낸다). 구독은 방송과 녹음이 함께 쓰므로 누가 먼저 열었든
   * 늘 레벨도 같이 구독하고, 받을 곳이 없으면 버린다. 스토어·React를 거치지 않는다
   */
  onLevels: ((levels: MixLevels) => void) | null = null

  constructor(
    private readonly deps: MixSourceDeps = defaultMixSourceDeps,
    options: MixSourceOptions = {},
  ) {
    this.unsubscribeTimeoutMs = options.unsubscribeTimeoutMs ?? UNSUBSCRIBE_TIMEOUT_MS
    this.subscribeTimeoutMs = options.subscribeTimeoutMs ?? SUBSCRIBE_TIMEOUT_MS
  }

  get active(): boolean {
    return this.refs > 0 && this.graph !== null
  }

  get refCount(): number {
    return this.refs
  }

  async acquire(): Promise<MixLease> {
    const epoch = this.epoch
    this.refs++
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (epoch !== this.epoch) return
      this.refs = Math.max(0, this.refs - 1)
      if (this.refs === 0) void this.close()
    }
    try {
      if (!this.graph) {
        if (!this.opening) {
          this.opening = this.open(epoch).finally(() => {
            this.opening = null
          })
        }
        await this.opening
      }
      if (epoch !== this.epoch || !this.graph) throw new Error('믹스 소스가 무효화되었습니다.')
      return { stream: this.graph.stream, release }
    } catch (err) {
      release()
      throw err
    }
  }

  /** 엔진 정지/재시작: 구독과 그래프를 닫고 모든 lease를 무효화 (M4) */
  invalidate(): void {
    this.epoch++
    this.refs = 0
    void this.close()
  }

  resume(): void {
    this.graph?.resume()
  }

  private async open(epoch: number): Promise<MixGraph> {
    const graph = await this.deps.createGraph()
    if (epoch !== this.epoch || this.refs === 0) {
      // 여는 동안 모두 release/invalidate됨 (M5)
      await graph.close()
      throw new MixSourceReleasedError()
    }
    this.graph = graph
    try {
      // 줄에 선다: 앞의 해제가 끝난 뒤에(길어야 시한) 보낸다. 기다리는 동안 닫혔으면 보내지 않는다
      await this.call(() => {
        if (this.graph === graph) return this.subscribe(graph)
      })
    } catch (err) {
      if (this.graph === graph) this.graph = null
      this.watch()
      await graph.close()
      throw new MixSubscribeError(err)
    }
    if (epoch !== this.epoch || this.refs === 0 || this.graph !== graph) {
      await this.close()
      throw new MixSourceReleasedError()
    }
    return graph
  }

  /** 엔진 호출 하나를 줄 끝에 세운다. 앞의 호출이 실패했어도 돈다 */
  private call<T>(run: () => T | Promise<T>): Promise<T> {
    this.busy++
    this.mismatches = 0
    const result = this.calls.then(run)
    this.calls = result.then(
      () => {},
      () => {},
    )
    void this.calls.then(() => {
      this.busy--
    })
    return result
  }

  /**
   * 엔진에 새 번호로 구독을 보내고 답을 시한까지만 기다린다(줄 안에서만 부른다). 엔진은 새 구독이 선 뒤에 앞의 구독을 끝낸다
   * (`Engine::swap_mix_as` — 실패한 구독은 앞의 구독을 끊지 않는다). 앞의 구독이 보내던 하나는 새 구독의 첫 청크 뒤에 닿을 수 있다 —
   * 이 번호가 지금 구독이 아니게 된 뒤(닫힘·다시 구독)에 오는 청크·레벨은 번호로 걸러 버린다.
   * 실패하면(거절·시한) 던진다.
   *
   * 지금 구독(`current`)을 답을 받기 전에 새 번호로 옮긴다. 새 구독이 실패하면 엔진은 앞의 구독을 그대로 두지만(#401), 그 앞의 구독은
   * 이 화면이 쓰던 것이 아니다 — 부르는 곳은 둘뿐이고 어느 쪽도 "화면이 받고 있고 엔진에도 살아 있는" 구독 위에서 부르지 않는다:
   * - `open`: 그래프가 없을 때만 열고, 그래프가 없어지는 길(`close` · 실패한 열기)은 모두 `current`를 비운다.
   * - `reconcile`: 엔진의 지금 구독이 `current`가 아닐 때만(없다 · 내가 버린 옛 구독이다) 부른다. 그때 엔진에 남은 옛 구독의 청크는
   *   부르기 전에도 번호가 달라 버려지고 있었다.
   * 그래서 "실패하면 앞의 구독으로 되돌아가기"는 두지 않았다(되돌아갈 구독이 없다). 화면이 쓰는 구독 위에 새 구독을 거는 길을
   * 만들게 되면 그때 넣는다 — 아래 시험 "엔진의 구독이 지금 구독이면 다시 구독하지 않는다"가 이 전제를 지킨다
   */
  private async subscribe(graph: MixGraph): Promise<void> {
    const id = nextSubscriptionId++
    this.current = id
    this.alive.add(id)
    this.unanswered.add(id)
    this.watch()
    const answer = this.deps.subscribe(
      id,
      (samples) => {
        if (id === this.current) graph.push(samples)
      },
      (levels) => {
        if (id === this.current) this.onLevels?.(levels)
      },
    )
    const late = await within(answer, this.subscribeTimeoutMs).catch((err: unknown) => {
      // 엔진이 거절했다: 이 구독은 서지 않았다
      this.ended(id)
      throw err
    })
    if (late !== TIMED_OUT) {
      this.unanswered.delete(id)
      return
    }
    // 답이 오지 않는다. 엔진이 구독했는지 알 수 없다: 이 구독은 버리고, 제 번호로 해제를 보낸다(서지 않았으면 아무 일도 없다).
    // 해제가 먼저 닿고 구독이 그 뒤에 서는 경우는 늦은 답에서 한 번 더 해제하고, 답이 끝내 오지 않으면 통계로 찾아 끝낸다(reconcile)
    if (this.current === id) this.current = null
    console.warn(`[MixBridge] 믹스 구독의 답이 ${this.subscribeTimeoutMs} ms 안에 오지 않았습니다(${++this.timeouts}번째) — 이 구독을 버립니다.`)
    void this.call(() => this.unsubscribe(id))
    void answer.then(
      () => {
        this.unanswered.delete(id)
        void this.call(() => this.unsubscribe(id))
      },
      () => this.ended(id),
    )
    throw new Error(`답이 ${this.subscribeTimeoutMs} ms 안에 오지 않았습니다`)
  }

  private async close(): Promise<void> {
    const graph = this.graph
    const id = this.current
    this.graph = null
    this.current = null
    this.resubscribeFailures = 0
    this.resubscribeNotBefore = 0
    this.watch()
    if (id !== null) await this.call(() => this.unsubscribe(id))
    await graph?.close()
  }

  /**
   * 그 번호의 구독 해제를 보내고 답을 시한까지만 기다린다(줄 안에서만 부른다). 답이 오지 않아도 해제된 것으로 보고 넘어간다(거부하지
   * 않는다). 엔진은 그 번호가 지금 구독일 때만 끝내므로, 이 해제가 뒤늦게 닿아도 그사이 새로 선 구독은 끊기지 않는다 — 늦은 답 뒤에
   * 다시 구독하지 않는다(#393의 "한 번 더 구독"은 없앴다). 해제가 엔진에 닿지 않았다면 그 구독은 통계에 남아 있고, 그때 다시 보낸다(reconcile)
   */
  private async unsubscribe(id: number): Promise<void> {
    const answer = this.deps.unsubscribe(id).then(
      () => {},
      () => {},
    )
    // 거부도 답이다: 엔진이 꺼져 있다는 뜻이고 그러면 구독도 없다
    const answered = () => {
      if (!this.unanswered.has(id)) this.ended(id)
    }
    if ((await within(answer, this.unsubscribeTimeoutMs)) !== TIMED_OUT) return answered()
    console.warn(`[MixBridge] 믹스 구독 해제의 답이 ${this.unsubscribeTimeoutMs} ms 안에 오지 않았습니다(${++this.timeouts}번째) — 해제된 것으로 보고 넘어갑니다.`)
    void answer.then(answered)
  }

  /** 그 번호의 구독은 엔진에 없다(끝났거나 서지 않았다) */
  private ended(id: number): void {
    this.alive.delete(id)
    this.unanswered.delete(id)
    if (this.current === id) this.current = null
    this.watch()
  }

  /** 그래프가 열려 있거나 엔진에 살아 있을 수 있는 내 구독이 있는 동안만 엔진 통계를 본다 */
  private watch(): void {
    if (this.graph || this.alive.size > 0) this.stopWatching ??= this.deps.watchStats?.((stats) => this.reconcile(stats)) ?? null
    else {
      this.stopWatching?.()
      this.stopWatching = null
    }
  }

  /**
   * 엔진의 지금 구독(`EngineStats.mixTap.subscriptionId`)을 내가 바라는 것과 맞춰 본다 — 호출의 답만으로는 알 수 없는 어긋남을 잡는
   * 안전망이다. 엔진 호출이 하나도 떠 있지 않은 채로 잇달아 두 번 어긋나야 고친다(RECONCILE_AFTER_MISMATCHES).
   * - 그래프가 열려 있는데 엔진의 구독이 내 지금 구독이 아니다(없다 · 내 옛 구독이다): 다시 구독한다(실패가 이어지면 간격을
   *   늘린다 — RESUBSCRIBE_BACKOFF_MS). 구독이 실패해 비어 있을 때,
   *   요청이 엔진에 닿지 않았을 때, 탭 스레드가 죽었을 때, 버린 구독이 뒤늦게 서서 지금 구독을 밀어냈을 때가 여기다.
   * - 그래프가 닫혀 있는데 엔진의 구독이 내 것이다: 그 번호로 해제를 다시 보낸다. 해제 요청이 엔진에 닿지 않았을 때, 버린 구독이
   *   뒤늦게 섰는데 그 답이 끝내 오지 않을 때가 여기다.
   * 엔진의 구독이 내 것이 아니면(다른 믹스 소스의 것) 건드리지 않는다. 청크가 끊겼는지로 보지 않는 까닭: 청크는 엔진이 멈추는 순간 등
   * 정당하게 끊기는 때가 있어 가를 수 없지만, 이 값은 엔진이 제 구독을 직접 말해 준다
   */
  private reconcile(stats: MixTapView): void {
    const tap = stats.mixTap
    if (!tap) {
      // 엔진이 꺼져 있다: 살아 있는 구독이 없다(지금 구독은 invalidate가 닫는다)
      for (const id of [...this.alive]) if (id !== this.current) this.ended(id)
      this.mismatches = 0
      return
    }
    if (this.busy > 0 || typeof tap.subscriptionId !== 'number') {
      this.mismatches = 0
      return
    }
    const engine = tap.subscriptionId
    // 답을 받은 옛 구독이 엔진의 지금 구독이 아니면 끝난 것이다(같은 번호를 다시 보내지 않는다)
    for (const id of [...this.alive]) if (id !== this.current && id !== engine && !this.unanswered.has(id)) this.ended(id)
    const graph = this.graph
    const wrong = graph ? engine !== this.current && (engine === 0 || this.alive.has(engine)) : this.alive.has(engine)
    if (!wrong) {
      this.mismatches = 0
      return
    }
    if (++this.mismatches < RECONCILE_AFTER_MISMATCHES) return
    if (!graph) {
      console.warn('[MixBridge] 닫은 믹스 구독이 엔진에 남아 있습니다 — 해제를 다시 보냅니다.')
      void this.call(() => this.unsubscribe(engine))
      return
    }
    // 앞의 다시 구독이 실패했으면 간격을 두고 다시 보낸다(그동안의 통계는 넘긴다)
    if (Date.now() < this.resubscribeNotBefore) return
    // 알림은 처음 보낼 때와 처음 실패했을 때 한 번씩만 — 이어지는 시도마다 찍지 않는다
    if (this.resubscribeFailures === 0) console.warn('[MixBridge] 엔진에 믹스 구독이 없습니다(또는 옛 구독입니다) — 다시 구독합니다.')
    this.call(() => {
      if (this.graph === graph) return this.subscribe(graph)
    }).then(
      () => {
        if (this.graph === graph) this.resubscribeFailures = 0
      },
      (err: unknown) => {
        if (this.graph !== graph) return
        const wait = Math.min(RESUBSCRIBE_BACKOFF_MAX_MS, RESUBSCRIBE_BACKOFF_MS * 2 ** this.resubscribeFailures)
        this.resubscribeNotBefore = Date.now() + wait
        if (this.resubscribeFailures++ === 0) {
          console.warn(`[MixBridge] 믹스 다시 구독 실패: ${engineErrorMessage(err)} — 간격을 늘려 가며(${RESUBSCRIBE_BACKOFF_MS / 1000}초부터 ${RESUBSCRIBE_BACKOFF_MAX_MS / 1000}초까지) 다시 시도합니다.`)
        }
      },
    )
  }
}
