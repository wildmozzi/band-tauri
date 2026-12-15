import { randomUUID } from 'crypto'
import { promises as fsp } from 'fs'
import { mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import multer from 'multer'
import { z } from 'zod'
import { requireAuth } from '../lib/auth'
import { BACKING_MAX_UPLOAD_BYTES } from '../lib/backingOgg'
import { uploadLimiter } from '../lib/rateLimits'
import { RepositoryError, StoreUnavailableError } from '../repositories/errors'
import type { BackingTrackService } from '../services/backingTrackService'
import { ServiceError } from '../services/errors'

/**
 * 합주실 음원 API (P2-38 S1) — HTTP 입출력과 입력 검증만. 설계: docs/overhaul/backing-track-design.md 1.2절.
 * `/api/rooms` 아래에 건다(방 API 라우터보다 먼저 — 그쪽의 라우터 전체 제한·인증과 섞이지 않게).
 *
 * - POST /api/rooms/:roomId/backing-track/upload      multipart `file`(앱이 만든 Ogg Opus, ≤ 20 MB) + `title` → 201 { trackId }
 * - POST /api/rooms/:roomId/backing-track/from-stems  { separationId } → 201 { trackId }
 * - GET  /api/rooms/:roomId/backing-track/:trackId/urls → { stems: [{ name, url, bytes }], expiresAt } (no-store)
 *
 * 전부 `requireAuth`. 신원은 토큰의 userId뿐이다 — 본문·쿼리의 userId·isHost·from은 읽지 않는다. 방 안의 연주자인지는
 * 서비스가 시그널링 입구로 확인한다. 오류 본문: `{ success: false, code, error }`.
 */

/** 임시 파일 자리. 이름은 서버가 만든 UUID다 — 사용자가 준 파일 이름은 경로에 쓰지 않는다 */
const TEMP_DIR = join(tmpdir(), 'band-backing-uploads')

const idString = z.guid()
const roomParams = z.object({ roomId: idString })
const trackParams = z.object({ roomId: idString, trackId: idString })
const fromStemsBody = z.object({ separationId: idString })

export interface BackingTrackRouteOptions {
  /** false면 IP 제한을 끈다(테스트) */
  rateLimits?: boolean
  /** 사용자별 시간당 올리기 횟수(기본 10). 테스트 주입 — rateLimits: false여도 넣으면 켜진다 */
  uploadsPerUserPerHour?: number
  /** 올리기 본문 상한(기본 20 MB, 테스트 주입) */
  maxUploadBytes?: number
  /** 올리기 본문 수신 시한(ms): 전체(기본 120초)와 바이트가 오지 않는 시간(기본 15초). 넘으면 408로 끊는다 */
  uploadTotalTimeoutMs?: number
  uploadIdleTimeoutMs?: number
  /** 올리기 요청의 서버 쪽 결과 알림(테스트용): 수신 시한에 걸림 / 자리를 풂 */
  onUploadOutcome?: (what: 'timeout' | 'released') => void
}

/** 본문 수신 시한 기본값. 느린 본문이 방의 올리기 자리를 오래 잡지 못하게 한다(Node 기본 requestTimeout은 300초) */
const UPLOAD_TOTAL_TIMEOUT_MS = 120_000
const UPLOAD_IDLE_TIMEOUT_MS = 15_000

const pass: RequestHandler = (_req, _res, next) => next()
const limitMessage = { success: false, code: 'backing-rate-limited', error: '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.' }

function sendError(res: Response, error: unknown, what: string) {
  if (error instanceof ServiceError) {
    res.status(error.status).json(error.body)
    return
  }
  if (error instanceof StoreUnavailableError || error instanceof RepositoryError) {
    res.status(503).json({ success: false, code: 'backing-unavailable', error: '음원 기능을 지금 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.' })
    return
  }
  console.error(`[BACKING] ${what} failed:`, error instanceof Error ? error.message : error)
  res.status(500).json({ success: false, code: 'backing-failed', error: '음원을 처리하지 못했습니다.' })
}

const invalid = (res: Response) => {
  res.status(400).json({ success: false, code: 'backing-invalid', error: '입력값이 올바르지 않습니다.' })
}

/** service가 null이면(WS 서버·저장소를 조립하지 않은 앱) 모든 경로가 503 */
export function createBackingTracksRouter(service: BackingTrackService | null, opts: BackingTrackRouteOptions = {}) {
  const router = Router()
  const limitsOn = opts.rateLimits !== false
  const maxBytes = opts.maxUploadBytes ?? BACKING_MAX_UPLOAD_BYTES

  // 고르기·URL 받기: IP당 분당 60회(연주자마다 곡이 바뀔 때 한 번 + 만료 재요청). 올리기는 기존 uploadLimiter(IP당 분당 10회)
  const ipLimit = limitsOn ? rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-7', legacyHeaders: false, message: limitMessage }) : pass
  const uploadIpLimit = limitsOn ? uploadLimiter : pass
  const uploadUserLimit = limitsOn || opts.uploadsPerUserPerHour !== undefined
    ? rateLimit({
      windowMs: 60 * 60_000,
      limit: opts.uploadsPerUserPerHour ?? 10,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { ...limitMessage, error: '곡을 너무 자주 올리고 있습니다. 잠시 후 다시 시도해주세요.' },
      keyGenerator: (_req, res) => `backing-upload:${String(res.locals.userId)}`,
    })
    : pass

  const totalTimeoutMs = opts.uploadTotalTimeoutMs ?? UPLOAD_TOTAL_TIMEOUT_MS
  const idleTimeoutMs = opts.uploadIdleTimeoutMs ?? UPLOAD_IDLE_TIMEOUT_MS

  const receive = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        try {
          mkdirSync(TEMP_DIR, { recursive: true })
          cb(null, TEMP_DIR)
        } catch (err) {
          cb(err as Error, TEMP_DIR)
        }
      },
      // 이름은 요청마다 서버가 정한 값(res.locals.backingTemp)이다 — 어떻게 끝나든 그 파일을 지울 수 있게
      filename: (req, _file, cb) => cb(null, (req.res!.locals.backingTemp as string)),
    }),
    // 본문 상한은 받는 도중에 끊는다. 파일 1개 + 짧은 글자 필드(title)만
    limits: { fileSize: maxBytes, files: 1, fields: 4, fieldSize: 4096, parts: 6 },
  }).single('file')

  /**
   * multer를 약속으로: 크기 초과는 'too-large', 시한 초과는 'timeout', 그 밖의 형식 오류·끊김은 'bad'.
   * 시한: 전체 `totalTimeoutMs`, 바이트가 오지 않는 시간 `idleTimeoutMs` — 느린 본문이 방의 올리기 자리를 잡고 있지 못하게
   */
  const receiveFile = (req: Request, res: Response) => new Promise<'ok' | 'too-large' | 'timeout' | 'bad'>(resolve => {
    let done = false
    const finish = (result: 'ok' | 'too-large' | 'timeout' | 'bad') => {
      if (done) return
      done = true
      clearTimeout(total)
      clearTimeout(idle)
      req.off('data', touch)
      resolve(result)
    }
    const expire = () => finish('timeout')
    const total = setTimeout(expire, totalTimeoutMs)
    let idle = setTimeout(expire, idleTimeoutMs)
    const touch = () => {
      clearTimeout(idle)
      idle = setTimeout(expire, idleTimeoutMs)
    }
    req.on('data', touch)
    receive(req, res, (err: unknown) => {
      if (!err) return finish('ok')
      finish(err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE' ? 'too-large' : 'bad')
    })
  })

  const needService = (_req: Request, res: Response, next: NextFunction) => {
    if (service) return next()
    res.status(503).json({ success: false, code: 'backing-unavailable', error: '음원 기능을 지금 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.' })
  }

  /** 미들웨어 하나를 핸들러 안에서 돌린다. 미들웨어가 직접 응답했으면(429) false */
  const passes = (mw: RequestHandler, req: Request, res: Response) => new Promise<boolean>((resolve, reject) => {
    res.once('finish', () => resolve(false))
    mw(req, res, err => (err ? reject(err) : resolve(true)))
  })

  // 올리기 순서: IP 제한 → 인증 → (본문을 받기 전) 자격·저장소 확인과 올리기 자리(방 1개·서버 전체 2개) → 사용자별 횟수 → 본문 수신(시한) → 검사·저장.
  // 사용자별 횟수는 자리를 잡은 뒤에 센다 — 남이 올리는 중이라 받은 409는 세지 않는다.
  // **자리와 임시 파일은 이 핸들러의 finally에서만 푼다**: 클라이언트가 먼저 끊겨도 검사·저장이 끝날 때까지 자리를 잡고 있어야
  // 서버 전체 상한(= 메모리 상한)이 지켜진다. 'close'는 "끊겼다"는 표시만 남긴다 — 검사·저장 앞에서 그만두게
  router.post('/:roomId/backing-track/upload', uploadIpLimit, requireAuth, needService, async (req, res) => {
    const params = roomParams.safeParse(req.params)
    if (!params.success) return invalid(res)
    const { roomId } = params.data
    const userId = res.locals.userId as string
    let release: () => void
    try {
      release = service!.beginUpload(roomId, userId)
    } catch (error) {
      return sendError(res, error, 'upload')
    }
    const tempName = `${randomUUID()}.upload`
    res.locals.backingTemp = tempName
    let aborted = false
    res.once('close', () => { if (!res.writableEnded) aborted = true })
    try {
      if (!await passes(uploadUserLimit, req, res)) return
      const received = await receiveFile(req, res)
      if (received === 'timeout') {
        // 느린 본문: 응답을 보내고 연결을 끊는다(남은 본문을 기다리지 않는다). 클라이언트는 408 대신 연결 끊김을 볼 수도 있다
        opts.onUploadOutcome?.('timeout')
        res.setHeader('Connection', 'close')
        res.status(408).json({ success: false, code: 'backing-upload-timeout', error: '올리는 데 너무 오래 걸렸습니다. 다시 시도해 주세요.' })
        res.once('finish', () => req.destroy())
        return
      }
      if (received === 'too-large') {
        res.status(413).json({ success: false, code: 'backing-too-large', error: '올릴 수 있는 크기(20 MB)를 넘었습니다.' })
        return
      }
      if (received === 'bad' || !req.file) return invalid(res)
      // 파일은 통째로 읽지 않는다: 서비스가 조각으로 읽어 검사하고, 통과한 것만 저장할 때 올린다
      const out = await service!.upload(roomId, userId, req.file.path, (req.body as Record<string, unknown> | undefined)?.title, () => aborted)
      res.status(201).json({ success: true, ...out })
    } catch (error) {
      sendError(res, error, 'upload')
    } finally {
      release()
      opts.onUploadOutcome?.('released')
      // 임시 파일은 어떻게 끝났든 지운다(끊긴 요청은 multer가 쓰던 스트림을 닫은 뒤에 지워지도록 한 번 더)
      const path = join(TEMP_DIR, tempName)
      const unlink = () => { fsp.unlink(path).catch(() => {}) }
      unlink()
      setTimeout(unlink, 1000).unref()
    }
  })

  router.post('/:roomId/backing-track/from-stems', ipLimit, requireAuth, needService, async (req, res) => {
    const params = roomParams.safeParse(req.params)
    const body = fromStemsBody.safeParse(req.body ?? {})
    if (!params.success || !body.success) return invalid(res)
    try {
      const out = await service!.fromStems(params.data.roomId, res.locals.userId as string, body.data.separationId)
      res.status(201).json({ success: true, ...out })
    } catch (error) {
      sendError(res, error, 'from-stems')
    }
  })

  router.get('/:roomId/backing-track/:trackId/urls', ipLimit, requireAuth, needService, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const params = trackParams.safeParse(req.params)
    if (!params.success) return invalid(res)
    try {
      const out = await service!.urls(params.data.roomId, res.locals.userId as string, params.data.trackId)
      res.json({ success: true, ...out })
    } catch (error) {
      sendError(res, error, 'urls')
    }
  })

  return router
}
