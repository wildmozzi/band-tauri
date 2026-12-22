import type { RequestHandler, Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import { RepositoryError, StoreUnavailableError } from '../repositories/errors'
import { ServiceError } from '../services/errors'

/**
 * HTTP 라우트 공용 도우미 (#307 4번) — 오류 응답·속도 제한·통과 미들웨어를 한 곳에.
 * 응답 모양은 라우트마다 쓰던 그대로다(문구·code 필드는 호출하는 쪽이 넘긴다).
 */

/** 아무것도 하지 않는 미들웨어 (속도 제한을 끈 자리에 꽂는다) */
export const passthrough: RequestHandler = (_req, _res, next) => next()

/** 속도 제한 기본 응답 */
export const LIMIT_MESSAGE = { success: false, error: '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.' }

export interface LimiterOptions {
  /** false면 passthrough. 생략하면 켠다 */
  enabled?: boolean
  windowMs: number
  limit: number
  /** 주면 IP 대신 `<perUser>:<res.locals.userId>`로 센다 — requireAuth 뒤에 꽂아야 한다 */
  perUser?: string
  /** 429 응답 본문. 기본 LIMIT_MESSAGE */
  message?: Record<string, unknown>
}

/** express-rate-limit 공통 설정(draft-7 헤더, legacy 헤더 끔). 메모리 저장소라 인스턴스마다 따로 센다 */
export function limiter(opts: LimiterOptions): RequestHandler {
  if (opts.enabled === false) return passthrough
  const { perUser } = opts
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: opts.message ?? LIMIT_MESSAGE,
    ...(perUser ? { keyGenerator: (_req, res) => `${perUser}:${String(res.locals.userId)}` } : {}),
  })
}

export interface ServiceErrorOptions {
  /**
   * RepositoryError(일시적인 DB 오류)도 503으로 보낼지. 지금은 음원(backingTracks)만 켠다 —
   * 나머지 라우트는 예전대로 500(호출한 쪽의 고정 문구)으로 떨어진다. 통일은 따로 정한다.
   */
  repositoryErrorUnavailable?: boolean
}

/**
 * service 오류를 HTTP 응답으로. 처리했으면 true, 아니면 false(호출한 쪽이 로그 + 고정 문구 500).
 * - ServiceError → error.status + error.body
 * - StoreUnavailableError → 503 + unavailable (문자열이면 `{ success: false, error }`)
 */
export function sendServiceError(
  res: Response,
  error: unknown,
  unavailable: string | Record<string, unknown>,
  opts: ServiceErrorOptions = {},
): boolean {
  if (error instanceof ServiceError) {
    res.status(error.status).json(error.body)
    return true
  }
  if (error instanceof StoreUnavailableError || (opts.repositoryErrorUnavailable && error instanceof RepositoryError)) {
    res.status(503).json(typeof unavailable === 'string' ? { success: false, error: unavailable } : unavailable)
    return true
  }
  return false
}
