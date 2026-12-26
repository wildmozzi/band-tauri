import { Router, type Response } from 'express'
import type { HttpAuth } from '../lib/auth'
import { limiter } from '../lib/http'
import { AVATAR_MAX_BYTES } from '../lib/avatarStorage'
import { POST_IMAGE_UPLOAD_TTL_SEC, POST_IMAGE_VIEW_TTL_SEC, isPostImageOwner, newPostImageKey, postImageKeyFromParams } from '../lib/imageStorage'
import type { StorageAdapter } from '../storage/types'
import { UploadQuota, pendingKeyOf } from '../services/postImageService'
import { completeAvatarUpload, removeAvatar, type ProfilePhotoMetadata } from '../services/profilePhotoService'
import { avatarUploadBody, postImageCompleteBody } from './schemas'

/** 프로필 사진 하루 발급 상한 (사용자별) */
export const AVATAR_QUOTA = { maxCount: 20, maxBytes: 20 * AVATAR_MAX_BYTES }

/**
 * 프로필 사진 API (P2-12) — /api/storage/avatars
 * - POST   /upload-url  (인증) 서명 PUT URL 발급 — `pending/<key>`, 2MB·jpg/png/webp, 사용자별 24h 상한
 * - POST   /complete    (인증) 업로드 검증 → 최종 경로 → app_metadata.profile_photo_url 기록(user_metadata의 예전 base64 키 삭제) → 더 오래된 사진 삭제.
 *                         더 새 사진이 이미 있으면 409(동시·재호출, 리뷰 L1)
 * - DELETE /            (인증) 사진 지우기 (metadata 비움 + 사진 삭제)
 * - GET    /:owner/:file  조회 → 서명 GET URL로 302 (공개 URL이 없는 저장소용)
 * 신원은 JWT(requireAuth)로만 정한다 — 요청 본문의 userId·경로는 쓰지 않는다.
 * 사진 기록(app_metadata)을 쓸 때마다 `opts.onPhotoChanged(userId, url | null)`을 부른다(P2-32): 조립부가 같은 프로세스의 시그널링에 잇는다
 * (그 사용자가 연주 중인 방에 participant-updated). 이 라우트는 시그널링을 import하지 않는다. 알림이 던져도 응답은 그대로 성공이다.
 * **알림 순서 = 기록 순서**(PR #373 리뷰 Low-3): 기록 쓰기와 알림을 사용자별로 한 줄로 세워(`recordThenNotify`) 쓰기가 끝난 바로 뒤, 저장소 정리
 * (예전 사진 list·delete) **전에** 방금 쓴 값으로 알린다. 겹친 올리기 확인과 지우기가 어떤 순서로 끝나도 시그널링의 마지막 값은 마지막으로 쓴 값이다.
 * 쓰기가 던지면 알리지 않는다(실제로는 반영됐는데 응답만 끊긴 경우는 다음 인증·다음 변경 때 맞춰진다).
 */
