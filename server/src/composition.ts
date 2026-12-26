import type { SupabaseClient } from '@supabase/supabase-js'
import { readSupabaseConfig, type SupabaseConfig } from './lib/supabase'
import { createUploads, readUploadsConfig, type Uploads, type UploadsConfig } from './lib/uploads'
import { createRoomRepository } from './repositories/roomRepository'
import { createSupabaseSubscriptionRepository, createUnavailableSubscriptionRepository } from './repositories/subscriptionRepository'
import { createSupabasePaymentOrderRepository, createUnavailablePaymentOrderRepository } from './repositories/paymentOrderRepository'
import { createPostRepository, type PostRepository } from './repositories/postRepository'
import { createStemSeparationRepository } from './repositories/stemSeparationRepository'
import { createRoomService, type RoomService } from './services/roomService'
import { SubscriptionService } from './services/subscriptionService'
import { PaymentService, readPaymentConfig, type PaymentConfig } from './services/paymentService'
import { PaymentOrderService } from './services/paymentOrderService'
import { StemSeparationService, stemReposFor, stemUrlTtlSec } from './services/stemSeparationService'
import { createStemEncoder, readStemEncodingConfig, type StemEncodingConfig } from './services/stemEncoder'
import { readDemucsConfig, type DemucsConfig } from './services/demucsProvider'
import { readOmrConfig, type OmrConfig } from './services/omrService'
import { supabaseProfilePhotoMetadata, type ProfilePhotoMetadata } from './services/profilePhotoService'
import { createBackingTrackService, type BackingTrackService } from './services/backingTrackService'
import type { BackingGate } from './signaling/backing'
import { newRoomTracksBootId, type RoomTracksEnv } from './lib/roomTracksEnv'
import { getDefaultStorage } from './storage/config'
import { createSupabaseStorageAdapter } from './storage/supabaseAdapter'
import type { StorageAdapter } from './storage/types'
import { createHttpAuth, supabaseTokenVerifier, type HttpAuth, type TokenVerifier } from './lib/auth'

/**
 * 서버가 모듈 밖에서 읽는 환경변수 묶음 (#307 10번). 각 모듈의 read…Config(env)를 여기서 한 번 부른다 —
 * 모듈이 import될 때 값이 굳지 않는다. 변수 목록은 server/.env.example과 맞춘다.
 * (이미 env를 인자로 받는 판정 함수 — resolveRoomTracksEnv·shouldRunMaintenance·readStorageConfig·resolveOpsToken 등 — 는 그대로 둔다)
 */
export interface ServerConfig {
  /** SUPABASE_URL·SUPABASE_SERVICE_KEY */
  supabase: SupabaseConfig
  /** UPLOAD_DIR */
  uploads: UploadsConfig
  /** TOSS_PAYMENTS_SECRET_KEY (읽는 곳만 옮겼다 — 결제 로직 불변) */
  payment: PaymentConfig
  /** STEM_FORMAT·STEM_OPUS_*·STEM_ENCODE_*·FFMPEG_PATH */
  stemEncoding: StemEncodingConfig
  /** DEMUCS_PROVIDER·HF_SPACE_URL·REPLICATE_API_TOKEN·PYTHON_PATH */
  demucs: DemucsConfig
  /** AUDIVERIS_BAT·JAVA_HOME */
  omr: OmrConfig
}

export function readServerConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  return {
    supabase: readSupabaseConfig(env),
    uploads: readUploadsConfig(env),
    payment: readPaymentConfig(env),
    stemEncoding: readStemEncodingConfig(env),
    demucs: readDemucsConfig(env),
    omr: readOmrConfig(env),
  }
}

/**
 * 조립 한 곳(#307 5번): 운영에서 어떤 서비스가 어떤 저장소를 쓰는지는 이 파일만 보면 된다.
 * index.ts가 한 번 만들어 HTTP 앱·주기 작업에 같은 객체를 넘기고, 테스트는 바꿀 것만 overrides로 넘긴다.
 * DI 컨테이너가 아니라 평범한 함수다(설계 4.3절).
 */
export interface AppServices {
  /** JWT → 검증된 계정 { userId, photoUrl }(P2-32 — HTTP는 userId만 쓴다). 기본: supabaseTokenVerifier(supabase) — WS(signaling/supabaseDeps)와 같은 검증기. 테스트는 가짜를 넘긴다 */
  verifyToken: TokenVerifier
  /** HTTP 인증(requireAuth 등). 기본: verifyToken으로 만든다 */
  auth: HttpAuth
  /** 결제/구독. Supabase 미설정이면 모든 결제 API가 503 (메모리 폴백 없음) */
  subscriptionService: SubscriptionService
  /** 결제 주문. Supabase 미설정이면 주문 API가 503 */
  paymentOrderService: PaymentOrderService
  /** 방 생성/비밀번호 */
  roomService: RoomService
  /** 음원분리 기록 저장·조회·삭제 */
  stemSeparation: StemSeparationService
  /** 게시글 쓰기 저장소 (null이면 쓰기 503) */
  postRepository: PostRepository | null
  /** 게시글 이미지 저장소: STORAGE_DRIVER 설정의 post-images */
  imageStorage: StorageAdapter | null
  /** 예전 Supabase 이미지 원본 확인용: Supabase post-images */
  legacyImageStorage: StorageAdapter | null
  /** 프로필 사진 저장소: STORAGE_DRIVER 설정의 avatars (P2-12) */
  avatarStorage: StorageAdapter | null
  /** 프로필 사진 URL 기록(auth app_metadata) */
  profilePhotoMetadata: ProfilePhotoMetadata | null
  /** 악보·음원 업로드 디렉터리(UPLOAD_DIR)와 소유자 기록 */
  uploads: Uploads
  /** 악보·음원 변환 설정 (음원 분리 provider, Audiveris) */
  musicConfig: { demucs: DemucsConfig; omr: OmrConfig }
}

