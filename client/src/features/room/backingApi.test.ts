import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backingApi } from './backingApi'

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
})
