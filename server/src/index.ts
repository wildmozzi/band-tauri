import 'dotenv/config'

import { createServer as createHttpServer } from 'http'
import { createServer as createHttpsServer } from 'https'
import { readFileSync, existsSync } from 'fs'
import { createApp } from './app'
import { createSupabaseAdmin } from './lib/supabase'
import type { WebSocketServer } from 'ws'
import { initializeWebSocket, wsActivity, wsBacking, wsFlushPaMix, wsInstrumentCounts, wsProfilePhotoChanged } from './services/wsService'
import { avatarUrlBases, avatarUrlWarning } from './lib/avatarStorage'
import { createSupabaseStorageAdapter } from './storage/supabaseAdapter'
import { PA_SHUTDOWN_FLUSH_MS } from './signaling/protocol'
import { installShutdown } from './lib/shutdown'
import { scheduleCleanup } from './services/cleanupService'
import { scheduleSubscriptionJobs } from './services/subscriptionService'
import { scheduleOrderJobs } from './services/paymentOrderService'
import { createRoomRepository } from './repositories/roomRepository'
import { requirePublicApiUrl } from './lib/securityConfig'
import { shouldRunMaintenance } from './lib/maintenanceMode'
import { resolveRoomTracksEnv } from './lib/roomTracksEnv'
import { scheduleBackingSweeps } from './services/backingTrackService'
import { createBackingTracks, createServices, readServerConfig } from './composition'

// 운영에서 PUBLIC_API_URL이 없으면 여기서 실패한다 (게시글 이미지 URL이 상대 경로로 저장되는 것을 막음)
requirePublicApiUrl()

// 합주실 음원(P2-38)의 저장 접두사. 운영에서 ROOM_TRACKS_ENV가 없어도 서버는 뜬다 — 올리기만 꺼진다(아래에서 경고 한 번)
const roomTracksEnv = resolveRoomTracksEnv()

const PORT = Number(process.env.PORT || 8080)

// 모듈 밖 환경변수는 여기서 한 번 읽는다(#307 10번, 목록: composition.ServerConfig·.env.example)
const config = readServerConfig()
const supabase = createSupabaseAdmin(config.supabase)

// 운영 집계(GET /api/ops/activity, P1-17①)는 아래에서 WS 서버를 만든 뒤부터 값을 돌려준다
let wss: WebSocketServer | null = null

// 운영 객체는 composition.ts가 한 번 만든다. HTTP 앱과 주기 작업이 같은 서비스 객체를 쓴다
// 합주실 음원(P2-38): 저장소가 없으면(버킷 미준비 포함) 올리기만 503이다
const backingTracks = createBackingTracks(() => (wss ? wsBacking(wss) : null), roomTracksEnv, supabase)
// 올리기를 못 하는 설정이면 시작할 때 한 번만 알린다. 서버·기록 곡·시그널링은 그대로 돈다
if (backingTracks.uploadsOff === 'no-env') console.warn(roomTracksEnv.warning)
else if (backingTracks.uploadsOff === 'no-storage') console.warn('[BACKING] room-tracks storage is not configured - room backing-track uploads are disabled (503); history tracks still work')
else if (backingTracks.uploadsOff === 'public-storage') {
  console.warn('[BACKING] S3_PUBLIC_BASE_URL makes the room-tracks/ prefix publicly readable - room backing-track uploads are disabled (503). '
    + 'Point the public domain at the post-images/ prefix only (docs/overhaul/storage.md); history tracks still work')
} else console.log(`[BACKING] room tracks: env "${roomTracksEnv.env}", upload storage ready`)
// 시작 청소(자기 환경 접두사의 옛 프로세스 객체)와 매시 안전망. 환경 접두사로 갈라 두었으므로 주 서버가 아니어도 자기 것은 자기가 치운다
scheduleBackingSweeps(backingTracks)