export function createAvatarRouter(
  storage: StorageAdapter | null,
  meta: ProfilePhotoMetadata | null,
  auth: HttpAuth,
  opts: {
    rateLimits?: boolean
    quota?: UploadQuota
    perUserPerMinute?: number
    /** 사진이 바뀌었다(지웠으면 null). userId는 requireAuth가 정한 값, url은 서버가 기록한 값 */
    onPhotoChanged?: (userId: string, url: string | null) => void
  } = {},
) {
  const router = Router()
  const { requireAuth } = auth
  const quota = opts.quota ?? new UploadQuota(AVATAR_QUOTA)
  const ipLimiter = limiter({ enabled: opts.rateLimits !== false, windowMs: 60_000, limit: 30 })
  const perUser = limiter({
    enabled: opts.rateLimits !== false || !!opts.perUserPerMinute,
    windowMs: 60_000,
    limit: opts.perUserPerMinute ?? 10,
    perUser: 'avatar',
  })

  const notifyChanged = (userId: string, url: string | null) => {
    try {
      opts.onPhotoChanged?.(userId, url)
    } catch (e) {
      console.error('[Avatar] 사진 변경 알림 실패:', (e as Error).message)
    }
  }
  /** userId → 그 사용자의 진행 중인 "기록 쓰기 + 알림" 줄의 끝. 줄이 비면 지운다(사용자별 분당 10번이라 길어지지 않는다) */
  const writes = new Map<string, Promise<void>>()
  /** 서비스에 넘기는 기록기: 같은 사용자의 쓰기를 순서대로 하나씩 하고, 쓰기가 끝난 바로 뒤에 그 값으로 알린다 */
  const recordThenNotify: ProfilePhotoMetadata | null = meta && {
    set(userId, url) {
      const run = (writes.get(userId) ?? Promise.resolve()).then(async () => {
        await meta.set(userId, url)
        notifyChanged(userId, url)
      })
      const tail = run.catch(() => {})
      writes.set(userId, tail)
      void tail.then(() => { if (writes.get(userId) === tail) writes.delete(userId) })
      return run
    },
  }

  const unavailable = (res: Response) =>
    res.status(503).json({ success: false, error: '파일 저장소가 설정되지 않았습니다.' })

  router.post('/upload-url', ipLimiter, requireAuth, async (req, res) => {
    if (!storage || !meta) return unavailable(res)
    const parsed = avatarUploadBody.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: '지원하지 않는 이미지 형식입니다. (jpg, png, webp)' })
    }
    const { contentType, size } = parsed.data
    if (size > AVATAR_MAX_BYTES) {
      return res.status(413).json({ success: false, error: `프로필 사진은 ${AVATAR_MAX_BYTES / 1024 / 1024}MB 이하만 올릴 수 있습니다.` })
    }
    const userId = res.locals.userId as string
    if (!isPostImageOwner(userId)) return res.status(400).json({ success: false, error: '잘못된 사용자입니다.' })
    if (!quota.tryConsume(userId, size)) {
      return res.status(429).json({ success: false, error: '오늘 프로필 사진을 바꿀 수 있는 횟수를 넘었습니다. 내일 다시 시도해주세요.' })
    }
    const key = newPostImageKey(userId, contentType)
    try {
      const upload = await storage.signedPutUrl(pendingKeyOf(key), { contentType, contentLength: size, expiresInSec: POST_IMAGE_UPLOAD_TTL_SEC })
      return res.json({ success: true, key, upload, maxBytes: AVATAR_MAX_BYTES })
    } catch (e) {
      console.error('[Avatar] 업로드 URL 발급 실패:', (e as Error).message)
      return res.status(500).json({ success: false, error: '업로드 URL을 만들지 못했습니다.' })
    }
  })

  router.post('/complete', ipLimiter, requireAuth, perUser, async (req, res) => {
    if (!storage || !recordThenNotify) return unavailable(res)
    const parsed = postImageCompleteBody.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ success: false, error: '잘못된 요청입니다.' })
    try {
      const r = await completeAvatarUpload(storage, recordThenNotify, res.locals.userId as string, parsed.data.key)
      if (!r.ok) return res.status(r.status).json({ success: false, error: r.error })
      return res.json({ success: true, url: r.url })
    } catch (e) {
      console.error('[Avatar] 업로드 확인 실패:', (e as Error).message)
      return res.status(500).json({ success: false, error: '프로필 사진을 저장하지 못했습니다.' })
    }
  })

  router.delete('/', ipLimiter, requireAuth, perUser, async (_req, res) => {
    if (!storage || !recordThenNotify) return unavailable(res)
    try {
      await removeAvatar(storage, recordThenNotify, res.locals.userId as string)
      return res.json({ success: true })
    } catch (e) {
      console.error('[Avatar] 사진 삭제 실패:', (e as Error).message)
      return res.status(500).json({ success: false, error: '프로필 사진을 지우지 못했습니다.' })
    }
  })

  router.get('/:owner/:file', async (req, res) => {
    if (!storage) return unavailable(res)
    const key = postImageKeyFromParams(req.params.owner, req.params.file)
    if (!key) return res.status(400).json({ success: false, error: '잘못된 이미지 경로입니다.' })
    try {
      const url = await storage.signedGetUrl(key, POST_IMAGE_VIEW_TTL_SEC)
      res.setHeader('Cache-Control', 'public, max-age=600')
      return res.redirect(302, url)
    } catch (e) {
      console.error('[Avatar] URL 서명 실패:', (e as Error).message)
      return res.status(500).json({ success: false, error: '이미지를 불러오지 못했습니다.' })
    }
  })

  return router
}
