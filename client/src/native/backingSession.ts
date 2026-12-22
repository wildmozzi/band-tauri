/**
 * 합주실 음원 함께 재생(P2-38)의 연주자 쪽 컨트롤러 — React 비의존. PerformSession이 하나 갖고 수명을 알려 준다.
 * 계약: docs/overhaul/backing-track-design.md 3절.
 *
 * - **서버가 돌려준 상태만 엔진에 적용한다.** 조작은 엔진에 값을 계산시켜(바꾸지 않음) 서버로 보내고, 돌아온 `backing-state`를 누른
 *   사람도 남과 똑같이 적용한다. 예외는 일시정지 하나: 누른 사람의 엔진은 바로 멈추고, 서버 상태가 다르면 그것이 이긴다.
 * - 곡이 바뀌면 내려받아 엔진에 싣고 준비를 알린다. 올린 사람은 자기가 만든 바이트를 그대로 싣는다.
 * - 엔진의 곡 저장소는 엔진 재시작 뒤에도 남으므로 다시 받지 않는다. 재시작 뒤에는 서버가 다시 보내는 상태를 적용한다.
 */
import type { BackingAction, BackingConvertWarning, BackingStats, BackingStemName, EngineStats } from './engineApi'
import { convertFile, DECLINED, type ConvertOptions } from './backingConvert'
import type { BackingEngine } from './backingEngine'
import {
  BACKING_STEMS,
  engineTransportOf,
  followsServerPlan,
  parseBackingReady,
  parseBackingState,
  type BackingLoad,
  type BackingOp,
  type BackingReadyStatus,
  type BackingServerState,
  type BackingTrack,
  type BackingUpload,
  type BackingView,
} from './backingLogic'
import { BackingError, backingErrorCode, backingErrorText } from './backingMessages'
import { loadBackingGain, normalizeBackingGain, saveBackingGain, type BackingGain } from './backingPrefs'

export interface BackingStemUrl {
  name: BackingStemName
  url: string
  bytes: number
}

/** 서버 HTTP(features/room/backingApi가 구현). 실패는 `BackingError` */
export interface BackingHttp {
  upload(roomId: string, file: Uint8Array, title: string, signal: AbortSignal): Promise<{ trackId: string }>
  fromStems(roomId: string, separationId: string): Promise<{ trackId: string }>
  urls(roomId: string, trackId: string, signal: AbortSignal): Promise<BackingStemUrl[]>
  download(url: string, onBytes: (received: number) => void, signal: AbortSignal): Promise<Uint8Array>
}

export interface BackingSessionEnv {
  send(payload: Record<string, unknown> & { type: string }): void
  getSelfId(): string | null
  getRoomId(): string | null
  getUserId(): string | null
  /** 연주 세션의 엔진이 돌고 있는가 */
  isRunning(): boolean
  http(): Promise<BackingHttp>
  onChange(view: BackingView | null): void
}

export interface BackingSessionOptions {
  /** 조작을 보낸 뒤 상태가 돌아오지 않으면 "전달되지 않음"을 알리는 시간 */
  replyTimeoutMs?: number
  /** 내려받기 자동 재시도 간격(길이 = 횟수) */
  retryDelaysMs?: number[]
  /** 엔진을 켠 뒤 이 시간 안에 상태가 오지 않으면 방에 곡이 없는 것으로 보고 남은 곡을 내린다 */
  noStateMs?: number
  convert?: (file: Blob, engine: BackingEngine, opts: ConvertOptions) => Promise<Uint8Array>
  /** 품질 경고(HE-AAC 등)를 보고 올릴지 묻는다. 기본은 화면에 묻는다: `upload.phase`가 `confirming`이 되고 `answerReduced`가 답한다 */
  confirmReduced?: (warning: BackingConvertWarning) => Promise<boolean>
}

/** 화면(C2)이 부르는 명령. 실패는 던지지 않고 `BackingView.error`로 나간다 */
export type BackingCommands = Pick<BackingSession, 'play' | 'pause' | 'seek' | 'setStem' | 'unload' | 'uploadFile' | 'cancelUpload' | 'answerReduced' | 'chooseHistory' | 'retryLoad' | 'setGain' | 'clearError'>

