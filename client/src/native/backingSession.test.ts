// 서버 규칙(seq·거부 뒤 현재 상태)은 이 파일이 손으로 보내고, 엔진은 호출 기록만 남기는 가짜다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackingControl, BackingStats, EngineStats } from './engineApi'
import type { BackingEngine } from './backingEngine'
import type { BackingView } from './backingLogic'
import { BackingError } from './backingMessages'
import { BackingSession, type BackingHttp, type BackingSessionOptions } from './backingSession'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const settle = () => vi.advanceTimersByTimeAsync(0)

function harness(convert: NonNullable<BackingSessionOptions['convert']> = async () => new Uint8Array([7, 7])) {
  const log: string[] = []
  const call = (name: string) =>
    vi.fn(async (...args: unknown[]) => {
      log.push([name, ...args.filter((a) => typeof a === 'string')].join(' '))
      return null as never
    })
  const engine = {
    begin: call('begin'),
    loadStem: call('load'),
    commit: vi.fn(async (trackId: string) => {
      log.push(`commit ${trackId}`)
      return { trackId, stems: [], durationFrames: 990, memoryBytes: 1 }
    }),
    unload: call('unload'),
    setTransport: call('transport'),
    plan: vi.fn(async (_id: string, action: string, pos?: number): Promise<BackingControl> =>
      action === 'pause' ? { playing: false, posFrames: 500, startUs: null } : { playing: true, posFrames: pos ?? 0, startUs: 7_000_000 }),
    setStems: call('stems'),
    setGain: call('gain'),
    convertBegin: call('cb'),
    convertPush: call('cp'),
    convertOpen: call('co'),
    convertStart: call('cs'),
    convertStatus: call('ct'),
    convertFinish: call('cf'),
    convertCancel: call('cc'),
  } satisfies BackingEngine
  const http = {
    upload: vi.fn<BackingHttp['upload']>(async () => ({ trackId: 'mine' })),
    fromStems: vi.fn<BackingHttp['fromStems']>(async () => ({ trackId: 't1' })),
    urls: vi.fn<BackingHttp['urls']>(async () => [{ name: 'vocals', url: 'u1', bytes: 3 }, { name: 'drums', url: 'u2', bytes: 1 }]),
    download: vi.fn<BackingHttp['download']>(async (url, onBytes) => {
      const size = url === 'u1' ? 3 : 1
      onBytes(size)
      return new Uint8Array(size)
    }),
  }
  const sent: Record<string, unknown>[] = []
  const env = { running: true, room: 'room' as string | null }
  const seen: { view: BackingView | null } = { view: null }
  const session = new BackingSession(engine, {
    send: (p) => sent.push(p),
    getSelfId: () => 'me',
    getRoomId: () => env.room,
    getUserId: () => 'user',
    isRunning: () => env.running,
    http: async () => http,
    onChange: (v) => { seen.view = v },
  }, { convert })

  const state = (seq: number, over: Record<string, unknown> = {}) => session.handleSignal({
    type: 'backing-state',
    seq,
    track: { trackId: 't1', title: '곡', source: 'stems', stems: ['vocals', 'drums'], durationFrames: 1000 },
    transport: { playing: false, posFrames: 0, startUs: null, refPeerId: null },
    stemsOn: { vocals: true, drums: true },
    by: { clientId: 'A', nickname: '가', action: 'play', at: 1 },
    ready: {},
    ...over,
  })
  return {
    session, engine, http, sent, env, log, state,
    playing: (startUs = 5, refPeerId = 'A') => ({ transport: { playing: true, posFrames: 10, startUs, refPeerId } }),
    get view() { return seen.view },
    get ready() { return sent.filter((p) => p.type === 'backing-ready').map((p) => p.status) },
    get controls() { return sent.filter((p) => p.type === 'backing-control') },
    /** 곡을 싣고 준비된 상태까지 */
    async loaded() {
      session.engineStarted()
      state(1)
      await settle()
      expect(seen.view?.load.status).toBe('ready')
      log.length = 0
      engine.setTransport.mockClear()
    },
  }
}