const services = createServices({}, supabase, config)
// 프로필 사진(P2-32): 사진 주소가 상대 경로로 기록되는 설정이면 연주자 사진이 방에 실리지 않는다 — 시작할 때 한 번 알린다(설정은 바꾸지 않는다)
const avatarWarning = avatarUrlWarning(services.avatarStorage)
if (avatarWarning) console.warn(avatarWarning)
// 방에 내보내는 사진 주소는 이 서버가 만들 수 있는 주소여야 한다(리뷰 Low-2): 지금 저장소의 공개 주소, 드라이버를 옮기기 전 기록이 남아 있을 수 있는
// 예전 Supabase 공개 버킷 주소, 서버 경유 주소(PUBLIC_API_URL). 새 설정은 없다 — 하나도 얻지 못하면 호스트는 보지 않는다
const avatarBases = avatarUrlBases([services.avatarStorage, supabase ? createSupabaseStorageAdapter(supabase, 'avatars') : null])
console.log(`[Avatar] performer photo urls allowed under: ${avatarBases.length > 0 ? avatarBases.join(', ') : '(any host - no public base configured)'}`)
const app = createApp({
  ...services, supabase, activity: () => (wss ? wsActivity(wss) : null), instrumentCounts: (ids) => (wss ? wsInstrumentCounts(wss, ids) : null), backingTracks,
  // 사진 올리기·지우기 성공 → 같은 프로세스의 시그널링에 알린다(연주 중이면 방에 participant-updated)
  onProfilePhotoChanged: (userId, url) => { if (wss) wsProfilePhotoChanged(wss, userId, url) },
})
/** 시그널링에 넘길 음원 삭제 함수: 자기 환경 접두사에 묶여 있다(서비스가 key를 다시 확인한다) */
const backingDeps = { deleteRoomTrack: (key: string) => backingTracks.deleteObject(key) }
/** WS에 넘길 의존: 음원 삭제 + HTTP와 같은 토큰 검증기 객체(composition.ts가 만든 것, #307 8번) */
const wsDeps = { ...backingDeps, verifyToken: services.verifyToken }

// 전역 유지보수와 참가자 수 갱신은 그 DB의 주 서버(운영)만 한다 — 로컬 개발 서버도 운영 DB를 쓰기 때문 (lib/maintenanceMode.ts)
const maintenance = shouldRunMaintenance()
if (maintenance.warning) console.warn(maintenance.warning)

if (supabase) {
  console.log(`[DB] Supabase client initialized - participant sync ${maintenance.run ? 'enabled' : 'disabled (not the primary server)'}`)
  if (maintenance.run) {
    console.log(`[MAINT] 전역 유지보수 실행 (${maintenance.reason})`)
    createRoomRepository(supabase)
      .resetAllParticipantCounts()
      .then(
        () => console.log('[DB] All room participants reset to 0'),
        (err) => console.error('[DB] Failed to reset participants:', err instanceof Error ? err.message : err),
      )
    scheduleCleanup(supabase)
    scheduleSubscriptionJobs(services.subscriptionService)
    scheduleOrderJobs(services.paymentOrderService)
  } else {
    console.log(`[MAINT] 전역 유지보수(참가자 수 초기화·갱신, 정리·구독·주문 주기 작업) 건너뜀: ${maintenance.reason}`)
  }
} else {
  console.log('[DB] Supabase not configured - participant sync disabled')
  console.log('[DB] Set SUPABASE_URL and SUPABASE_SERVICE_KEY to enable')
  if (process.env.NODE_ENV !== 'development') {
    console.error('[SECURITY] Supabase not configured outside development: all WS clients are anonymous and authenticated APIs return 401')
  }
}

// HTTP/HTTPS 서버 + WebSocket 초기화
const certPath = './certs/cert.pem'
const keyPath = './certs/key.pem'

if (existsSync(certPath) && existsSync(keyPath)) {
  const server = createHttpsServer({ cert: readFileSync(certPath), key: readFileSync(keyPath) }, app)
  wss = initializeWebSocket(server, supabase, { writeParticipantCounts: maintenance.run, deps: wsDeps, avatarUrlBases: avatarBases })
  server.listen(PORT, () => {
    console.log(`WSS signaling server listening on wss://localhost:${PORT}`)
  })
} else {
  const server = createHttpServer(app)
  wss = initializeWebSocket(server, supabase, { writeParticipantCounts: maintenance.run, deps: wsDeps, avatarUrlBases: avatarBases })
  server.listen(PORT, () => {
    console.log(`HTTP + WS server listening on port ${PORT}`)
    console.log(`- HTTP API: http://localhost:${PORT}/api`)
    console.log(`- WebSocket: ws://localhost:${PORT}`)
  })
}

// 종료 신호(SIGTERM·SIGINT — fly 문서의 기본값은 SIGINT 뒤 5초 대기, fly.toml에 따로 적지 않았다): 바뀐 관객 PA 믹스를 한 번 쓰고 끝낸다(P2-30, 상한 2초).
// 쓰기는 주 서버만 한다(WS 조립부가 정한다) — 주 서버가 아니면 쓸 것이 없어 바로 끝난다
installShutdown({
  flush: () => (wss ? wsFlushPaMix(wss, PA_SHUTDOWN_FLUSH_MS) : Promise.resolve({ rooms: 0, failed: 0, timedOut: false })),
  hardLimitMs: PA_SHUTDOWN_FLUSH_MS + 1000,
})
