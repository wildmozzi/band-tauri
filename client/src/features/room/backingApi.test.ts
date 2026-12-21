import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BACKING_STALL_MS, backingApi } from './backingApi'

vi.mock('../../shared/lib/authHeaders', () => ({ authHeaders: async () => ({ Authorization: 'Bearer token' }) }))

const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }))
const signal = new AbortController().signal
beforeEach(() => vi.stubEnv('VITE_API_URL', 'https://api.test'))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('backingApi', () => {
  it('올리기: 토큰과 multipart(file·title)', async () => {
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ success: true, trackId: 't' }), { status: 201 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(backingApi.upload('room', new Uint8Array([1, 2]), '노래', signal)).resolves.toEqual({ trackId: 't' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.test/api/rooms/room/backing-track/upload')
    expect(init.headers).toEqual({ Authorization: 'Bearer token' })
    const form = init.body as FormData
    expect(form.get('title')).toBe('노래')
    expect((form.get('file') as File).size).toBe(2)
  })

  it.each([
    ['서버 code 그대로', 503, { success: false, code: 'backing-busy', error: 'm' }, 'backing-busy'],
    ['code 없는 404 = 옛 서버', 404, 'Not Found', 'backing-server-unsupported'],
    ['code 없는 401', 401, { success: false, error: 'm' }, 'backing-login-required'],
    ['그 밖', 502, 'bad gateway', 'backing-failed'],
  ])('%s', async (_name, status, body, code) => {
    vi.stubGlobal('fetch', reply(status, body))
    await expect(backingApi.fromStems('room', 's')).rejects.toMatchObject({ code })
  })

  it('응답을 못 받으면 회선 오류, 올리기는 시한에 걸려 끊긴 것과 같은 문구, 취소는 취소로', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(backingApi.urls('room', 't', signal)).rejects.toMatchObject({ code: 'backing-network' })
    await expect(backingApi.upload('room', new Uint8Array(1), '', signal)).rejects.toMatchObject({ code: 'backing-upload-timeout' })
    await expect(backingApi.upload('room', new Uint8Array(1), '', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('내려받기: 받은 만큼 알리고 바이트를 잇는다. 실패는 다시 받을 수 있는 code', async () => {
    const seen: number[] = []
    const body = () => new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3])); c.close() } })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body())))
    await expect(backingApi.download('u', (n) => seen.push(n), signal)).resolves.toEqual(new Uint8Array([1, 2, 3]))
    expect(seen).toEqual([2, 3])
    vi.stubGlobal('fetch', reply(403, {}))
    await expect(backingApi.download('u', () => {}, signal)).rejects.toMatchObject({ code: 'backing-download-failed' })
  })

  describe('멈춘 응답(시한)', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    /** 첫 조각을 주고 그 뒤로 아무것도 오지 않는 본문(abort도 따르지 않는다) */
    const stuckBody = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([1])) } })

    it('바이트가 시한 동안 늘지 않으면 다시 받을 수 있는 실패로 끝난다', async () => {
      const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(stuckBody()))
      vi.stubGlobal('fetch', fetchMock)
      const seen: number[] = []
      const run = backingApi.download('u', (n) => seen.push(n), signal)
      const settled = expect(run).rejects.toMatchObject({ code: 'backing-download-failed', message: '내려받기 멈춤' })
      await vi.advanceTimersByTimeAsync(BACKING_STALL_MS - 1)
      expect(seen).toEqual([1])
      await vi.advanceTimersByTimeAsync(1)
      await settled
      expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true)
    })

    it('바이트가 계속 오면 시한을 넘겨도 끊지 않는다', async () => {
      let push: ((b: Uint8Array) => void) | null = null
      let close: (() => void) | null = null
      const body = new ReadableStream<Uint8Array>({ start(c) { push = (b) => c.enqueue(b); close = () => c.close() } })
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body)))
      const run = backingApi.download('u', () => {}, signal)
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(BACKING_STALL_MS - 1000)
        push!(new Uint8Array([i]))
      }
      close!()
      await expect(run).resolves.toEqual(new Uint8Array([0, 1, 2]))
    })

    it('응답 머리가 오지 않아도 끊는다. 바깥 취소는 취소로', async () => {
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
      const stalled = expect(backingApi.download('u', () => {}, signal)).rejects.toMatchObject({ code: 'backing-download-failed' })
      const urls = expect(backingApi.urls('room', 't', signal)).rejects.toMatchObject({ code: 'backing-network' })
      await vi.advanceTimersByTimeAsync(BACKING_STALL_MS)
      await stalled
      await urls
      const abort = new AbortController()
      const cancelled = expect(backingApi.download('u', () => {}, abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
      abort.abort()
      await cancelled
    })
  })
})