describe('곡 싣기', () => {
  it('받는 중을 알리고 → 내려받아 싣고 → 서버 상태를 적용한 뒤 준비를 알린다', async () => {
    const h = harness()
    h.session.engineStarted()
    h.state(1, h.playing())
    await settle()
    expect(h.log.filter((l) => !l.startsWith('gain'))).toEqual(['begin t1', 'load t1 vocals', 'load t1 drums', 'commit t1', 'stems t1', 'transport t1'])
    expect(h.engine.setTransport).toHaveBeenCalledWith('t1', { playing: true, posFrames: 10, startUs: 5, refPeerId: 'A' })
    expect(h.ready).toEqual(['loading', 'ready'])
    expect(h.view?.load).toEqual({ status: 'ready', progress: 1, durationFrames: 990 }) // 길이는 엔진이 잰 값
  })

  it('회선 오류는 URL부터 다시 받아 3번까지 다시 하고, 그래도 안 되면 실패를 알린다. 다시 시도할 수 있다', async () => {
    const h = harness()
    h.http.download.mockRejectedValue(new BackingError('backing-download-failed'))
    h.session.engineStarted()
    h.state(1)
    await vi.advanceTimersByTimeAsync(7000)
    expect(h.http.urls).toHaveBeenCalledTimes(4)
    expect(h.ready).toEqual(['loading', 'error'])
    expect(h.view).toMatchObject({ load: { status: 'error' }, error: { code: 'backing-download-failed' } })

    h.state(2) // 남의 조작으로는 다시 받지 않는다
    await settle()
    expect(h.http.urls).toHaveBeenCalledTimes(4)
    h.http.download.mockResolvedValue(new Uint8Array(1))
    h.session.retryLoad()
    await settle()
    expect(h.view?.load.status).toBe('ready')
  })

  it('스템 하나가 실패하면 같은 시도의 나머지 내려받기를 멈춘다', async () => {
    const h = harness()
    const signals: AbortSignal[] = []
    h.http.download.mockImplementation((url, _on, signal) => {
      signals.push(signal)
      return url === 'u1' ? Promise.reject(new BackingError('backing-download-failed')) : new Promise(() => {})
    })
    h.session.engineStarted()
    h.state(1)
    await settle()
    expect(signals.map((s) => s.aborted)).toEqual([true, true])
  })

  it('엔진이 파일을 거부하면 다시 받지 않는다', async () => {
    const h = harness()
    h.engine.commit.mockRejectedValue('backing-unsupported-format: vocals (crc)')
    h.session.engineStarted()
    h.state(1)
    await vi.advanceTimersByTimeAsync(7000)
    expect(h.http.urls).toHaveBeenCalledTimes(1)
    expect(h.sent[h.sent.length - 1]).toEqual({ type: 'backing-ready', trackId: 't1', status: 'error', code: 'backing-unsupported-format' })
  })

  it('받는 사이 곡이 바뀌면 옛 곡은 싣지 않는다', async () => {
    const h = harness()
    let release = () => {}
    h.http.download.mockImplementationOnce(() => new Promise((r) => { release = () => r(new Uint8Array(3)) }))
    h.session.engineStarted()
    h.state(1)
    await settle()
    h.state(2, { track: { trackId: 't2', title: '', source: 'stems', stems: ['mix'], durationFrames: 1000 } })
    await settle()
    release()
    await settle()
    expect(h.log).not.toContain('load t1 vocals')
    expect(h.log).not.toContain('commit t1')
    expect(h.view?.load.status).toBe('ready')
    expect(h.log[h.log.length - 1]).toBe('transport t2')
  })

  it('곡이 내려가면 엔진에서도 내린다', async () => {
    const h = harness()
    await h.loaded()
    h.state(2, { track: null })
    await settle()
    expect(h.log).toEqual(['unload'])
    expect(h.view?.load.status).toBe('none')
  })
})

