import express, { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import * as path from 'path'
import * as fs from 'fs'
import { v4 as uuidv4 } from 'uuid'
import type { HttpAuth } from '../lib/auth'
import { passthrough, sendServiceError } from '../lib/http'
import { uploadLimiter } from '../lib/rateLimits'
import { matchesFileSignature, type Uploads } from '../lib/uploads'
import { safeUnlink, tryDecodeFilename } from '../lib/files'
import { separateAudioWithProvider, type DemucsConfig, type SeparationResult } from '../services/demucsProvider'
import type { OmrConfig } from '../services/omrService'
import { processScoreUpload } from '../services/scoreUploadService'
import type { StemSeparationService } from '../services/stemSeparationService'
import { separationIdParams, uploadFilenameParams } from './schemas'

/**
 * 악보/음원 API — HTTP 입출력과 입력 검증만.
 * 음원분리 결과 저장·조회·삭제는 StemSeparationService → stem_separations repository / StorageAdapter.
 * 스템 다운로드 URL은 서명 GET URL(만료 STEM_URL_TTL_SEC)로 내려준다.
 */
// 500 응답에는 고정 문구만 보낸다. 내부 예외 메시지(파일 경로·DB·외부 API 응답)는 console.error 로그에만 남긴다(서버 보안 점검).

/** 저장소 없음·저장 실패 (#307 6번): 로컬 디스크로 몰래 대신 저장하지 않고 이 답을 준다. code는 클라이언트가 기댈 수 있는 고정값 */
export const STORAGE_UNAVAILABLE = {
  success: false,
  code: 'storage-unavailable',
  error: '지금은 저장할 수 없어요. 잠시 뒤 다시 해 주세요.',
} as const

/** 파일명 파라미터 검증. 실패 시 400 응답 후 null */
function parseFilename(req: Request, res: Response): string | null {
  const parsed = uploadFilenameParams.safeParse(req.params)
  if (!parsed.success) {
    res.status(400).json({ success: false, error: '잘못된 파일명입니다.' })
    return null
  }
  return parsed.data.filename
}

// Multer 설정: 파일 저장 위치(uploads.dir) 및 파일명 설정
const diskStorage = (uploads: Uploads) => multer.diskStorage({
  destination: (req, file, cb) => {
    uploads.ensureDir()
    cb(null, uploads.dir)
  },
  filename: (req, file, cb) => {
    // 한글 파일명 문제 해결: ASCII만 사용
    // 원본 파일명에서 확장자 추출
    const ext = path.extname(file.originalname)

    // 원본 파일명에서 확장자를 제외한 부분 추출
    const nameWithoutExt = path.basename(file.originalname, ext)

    // 한글 및 특수문자를 제거하고 영문/숫자/하이픈/언더스코어만 남김
    const sanitizedName = nameWithoutExt
      .replace(/[^a-zA-Z0-9\-_]/g, '_')  // 영문, 숫자, -, _ 외 모두 _로 변경
      .replace(/_+/g, '_')  // 연속된 _를 하나로
      .replace(/^_|_$/g, '')  // 앞뒤 _제거

    // 파일명: timestamp_sanitizedname.ext (sanitizedName이 비어있으면 timestamp만)
    const finalName = sanitizedName
      ? `${Date.now()}_${sanitizedName}${ext}`
      : `${Date.now()}${ext}`

    console.log(`[Multer] 원본: ${file.originalname} → 변환: ${finalName}`)
    cb(null, finalName)
  }
})

// 파일 필터: 허용된 확장자만 업로드
const fileFilter = (req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedExtensions = ['.xml', '.musicxml', '.mid', '.midi', '.mp3', '.pdf']
  const ext = path.extname(file.originalname).toLowerCase()

  if (allowedExtensions.includes(ext)) {
    cb(null, true)
  } else {
    cb(new Error(`허용되지 않는 파일 형식입니다. 허용: ${allowedExtensions.join(', ')}`))
  }
}

// Multer 인스턴스 생성
const createUpload = (uploads: Uploads) => multer({
  storage: diskStorage(uploads),
  fileFilter,
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB 제한
  }
})

