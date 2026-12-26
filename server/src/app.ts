import express from 'express'
import type { SupabaseClient } from '@supabase/supabase-js'
import cors from 'cors'
import helmet from 'helmet'
import { createMusicRouter, type MusicRouteOptions } from './routes/music'
import { createPaymentRouter } from './routes/payment'
import { createRoomsRouter } from './routes/rooms'
import { resolveCorsOrigin } from './lib/securityConfig'
import { passthrough } from './lib/http'
import { apiLimiter, paymentLimiter } from './lib/rateLimits'
import { createStorageRouter } from './routes/storage'
import { createAvatarRouter } from './routes/avatars'
import type { UploadQuota } from './services/postImageService'
import { createPostsRouter, type PostUserLimits } from './routes/posts'
import { createPostService } from './services/postService'
import { createOpsRouter } from './routes/ops'
import { createRoomOccupancyRouter, type InstrumentCountsFn } from './routes/roomOccupancy'
import { createBackingTracksRouter, type BackingTrackRouteOptions } from './routes/backingTracks'
import type { BackingTrackService } from './services/backingTrackService'
import type { ActivityCounts } from './signaling/registry'
import { createServices, type AppServices } from './composition'

/**
 * 서비스(AppServices 항목)는 넘긴 것만 쓰고 나머지는 composition.createServices가 운영 기본값으로 만든다
 * (index.ts는 전부 넘긴다, 테스트는 바꿀 것만 넘긴다). 그 밖의 항목은 경로 설정이다.
 */
export interface AppOptions extends Partial<AppServices> {
  /** 서비스를 만들 Supabase 관리자 클라이언트. 필수 — 운영은 index.ts가 넘기고, 테스트는 백엔드 없음이면 null (composition.createServices) */
  supabase: SupabaseClient | null
  /** 이미지 업로드 사용자별 상한 (테스트 주입). 기본: 24h 100개·200MB */
  imageUploadQuota?: UploadQuota
  /** /complete·/resolve 사용자별 분당 상한 (테스트 주입) */
  imagePerUserPerMinute?: number
  /** 게시글 작성·수정 사용자별 상한 (테스트 주입 — rateLimits: false여도 넣으면 켜짐). 기본: DEFAULT_POST_USER_LIMITS */
  postUserLimits?: Partial<PostUserLimits>
  /** 운영 집계(GET /api/ops/activity, P1-17①). 기본: 없음(503). index.ts가 WS 서버를 만든 뒤 값을 돌려준다 */
  activity?: () => ActivityCounts | null
  /** 합주실 목록의 악기별 연주자 수(GET /api/rooms/occupancy, P2-36 ⑦). 기본: 없음(503). index.ts가 WS 서버를 만든 뒤 값을 돌려준다 */
  instrumentCounts?: InstrumentCountsFn
  /** 프로필 사진이 바뀌었다(P2-32): index.ts가 WS 서버의 알림(wsProfilePhotoChanged)에 잇는다. 기본: 없음 */
  onProfilePhotoChanged?: (userId: string, url: string | null) => void
  /** 합주실 음원(P2-38): 올리기·기록 고르기·서명 URL. 기본: 없음(503) — index.ts가 저장소·WS 입구를 묶어 넣는다 */
  backingTracks?: BackingTrackService | null
  /** 합주실 음원 경로 제한(테스트 주입) */
  backingTrackLimits?: Omit<BackingTrackRouteOptions, 'rateLimits'>
  /** 음원 분리 함수 (테스트에서 가짜 주입). 기본: DEMUCS_PROVIDER의 provider */
  separateStems?: MusicRouteOptions['separate']
  /** 운영 경로가 읽는 환경변수(OPS_TOKEN) — 테스트 주입. 기본: process.env */
  opsEnv?: Record<string, string | undefined>
  /** 테스트에서만 false (한 IP에서 많은 요청을 보낸다). 기본: 켬 */
  rateLimits?: boolean
}

/**
 * Express 앱 생성 (listen 없음 — index.ts와 테스트에서 사용)
 * 계층: routes(HTTP 입출력·검증) → services(업무 로직) → repositories(Supabase 접근)
 */