describe('서버 상태만 적용한다', () => {
  it('조작을 눌러도 엔진은 그대로고, 돌아온 상태를 적용한다. 순서가 뒤집힌 옛 상태는 버린다', async () => {
    const h = harness()
    await h.loaded()
    await h.session.play()
    expect(h.controls).toEqual([{ type: 'backing-control', trackId: 't1', op: 'transport', action: 'play', playing: true, posFrames: 0, startUs: 7_000_000 }])
    expect(h.engine.setTransport).not.toHaveBeenCalled()
    expect(h.view?.pending).toBe('play')

    h.state(3, { ...h.playing(7_000_000, 'me'), by: { clientId: 'me', nickname: '나', action: 'play', at: 1 } })
    h.state(2, h.playing(1, 'A'))
    await settle()
    expect(h.engine.setTransport.mock.calls).toEqual([['t1', { playing: true, posFrames: 10, startUs: 7_000_000, refPeerId: null }]])
    expect(h.view).toMatchObject({ pending: null, server: { seq: 3 } })
  })

  it('두 사람이 겹쳐 눌러 상태가 잇달아 오면 마지막 것만 적용한다', async () => {
    const h = harness()
    await h.loaded()
    h.state(2, h.playing(1))
    h.state(3, h.playing(2))
    await settle()
    expect(h.engine.setTransport.mock.calls).toEqual([['t1', { playing: true, posFrames: 10, startUs: 2, refPeerId: 'A' }]])
  })

  it('일시정지만 바로 멈추고, 거부되면 seq가 같은 현재 상태로 되돌린다', async () => {
    const h = harness()
    await h.loaded()
    h.state(2, h.playing())
    await settle()
    h.engine.setTransport.mockClear()
    await h.session.pause()
    expect(h.engine.setTransport.mock.calls).toEqual([['t1', { playing: false, posFrames: 500 }]])

    h.session.handleSignal({ type: 'error', code: 'backing-rate-limited', message: 'm' })
    h.state(2, h.playing())
    await settle()
    expect(h.engine.setTransport).toHaveBeenLastCalledWith('t1', { playing: true, posFrames: 10, startUs: 5, refPeerId: 'A' })
    expect(h.view).toMatchObject({ pending: null, error: { code: 'backing-rate-limited' } })
  })

  it('3초 안에 답이 없으면 전달되지 않았다고 알리고, 다음에 온 상태는 seq가 같아도 적용한다', async () => {
    const h = harness()
    await h.loaded()
    await h.session.pause()
    await vi.advanceTimersByTimeAsync(3000)
    expect(h.view).toMatchObject({ pending: null, error: { code: 'backing-not-delivered' } })
    h.state(1)
    await settle()
    expect(h.engine.setTransport).toHaveBeenCalledTimes(2)
  })

  it('아직 시계를 모르면 보내지 않고 맞추는 중이라고 알린다', async () => {
    const h = harness()
    await h.loaded()
    h.engine.plan.mockRejectedValue('backing-unsynced: 기준 시계를 모름')
    await h.session.pause()
    expect(h.controls).toEqual([])
    expect(h.view?.error?.code).toBe('backing-unsynced')
  })

  it('서버가 아는 길이를 넘는 위치는 잘라 보낸다', async () => {
    const h = harness()
    await h.loaded()
    await h.session.seek(1020)
    expect(h.controls[0]).toMatchObject({ action: 'seek', posFrames: 1000 })
  })

  it('준비 표시는 seq와 상관없이 바뀐다', async () => {
    const h = harness()
    await h.loaded()
    h.session.handleSignal({ type: 'backing-ready-state', trackId: 't1', ready: { A: 'ready' } })
    expect(h.view?.server).toMatchObject({ seq: 1, ready: { A: 'ready' } })
    h.session.handleSignal({ type: 'backing-ready-state', trackId: 'old', ready: {} })
    expect(h.view?.server?.ready).toEqual({ A: 'ready' })
  })
})

