/**
 * 서버 서명 URL 업로드 3단계 (게시글 이미지·프로필 사진 공통, #308 M5):
 * 업로드 URL 받기(`/api/storage/<kind>/upload-url`, 형식·크기만 보냄) → 저장소에 PUT → 서버 확인(`/complete`, 실패하면 서버가 지움)
 * → 서버가 준 조회 URL을 절대 URL로. 파일 검사(형식·용량)는 각 기능이 부르기 전에 한다.
 * 실패는 모두 UploadError(network: 응답 없음, server: 거절 — 서버 문구가 있으면 그것, 없으면 labels의 문구 + HTTP 상태).
 */
import { getApiUrl } from './apiUrl'
import { authHeaders } from './authHeaders'
import { fetchForUpload, UploadError } from './uploadError'

export type SignedUploadKind = 'avatars' | 'post-images'

/** 서버가 문구를 주지 않았을 때 보일 문구(뒤에 ` (상태)`가 붙는다). missingUrl은 확인은 됐는데 조회 URL이 없을 때 그대로 */
export interface SignedUploadLabels {
  issueFailed: string
  putFailed: string
  confirmFailed: string
  missingUrl: string
}

/** 서버 응답의 조회 URL을 절대 URL로 (서버가 상대 경로를 줄 수 있다 — 저장값은 항상 절대 URL) */
export function absoluteApiUrl(url: string, apiBase: string): string {
  return new URL(url, apiBase.endsWith('/') ? apiBase : `${apiBase}/`).toString()
}

async function postJson(fetchImpl: typeof fetch, url: string, body: unknown) {
  const res = await fetchForUpload(fetchImpl, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { res, data }
}

const serverError = (data: Record<string, unknown>) => (typeof data.error === 'string' && data.error ? data.error : null)

/** 업로드 → 서버가 기록한 조회 URL(절대 URL) */
export async function signedUpload(kind: SignedUploadKind, file: File, labels: SignedUploadLabels, fetchImpl: typeof fetch = fetch): Promise<string> {
  const apiBase = getApiUrl()
  const issued = await postJson(fetchImpl, `${apiBase}/api/storage/${kind}/upload-url`, { contentType: file.type, size: file.size })
  const upload = issued.data.upload as { url: string; method: 'PUT'; headers: Record<string, string> } | undefined
  const key = issued.data.key
  if (!issued.res.ok || !issued.data.success || !upload || typeof key !== 'string' || !key) {
    throw new UploadError(serverError(issued.data) ?? `${labels.issueFailed} (${issued.res.status})`, 'server', issued.res.status)
  }

  const put = await fetchForUpload(fetchImpl, upload.url, { method: upload.method, headers: upload.headers, body: file })
  if (!put.ok) throw new UploadError(`${labels.putFailed} (${put.status})`, 'server', put.status)

  const done = await postJson(fetchImpl, `${apiBase}/api/storage/${kind}/complete`, { key })
  if (!done.res.ok || !done.data.success) {
    throw new UploadError(serverError(done.data) ?? `${labels.confirmFailed} (${done.res.status})`, 'server', done.res.status)
  }
  if (typeof done.data.url !== 'string' || !done.data.url) throw new UploadError(labels.missingUrl, 'server', done.res.status)
  return absoluteApiUrl(done.data.url, apiBase)
}
