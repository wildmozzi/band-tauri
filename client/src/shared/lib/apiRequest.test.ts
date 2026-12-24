// 서버 API 호출 공통(#308 L3): 주소는 부를 때 읽고, 응답 없음·JSON 아님·success:false를 같은 모양으로
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ base: 'https://a.test' }))
vi.mock('./apiUrl', () => ({ getApiUrl: () => h.base }))
vi.mock('./authHeaders', () => ({ authHeaders: async () => ({ Authorization: 'Bearer t' }) }))

import { apiFetch, apiRequest } from './apiRequest'

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  h.base = 'https://a.test'
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('apiFetch', () => {
  it('서버 주소를 부를 때마다 읽는다(개발 서버 주소를 바꾸면 다음 호출부터 따른다)', async () => {
    fetchMock.mockResolvedValue(new Response('{}'))
    await apiFetch('/api/x')
    h.base = 'https://b.test'
    await apiFetch('/api/x')
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['https://a.test/api/x', 'https://b.test/api/x'])
  })

  it('json은 Content-Type과 함께 본문으로, 인증 헤더는 기본으로 붙인다', async () => {
    fetchMock.mockResolvedValue(new Response('{}'))
    await apiFetch('/api/x', { method: 'POST', json: { a: 1 } })
    const init = fetchMock.mock.calls[0][1]
    expect(init).toEqual({ method: 'POST', body: '{"a":1}', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer t' } })
  })

  it('auth:false이고 붙일 것이 없으면 init 없이 부른다(공개 GET)', async () => {
    fetchMock.mockResolvedValue(new Response('{}'))
    await apiFetch('/api/plans', { auth: false })
    expect(fetchMock.mock.calls[0][1]).toBeUndefined()
  })
})

describe('apiRequest', () => {
  it('응답을 못 받으면 던지지 않고 reached:false와 원인', async () => {
    const err = new TypeError('Failed to fetch')
    fetchMock.mockRejectedValue(err)
    expect(await apiRequest('/api/x')).toEqual({ reached: false, cause: err })
  })

  it.each([
    ['성공', 200, '{"success":true,"v":1}', { ok: true, httpOk: true, error: null, data: { success: true, v: 1 } }],
    ['200인데 success:false', 200, '{"success":false,"error":"안 됨"}', { ok: false, httpOk: true, error: '안 됨' }],
    ['오류 상태', 503, '{"error":"점검 중"}', { ok: false, httpOk: false, error: '점검 중', status: 503 }],
    ['JSON이 아닌 오류 페이지', 502, '<html>Bad Gateway</html>', { ok: false, httpOk: false, error: null, body: undefined, data: {} }],
    ['빈 오류 문구는 없는 것으로', 400, '{"error":""}', { ok: false, error: null }],
  ])('%s', async (_name, status, text, expected) => {
    fetchMock.mockResolvedValue(new Response(text, { status }))
    expect(await apiRequest('/api/x')).toMatchObject({ reached: true, status, ...expected })
  })
})
