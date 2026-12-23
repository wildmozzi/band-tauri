import type { Request, Response, NextFunction, RequestHandler } from 'express'
import type { SupabaseClient } from '@supabase/supabase-js'

/** access token → userId (검증 실패 시 null) */
export type TokenVerifier = (token: string) => Promise<string | null>

/**
 * Supabase JWT 검증기 하나 (#307 8번) — HTTP(createRequireAuth)와 WS(signaling/supabaseDeps)가 같은 것을 쓴다.
 * 신원은 여기서 나온 userId뿐이다(요청 본문·메시지의 userId는 믿지 않는다). client가 없으면 항상 null(미인증).
 * 캐시는 WS 쪽(signaling/connection이 cachedTokenVerifier + IP별 버킷으로 감싼다)에만 있다 — HTTP는 요청마다 검증한다.
 */
export function supabaseTokenVerifier(client: SupabaseClient | null): TokenVerifier {
  return async (token) => {
    if (!client) return null
    try {
      const { data, error } = await client.auth.getUser(token)
      return !error && data.user ? data.user.id : null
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
  return verifier(token)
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