/** 악보·음원 경로가 쓰는 환경 설정 묶음 (#307 10번: composition이 시작할 때 한 번 읽어 넘긴다) */
export interface MusicDeps {
  /** 업로드 디렉터리(UPLOAD_DIR)와 소유자 기록 */
  uploads: Uploads
  /** 음원 분리 provider 설정(DEMUCS_PROVIDER 등) */
  demucs: DemucsConfig
  /** PDF → MusicXML(Audiveris) 설정 */
  omr: OmrConfig
}

export interface MusicRouteOptions {
  /** false면 올리기 두 경로의 IP 제한(uploadLimiter)을 끈다(테스트) */
  rateLimits?: boolean
  /** 음원 분리 함수. 기본은 DEMUCS_PROVIDER가 고른 provider(separateAudioWithProvider) — 테스트 주입용 */
  separate?: (filePath: string) => Promise<SeparationResult>
}

/**
 * /api/music 라우터. 올리기 두 경로(악보·음원 분리)는 requireAuth보다 먼저 IP 제한(uploadLimiter)을 거친다.
 * rateLimits: false면 그 제한을 끈다(#307 4번). stems·separate는 주입할 수 있다(#307 6번) — separate 기본값은 DEMUCS_PROVIDER의 provider, stems는 조립(composition.ts)이 넘긴다.
 */
