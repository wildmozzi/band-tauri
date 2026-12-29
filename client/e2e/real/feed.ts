/**
 * 방송 담당 앱(가짜 Tauri로 뜬 실제 앱 화면)에 "엔진이 내는 것"을 흘려 넣는다(real-viewer.e2e.ts).
 * 앱은 `engine_subscribe_mix`의 두 채널로 받는다: `onChunk`(48 kHz 스테레오 f32 LE 20 ms 청크) · `onLevels`(100 ms마다 연주자별 레벨 묶음).
 *
 * 내는 곳은 둘 가운데 하나다(시험 본문은 같다):
 * - `SynthFeed`(기본): 시험 프로세스가 같은 모양의 청크·묶음을 계산해 만든다 — **엔진은 돌지 않는다**. 소리 신호(아래 `toneAmplitude`)와
 *   레벨(100 ms 창 RMS)은 엔진 예제와 같은 식이다.
 * - `EngineFeed`(`VIEWER_FEED_BIN`이 있을 때): 실제 엔진 예제 `viewer_feed`(band-engine, 가짜 장치·실제 스레드·실제 UDP 127.0.0.1)가
 *   `Engine::subscribe_mix_with_levels`로 받은 청크·묶음을 표준 출력으로 내고, 시험 프로세스가 그대로 옮긴다.
 * 어느 쪽이든 **Tauri IPC(웹뷰 ↔ Rust)는 가짜**다 — 시험 프로세스가 로컬 HTTP 스트림으로 페이지에 보내고 페이지가 채널 콜백을 부른다(`pumpFeed`).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Page } from '@playwright/test'
import type { LocalDescriptor, MixLevels } from '../../src/native/engineApi'

export const FEED_SAMPLE_RATE = 48_000
/** 믹스 청크 하나(20 ms)의 프레임 수 */
export const FEED_CHUNK_FRAMES = 960
/** 레벨 묶음 하나가 덮는 청크 수(100 ms) */
export const FEED_LEVEL_CHUNKS = 5
export const TONE_HZ = 440
/** 음량이 오르내리는 주기(초)와 깊이(dB): 0.5 → 0.5 × 10^(−30/20) 사이를 dB로 사인 꼴로 오간다 — 레벨 막대와 소리의 시간 맞음을 재는 데 쓴다 */
export const TONE_SWING_SECONDS = 2
export const TONE_SWING_DB = 30
const TONE_PEAK = 0.5

/** 프레임 번호 → 그 순간의 사인 진폭(엔진 예제 `viewer_feed`의 `tone_amplitude`와 같은 식) */
export function toneAmplitude(frame: number): number {
  const down = (TONE_SWING_DB / 2) * (1 - Math.cos((2 * Math.PI * frame) / (FEED_SAMPLE_RATE * TONE_SWING_SECONDS)))
  return TONE_PEAK * 10 ** (-down / 20)
}

export type FeedMessage = { kind: 'chunk'; bytes: Buffer } | { kind: 'levels'; levels: MixLevels }

export interface Feed {
  readonly kind: 'synth' | 'engine'
  /** 앱의 `engine_start`가 돌려줄 descriptor — 서버가 형식을 검사한다. 엔진 예제면 그 엔진의 실제 값 */
  readonly descriptor: LocalDescriptor
  /** 내기 시작한다. 다시 부르면 받는 곳만 바뀐다 */
  start(sink: (m: FeedMessage) => void): void
  /** 원격 연주자(소리를 내는 사람)의 지금 clientId — 레벨 묶음에 그 id로 실린다. 서버가 다시 뜨면 새 id로 바꾼다 */
  setRemotePeer(id: string): void
  /** 원격 연주자의 소리를 켜고 끈다 */
  setTone(on: boolean): void
  stop(): Promise<void>
}

/** 형식이 맞는 가짜 descriptor: 키는 32바이트 base64, 후보는 IPv4:port (값 자체는 아무 데도 쓰이지 않는다 — 엔진이 없다) */
const SYNTH_DESCRIPTOR: LocalDescriptor = {
  ssrc: 0x51a7_0001,
  key: Buffer.alloc(32, 7).toString('base64'),
  candidates: [{ kind: 'lan', addr: '192.168.0.10:50000' }],
}

