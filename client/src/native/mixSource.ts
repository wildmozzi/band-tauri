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
   * 연주자별 레벨 묶음을 받을 곳(P2-32 — 관람 방송이 관람자에게 보낸다). 구독은 방송과 녹음이 함께 쓰므로 누가 먼저 열었든
   * 늘 레벨도 같이 구독하고, 받을 곳이 없으면 버린다. 스토어·React를 거치지 않는다
   */
  onLevels: ((levels: MixLevels) => void) | null = null

  constructor(private readonly deps: MixSourceDeps = defaultMixSourceDeps) {}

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
      await this.deps.subscribe((samples) => graph.push(samples), (levels) => this.onLevels?.(levels))
      this.subscribed = true
    } catch (err) {
      if (this.graph === graph) this.graph = null
      await graph.close()
      throw new MixSubscribeError(err)
    }
    if (epoch !== this.epoch || this.refs === 0) {
      await this.close()
      throw new MixSourceReleasedError()
    }
    return graph
  }

  private async close(): Promise<void> {
    const graph = this.graph
    const wasSubscribed = this.subscribed
    this.graph = null
    this.subscribed = false
    if (wasSubscribed) await this.deps.unsubscribe().catch(() => {})
    await graph?.close()
  }
}