const DOWNLOADS_AT_ONCE = 3
/** 다시 하면 될 수 있는 적재 실패(회선·서버 일시 오류, 덜 받은 파일). 나머지(곡이 바뀜·원본 없음·엔진이 형식을 거부)는 다시 해도 같다 */
const RETRYABLE_LOAD_ERRORS = new Set(['backing-network', 'backing-download-failed', 'backing-unavailable', 'backing-rate-limited', 'backing-failed', 'backing-invalid'])

const NO_LOAD: BackingLoad = { status: 'none', progress: 0, durationFrames: null }

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class BackingSession {
  /** null = 연주 중이 아니다(서버가 상태를 보내지 않는다) */
  private view: BackingView | null = null
  /** 다음에 오는 상태를 순서(`seq`)와 상관없이 받아 다시 적용한다: 엔진을 켠 뒤, 재접속 뒤, 거부된 뒤, 답이 없던 뒤 */
  private acceptAny = true
  /** 엔진에 커밋된 곡(엔진 재시작 뒤에도 남는다) */
  private loaded: { trackId: string; durationFrames: number } | null = null
  private loading: { trackId: string; abort: AbortController } | null = null
  /** sending: 변환이 끝나 서버에 올리는 중(이때만 서버가 이 올리기의 곡을 알 수 있다) */
  private upload: { abort: AbortController; done: Promise<void>; sending: boolean } | null = null
  /** 내가 올린 곡의 바이트: 그 곡을 실을 때 한 번 쓰고 버린다(올리기 응답과 서버 상태 중 어느 쪽이 먼저 올지 모른다) */
  private own: { trackId: string; bytes: Uint8Array } | null = null
  /** 품질 경고의 답을 기다리는 중이면 그 답을 받는 함수 */
  private reducedAnswer: ((ok: boolean) => void) | null = null
  /** 서버에 마지막으로 알린 준비 상태. 같은 값을 되풀이해 보내지 않는다 */
  private reported: string | null = null
  /** 곡 끝을 알린 `seq` */
  private endedSeq: number | null = null
  private replyTimer: ReturnType<typeof setTimeout> | null = null
  private noStateTimer: ReturnType<typeof setTimeout> | null = null
  /** 엔진 커맨드를 순서대로(조작 계산·적용·적재가 섞이지 않게) */
  private queue: Promise<unknown> = Promise.resolve()
  private readonly replyTimeoutMs: number
  private readonly retryDelays: number[]
  private readonly noStateMs: number
  private readonly convert: NonNullable<BackingSessionOptions['convert']>
  private readonly confirmReduced: NonNullable<BackingSessionOptions['confirmReduced']>

  constructor(private readonly engine: BackingEngine, private readonly env: BackingSessionEnv, opts: BackingSessionOptions = {}) {
    this.replyTimeoutMs = opts.replyTimeoutMs ?? 3000
    this.retryDelays = opts.retryDelaysMs ?? [1000, 2000, 4000]
    this.noStateMs = opts.noStateMs ?? 10_000
    this.convert = opts.convert ?? convertFile
    this.confirmReduced = opts.confirmReduced ?? ((warning) => this.askReduced(warning))
  }

  // ---------------------------------------------------------------- 수명(PerformSession이 부른다)

  /** 엔진이 떴다(시작·재시작). 서버가 descriptor를 받고 현재 상태를 다시 보낸다 — 그것을 적용한다 */
  engineStarted(): void {
    const gain = loadBackingGain(this.env.getUserId())
    this.patch({ gain })
    this.pushGain(gain)
    this.resync()
    this.clearNoStateTimer()
    this.noStateTimer = setTimeout(() => {
      this.noStateTimer = null
      this.dropTrack()
      this.patch({ server: null })
    }, this.noStateMs)
  }

  /** 재접속해 같은 세션을 이어 간다: 끊긴 동안 놓친 상태를 서버가 다시 보낸다 */
  resumed(): void {
    if (this.view) this.resync()
  }

  /** 연주를 멈췄거나(방에는 있음) 방을 나갔다. 방을 나갔으면 곡도 내린다 */
  stopped(): void {
    this.cancelUpload()
    this.own = null
    this.clearReplyTimer()
    this.clearNoStateTimer()
    // 방에 남으면 실어 둔 곡은 둔다(다시 연주하면 받지 않고 쓴다). 싣다 만 것은 버린다
    if (this.env.getRoomId() === null || this.loading) this.dropTrack()
    this.acceptAny = true
    if (!this.view) return
    this.view = null
    this.env.onChange(null)
  }

  /** 엔진 통계(500ms): 내 엔진이 곡 끝에 닿았으면 서버에 한 번 알린다 */
  onStats(stats: EngineStats): void {
    const server = this.view?.server
    const backing: BackingStats | null = stats.backing ?? null
    if (!server?.transport.playing || !backing || backing.state !== 'ended' || this.endedSeq === server.seq) return
    // 새 계획을 넣기 전에 출발한 통계(옛 계획의 끝)를 거른다
    if (!followsServerPlan(backing, server, this.env.getSelfId())) return
    this.endedSeq = server.seq
    this.env.send({ type: 'backing-control', trackId: backing.trackId, op: 'ended', seq: server.seq })
  }

  /** 음원 신호면 처리하고 true */
  handleSignal(p: Record<string, unknown>): boolean {
    if (p.type === 'backing-state') {
      const state = parseBackingState(p)
      if (!state) console.warn('[Backing] 잘못된 backing-state 무시')
      else if (this.view) this.stateReceived(state)
      return true
    }
    if (p.type === 'backing-ready-state') {
      const msg = parseBackingReady(p)
      const server = this.view?.server
      if (msg && server?.track?.trackId === msg.trackId) this.patch({ server: { ...server, ready: msg.ready } })
      return true
    }
    if (p.type === 'error' && typeof p.code === 'string' && p.code.startsWith('backing-')) {
      if (!this.view) return true
      // 서버가 곧이어 현재 상태를 보낸다. seq가 같아도 다시 적용해 먼저 멈춘 내 엔진을 되돌린다
      this.acceptAny = true
      this.clearReplyTimer()
      this.patch({ pending: null })
      this.fail(p.code, p.message)
      return true
    }
    return false
  }

  // ---------------------------------------------------------------- 명령(화면이 부른다)

  /** `posFrames`가 없으면 지금 위치에서(곡 끝이면 처음부터) */
  play(posFrames?: number): Promise<void> { return this.transport('play', posFrames) }
  pause(): Promise<void> { return this.transport('pause') }
  seek(posFrames: number): Promise<void> { return this.transport('seek', posFrames) }

  setStem(stem: BackingStemName, on: boolean): void {
    this.control('stem', { stem, on })
  }

  unload(): void {
    this.control('unload', {})
  }

  /** 내 PC의 파일: 확인 → 변환 → 올리기. 곡이 걸리는 것은 서버가 보내는 상태로 안다. 올렸으면 true(취소·거절·실패는 false) */
  async uploadFile(file: File): Promise<boolean> {
    const roomId = this.startAdding('checking', file.name)
    if (!roomId) return false
    const abort = new AbortController()
    const { signal } = abort
    let sent = false
    const run = async () => {
      const bytes = await this.convert(file, this.engine, {
        signal,
        onProgress: (progress) => this.patchUpload({ phase: 'converting', progress }),
        confirmReduced: this.confirmReduced,
      })
      signal.throwIfAborted()
      this.patchUpload({ phase: 'uploading', progress: null })
      mine.sending = true
      const http = await this.env.http()
      const { trackId } = await http.upload(roomId, bytes, file.name.replace(/\.[^.]+$/, ''), signal)
      if (signal.aborted) return
      this.own = { trackId, bytes }
      sent = true
    }
    const done = run().catch((err: unknown) => {
      // 품질 경고를 보고 올리지 않기로 했으면 오류가 아니다
      const code = backingErrorCode(err)
      if (!signal.aborted && code !== DECLINED) this.fail(code, err instanceof Error ? err.message : undefined)
    })
    const mine = { abort, done, sending: false }
    this.upload = mine
    await done
    if (this.upload !== mine) return false
    this.upload = null
    this.patch({ upload: null })
    return sent
  }

  cancelUpload(): void {
    this.upload?.abort.abort()
    this.upload = null
    this.answerReduced(false)
    this.patch({ upload: null })
  }

  /** 품질 경고(`upload.phase === 'confirming'`)의 답: 예면 변환을 이어 가고, 아니오면 오류 없이 그친다 */
  answerReduced(ok: boolean): void {
    const answer = this.reducedAnswer
    this.reducedAnswer = null
    if (!answer) return
    if (ok) this.patchUpload({ phase: 'converting', progress: null, warning: undefined })
    answer(ok)
  }

  /** 내 음원분리 기록의 곡. 넣었으면 true */
  async chooseHistory(separationId: string): Promise<boolean> {
    const roomId = this.startAdding('choosing')
    if (!roomId) return false
    let ok = true
    try {
      await (await this.env.http()).fromStems(roomId, separationId)
    } catch (err) {
      ok = false
      this.fail(backingErrorCode(err), err instanceof Error ? err.message : undefined)
    }
    this.patch({ upload: null })
    return ok
  }

  /** 내려받기가 실패한 뒤 다시 */
  retryLoad(): void {
    const track = this.view?.server?.track
    if (!track || this.view?.load.status !== 'error') return
    this.clearError()
    this.startLoad(track)
  }

  /** 내 음량(나만). 사용자별로 저장한다 */
  setGain(next: BackingGain): void {
    const gain = normalizeBackingGain(next)
    this.patch({ gain })
    saveBackingGain(this.env.getUserId(), gain)
    this.pushGain(gain)
  }

  clearError(): void {
    if (this.view?.error) this.patch({ error: null })
  }

  // ---------------------------------------------------------------- 서버 상태

  private resync(): void {
    this.acceptAny = true
    this.reported = null
    this.endedSeq = null
  }

  private stateReceived(state: BackingServerState): void {
    this.clearNoStateTimer()
    const current = this.view?.server
    if (!this.acceptAny && current && state.seq <= current.seq) {
      // 같은 상태를 다시 보낸 것(다른 이유의 재전송): 준비 표시만 새로 받는다
      if (state.seq === current.seq) this.patch({ server: { ...current, ready: state.ready } })
      return
    }
    this.acceptAny = false
    const mine = state.by.clientId === this.env.getSelfId()
    if (mine) this.clearReplyTimer()
    this.patch({ server: state, ...(mine ? { pending: null } : {}) })

    const { track } = state
    if (!track) {
      this.dropTrack()
    } else if (this.loaded?.trackId === track.trackId) {
      this.patch({ load: { status: 'ready', progress: 1, durationFrames: this.loaded.durationFrames } })
      this.applyServerState()
      this.report(track.trackId, 'ready')
    } else if (this.loading?.trackId !== track.trackId) {
      // 이미 실패를 알린 곡이면 같은 곡의 새 상태(남의 조작)마다 다시 받지 않는다 — 사용자가 다시 시도한다
      if (this.view?.load.status !== 'error' || current?.track?.trackId !== track.trackId) this.startLoad(track)
      else this.report(track.trackId, 'error')
    } else {
      this.report(track.trackId, 'loading')
    }
  }

  /** 지금 서버 상태를 엔진에 넣는다. 차례가 왔을 때의 최신 상태를 쓴다(쌓인 옛 상태는 건너뛴다) */
  private applyServerState(): void {
    const seq = this.view?.server?.seq
    this.enqueue(async () => {
      const server = this.view?.server
      const trackId = server?.track?.trackId
      if (!server || server.seq !== seq || !trackId || this.loaded?.trackId !== trackId || !this.env.isRunning()) return
      await this.engine.setStems(trackId, server.stemsOn)
      await this.engine.setTransport(trackId, engineTransportOf(server.transport, this.env.getSelfId()))
    }).catch((err) => this.engineFailed(err))
  }

  // ---------------------------------------------------------------- 조작

  private async transport(action: BackingAction, posFrames?: number): Promise<void> {
    const track = this.readyTrack()
    if (!track) return
    const { trackId } = track
    try {
      await this.enqueue(async () => {
        const plan = await this.engine.plan(trackId, action, posFrames)
        if (this.view?.server?.track?.trackId !== trackId) throw new BackingError('backing-stale-track')
        // 서버는 자기가 아는 길이까지만 받는다(엔진이 잰 길이가 조금 길 수 있다)
        const pos = Math.min(plan.posFrames, track.durationFrames)
        if (action === 'pause') await this.engine.setTransport(trackId, { playing: false, posFrames: pos })
        this.sendControl(action, trackId, {
          op: 'transport',
          action,
          playing: plan.playing,
          posFrames: pos,
          ...(plan.startUs === null ? {} : { startUs: plan.startUs }),
        })
      })
    } catch (err) {
      this.engineFailed(err)
    }
  }

  private control(op: BackingOp, fields: Record<string, unknown>): void {
    const trackId = this.view?.server?.track?.trackId
    if (trackId) this.sendControl(op, trackId, { op, ...fields })
  }

  private sendControl(op: BackingOp, trackId: string, fields: Record<string, unknown>): void {
    this.env.send({ type: 'backing-control', trackId, ...fields })
    this.clearReplyTimer()
    this.patch({ pending: op, error: null })
    this.replyTimer = setTimeout(() => {
      this.replyTimer = null
      // 먼저 멈춘 내 엔진은 다음 서버 상태(재접속이면 서버가 다시 보낸다)에서 맞춰진다
      this.acceptAny = true
      this.patch({ pending: null })
      this.fail('backing-not-delivered')
    }, this.replyTimeoutMs)
  }

  /** 조작할 수 있는 지금 곡. 아직 받는 중이면 안내하고 null */
  private readyTrack(): BackingTrack | null {
    const track = this.view?.server?.track
    if (!track) return null
    if (this.loaded?.trackId === track.trackId && this.env.isRunning()) return track
    this.fail('backing-not-ready')
    return null
  }

  /** 곡 넣기를 시작할 수 있으면 방 id */
  private startAdding(phase: 'checking' | 'choosing', name?: string): string | null {
    const roomId = this.env.getRoomId()
    if (!this.view || this.view.upload || !roomId) return null
    if (!this.env.isRunning()) {
      this.fail('backing-not-performer')
      return null
    }
    this.patch({ upload: { phase, progress: null, ...(name ? { name } : {}) }, error: null })
    return roomId
  }

  /** 넣는 중인 곡의 단계만 바꾼다(파일 이름은 남긴다). 그사이 취소됐으면 아무것도 하지 않는다 */
  private patchUpload(fields: Partial<BackingUpload>): void {
    const upload = this.view?.upload
    if (upload) this.patch({ upload: { ...upload, ...fields } })
  }

  /** 품질 경고를 화면에 묻는다. 답은 `answerReduced`(취소하면 아니오) */
  private askReduced(warning: BackingConvertWarning): Promise<boolean> {
    return new Promise((resolve) => {
      this.reducedAnswer = resolve
      this.patchUpload({ phase: 'confirming', progress: null, warning })
    })
  }

  // ---------------------------------------------------------------- 내려받아 엔진에 싣기

  private startLoad(track: BackingTrack): void {
    this.cancelLoad()
    const { trackId } = track
    const abort = new AbortController()
    const job = { trackId, abort }
    this.loading = job
    this.patch({ load: { status: 'loading', progress: 0, durationFrames: null } })
    this.report(trackId, 'loading')
    void this.load(track, abort.signal).then(
      (durationFrames) => {
        if (this.loading !== job) return
        this.loading = null
        this.loaded = { trackId, durationFrames }
        this.patch({ load: { status: 'ready', progress: 1, durationFrames } })
        this.applyServerState()
        this.report(trackId, 'ready')
      },
      (err: unknown) => {
        if (this.loading !== job) return
        this.loading = null
        const code = backingErrorCode(err)
        this.patch({ load: { status: 'error', progress: 0, durationFrames: null } })
        this.report(trackId, 'error', code)
        // 곡이 바뀐 것이면 새 상태가 이미 오고 있다
        if (code !== 'backing-stale-track') this.fail(code, err instanceof Error ? err.message : undefined)
      },
    )
  }

  private async load(track: BackingTrack, signal: AbortSignal): Promise<number> {
    // 내가 올린 곡이면 만든 바이트를 그대로 쓴다. 상태(WS)가 올리기 응답(HTTP)보다 먼저 왔으면 응답을 기다려 본다
    // 응답을 기다리는 것은 올리는 중인 것이 있고 아직 바이트가 없을 때만(변환 중인 다른 파일의 곡일 수는 없다). 다른 곡의 바이트는 건드리지 않는다
    if (track.source === 'upload' && this.view?.server?.by.clientId === this.env.getSelfId()) {
      if (this.own?.trackId !== track.trackId && this.upload?.sending) await this.upload.done
      signal.throwIfAborted()
      const own = this.own
      if (own?.trackId === track.trackId) {
        this.own = null
        return this.hand(track, [{ name: track.stems[0], bytes: own.bytes.length }], async (store) => store(track.stems[0], own.bytes), signal)
      }
    }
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
      const progress = Math.min(1, [...received.values()].reduce((a, b) => a + b, 0) / total)
      this.patch({ load: { status: 'loading', progress, durationFrames: null } })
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
    const step = <T>(fn: () => Promise<T>) => this.enqueue(async () => {
      signal.throwIfAborted()
      return fn()
    })
    await step(() => {
      this.loaded = null // begin이 이전 곡을 버린다
      return this.engine.begin(trackId, stems.map(({ name, bytes }) => ({ name, bytes })), track.durationFrames)
    })
    await fill(async (name, bytes) => {
      await step(() => this.engine.loadStem(trackId, name, bytes))
    })
    return (await step(() => this.engine.commit(trackId))).durationFrames
  }

  private cancelLoad(): void {
    this.loading?.abort.abort()
    this.loading = null
  }

  /** 곡이 내려갔다(서버가 내림·방을 나감): 받던 것을 그만두고 엔진에서 지운다 */
  private dropTrack(): void {
    const had = this.loaded !== null || this.loading !== null
    this.cancelLoad()
    this.loaded = null
    this.patch({ load: NO_LOAD })
    if (had) this.enqueue(() => this.engine.unload()).catch((err) => console.warn('[Backing] 곡 내리기 실패:', err))
  }

  /** 서버는 엔진을 켠 연주자의 것만 받는다. 엔진을 다시 여는 중이면 뜬 뒤 서버 상태를 받을 때 알린다 */
  private report(trackId: string, status: BackingReadyStatus, code?: string): void {
    const key = `${trackId}/${status}`
    if (this.reported === key || !this.env.isRunning()) return
    this.reported = key
    this.env.send({ type: 'backing-ready', trackId, status, ...(code ? { code } : {}) })
  }

  // ---------------------------------------------------------------- 내부

  private pushGain(g: BackingGain): void {
    const stems = Object.fromEntries(BACKING_STEMS.map((name) => [name, g.stems[name] ?? 1]))
    this.engine.setGain(g.gain, g.muted, stems).catch((err) => console.warn('[Backing] 음량 적용 실패:', err))
  }

  private engineFailed(err: unknown): void {
    this.fail(backingErrorCode(err), typeof err === 'string' ? err : undefined)
  }

  private fail(code: string, detail?: unknown): void {
    if (detail) console.warn('[Backing]', code, detail)
    this.patch({ error: { code, message: backingErrorText(code, detail) } })
  }

  /** 연주 중일 때만 화면 상태가 있다. `engineStarted`가 처음 만든다 */
  private patch(fields: Partial<BackingView>): void {
    if (!this.view && !this.env.isRunning()) return
    this.view = { ...(this.view ?? { server: null, load: NO_LOAD, pending: null, upload: null, gain: loadBackingGain(this.env.getUserId()), error: null }), ...fields }
    this.env.onChange(this.view)
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  private clearReplyTimer(): void {
    if (this.replyTimer) clearTimeout(this.replyTimer)
    this.replyTimer = null
  }

  private clearNoStateTimer(): void {
    if (this.noStateTimer) clearTimeout(this.noStateTimer)
    this.noStateTimer = null
  }
}
