/**
 * 음원 함께 재생(P2-38): 곡을 내려받아 엔진에 싣기 — BackingSession의 하위 객체(#308 L6). React 비의존.
 * 계약: docs/overhaul/backing-track-design.md 3절.
 *
 * - 내가 올린 곡이면 만든 바이트를 그대로 싣는다(세션이 `ownBytes`로 준다).
 * - 아니면 스템 URL을 받아 몇 개씩 나눠 내려받으며 준비되는 대로 엔진에 넘긴다. 다시 하면 될 수 있는 실패는 간격을 두고 다시 한다.
 * - 엔진 커맨드는 세션의 줄(`enqueue`)로 보낸다(조작 계산·적용과 섞이지 않게). 무엇을 실었는지(loaded·loading)는 세션이 안다.
 */
import type { BackingStemName } from './engineApi'
import type { BackingEngine } from './backingEngine'
import type { BackingTrack } from './backingLogic'
import { BackingError, backingErrorCode } from './backingMessages'
import type { BackingHttp } from './backingSession'

export interface BackingLoaderEnv {
  getRoomId(): string | null
  http(): Promise<BackingHttp>
  /** 세션의 엔진 커맨드 줄 */
  enqueue<T>(fn: () => Promise<T>): Promise<T>
  /** 엔진 begin 직전: begin이 이전 곡을 버린다 */
  forgetLoaded(): void
  /** 내려받기 진행(0..1) */
  onProgress(progress: number): void
  /**
   * 내가 올린 이 곡의 바이트(한 번 쓰고 버린다). 아니면 null. 올리기 응답을 기다리는 사이 취소됐으면 `signal`로 던진다
   */
  ownBytes(track: BackingTrack, signal: AbortSignal): Promise<Uint8Array | null>
}

const DOWNLOADS_AT_ONCE = 3
/** 다시 하면 될 수 있는 적재 실패(회선·서버 일시 오류, 덜 받은 파일). 나머지(곡이 바뀜·원본 없음·엔진이 형식을 거부)는 다시 해도 같다 */
const RETRYABLE_LOAD_ERRORS = new Set(['backing-network', 'backing-download-failed', 'backing-unavailable', 'backing-rate-limited', 'backing-failed', 'backing-invalid'])

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class BackingLoader {
  /** @param retryDelays 내려받기 자동 재시도 간격(길이 = 횟수) */
  constructor(private readonly engine: BackingEngine, private readonly env: BackingLoaderEnv, private readonly retryDelays: number[]) {}

  /** 곡을 엔진에 싣고 엔진이 잰 곡 길이(프레임)를 돌려준다 */
  async load(track: BackingTrack, signal: AbortSignal): Promise<number> {
    const own = await this.env.ownBytes(track, signal)
    if (own) return this.hand(track, [{ name: track.stems[0], bytes: own.length }], async (store) => store(track.stems[0], own), signal)
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.downloadAndHand(track, signal)
      } catch (err) {
        signal.throwIfAborted()
        if (!RETRYABLE_LOAD_ERRORS.has(backingErrorCode(err)) || attempt >= this.retryDelays.length) throw err
        await wait(this.retryDelays[attempt])
        signal.throwIfAborted()
      }
    }
  }

  /** URL은 시도마다 새로 받는다(만료되었을 수 있다) */
  private async downloadAndHand(track: BackingTrack, jobSignal: AbortSignal): Promise<number> {
    const roomId = this.env.getRoomId()
    if (!roomId) throw new BackingError('backing-stale-track')
    const http = await this.env.http()
    const stems = await http.urls(roomId, track.trackId, jobSignal)
    // 스템 하나가 실패하면 같은 시도의 나머지도 멈춘다(다음 시도와 섞이지 않게)
    const attempt = new AbortController()
    const { signal } = attempt
    const stop = () => attempt.abort()
    jobSignal.throwIfAborted()
    jobSignal.addEventListener('abort', stop)
    const total = stems.reduce((sum, s) => sum + s.bytes, 0)
    const received = new Map<string, number>()
    const onBytes = (name: string) => (n: number) => {
      received.set(name, n)
      if (signal.aborted) return
      this.env.onProgress(Math.min(1, [...received.values()].reduce((a, b) => a + b, 0) / total))
    }
    return this.hand(track, stems, async (store) => {
      const left = [...stems]
      const worker = async () => {
        for (let s = left.shift(); s; s = left.shift()) await store(s.name, await http.download(s.url, onBytes(s.name), signal))
      }
      await Promise.all(Array.from({ length: DOWNLOADS_AT_ONCE }, worker))
    }, signal).finally(() => {
      stop()
      jobSignal.removeEventListener('abort', stop)
    })
  }

  /** begin → 스템마다 load → commit. `fill`이 스템을 준비되는 대로 넘긴다(다 모아 두지 않는다). 엔진이 잰 곡 길이를 돌려준다 */
  private async hand(
    track: BackingTrack,
    stems: { name: BackingStemName; bytes: number }[],
    fill: (store: (name: BackingStemName, bytes: Uint8Array) => Promise<void>) => Promise<void>,
    signal: AbortSignal,
  ): Promise<number> {
    const { trackId } = track
    const step = <T>(fn: () => Promise<T>) => this.env.enqueue(async () => {
      signal.throwIfAborted()
      return fn()
    })
    await step(() => {
      this.env.forgetLoaded()
      return this.engine.begin(trackId, stems.map(({ name, bytes }) => ({ name, bytes })), track.durationFrames)
    })
    await fill(async (name, bytes) => {
      await step(() => this.engine.loadStem(trackId, name, bytes))
    })
    return (await step(() => this.engine.commit(trackId))).durationFrames
  }
}
