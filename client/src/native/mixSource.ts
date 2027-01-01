/**
 * 관람자 브릿지의 믹스 소스(설계 6절, 모아 보기: mixBridge.ts).
 * 믹스 구독 + 오디오 그래프. acquire()가 주는 lease로 참조를 센다(방송과 녹음이 공유).
 * 엔진이 정지하면 invalidate()로 구독을 끊고, 다음 acquire에서 새로 구독한다.
 */
import { ENGINE_SAMPLE_RATE, engineErrorMessage, engineSubscribeMix, engineUnsubscribeMix, type MixLevels } from './engineApi'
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
  /** `onLevels`: 연주자별 레벨 묶음(P2-32, 100 ms마다) — 구독과 수명이 같다 */
  subscribe(onChunk: (samples: Float32Array) => void, onLevels?: (levels: MixLevels) => void): Promise<void>
  unsubscribe(): Promise<unknown>
}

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
 * 엔진 믹스 구독 실패. 원래 오류는 `original`에 보존하고 메시지에도 넣는다.
 * 표준 Error cause(ES2022)는 지원 하한 브라우저(safari14·firefox78)에 없어 쓰지 않는다.
 */
/**
 * 구독 해제(`engine_unsubscribe_mix`)의 답을 기다리는 시한. 보통 10~90 ms에 온다. 측정에서 답이 끝내 오지 않은 실행이 있었다
 * (43실행 중 2번, 까닭 모름 — docs/overhaul/app-level-gap-2026-12-31.md). 시한이 없으면 오디오 그래프가 닫히지 않고, 여는 중에
 * 해제된 열기가 끝나지 않아 그 뒤의 방송·녹음이 모두 그 열기를 기다리며 선다.
 * 고친 것은 "엔진은 풀었는데 답만 오지 않은" 경우다. 남는 것: 구독의 답에는 시한이 없다 — 해제가 엔진 **안에서** 서 있으면
 * (엔진 슬롯 락을 쥔 채 탭 스레드를 join하는데 그 스레드가 `Channel::send`에서 막혀 있을 때) 다음 구독이 그 락을 기다려 열기가 그만큼 선다.
 */
export const UNSUBSCRIBE_TIMEOUT_MS = 4000

export interface MixSourceOptions {
  /** 구독 해제 답을 기다리는 시한(ms, 기본 UNSUBSCRIBE_TIMEOUT_MS) */
  unsubscribeTimeoutMs?: number
}

export class MixSubscribeError extends Error {
  readonly original: unknown
  constructor(original: unknown) {
    super(`믹스 구독 실패: ${engineErrorMessage(original)}`)
    this.name = 'MixSubscribeError'
    this.original = original
  }
}

export class MixSource {
  private graph: MixGraph | null = null
  private subscribed = false
  private refs = 0
  /** invalidate마다 증가. 이전 세대의 lease/열기 결과는 버린다 */
  private epoch = 0
  private opening: Promise<MixGraph> | null = null
  /**
   * 구독 하나의 표. 구독을 보낼 때와 닫을 때마다 바뀐다 — 엔진이 옛 구독으로 보낸 청크·레벨(해제 답이 늦거나 오지 않을 때 계속 올 수 있다)은
   * 표가 달라 버려진다. 닫힌 그래프나 새 방송의 관람자에게 가지 않는다
   */
  private token = 0
  /**
   * 엔진으로 가는 호출(구독·해제·다시 구독)의 줄. 앞의 호출이 끝난 뒤에(구독은 답이 온 뒤, 해제는 답이 오거나 시한이 지난 뒤) 다음 것을
   * 보낸다 — 두 호출이 같이 떠 있지 않으므로, 엔진이 순서를 뒤집어 받을 수 있는 것은 시한을 넘긴 해제 하나뿐이다(unsubscribedLate)
   */
  private calls: Promise<void> = Promise.resolve()
  /** 다시 구독이 줄에 서 있다(아직 보내지 않았다) — 그사이 온 늦은 답은 이 하나로 덮인다 */
  private resubscribeQueued = false
  /** 해제의 답이 시한을 넘긴 횟수(알림에 적는다) */
  private timeouts = 0
  private readonly unsubscribeTimeoutMs: number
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
      if (await this.call(() => this.graph === graph && this.subscribe(graph).then(() => true))) this.subscribed = true
    } catch (err) {
      if (this.graph === graph) this.graph = null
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
    const result = this.calls.then(run)
    this.calls = result.then(
      () => {},
      () => {},
    )
    return result
  }

  /**
   * 엔진에 구독을 보낸다(줄 안에서만 부른다). 엔진은 새 구독을 받으면 앞의 구독을 먼저 끝내므로(`subscribe_mix_with_levels`) 겹쳐
   * 구독되지 않는다. 이 구독의 표가 바뀐 뒤(닫힘·다시 구독)에 오는 청크·레벨은 버린다
   */
  private subscribe(graph: MixGraph): Promise<void> {
    const token = ++this.token
    return this.deps.subscribe(
      (samples) => {
        if (token === this.token) graph.push(samples)
      },
      (levels) => {
        if (token === this.token) this.onLevels?.(levels)
      },
    )
  }

  private async close(): Promise<void> {
    const graph = this.graph
    const wasSubscribed = this.subscribed
    this.graph = null
    this.subscribed = false
    this.token++
    if (wasSubscribed) await this.call(() => this.unsubscribe())
    await graph?.close()
  }

  /** 구독 해제를 보내고 답을 시한까지만 기다린다(줄 안에서만 부른다). 답이 오지 않아도 해제된 것으로 보고 넘어간다(거부하지 않는다) */
  private async unsubscribe(): Promise<void> {
    const answer = this.deps.unsubscribe().then(
      () => {},
      () => {},
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = await Promise.race([
      answer.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), this.unsubscribeTimeoutMs)
      }),
    ])
    clearTimeout(timer)
    if (!late) return
    console.warn(`[MixBridge] 믹스 구독 해제의 답이 ${this.unsubscribeTimeoutMs} ms 안에 오지 않았습니다(${++this.timeouts}번째) — 해제된 것으로 보고 넘어갑니다.`)
    void answer.then(() => this.unsubscribedLate())
  }

  /**
   * 시한을 넘긴 해제의 답이 뒤늦게 왔다. 그사이 새로 구독을 보냈다면 엔진이 그 해제를 새 구독 **뒤에** 받았을 수 있다(그러면 새 구독이
   * 끊겨 방송이 조용해진다) — 어느 쪽인지 알 길이 없으므로 한 번 더 구독한다. 엔진이 앞의 구독을 끝내고 새로 여니 겹치지 않는다.
   * 다시 구독도 줄에 선다: 가는 중인 구독이 끝난 뒤에 보내고, 그때 그 그래프가 이미 닫혔으면 보내지 않는다
   */
  private unsubscribedLate(): void {
    const graph = this.graph
    // 열린 그래프가 없으면 그 뒤로 보낸 구독도 없다(또는 다시 닫혔다). 있으면 그 구독은 이미 갔다 — 해제가 시한을 넘기면 줄이 바로 풀린다
    if (!graph || this.resubscribeQueued) return
    this.resubscribeQueued = true
    this.call(() => {
      this.resubscribeQueued = false
      if (this.graph === graph) return this.subscribe(graph)
    }).catch((err: unknown) => console.warn('[MixBridge] 믹스 다시 구독 실패:', engineErrorMessage(err)))
  }
}