export class SynthFeed implements Feed {
  readonly kind = 'synth'
  readonly descriptor = SYNTH_DESCRIPTOR
  private timer: ReturnType<typeof setInterval> | null = null
  private sink: ((m: FeedMessage) => void) | null = null
  private tone = false
  private remote: string | null = null
  private frame = 0
  private seq = 0
  private windowEnergy = 0
  private windowChunks = 0

  /** 다시 부르면 받는 곳만 바꾼다(방송 담당 화면을 새로 열었을 때) — 신호는 끊기지 않고 이어진다 */
  start(sink: (m: FeedMessage) => void): void {
    this.sink = sink
    if (this.timer) return
    const startedAt = performance.now()
    let sent = 0
    // 벽시계로 "지금까지 나갔어야 할 청크 수"를 맞춘다(타이머가 늦게 돌아도 밀리지 않는다 — 한꺼번에 여럿 나갈 뿐)
    this.timer = setInterval(() => {
      const due = Math.floor((performance.now() - startedAt) / 20)
      for (; sent < due; sent++) this.emit((m) => this.sink?.(m))
    }, 5)
  }

  private emit(sink: (m: FeedMessage) => void): void {
    const bytes = Buffer.alloc(FEED_CHUNK_FRAMES * 2 * 4)
    for (let i = 0; i < FEED_CHUNK_FRAMES; i++, this.frame++) {
      const sample = this.tone ? toneAmplitude(this.frame) * Math.sin((2 * Math.PI * TONE_HZ * this.frame) / FEED_SAMPLE_RATE) : 0
      bytes.writeFloatLE(sample, i * 8)
      bytes.writeFloatLE(sample, i * 8 + 4)
      this.windowEnergy += sample * sample
    }
    sink({ kind: 'chunk', bytes })
    if (++this.windowChunks < FEED_LEVEL_CHUNKS) return
    // 엔진처럼: 내 입력(null — 무음)이 맨 앞, 이어서 피어. 값은 지난 100 ms 창의 선형 RMS
    const level = Math.sqrt(this.windowEnergy / (FEED_CHUNK_FRAMES * FEED_LEVEL_CHUNKS))
    this.windowEnergy = 0
    this.windowChunks = 0
    const levels: MixLevels['levels'] = [{ peerId: null, level: 0 }]
    if (this.remote) levels.push({ peerId: this.remote, level })
    sink({ kind: 'levels', levels: { seq: this.seq++, levels } })
  }

  setRemotePeer(id: string): void {
    this.remote = id
  }

  setTone(on: boolean): void {
    this.tone = on
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}

/**
 * 실제 엔진 예제 프로세스. 표준 출력은 틀의 나열이다: 종류 1바이트(`C` 믹스 청크 원본 바이트 · `L` 레벨 묶음 JSON · `S` 상태 JSON) +
 * 길이 u32 LE + 내용. 표준 입력으로 한 줄 명령을 받는다(`tone on|off`, `peer <id>`, `quit`). 프로토콜의 기준은 예제 머리말이다.
 */
export class EngineFeed implements Feed {
  readonly kind = 'engine'
  private sink: ((m: FeedMessage) => void) | null = null
  private pending: Buffer = Buffer.alloc(0)

  private constructor(private readonly child: ChildProcess, readonly descriptor: LocalDescriptor, private readonly errors: string[]) {}