export function createApp(options: AppOptions) {
  const cors_ = resolveCorsOrigin()
  if (cors_.mode === 'dev-all') {
    console.warn('[SECURITY] CORS_ORIGINS not set (development) - allowing all origins')
  } else if (cors_.mode === 'tauri-only') {
    console.warn('[SECURITY] CORS_ORIGINS not set - only Tauri app origins are allowed (browser origins rejected)')
  }

  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', 1) // fly.io 프록시 뒤에서 동작 (rate limit이 실제 클라이언트 IP를 쓰도록)
  app.use(helmet({
    // 업로드 파일(/uploads)을 다른 origin(웹/앱)에서 재생·표시할 수 있도록
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }))
  app.use(cors({
    origin: cors_.origin,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }))
  app.use(express.json({ limit: '1mb' }))
  app.use(express.urlencoded({ extended: true, limit: '1mb' }))

  const services = createServices(options, options.supabase)

  // 업로드 파일 정적 서빙: 브라우저가 문서로 렌더링하지 않도록 attachment + nosniff(helmet)
  app.use('/uploads', express.static(services.uploads.dir, {
    dotfiles: 'deny',
    index: false,
    setHeaders: (res) => {
      res.setHeader('Content-Disposition', 'attachment')
    },
  }))

  // API 라우트
  const limit = options.rateLimits === false ? passthrough : null
  app.use('/api', limit ?? apiLimiter)
  app.use('/api/music', createMusicRouter(
    services.stemSeparation,
    services.auth,
    { uploads: services.uploads, ...services.musicConfig },
    { rateLimits: options.rateLimits, separate: options.separateStems },
  ))
  app.use('/api/payment', limit ?? paymentLimiter, createPaymentRouter(services.subscriptionService, services.paymentOrderService, services.auth))
  // 합주실 음원은 방 API보다 먼저 건다(자기 제한·인증을 쓴다). 여기서 맞지 않는 경로는 아래 방 API로 넘어간다
  // 로그인 없이 읽는 경로라 로그인이 필요한 방 경로들보다 먼저 건다
  app.use('/api/rooms', createRoomOccupancyRouter(options.instrumentCounts ?? (() => null)))
  app.use('/api/rooms', createBackingTracksRouter(options.backingTracks ?? null, services.auth, { rateLimits: options.rateLimits, ...options.backingTrackLimits }))
  app.use('/api/rooms', createRoomsRouter(services.roomService, services.auth, { rateLimits: options.rateLimits }))
  app.use('/api/ops', createOpsRouter(options.activity ?? (() => null), options.opsEnv))
  app.use('/api/posts', createPostsRouter(
    createPostService(services.postRepository, services.imageStorage),
    services.auth,
    { rateLimits: options.rateLimits, userLimits: options.postUserLimits },
  ))
  app.use('/api/storage/avatars', createAvatarRouter(
    services.avatarStorage,
    services.profilePhotoMetadata,
    services.auth,
    { rateLimits: options.rateLimits, onPhotoChanged: options.onProfilePhotoChanged },
  ))
  app.use('/api/storage', createStorageRouter(
    services.imageStorage,
    services.auth,
    {
      rateLimits: options.rateLimits,
      quota: options.imageUploadQuota,
      legacyImages: services.legacyImageStorage,
      perUserPerMinute: options.imagePerUserPerMinute,
    },
  ))

  // 헬스체크
  app.get('/health', (_req, res) => {
    // backingUploads: 합주실 음원 올리기가 켜져 있는가(P2-38). 운영에 ROOM_TRACKS_ENV·버킷이 없으면 서버는 뜨고 올리기만 꺼지므로
    // 시작 로그 말고도 여기서 보이게 한다. 값: 'on' | 'off:no-env' | 'off:no-storage' | 'off:public-storage' | 'off:unreachable' | 'off:not-wired'
    const b = options.backingTracks
    const backingUploads = !b ? 'off:not-wired' : b.uploadsOff ? `off:${b.uploadsOff}` : b.isReachable() ? 'on' : 'off:unreachable'
    res.json({ status: 'ok', timestamp: new Date().toISOString(), backingUploads })
  })

  return app
}
