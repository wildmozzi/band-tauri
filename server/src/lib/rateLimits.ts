import { limiter } from './http'

// 앱 전역에서 한 인스턴스씩 공유한다(uploadLimiter는 음원 분리·악보·합주실 음원 올리기가 같은 IP 버킷을 쓴다)

/** /api 전체: IP당 분당 120회 */
export const apiLimiter = limiter({ windowMs: 60_000, limit: 120 })

/** 업로드/음원 분리: IP당 분당 10회 (디스크·CPU 소모 방지, M6) */
export const uploadLimiter = limiter({ windowMs: 60_000, limit: 10 })

/** 결제: IP당 분당 30회 */
export const paymentLimiter = limiter({ windowMs: 60_000, limit: 30 })