  static async launch(bin: string): Promise<EngineFeed> {
    const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const errors: string[] = []
    child.stderr!.on('data', (d: Buffer) => errors.push(d.toString('utf8')))
    let feed: EngineFeed | null = null
    let buffered = Buffer.alloc(0)
    return new Promise<EngineFeed>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`엔진 예제가 30초 안에 준비되지 않았다: ${bin}\n${errors.join('')}`)), 30_000)
      child.once('error', reject)
      child.once('exit', (code) => reject(new Error(`엔진 예제가 준비 전에 끝났다(code ${String(code)})\n${errors.join('')}`)))
      child.stdout!.on('data', (d: Buffer) => {
        if (feed) {
          feed.onData(d)
          return
        }
        buffered = Buffer.concat([buffered, d])
        // 첫 틀은 상태(S): { descriptor }
        if (buffered.length < 5) return
        const length = buffered.readUInt32LE(1)
        if (buffered.length < 5 + length) return
        if (buffered[0] !== 0x53) {
          reject(new Error(`엔진 예제의 첫 틀이 상태가 아니다: ${buffered[0]}`))
          return
        }
        clearTimeout(timer)
        const status = JSON.parse(buffered.subarray(5, 5 + length).toString('utf8')) as { descriptor: LocalDescriptor }
        feed = new EngineFeed(child, status.descriptor, errors)
        feed.onData(buffered.subarray(5 + length))
        resolve(feed)
      })
    }).catch((err: unknown) => {
      child.kill('SIGKILL')
      throw err
    })
  }

  private onData(data: Buffer): void {
    this.pending = this.pending.length ? Buffer.concat([this.pending, data]) : data
    while (this.pending.length >= 5) {
      const length = this.pending.readUInt32LE(1)
      if (this.pending.length < 5 + length) return
      const kind = this.pending[0]
      const body = this.pending.subarray(5, 5 + length)
      this.pending = this.pending.subarray(5 + length)
      if (kind === 0x43) this.sink?.({ kind: 'chunk', bytes: Buffer.from(body) })
      else if (kind === 0x4c) this.sink?.({ kind: 'levels', levels: JSON.parse(body.toString('utf8')) as MixLevels })
    }
  }

  start(sink: (m: FeedMessage) => void): void {
    this.sink = sink
  }

  private command(line: string): void {
    this.child.stdin!.write(`${line}\n`)
  }

  setRemotePeer(id: string): void {
    this.command(`peer ${id}`)
  }

  setTone(on: boolean): void {
    this.command(`tone ${on ? 'on' : 'off'}`)
  }

  async stop(): Promise<void> {
    this.sink = null
    if (this.child.exitCode !== null) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => this.child.kill('SIGKILL'), 5_000)
      this.child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      this.command('quit')
    })
  }

  /** 예제가 표준 오류로 쓴 것(실패 진단용) */
  stderr(): string {
    return this.errors.join('')
  }
}

/** 환경변수 `VIEWER_FEED_BIN`(엔진 예제 실행 파일)이 있으면 실제 엔진, 없으면 계산으로 만든다 */
export async function createFeed(): Promise<Feed> {
  const bin = process.env.VIEWER_FEED_BIN
  return bin ? EngineFeed.launch(bin) : new SynthFeed()
}

type FeedWindow = {
  __e2eTauriEmit?: (cmd: string, arg: string, message: unknown) => boolean
  __e2eFeedDelivered?: { chunks: number; levels: number; levelTimes: number[] }
}

export interface FeedPump {
  /** true인 동안은 아무것도 전하지 않는다(엔진·브릿지가 멈춘 것처럼 — 청크도 레벨도 오지 않는다) */
  setPaused(paused: boolean): void
  stop(): Promise<void>
}

/**
 * 피드를 페이지의 `engine_subscribe_mix` 채널로 옮긴다(가짜 Tauri IPC — `mocks/tauri`의 `__e2eTauriEmit`).
 * 길: 시험 프로세스의 작은 HTTP 서버(127.0.0.1, 끝나지 않는 응답 하나) → 페이지의 `fetch` 스트림 → 채널 콜백. 틀은 엔진 예제의 표준 출력과
 * 같다(1바이트 종류 `C`/`L` + u32 LE 길이 + 본문). Playwright의 `page.evaluate`로 옮기지 않는 까닭: 호출 하나가 가끔 100~400 ms 걸려
 * 소리가 끊기고 레벨 묶음이 몰려 도착했다(시험 도구가 만든 지터) — 스트림은 실제 IPC 채널처럼 한 방향으로 흘러간다.
 * 앱이 아직 구독하지 않았거나(엔진 켜기 전) 구독을 끊었으면 그동안의 것은 버려진다 — 실제 엔진도 구독 전에는 내지 않는다.
 * 페이지를 열기(`goto`) 전에 부른다.
 */
