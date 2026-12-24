/**
 * 서버 API 호출 공통 (#308 L3): 서버 주소는 **부를 때마다** 읽고(설정 화면의 개발 서버 주소를 바꾸면 새로고침 없이 따른다),
 * 인증 헤더를 붙이고, 응답을 한 모양(`ApiReply`)으로 돌려준다 — 응답 없음(네트워크), JSON이 아닌 본문(프록시 오류 페이지 등),
 * `success:false`를 각 기능이 같은 필드로 본다. 오류 문구·오류 형식(던지기 / 결과 객체 / 오류 코드)은 각 기능이 정한다.
 */
import { getApiUrl } from './apiUrl'
import { authHeaders } from './authHeaders'

export interface ApiRequestInit extends Omit<RequestInit, 'headers'> {
  /** 있으면 JSON 본문으로 보낸다(Content-Type: application/json) */
  json?: unknown
  headers?: Record<string, string>
  /** 인증 헤더를 붙이는가(기본 붙임). 공개 API는 false */
  auth?: boolean
}

/** 응답을 받았을 때의 모양 */
export interface ApiResponse {
  reached: true
  status: number
  /** HTTP 2xx */
  httpOk: boolean
  /** 본문 JSON 그대로. JSON이 아니면 undefined */
  body: unknown
  /** 본문이 JSON 객체(배열 포함)면 그 객체, 아니면 빈 객체 */
  data: Record<string, unknown>
  /** HTTP 2xx이고 본문이 `success: false`가 아님 */
  ok: boolean
  /** 서버가 준 오류 문구(`error`가 비어 있지 않은 글자일 때만) */
  error: string | null
}

/** 응답을 받지 못했을 때(fetch가 실패 — 네트워크·중단) */
export interface ApiUnreached {
  reached: false
  cause: unknown
}

export type ApiReply = ApiResponse | ApiUnreached

/** 서버 API 주소(부를 때의 서버 주소 + path) */
export const apiUrl = (path: string): string => getApiUrl() + path

/**
 * 서버 API에 fetch. 응답을 받지 못하면 fetch의 오류를 그대로 던진다. 본문을 JSON이 아닌 것으로 읽어야 하는 곳(파일 내려받기)이나
 * 응답을 직접 다뤄야 하는 곳이 쓴다. 붙일 것이 없으면 init 없이 부른다(공개 GET)
 */
export async function apiFetch(path: string, { json, auth = true, headers, ...rest }: ApiRequestInit = {}): Promise<Response> {
  const init: RequestInit = rest
  const sent: Record<string, string> = { ...(auth && (await authHeaders())), ...headers }
  if (json !== undefined) {
    init.body = JSON.stringify(json)
    sent['Content-Type'] = 'application/json'
  }
  if (Object.keys(sent).length) init.headers = sent
  return fetch(apiUrl(path), Object.keys(init).length ? init : undefined)
}

/** 받은 응답 → `ApiResponse`. 본문을 한 번 읽는다 */
export async function readApiResponse(res: Response): Promise<ApiResponse> {
  const body: unknown = await res.json().catch(() => undefined)
  const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const { ok, status } = res
  return { reached: true, status, httpOk: ok, body, data, ok: ok && data.success !== false, error: (typeof data.error === 'string' && data.error) || null }
}

/** 서버 API 호출 → `ApiReply`. 던지지 않는다 */
export async function apiRequest(path: string, init?: ApiRequestInit): Promise<ApiReply> {
  let res: Response
  try {
    res = await apiFetch(path, init)
  } catch (cause) {
    return { reached: false, cause }
  }
  return readApiResponse(res)
}