export function createMusicRouter(
  stems: StemSeparationService,
  auth: HttpAuth,
  music: MusicDeps,
  opts: MusicRouteOptions = {},
) {
  const { requireAuth } = auth
  const { uploads } = music
  const upload = createUpload(uploads)
  const separate = opts.separate ?? ((filePath: string) => separateAudioWithProvider(filePath, music.demucs))
  const router = express.Router()
  router.post(['/upload-score', '/separate-stems'], opts.rateLimits === false ? passthrough : uploadLimiter)

  if (stems.available) {
    console.log('[Music Routes] Supabase admin client initialized')
  } else {
    console.log('[Music Routes] Supabase not configured - stem storage disabled')
  }

  /**
   * POST /api/music/upload-score
   * 악보 파일 업로드 및 처리
   */
  router.post('/upload-score', requireAuth, upload.single('file'), async (req: Request, res: Response) => {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        error: '파일이 업로드되지 않았습니다.'
      })
    }
    try {
      // 형식 분기·소유자 기록·원본 정리는 서비스가 한다(#307 6번). 정리는 서비스의 finally가 예외 때도 한다
      const result = await processScoreUpload(req.file, res.locals.userId as string, { uploads, omr: music.omr })
      return res.status(result.status).json(result.body)
    } catch (error) {
      console.error('[Music Upload] 오류:', error)
      return res.status(500).json({
        success: false,
        error: '파일 처리 중 오류가 발생했습니다.'
      })
    }
  })

  /**
   * GET /api/music/file/:filename
   * 업로드된 파일 다운로드
   */
  router.get('/file/:filename', requireAuth, (req: Request, res: Response) => {
    try {
      const filename = parseFilename(req, res)
      if (filename === null) return
      const filePath = uploads.resolvePath(filename)
      if (!filePath) {
        return res.status(400).json({ success: false, error: '잘못된 파일명입니다.' })
      }

      if (uploads.getOwner(filename) !== res.locals.userId) {
        return res.status(403).json({ success: false, error: '파일에 접근할 권한이 없습니다.' })
      }

      // 파일 존재 여부 확인
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({
          success: false,
          error: '파일을 찾을 수 없습니다.'
        })
      }

      // 파일 전송 (root 고정: 업로드 디렉터리 밖으로 나갈 수 없음)
      res.sendFile(filename, { root: uploads.dir, dotfiles: 'deny', headers: { 'Content-Disposition': 'attachment' } })
    } catch (error) {
      console.error('[Music Download] 오류:', error)
      return res.status(500).json({
        success: false,
        error: '파일을 내려받지 못했습니다.'
      })
    }
  })

  /**
   * DELETE /api/music/file/:filename
   * 업로드된 파일 삭제
   */
  router.delete('/file/:filename', requireAuth, (req: Request, res: Response) => {
    try {
      const filename = parseFilename(req, res)
      if (filename === null) return
      const filePath = uploads.resolvePath(filename)
      if (!filePath) {
        return res.status(400).json({ success: false, error: '잘못된 파일명입니다.' })
      }

      if (uploads.getOwner(filename) !== res.locals.userId) {
        return res.status(403).json({ success: false, error: '파일을 삭제할 권한이 없습니다.' })
      }

      // 파일 존재 여부 확인
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({
          success: false,
          error: '파일을 찾을 수 없습니다.'
        })
      }

      // 파일 삭제
      fs.unlinkSync(filePath)
      uploads.removeOwner(filename)

      return res.json({
        success: true,
        message: '파일이 삭제되었습니다.'
      })
    } catch (error) {
      console.error('[Music Delete] 오류:', error)
      return res.status(500).json({
        success: false,
        error: '파일을 삭제하지 못했습니다.'
      })
    }
  })

  /**
   * POST /api/music/separate-stems
   * MP3 파일을 세션별로 분리 (vocals, drums, bass, other 등)
   */
  router.post('/separate-stems', requireAuth, upload.single('file'), async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          success: false,
          error: '파일이 업로드되지 않았습니다.'
        })
      }

      const file = req.file
      const originalFilename = tryDecodeFilename(file.originalname)
      const ext = path.extname(originalFilename).toLowerCase()

      // MP3 파일만 허용 (올린 파일은 아래 finally가 지운다)
      if (ext !== '.mp3') {
        return res.status(400).json({
          success: false,
          error: 'MP3 파일만 업로드 가능합니다.'
        })
      }

      if (!matchesFileSignature(file.path, ext)) {
        return res.status(400).json({ success: false, error: '파일 내용이 MP3 형식이 아닙니다.' })
      }

      console.log(`[Music Separate] 음원 분리 요청: ${originalFilename} (Provider: ${music.demucs.provider})`)

      const userId = res.locals.userId as string

      // 저장소가 없으면 분리(수 분·외부 과금)를 돌리기 전에 503 (#307 6번 결정 2026-12-24)
      if (!stems.available) {
        console.warn('[Music Separate] 저장소 미설정 - 503')
        return res.status(503).json(STORAGE_UNAVAILABLE)
      }

      const separationId = uuidv4()

      // DEMUCS Provider를 통해 음원 분리
      const separationResult = await separate(file.path)

      if (!separationResult.success || !separationResult.stems) {
        console.error('[Music Separate] 음원 분리 실패:', separationResult.error)
        return res.status(500).json({
          success: false,
          error: '음원 분리에 실패했습니다.'
        })
      }

      // 저장소에 올리고 DB에 저장. 실패하면 503 — 예전의 "로컬 파일명으로 답하기" 폴백은 없앴다(#307 6번 결정 2026-12-24):
      // 그 이름은 소유자 기록이 없어 받을 수 없었고, 재시작·재배포 때 사라지며, 다른 서버 기계와 공유되지 않는다.
      // 스템이 하나라도 빠지면(올리기·서명 실패) 성공으로 답하지 않는다 — 사용자는 빠진 스템을 알 수 없고
      // 로컬 파일은 이미 지워져 다시 올릴 수 없다. 올라간 것은 지우고 503 (PR #354 리뷰 M1·L1)
      // 기록 저장(DB)이 실패해도 같다 — 기록 없는 스템은 히스토리·삭제로 닿을 수 없어 올라간 것을 지우고 503
      const storageFolder = `${userId}/${separationId}`
      let uploaded = false
      try {
        // DB에는 저장소 참조, 응답에는 서명 GET URL (P3-10)
        const produced = Object.entries(separationResult.stems as Record<string, string>)
          .filter(([, p]) => p && fs.existsSync(p)).length
        if (produced === 0) throw new Error('no stem produced')
        uploaded = true
        const stemRefs = await stems.uploadStems(
          separationResult.stems as Record<string, string>,
          userId,
          separationId
        )
        const uploadedCount = Object.keys(stemRefs).length
        if (uploadedCount < produced) throw new Error(`stems uploaded ${uploadedCount}/${produced}`)
        const stemUrls = await stems.signStems(stemRefs, storageFolder)
        const signedCount = Object.keys(stemUrls).length
        if (signedCount < uploadedCount) throw new Error(`stems signed ${signedCount}/${uploadedCount}`)

        const recordFilename = await stems.resolveRecordFilename(userId, originalFilename)

        await stems.saveRecord({
          id: separationId,
          user_id: userId,
          original_filename: recordFilename,
          original_file_size: file.size,
          storage_folder: storageFolder,
          vocals_url: stemRefs.vocals || null,
          drums_url: stemRefs.drums || null,
          bass_url: stemRefs.bass || null,
          piano_url: stemRefs.piano || null,
          guitar_url: stemRefs.guitar || null,
          other_url: stemRefs.other || null,
          status: 'completed'
        })

        return res.json({
          success: true,
          separationId,
          stems: stemUrls,
          availableStems: Object.keys(stemUrls),
          originalFile: recordFilename,
          message: '음원 분리가 완료되었습니다.'
        })
      } catch (storageError) {
        console.error('[Storage] Error during upload:', storageError)
        if (uploaded) await stems.discardUploaded(storageFolder)
        return res.status(503).json(STORAGE_UNAVAILABLE)
      } finally {
        // uploadStems가 올린 스템은 지운다. 그 전에 실패했으면 남은 스템을 여기서 지운다
        for (const p of Object.values(separationResult.stems)) safeUnlink(p)
      }
    } catch (error) {
      console.error('[Music Separate] 오류:', error)
      return res.status(500).json({
        success: false,
        error: '음원 분리 중 오류가 발생했습니다.'
      })
    } finally {
      // 올린 MP3는 어느 경로로 끝나든 지운다(#307 6번) — 예전엔 분리 실패·예외·저장 실패 때 디스크에 남았다.
      // 분리 함수는 끝나기 전에 원본을 다 읽었고(스템은 따로 만든다), 원본은 소유자 기록이 없어 내려받을 수도 없다
      safeUnlink(req.file?.path)
    }
  })

  /**
   * 저장소가 없으면 503 — 인증(401)보다 먼저다. 예전에 핸들러 안에서 손으로 하던 순서(503 → 401)를 그대로 미들웨어로 옮겼다(#307 6번)
   */
  const requireStems = (_req: Request, res: Response, next: NextFunction) => {
    if (!stems.available) {
      res.status(503).json({ success: false, error: 'Supabase not configured' })
      return
    }
    next()
  }

  /**
   * GET /api/music/stem-history
   * 사용자의 음원 분리 히스토리 조회
   */
  router.get('/stem-history', requireStems, requireAuth, async (_req: Request, res: Response) => {
    try {
      const userId = res.locals.userId as string
      const separations = await stems.listHistory(userId)
      return res.json({ success: true, separations })
    } catch (error) {
      console.error('[Stem History] 오류:', error)
      return res.status(500).json({ success: false, error: '분리 기록을 불러오지 못했습니다.' })
    }
  })

  /**
   * DELETE /api/music/stem-separation/:id
   * 분리 결과 삭제 (Storage 파일 + DB 레코드)
   */
  router.delete('/stem-separation/:id', requireStems, requireAuth, async (req: Request, res: Response) => {
    try {
      const userId = res.locals.userId as string

      // 형식이 틀린 id는 DB에 없는 것과 같다 (기존 동작: 조회 실패 → 404)
      const parsed = separationIdParams.safeParse(req.params)
      if (!parsed.success) {
        return res.status(404).json({ success: false, error: '분리 결과를 찾을 수 없습니다.' })
      }

      await stems.deleteSeparation(userId, parsed.data.id)
      return res.json({ success: true, message: '분리 결과가 삭제되었습니다.' })
    } catch (error) {
      if (sendServiceError(res, error, 'Supabase not configured')) return
      console.error('[Stem Delete] 오류:', error)
      return res.status(500).json({ success: false, error: '분리 결과를 삭제하지 못했습니다.' })
    }
  })

  return router
}