describe('곡 끝', () => {
  const ended = (startUs: number) =>
    ({ backing: { trackId: 't1', state: 'ended', playing: false, posFrames: 10, startUs, refPeerId: 'A', durationFrames: 990 } as BackingStats }) as EngineStats

  it('지금 계획이 끝났을 때만 seq마다 한 번 알린다(통계의 playing은 이미 false다)', async () => {
    const h = harness()
    await h.loaded()
    h.state(2, h.playing(5))
    h.session.onStats(ended(4)) // 새 계획을 넣기 전에 출발한 통계
    expect(h.controls).toEqual([])
    h.session.onStats(ended(5))
    h.session.onStats(ended(5))
    expect(h.controls).toEqual([{ type: 'backing-control', trackId: 't1', op: 'ended', seq: 2 }])
    h.state(3) // 서버는 멈춤으로 바꾼다
    h.session.onStats(ended(5))
    h.state(4, h.playing(9)) // 다시 재생(새 startUs)
    h.session.onStats(ended(9))
    expect(h.controls.map((c) => c.seq)).toEqual([2, 4])
  })
})

describe('재시작·재접속·나가기', () => {
  it('엔진을 다시 켜면 다시 받지 않고, seq가 같은 상태라도 적용하고 준비를 다시 알린다', async () => {
    const h = harness()
    await h.loaded()
    h.session.engineStarted()
    h.state(1)
    await settle()
    expect(h.http.urls).toHaveBeenCalledTimes(1)
    expect(h.engine.setTransport).toHaveBeenCalledTimes(1)
    expect(h.ready).toEqual(['loading', 'ready', 'ready'])
  })

  it('새 세션이면 작은 seq도 받고, 방에 곡이 없으면(상태가 오지 않음) 남은 곡을 내린다', async () => {
    const h = harness()
    await h.loaded()
    h.state(9)
    h.session.engineStarted()
    h.state(1)
    expect(h.view?.server?.seq).toBe(1)
    h.session.engineStarted()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.log).toContain('unload')
    expect(h.view?.server).toBeNull()
  })

  it('연주만 멈추면 곡을 남기고 다시 시작할 때 쓴다. 그 뒤 방을 나가면 내린다', async () => {
    const h = harness()
    await h.loaded()
    h.env.running = false
    h.session.stopped()
    expect(h.view).toBeNull()
    await settle()
    expect(h.log).not.toContain('unload')
    h.env.running = true
    h.session.engineStarted()
    h.state(1)
    await settle()
    expect(h.http.urls).toHaveBeenCalledTimes(1)

    h.env.running = false
    h.session.stopped()
    h.env.room = null
    h.session.stopped()
    await settle()
    expect(h.log[h.log.length - 1]).toBe('unload')
  })
})

