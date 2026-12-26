import type { Request, Response, NextFunction, RequestHandler } from 'express'
import type { SupabaseClient } from '@supabase/supabase-js'

import { PROFILE_PHOTO_URL_KEY } from './avatarStorage'

/**
 * 검증된 계정. photoUrl은 `app_metadata.profile_photo_url`(서버 service_role만 쓰는 자리) 그대로이고 없으면 null이다 —
 * 사용자가 직접 바꿀 수 있는 `user_metadata`는 읽지 않는다(P2-32, 설계 performer-display-design 3.1절).
 * 방에 내보내기 전에 시그널링이 `safeAvatarUrl`로 한 번 더 거른다. HTTP 쪽은 userId만 쓴다.
 */
export interface VerifiedUser {
  userId: string
  photoUrl: string | null
}

/** access token → 검증된 계정 (검증 실패 시 null) */
export type TokenVerifier = (token: string) => Promise<VerifiedUser | null>

/** getUser가 돌려준 계정에서 서버가 정한 사진 주소만 꺼낸다(문자열이 아니면 없음) */
export function photoUrlOf(user: { app_metadata?: Record<string, unknown> | null }): string | null {
  const v = user.app_metadata?.[PROFILE_PHOTO_URL_KEY]
  return typeof v === 'string' && v ? v : null
}

/**
 * Supabase JWT 검증기 하나 (#307 8번) — HTTP(createRequireAuth)와 WS(signaling/supabaseDeps)가 같은 것을 쓴다.
 * 신원은 여기서 나온 userId뿐이다(요청 본문·메시지의 userId는 믿지 않는다). client가 없으면 항상 null(미인증).
 * getUser는 계정 정보 전체를 돌려주므로 사진 주소(app_metadata)도 같은 호출에서 얻는다 — 추가 조회 없음(P2-32).
 * 캐시는 WS 쪽(signaling/connection이 cachedTokenVerifier + IP별 버킷으로 감싼다)에만 있다 — HTTP는 요청마다 검증한다.
 */
export function supabaseTokenVerifier(client: SupabaseClient | null): TokenVerifier {
  return async (token) => {
    if (!client) return null
    try {
      const { data, error } = await client.auth.getUser(token)
      return !error && data.user ? { userId: data.user.id, photoUrl: photoUrlOf(data.user) } : null
    } catch (err) {
      console.error('[AUTH] getUser failed:', err)
      return null
    }
  }
}

export function getBearerToken(authHeader: string | string[] | undefined): string | null {
  const header = Array.isArray(authHeader) ? authHeader[0] : authHeader
  if (!header || !header.startsWith('Bearer ')) return null
  const token = header.slice(7).trim()
  return token && token.length <= 8192 ? token : null
}

/** Authorization: Bearer 헤더를 검증해 userId 반환 (없거나 실패 시 null) */
export async function getUserIdFromRequest(req: Request, verifier: TokenVerifier): Promise<string | null> {
  const token = getBearerToken(req.headers.authorization)
  if (!token) return null
  return (await verifier(token))?.userId ?? null
}

/** 인증 필수 미들웨어를 만든다. 성공 시 res.locals.userId 에 서버가 확정한 userId를 넣는다 (조립: composition.ts) */
export function createRequireAuth(verifier: TokenVerifier): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const userId = await getUserIdFromRequest(req, verifier)
    if (!userId) {
      res.status(401).json({ success: false, error: '로그인이 필요합니다.' })
      return
    }
    res.locals.userId = userId
    next()
  }
}

/** 라우터에 넘기는 HTTP 인증 한 벌: 필수 미들웨어 + (선택 인증 경로용) 요청 → userId */
export interface HttpAuth {
  requireAuth: RequestHandler
  userIdFromRequest: (req: Request) => Promise<string | null>
}

export function createHttpAuth(verifier: TokenVerifier): HttpAuth {
  return {
    requireAuth: createRequireAuth(verifier),
    userIdFromRequest: (req) => getUserIdFromRequest(req, verifier),
  }
}