export async function pumpFeed(page: Page, feed: Feed): Promise<FeedPump> {
  const clients = new Set<ServerResponse>()
  let paused = false
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' })
    res.flushHeaders()
    res.socket?.setNoDelay(true)
    clients.add(res)
    req.on('close', () => clients.delete(res))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const head = (kind: string, length: number) => {
    const h = Buffer.alloc(5)
    h[0] = kind.charCodeAt(0)
    h.writeUInt32LE(length, 1)
    return h
  }
  feed.start((m) => {
    if (paused || clients.size === 0) return
    const body = m.kind === 'chunk' ? m.bytes : Buffer.from(JSON.stringify(m.levels), 'utf8')
    const frame = Buffer.concat([head(m.kind === 'chunk' ? 'C' : 'L', body.length), body])
    for (const res of clients) res.write(frame)
  })
  // 가짜 백엔드의 "밖으로 나가는 요청 차단"(mocks/index)보다 먼저 받아 그대로 보낸다 — 이 주소는 시험 프로세스 자신이다
  await page.route((url) => url.hostname === '127.0.0.1' && url.port === String(port), (route) => route.continue())
  await page.addInitScript((url) => {
    const w = window as unknown as FeedWindow
    const delivered = (w.__e2eFeedDelivered = { chunks: 0, levels: 0, levelTimes: [] as number[] })
    const text = new TextDecoder()
    void (async () => {
      // 서버가 닫히면(시험 끝) 다시 붙지 않는다 — 실패한 요청이 콘솔 오류로 남지 않게
      const res = await fetch(url).catch(() => null)
      const reader = res?.body?.getReader()
      if (!reader) return
      let pending = new Uint8Array(0)
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }))
        if (done || !value) return
        if (pending.length) {
          const joined = new Uint8Array(pending.length + value.length)
          joined.set(pending)
          joined.set(value, pending.length)
          pending = joined
        } else {
          pending = value
        }
        let at = 0
        while (pending.length - at >= 5) {
          const length = new DataView(pending.buffer, pending.byteOffset + at + 1, 4).getUint32(0, true)
          if (pending.length - at < 5 + length) break
          const kind = pending[at]
          const body = pending.slice(at + 5, at + 5 + length)
          at += 5 + length
          const emit = w.__e2eTauriEmit
          if (!emit) continue
          if (kind === 0x43) {
            if (emit('engine_subscribe_mix', 'onChunk', body.buffer)) delivered.chunks++
          } else if (emit('engine_subscribe_mix', 'onLevels', JSON.parse(text.decode(body)))) {
            delivered.levels++
            delivered.levelTimes.push(performance.now())
            if (delivered.levelTimes.length > 400) delivered.levelTimes.splice(0, 200)
          }
        }
        pending = pending.subarray(at)
      }
    })()
  }, `http://127.0.0.1:${port}/feed`)
  return {
    setPaused: (value) => {
      paused = value
    },
    stop: async () => {
      paused = true
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await closed
    },
  }
}

/** 앱이 구독한 채널로 실제로 전해진 청크·묶음 수 */
export function feedDelivered(page: Page): Promise<{ chunks: number; levels: number }> {
  return page.evaluate(() => {
    const d = (window as unknown as FeedWindow).__e2eFeedDelivered
    return { chunks: d?.chunks ?? 0, levels: d?.levels ?? 0 }
  })
}

/**
 * 지난 `spanMs` 동안 레벨 묶음이 앱에 전해진 간격의 최댓값(ms). 묶음은 100 ms마다 나므로 이 값이 크면 **시험의 옮기는 길**
 * (시험 프로세스 → 페이지, 가짜 IPC 구간)이나 그 페이지의 메인 스레드가 밀렸다는 뜻이다 — 그 구간의 시간 맞음 측정은 제품이 아니라 시험 환경을 잰 것이 된다
 */
export function feedMaxLevelGap(page: Page, spanMs: number): Promise<number> {
  return page.evaluate((span) => {
    const times = ((window as unknown as FeedWindow).__e2eFeedDelivered?.levelTimes ?? []).filter((t) => t >= performance.now() - span)
    let gap = times.length ? performance.now() - times[times.length - 1] : Infinity
    for (let i = 1; i < times.length; i++) gap = Math.max(gap, times[i] - times[i - 1])
    return gap
  }, spanMs)
}
