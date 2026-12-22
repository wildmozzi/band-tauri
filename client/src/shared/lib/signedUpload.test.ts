/**
 * 서명 URL 업로드 공용 단계(#308 M5). 정상 흐름·서버 문구·네트워크 오류는 avatarApi·storageApi 시험이 각자 본다.
 * 여기서는 두 복사본이 갈라져 있던 곳(문구 없는 거절, 확인 응답에 URL 없음)을 한 규칙으로 고정한다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./authHeaders', () => ({ authHeaders: async () => ({ Authorization: 'Bearer tok' }) }))

import { signedUpload } from './signedUpload'

const labels = { issueFailed: '발급 실패', putFailed: '올리기 실패', confirmFailed: '확인 실패', missingUrl: '확인 응답에 URL이 없습니다.' }
const file = new File([new Uint8Array(4)], 'a.png', { type: 'image/png' })
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function server(complete: () => Response): typeof fetch {
  return vi.fn(async (url: RequestInfo | URL) => {
    const u = String(url)
    if (u.endsWith('/upload-url')) return json(200, { success: true, key: 'k', upload: { url: 'https://store/x', method: 'PUT', headers: {} } })
    if (u.endsWith('/complete')) return complete()
    return new Response(null, { status: 200 })
  }) as unknown as typeof fetch
}

describe('signedUpload', () => {
  beforeEach(() => vi.stubEnv('VITE_API_URL', 'https://api.example'))
  afterEach(() => vi.unstubAllEnvs())

  it('종류별 경로로 부르고 상대 조회 URL을 절대 URL로 돌려준다', async () => {
    const fetchImpl = server(() => json(200, { success: true, url: '/api/storage/avatars/k' }))
    await expect(signedUpload('avatars', file, labels, fetchImpl)).resolves.toBe('https://api.example/api/storage/avatars/k')
    expect(vi.mocked(fetchImpl).mock.calls.map((c) => String(c[0]))).toEqual([
      'https://api.example/api/storage/avatars/upload-url',
      'https://store/x',
      'https://api.example/api/storage/avatars/complete',
    ])
  })

  it('서버가 문구 없이 거절하면 labels 문구 + 상태', async () => {
    await expect(signedUpload('post-images', file, labels, server(() => json(500, {})))).rejects.toMatchObject({ kind: 'server', status: 500, message: '확인 실패 (500)' })
    const noIssue = vi.fn(async () => json(503, {})) as unknown as typeof fetch
    await expect(signedUpload('post-images', file, labels, noIssue)).rejects.toMatchObject({ message: '발급 실패 (503)' })
  })

  it('확인은 됐는데 조회 URL이 없으면 missingUrl', async () => {
    await expect(signedUpload('avatars', file, labels, server(() => json(200, { success: true })))).rejects.toMatchObject({ kind: 'server', status: 200, message: labels.missingUrl })
  })
})