/**
 * 운영 기본 서비스를 만든다. overrides에 값이 있는(undefined가 아닌) 항목은 그것을 쓰고 만들지 않는다 —
 * null도 "없음"으로 그대로 쓴다. 주문 서비스는 (넘겨받았든 만들었든) 같은 구독 서비스를 쓴다.
 * supabase는 기본값이 없다: 운영은 index.ts처럼 createSupabaseAdmin(config.supabase)의 결과를 넘기고,
 * Supabase 없이 돌리려면(테스트) null을 직접 넘긴다. 빠뜨리면(undefined) 조용히 "백엔드 없음"이 되지 않게 바로 던진다.
 */
export function createServices(
  overrides: Partial<AppServices>,
  supabase: SupabaseClient | null,
  config?: ServerConfig,
): AppServices {
  if (supabase === undefined) {
    throw new Error('createServices: supabase is required (pass createSupabaseAdmin(...) in production, or null for no backend)')
  }
  // env는 만들어야 할 항목이 있을 때만, 한 번 읽는다(index.ts는 시작할 때 읽은 것을 넘긴다)
  const cfg = (): ServerConfig => (config ??= readServerConfig())
  const pick = <K extends keyof AppServices>(key: K, build: () => AppServices[K]): AppServices[K] => {
    const v = overrides[key]
    return v !== undefined ? (v as AppServices[K]) : build()
  }
  const verifyToken = pick('verifyToken', () => supabaseTokenVerifier(supabase))
  const subscriptionService = pick('subscriptionService', () => new SubscriptionService(
    supabase ? createSupabaseSubscriptionRepository(supabase) : createUnavailableSubscriptionRepository(),
    new PaymentService(cfg().payment),
  ))
  return {
    verifyToken,
    auth: pick('auth', () => createHttpAuth(verifyToken)),
    subscriptionService,
    paymentOrderService: pick('paymentOrderService', () => new PaymentOrderService(
      supabase ? createSupabasePaymentOrderRepository(supabase) : createUnavailablePaymentOrderRepository(),
      subscriptionService,
    )),
    roomService: pick('roomService', () => createRoomService(supabase ? createRoomRepository(supabase) : null)),
    stemSeparation: pick('stemSeparation', () => new StemSeparationService(
      supabase ? stemReposFor(supabase) : null,
      () => new Date(),
      stemUrlTtlSec(),
      createStemEncoder(cfg().stemEncoding),
    )),
    postRepository: pick('postRepository', () => (supabase ? createPostRepository(supabase) : null)),
    imageStorage: pick('imageStorage', () => getDefaultStorage('post-images', supabase)),
    legacyImageStorage: pick('legacyImageStorage', () => (supabase ? createSupabaseStorageAdapter(supabase, 'post-images') : null)),
    avatarStorage: pick('avatarStorage', () => getDefaultStorage('avatars', supabase)),
    profilePhotoMetadata: pick('profilePhotoMetadata', () => (supabase ? supabaseProfilePhotoMetadata(supabase) : null)),
    uploads: pick('uploads', () => createUploads(cfg().uploads)),
    musicConfig: pick('musicConfig', () => ({ demucs: cfg().demucs, omr: cfg().omr })),
  }
}

/** 저장소가 없으면(버킷 미준비 포함) null — 합주실 음원 올리기만 503이 된다 */
function optionalStorage(bucket: 'room-tracks' | 'audio-stems', supabase: SupabaseClient | null): StorageAdapter | null {
  try {
    return getDefaultStorage(bucket, supabase)
  } catch (err) {
    console.warn(`[BACKING] storage for ${bucket} is not available:`, err instanceof Error ? err.message : err)
    return null
  }
}

/**
 * 합주실 음원(P2-38): 올린 곡은 `room-tracks/<환경>/<bootId>/…`에 둔다.
 * gate는 WS 서버가 생긴 뒤부터 값을 돌려준다(index.ts가 늦게 묶는다).
 * roomTracksEnv는 index.ts가 시작할 때 한 번 읽어(resolveRoomTracksEnv) 넘긴다 — 시작 경고도 거기서 낸다.
 */
export function createBackingTracks(
  gate: () => BackingGate | null,
  roomTracksEnv: RoomTracksEnv,
  supabase: SupabaseClient | null,
): BackingTrackService {
  const stemStorage = optionalStorage('audio-stems', supabase)
  return createBackingTrackService({
    gate,
    storage: optionalStorage('room-tracks', supabase),
    stems: supabase && stemStorage
      ? { separations: createStemSeparationRepository(supabase), storage: stemStorage, legacy: createSupabaseStorageAdapter(supabase, 'audio-stems') }
      : null,
    env: roomTracksEnv.env,
    bootId: newRoomTracksBootId(),
  })
}