describe('곡 넣기', () => {
  const mine = {
    track: { trackId: 'mine', title: '노래', source: 'upload', stems: ['mix'], durationFrames: 1000 },
    by: { clientId: 'me', nickname: '나', action: 'load', at: 1 },
  }
  const file = new File(['x'], '내 노래.final.mp3')

  it('올린 사람은 상태가 응답보다 먼저 와도 자기 바이트를 싣는다(내려받지 않는다)', async () => {
    const h = harness()
    let respond = () => {}
    h.http.upload.mockImplementation(() => new Promise((r) => { respond = () => r({ trackId: 'mine' }) }))
    h.session.engineStarted()
    const done = h.session.uploadFile(file)
    await settle()
    expect(h.http.upload.mock.calls[0].slice(0, 3)).toEqual(['room', new Uint8Array([7, 7]), '내 노래.final'])
    h.state(1, mine)
    await settle()
    respond()
    await done
    await settle()
    expect(h.http.urls).not.toHaveBeenCalled()
    expect(h.engine.loadStem).toHaveBeenCalledWith('mine', 'mix', new Uint8Array([7, 7]))
    expect(h.view).toMatchObject({ upload: null, load: { status: 'ready' } })
  })

  it('응답이 상태보다 먼저 와도 자기 바이트를 싣는다', async () => {
    const h = harness()
    h.session.engineStarted()
    await h.session.uploadFile(file)
    h.state(1, mine)
    await settle()
    expect(h.http.urls).not.toHaveBeenCalled()
    expect(h.view?.load.status).toBe('ready')
  })

  it('다른 파일을 변환하는 중이면 올리기를 기다리지 않고 내려받는다', async () => {
    const h = harness(() => new Promise(() => {}))
    const old = { ...mine, track: { ...mine.track, trackId: 'old' } }
    h.session.engineStarted()
    void h.session.uploadFile(file)
    await settle()
    expect(h.view?.upload?.phase).toBe('checking') // 변환 중(아직 올리지 않음)
    h.state(1, old)
    await settle()
    expect(h.http.urls).toHaveBeenCalledWith('room', 'old', expect.anything())
    expect(h.view?.load.status).toBe('ready')
  })

  it('다른 곡을 실을 때 내 곡의 바이트를 버리지 않는다', async () => {
    const h = harness()
    const old = { ...mine, track: { ...mine.track, trackId: 'old' } }
    h.session.engineStarted()
    await h.session.uploadFile(file)
    h.state(1, old)
    await settle()
    expect(h.http.urls).toHaveBeenCalledTimes(1)
    h.state(2, mine)
    await settle()
    expect(h.http.urls).toHaveBeenCalledTimes(1) // mine은 남겨 둔 바이트로
    expect(h.engine.loadStem).toHaveBeenLastCalledWith('mine', 'mix', new Uint8Array([7, 7]))
  })

  it('실패는 문구로 남고 다시 올릴 수 있다. 취소는 조용하다', async () => {
    const h = harness()
    h.session.engineStarted()
    h.http.upload.mockRejectedValueOnce(new BackingError('backing-load-busy', 's'))
    await h.session.uploadFile(file)
    expect(h.view).toMatchObject({ upload: null, error: { code: 'backing-load-busy' } })

    h.http.upload.mockImplementation((_r, _f, _t, signal) => new Promise((_ok, no) => signal.addEventListener('abort', () => no(signal.reason))))
    const done = h.session.uploadFile(file)
    await settle()
    expect(h.view).toMatchObject({ upload: { phase: 'uploading' }, error: null })
    h.session.cancelUpload()
    await done
    expect(h.view).toMatchObject({ upload: null, error: null })
  })

  // 품질 경고(HE-AAC 등)는 화면이 묻는다: 단계가 confirming이 되고 answerReduced가 답한다
  const warned = () =>
    harness(async (_file, _engine, opts) => {
      if (!(await opts.confirmReduced?.('he-aac-v2'))) throw new BackingError('backing-declined')
      return new Uint8Array([1])
    })

  it('품질 경고가 있으면 화면에 묻고, 올리지 않기로 하면 오류 없이 끝난다', async () => {
    const h = warned()
    h.session.engineStarted()
    const done = h.session.uploadFile(file)
    await settle()
    expect(h.view?.upload).toEqual({ phase: 'confirming', progress: null, name: file.name, warning: 'he-aac-v2' })
    h.session.answerReduced(false)
    expect(await done).toBe(false)
    expect(h.view).toMatchObject({ upload: null, error: null })
    expect(h.http.upload).not.toHaveBeenCalled()
  })

  it('품질 경고에 예라고 하면 이어서 올리고, 올렸다고 알린다', async () => {
    const h = warned()
    h.session.engineStarted()
    const done = h.session.uploadFile(file)
    await settle()
    h.session.answerReduced(true)
    expect(h.view?.upload).toEqual({ phase: 'converting', progress: null, name: file.name, warning: undefined })
    expect(await done).toBe(true)
    expect(h.http.upload).toHaveBeenCalledTimes(1)
    expect(h.view).toMatchObject({ upload: null, error: null })
  })

  it('품질 경고를 묻는 중에 취소하면 아니오로 끝나고, 늦은 답은 무시한다', async () => {
    const h = warned()
    h.session.engineStarted()
    const done = h.session.uploadFile(file)
    await settle()
    h.session.cancelUpload()
    expect(await done).toBe(false)
    h.session.answerReduced(true)
    expect(h.view).toMatchObject({ upload: null, error: null })
    expect(h.http.upload).not.toHaveBeenCalled()
  })

  it('기록 곡 고르기는 넣었는지를 돌려준다', async () => {
    const h = harness()
    h.session.engineStarted()
    expect(await h.session.chooseHistory('sep-1')).toBe(true)
    h.http.fromStems.mockRejectedValueOnce(new BackingError('backing-source-not-found'))
    expect(await h.session.chooseHistory('sep-2')).toBe(false)
    expect(h.view?.error?.code).toBe('backing-source-not-found')
  })
})
