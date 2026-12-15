import 'dotenv/config'

import { createServer as createHttpServer } from 'http'
import { createServer as createHttpsServer } from 'https'
import { readFileSync, existsSync } from 'fs'
import { createApp } from './app'
import { supabaseAdmin as supabase } from './lib/supabase'
import type { WebSocketServer } from 'ws'
import { initializeWebSocket, wsActivity, wsBacking } from './services/wsService'
import { scheduleCleanup } from './services/cleanupService'
import { getDefaultSubscriptionService, scheduleSubscriptionJobs } from './services/subscriptionService'
import { createDefaultPaymentOrderService, scheduleOrderJobs } from './services/paymentOrderService'
import { createRoomRepository } from './repositories/roomRepository'
import { requirePublicApiUrl } from './lib/securityConfig'
import { shouldRunMaintenance } from './lib/maintenanceMode'
import { newRoomTracksBootId, resolveRoomTracksEnv } from './lib/roomTracksEnv'
import { createBackingTrackService, scheduleBackingSweeps } from './services/backingTrackService'
import { createStemSeparationRepository } from './repositories/stemSeparationRepository'
import { createSupabaseStorageAdapter } from './storage/supabaseAdapter'
import { getDefaultStorage } from './storage/config'
import type { StorageAdapter } from './storage/types'

// 운영에서 PUBLIC_API_URL이 없으면 여기서 실패한다 (게시글 이미지 URL이 상대 경로로 저장되는 것을 막음)
requirePublicApiUrl()

// 합주실 음원(P2-38)의 저장 접두사. 운영에서 ROOM_TRACKS_ENV가 없어도 서버는 뜬다 — 올리기만 꺼진다(아래에서 경고 한 번)
const roomTracksEnv = resolveRoomTracksEnv()

const PORT = Number(process.env.PORT || 8080)

// 운영 집계(GET /api/ops/activity, P1-17①)는 아래에서 WS 서버를 만든 뒤부터 값을 돌려준다
let wss: WebSocketServer | null = null

// 합주실 음원(P2-38): 올린 곡은 `room-tracks/<환경>/<bootId>/…`에 둔다. 저장소가 없으면(버킷 미준비 포함) 올리기만 503이다
const optionalStorage = (bucket: 'room-tracks' | 'audio-stems'): StorageAdapter | null => {
  try {
    return getDefaultStorage(bucket)
  } catch (err) {
    console.warn(`[BACKING] storage for ${bucket} is not available:`, err instanceof Error ? err.message : err)
    return null
  }
}
const stemStorage = optionalStorage('audio-stems')
const backingTracks = createBackingTrackService({
  gate: () => (wss ? wsBacking(wss) : null),
  storage: optionalStorage('room-tracks'),
  stems: supabase && stemStorage
    ? { separations: createStemSeparationRepository(supabase), storage: stemStorage, legacy: createSupabaseStorageAdapter(supabase, 'audio-stems') }
    : null,
  env: roomTracksEnv.env,
  bootId: newRoomTracksBootId(),
})
// 올리기를 못 하는 설정이면 시작할 때 한 번만 알린다. 서버·기록 곡·시그널링은 그대로 돈다
if (backingTracks.uploadsOff === 'no-env') console.warn(roomTracksEnv.warning)
else if (backingTracks.uploadsOff === 'no-storage') console.warn('[BACKING] room-tracks storage is not configured - room backing-track uploads are disabled (503); history tracks still work')
else if (backingTracks.uploadsOff === 'public-storage') {
  console.warn('[BACKING] S3_PUBLIC_BASE_URL makes the room-tracks/ prefix publicly readable - room backing-track uploads are disabled (503). '
    + 'Point the public domain at the post-images/ prefix only (docs/overhaul/storage.md); history tracks still work')
} else console.log(`[BACKING] room tracks: env "${roomTracksEnv.env}", upload storage ready`)
// 시작 청소(자기 환경 접두사의 옛 프로세스 객체)와 매시 안전망. 환경 접두사로 갈라 두었으므로 주 서버가 아니어도 자기 것은 자기가 치운다
scheduleBackingSweeps(backingTracks)

const app = createApp({ activity: () => (wss ? wsActivity(wss) : null), backingTracks })
/** 시그널링에 넘길 음원 삭제 함수: 자기 환경 접두사에 묶여 있다(서비스가 key를 다시 확인한다) */
const backingDeps = { deleteRoomTrack: (key: string) => backingTracks.deleteObject(key) }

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
    scheduleSubscriptionJobs()
    scheduleOrderJobs(createDefaultPaymentOrderService(getDefaultSubscriptionService()))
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
  wss = initializeWebSocket(server, supabase, { writeParticipantCounts: maintenance.run, deps: backingDeps })
  server.listen(PORT, () => {
    console.log(`WSS signaling server listening on wss://localhost:${PORT}`)
  })
} else {
  const server = createHttpServer(app)
  wss = initializeWebSocket(server, supabase, { writeParticipantCounts: maintenance.run, deps: backingDeps })
  server.listen(PORT, () => {
    console.log(`HTTP + WS server listening on port ${PORT}`)
    console.log(`- HTTP API: http://localhost:${PORT}/api`)
    console.log(`- WebSocket: ws://localhost:${PORT}`)
  })
}
