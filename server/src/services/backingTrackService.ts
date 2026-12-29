import { randomUUID } from 'crypto'
import { promises as fsp } from 'fs'
import {
  BACKING_HEAD_BYTES, BACKING_MAX_FRAMES, BACKING_TAIL_BYTES, BACKING_TAIL_RETRY_BYTES, lastOggGranule, readOpusHead, validateBackingOggFile,
} from '../lib/backingOgg'
import { STEM_NAMES, STEM_REF_PREFIX, isSupabaseStorageUrl, stemFormatOf, stemKeyFromRef, type StemName } from '../lib/stemStorage'
import type { StemSeparationRepository, StemSeparationRow } from '../repositories/stemSeparationRepository'
import type { BackingGate, BackingOrigin } from '../signaling/backing'
import { MAX_BACKING_TITLE_LENGTH, truncateCodePoints, type BackingTrack } from '../signaling/protocol'
import type { StorageAdapter } from '../storage/types'
import { ServiceError } from './errors'

/**
 * 합주실 음원(P2-38 S1) — 곡을 방에 넣고(올리기 / 내 음원분리 기록 고르기) 서명 URL을 내주는 업무 로직과 올린 곡의 저장·삭제.
 * 설계: docs/overhaul/backing-track-design.md 1절. HTTP 입출력은 routes/backingTracks.ts, 방 상태는 signaling/backing.ts.
 *
 * 권한: 신원은 JWT(`userId`), 방 안의 연주자인지는 시그널링 메모리(`BackingGate`), 기록 소유는 DB(`stem_separations.user_id`).
 * 클라이언트가 보낸 신원·권한 값은 받지 않는다.
 *
 * 저장소 key: `<환경>/<bootId>/<roomId>/<trackId>/mix.ogg`(논리 버킷 `room-tracks`). 이 서비스는 **자기 환경 접두사 안**의 객체만
 * 지운다 — 삭제 직전에 key를 다시 확인한다(데모 단계라 개발 서버가 운영과 같은 저장소를 볼 수 있다).
 */

/** 서명 URL 수명(초). 앱은 받자마자 내려받고, 만료되면 다시 요청한다(그때마다 연주자 확인) */
export const BACKING_URL_TTL_SEC = 600
/** 매시 청소가 지우는 나이: 메모리가 가리키지 않고 이만큼 지난 객체 */
export const BACKING_ORPHAN_AGE_MS = 2 * 60 * 60 * 1000
export const BACKING_SWEEP_INTERVAL_MS = 60 * 60 * 1000
const UPLOAD_STEM = 'mix'
const UPLOAD_FILE = `${UPLOAD_STEM}.ogg`
const DEFAULT_TITLE = '제목 없음'

export interface BackingStemRepos {
  separations: Pick<StemSeparationRepository, 'findById'>
  /** 현재 저장소의 `audio-stems` */
  storage: StorageAdapter
  /** 예전 Supabase 공개 URL 기록을 읽을 어댑터(없으면 그런 기록은 받지 않는다) */
  legacy: StorageAdapter | null
}

export interface BackingTrackOptions {
  /** 시그널링 입구. WS 서버가 아직 없으면 null(503) */
  gate: () => BackingGate | null
  /** `room-tracks` 어댑터. 없으면(버킷·저장소 미설정) 올리기만 503이고 기록 곡은 된다 */
  storage: StorageAdapter | null
  /** 음원분리 기록(DB + 스템 저장소). 없으면 기록 곡 503 */
  stems: BackingStemRepos | null
  /** 환경 접두사(`resolveRoomTracksEnv`). null이면(운영인데 `ROOM_TRACKS_ENV`가 없거나 틀림) 올리기를 끈다 — 접두사 없이 쓰고 지우지 않는다 */
  env: string | null
  /** 프로세스 id(`newRoomTracksBootId`) */
  bootId: string
  /** 서버 전체에서 동시에 진행하는 올리기 수(기본 `BACKING_MAX_CONCURRENT_UPLOADS` = 1). 넘으면 503 `backing-busy` */
  maxConcurrentUploads?: number
  now?: () => number
}

const fail = (status: number, code: string, error: string) => new ServiceError(status, { success: false, code, error })

const notPerformer = () => fail(403, 'backing-not-performer', '이 합주실에서 엔진을 켠 연주자만 음원을 넣을 수 있습니다.')
const unavailable = () => fail(503, 'backing-unavailable', '음원 기능을 지금 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.')
const unsupported = () => fail(415, 'backing-unsupported-format', '지원하지 않는 음원 형식입니다.')
const tooLong = () => fail(413, 'backing-too-long', '10분보다 긴 곡은 넣을 수 없습니다.')
const sourceNotFound = () => fail(404, 'backing-source-not-found', '음원분리 기록을 찾을 수 없습니다.')

/** 제목 정리: 제어 문자 제거, 앞뒤 공백 제거, 100 코드 유닛(코드 포인트 경계). 비면 기본 문구 */
export function backingTitle(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_TITLE
  // eslint-disable-next-line no-control-regex
  const clean = raw.replace(/[\x00-\x1f\x7f]/g, ' ').trim()
  return truncateCodePoints(clean, MAX_BACKING_TITLE_LENGTH).trim() || DEFAULT_TITLE
}

/**
 * 서버 전체 동시 올리기 수(넘으면 503 `backing-busy`). 저장 단계가 파일 크기의 약 3~4배를 잡는다: 우리가 읽은 Buffer 하나 + fetch(undici)가
 * 본문을 복사하는 몫(fetch 명세의 복사 — Buffer를 받는 `put`으로는 피할 수 없다). 20 MB 파일 하나에 살아 있는 최대 약 64~80 MB, 둘이면
 * 약 100~115 MB(gc 없이 재면 120 MB까지 — `scripts/measure-backing-upload-memory.ts`). 256 MB VM에서 시그널링과 같이 돌므로 1로 둔다(2였다).
 * 흘려 보내기는 하나 약 26 MB지만 Supabase Storage가 길이 없는(chunked) 본문을 받는지 스테이징에서 사람이 확인한 뒤에 한다
 */
export const BACKING_MAX_CONCURRENT_UPLOADS = 1

/** 올리기를 못 하는 이유(없으면 null) — 시작 로그와 시험용 */
export type BackingUploadsOff = 'no-env' | 'no-storage' | 'public-storage' | null

const STEM_COLUMNS: Record<StemName, keyof StemSeparationRow> = {
  vocals: 'vocals_url', drums: 'drums_url', bass: 'bass_url', piano: 'piano_url', guitar: 'guitar_url', other: 'other_url',
}

export function createBackingTrackService(opts: BackingTrackOptions) {
  const now = opts.now ?? Date.now
  const { env, bootId } = opts
  /**
   * 올린 곡 저장소. 다음이면 쓰지 않는다(올리기만 503, 기록 곡과 시그널링은 그대로):
   * - 환경 접두사가 없다(운영인데 `ROOM_TRACKS_ENV` 미설정) — 접두사 없이 쓰면 청소가 남의 객체를 건드릴 수 있다
   * - 저장소가 없다
   * - 그 저장소가 **공개 URL을 낸다**(s3 드라이버 + 버킷 루트를 가리키는 `S3_PUBLIC_BASE_URL`) — 올린 곡은 방 연주자에게만
   *   10분 서명 URL로 줘야 하는데, 공개 도메인이 있으면 key를 아는 누구나 서명 없이 받는다. 이 코드는 `publicUrl`을 URL로 쓰지 않는다
   */
  const uploadsOff: BackingUploadsOff = env === null ? 'no-env'
    : opts.storage === null ? 'no-storage'
      : opts.storage.publicUrl('probe/mix.ogg') !== null ? 'public-storage' : null
  const storage = uploadsOff === null ? opts.storage : null
  const ownPrefix = `${env}/${bootId}`
  /** 저장소에 닿는가: 시작 청소의 목록 읽기가 실패하면(버킷 없음 등) false — 본문을 받기 전에 503을 낸다. 매시 청소가 성공하면 다시 true */
  let reachable = true
  const maxUploads = opts.maxConcurrentUploads ?? BACKING_MAX_CONCURRENT_UPLOADS
  /** 올리기 자리를 잡은 방(방마다 하나 → 크기가 서버 전체 동시 올리기 수) */
  const uploadingRooms = new Set<string>()
  /** 이 프로세스가 올린 객체 → 올린 시각(ms). 저장소 목록에는 시각이 없어 "2시간 지난" 판정을 여기서 한다 */
  const storedAt = new Map<string, number>()

  const needGate = (): BackingGate => {
    const gate = opts.gate()
    if (!gate) throw unavailable()
    return gate
  }

  /** 올린 곡 객체 하나 삭제. 자기 환경 접두사 밖의 key는 지우지 않는다(throw) */
  async function deleteObject(key: string): Promise<void> {
    if (!storage || env === null) return
    if (!key.startsWith(`${env}/`)) throw new Error(`refusing to delete a room track outside this environment: ${key.slice(0, 80)}`)
    await storage.delete([key])
    storedAt.delete(key)
  }

  async function deleteQuietly(key: string) {
    try {
      await deleteObject(key)
    } catch (err) {
      console.warn(`[BACKING] failed to delete room track ${key}:`, err instanceof Error ? err.message : err)
    }
  }

  /**
   * 서버 시작 때: 자기 환경 접두사 안에서 **bootId가 다른** 객체를 지운다(방 상태가 메모리라 재시작하면 가리키는 방이 없다).
   * 다른 환경 접두사는 목록조차 읽지 않는다. 지운 수를 돌려준다. 실패는 로그만(다음 시작이 다시 한다)
   */
  async function sweepStartup(): Promise<number> {
    if (!storage || env === null) return 0
    try {
      const listed = await storage.list(env)
      reachable = true
      const stale = listed.map(o => o.key).filter(k => k.startsWith(`${env}/`) && !k.startsWith(`${ownPrefix}/`))
      for (let i = 0; i < stale.length; i += 100) await storage.delete(stale.slice(i, i + 100))
      if (stale.length > 0) console.log(`[BACKING] startup sweep removed ${stale.length} room track object(s) left by earlier processes (${env})`)
      return stale.length
    } catch (err) {
      reachable = false
      console.warn('[BACKING] room-tracks storage is not reachable (missing bucket?) - uploads return 503 until a sweep succeeds:', err instanceof Error ? err.message : err)
      return 0
    }
  }

  /**
   * 매시 안전망: 자기 `<환경>/<bootId>/` 안에서 메모리가 가리키지 않고 2시간 지난 객체를 지운다(교체·내리기·방 비움 때 삭제가 실패한 것).
   * 올리는 중인 곡(아직 방에 걸리지 않음)은 방금 올린 것이라 남는다
   */
  async function sweepOrphans(): Promise<number> {
    const gate = opts.gate()
    if (!storage || !gate) return 0
    try {
      const referenced = new Set(gate.referencedUploadKeys())
      const cutoff = now() - BACKING_ORPHAN_AGE_MS
      const listed = await storage.list(ownPrefix)
      reachable = true
      const orphans = listed.map(o => o.key)
        .filter(k => k.startsWith(`${ownPrefix}/`) && !referenced.has(k) && (storedAt.get(k) ?? -Infinity) <= cutoff)
      for (let i = 0; i < orphans.length; i += 100) await storage.delete(orphans.slice(i, i + 100))
      for (const k of orphans) storedAt.delete(k)
      if (orphans.length > 0) console.log(`[BACKING] hourly sweep removed ${orphans.length} orphaned room track object(s)`)
      return orphans.length
    } catch (err) {
      console.warn('[BACKING] hourly sweep failed:', err instanceof Error ? err.message : err)
      return 0
    }
  }

  // ---------- 올리기 ----------

  /** 올리기 전 확인(본문을 받기 전에 부른다): 엔진을 켠 연주자인가 → 저장소가 있고 닿는가 */
  function checkUpload(roomId: string, userId: string): BackingGate {
    const gate = needGate()
    if (!gate.canLoad(roomId, userId)) throw notPerformer()
    if (!storage || !reachable) throw fail(503, 'backing-storage-unavailable', '음원 저장소가 준비되지 않았습니다. 음원분리 기록의 곡은 쓸 수 있습니다.')
    return gate
  }

  /**
   * 올리기 자리를 잡는다: 방마다 하나(둘째는 409 `backing-load-busy`), 서버 전체 `maxUploads`개(넘으면 503 `backing-busy`).
   * 돌려주는 함수가 **이 요청이 잡은 자리**를 푼다 — 한 번만 듣는다(두 번 불러도 그사이 같은 방의 다음 올리기가 잡은 자리를 풀지 않는다).
   * 부른 쪽은 검사·저장이 **다 끝난 뒤에**(클라이언트가 먼저 끊겨도) 푼다. 그래야 서버 전체 상한이 메모리 상한이 된다
   */
  function beginUpload(roomId: string, userId: string): () => void {
    const gate = checkUpload(roomId, userId)
    if (!gate.beginUpload(roomId)) throw fail(409, 'backing-load-busy', '다른 곡을 올리는 중입니다. 잠시 후 다시 시도해 주세요.')
    if (uploadingRooms.size >= maxUploads) {
      gate.endUpload(roomId)
      throw fail(503, 'backing-busy', '지금 서버에서 올리는 곡이 많습니다. 잠시 후 다시 시도해 주세요.')
    }
    uploadingRooms.add(roomId)
    let held = true
    return () => {
      if (!held) return
      held = false
      uploadingRooms.delete(roomId)
      opts.gate()?.endUpload(roomId)
    }
  }

  /**
   * 받은 임시 파일을 검사하고 바이트 그대로 저장한 뒤 방에 건다. `beginUpload`로 잡은 자리를 풀기 전에 부른다.
   * 검사는 파일을 조각으로 읽는다(메모리에 조각 하나). 저장할 때만 파일 전체를 올린다(`StorageAdapter.put`이 Buffer를 받는다) —
   * 검사를 통과한 파일만, 서버 전체 `maxUploads`개까지다. 우리 쪽 복사는 `readFile` 하나뿐이고(검사는 디스크에서 조각으로 — 검사한 버퍼를 따로
   * 들고 있지 않다) 나머지는 fetch 안의 복사다 — 메모리 수치는 `BACKING_MAX_CONCURRENT_UPLOADS` 주석.
   * `aborted`(요청이 끊겼는가)는 검사 앞과 저장 앞에서 본다: 끊긴 요청은 거기서 그만둔다(499). 저장을 시작한 뒤에 끊기면
   * 끝까지 마치고 방에 건다(올린 사람은 WS로 `backing-state`를 받는다) — 그동안 자리는 부른 쪽이 계속 잡고 있다
   */
  async function upload(roomId: string, userId: string, filePath: string, title: unknown, aborted: () => boolean = () => false): Promise<{ trackId: string }> {
    const gate = needGate()
    if (!storage) throw unavailable()
    const gone = () => fail(499, 'backing-upload-aborted', '올리기가 끊겼습니다.')
    if (aborted()) throw gone()
    const checked = await validateBackingOggFile(filePath, BACKING_MAX_FRAMES)
    if (!checked.ok) {
      console.log(`[BACKING] upload rejected in room ${roomId.slice(0, 8)}: ${checked.rule} (${checked.bytes} bytes)`)
      throw checked.verdict === 'too-long' ? tooLong() : unsupported()
    }
    // 검사하는 사이(양보) 요청이 끊겼거나 방을 나갔으면 저장하지 않는다(파일 전체를 메모리에 올리기 전)
    if (aborted()) throw gone()
    if (!gate.canLoad(roomId, userId)) throw fail(409, 'backing-not-performer', '올리는 사이 합주실을 나갔거나 연주를 멈췄습니다.')
    const trackId = randomUUID()
    const key = `${ownPrefix}/${roomId}/${trackId}/${UPLOAD_FILE}`
    storedAt.set(key, now())
    let bytes: number
    try {
      const data = await fsp.readFile(filePath)
      bytes = data.length
      await storage.put(key, data, { contentType: 'audio/ogg' })
    } catch (err) {
      storedAt.delete(key)
      console.error('[BACKING] failed to store an uploaded track:', err instanceof Error ? err.message : err)
      throw fail(503, 'backing-storage-unavailable', '음원을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.')
    }
    const track: BackingTrack = { trackId, title: backingTitle(title), source: 'upload', stems: [UPLOAD_STEM], durationFrames: checked.frames }
    // 저장하는 사이 요청자가 나갔으면 객체를 지우고 409 (설계 1.2절)
    if (!gate.commitLoad(roomId, userId, track, { kind: 'upload', key, bytes })) {
      await deleteQuietly(key)
      throw fail(409, 'backing-not-performer', '올리는 사이 합주실을 나갔거나 연주를 멈췄습니다.')
    }
    return { trackId }
  }

  // ---------- 내 음원분리 기록 ----------

  /** 기록이 요청자 것이고 완료·미만료인가. 남의 기록·없는 기록은 구분하지 않는다(있는지 알려 주지 않는다) */
  function usable(row: StemSeparationRow | null, userId: string): row is StemSeparationRow {
    if (!row || row.user_id !== userId || row.status !== 'completed') return false
    return !row.expires_at || Date.parse(row.expires_at) > now()
  }

  /** DB 참조 → 읽을 저장소와 key. 참조가 가리키는 저장소에서 읽는다(stemSeparationService.signStemRef와 같은 규칙) */
  function locate(ref: string, folder: string): { adapter: StorageAdapter; key: string } | null {
    const { storage: stemStorage, legacy } = opts.stems!
    const key = stemKeyFromRef(ref, folder)
    if (!key) return null
    if (ref.startsWith(STEM_REF_PREFIX)) return { adapter: stemStorage, key }
    if (isSupabaseStorageUrl(ref)) return legacy ? { adapter: legacy, key } : null
    return { adapter: stemStorage, key }
  }

  /** 행에 있는 스템(이름 순서 고정) */
  function stemRefs(row: StemSeparationRow): { name: StemName; ref: string }[] {
    const out: { name: StemName; ref: string }[] = []
    for (const name of STEM_NAMES) {
      const ref = row[STEM_COLUMNS[name]]
      if (typeof ref === 'string' && ref) out.push({ name, ref })
    }
    return out
  }

  /** 스템 하나의 길이(48 kHz 프레임): 머리 512바이트(pre-skip) + 꼬리 70 KB(안 되면 256 KB)의 마지막 페이지 granule. 전체를 받지 않는다 */
  async function stemFrames(adapter: StorageAdapter, key: string, size: number): Promise<number | null> {
    const head = await adapter.getRange(key, 0, Math.min(size, BACKING_HEAD_BYTES) - 1)
    const opus = head && readOpusHead(head)
    if (!opus) return null
    for (const span of [BACKING_TAIL_BYTES, BACKING_TAIL_RETRY_BYTES]) {
      const tail = await adapter.getRange(key, Math.max(0, size - span), size - 1)
      const granule = tail && lastOggGranule(tail)
      if (granule !== null && granule !== undefined) return granule - opus.preSkip
      if (span >= size) break
    }
    return null
  }

  async function fromStems(roomId: string, userId: string, separationId: string): Promise<{ trackId: string }> {
    const gate = needGate()
    if (!gate.canLoad(roomId, userId)) throw notPerformer()
    if (!opts.stems) throw unavailable()
    const row = await opts.stems.separations.findById(separationId)
    if (!usable(row, userId)) throw sourceNotFound()
    const refs = stemRefs(row)
    // 옛 WAV 스템 기록은 받지 않는다(10분 WAV 6개는 전달·메모리 예산 밖)
    if (refs.length === 0 || refs.some(r => stemFormatOf(r.ref) !== 'ogg')) throw unsupported()
    const bytes: Record<string, number> = {}
    let frames: number | null = null
    for (const { name, ref } of refs) {
      const at = locate(ref, row.storage_folder)
      const info = at && await at.adapter.head(at.key)
      if (!at || !info || info.size <= 0) throw unsupported()
      bytes[name] = info.size
      // 길이는 스템 하나로 잰다(같은 원본에서 나온 스템은 길이가 같다)
      if (frames === null) {
        frames = await stemFrames(at.adapter, at.key, info.size)
        if (frames === null || frames <= 0) throw unsupported()
        if (frames > BACKING_MAX_FRAMES) throw tooLong()
      }
    }
    const trackId = randomUUID()
    const track: BackingTrack = { trackId, title: backingTitle(row.original_filename), source: 'stems', stems: refs.map(r => r.name), durationFrames: frames! }
    const origin: BackingOrigin = { kind: 'stems', separationId, ownerUserId: userId, bytes }
    if (!gate.commitLoad(roomId, userId, track, origin)) throw fail(409, 'backing-not-performer', '고르는 사이 합주실을 나갔거나 연주를 멈췄습니다.')
    return { trackId }
  }

  // ---------- 서명 URL ----------

  async function urls(roomId: string, userId: string, trackId: string): Promise<{ stems: { name: string; url: string; bytes: number }[]; expiresAt: string }> {
    const gate = needGate()
    if (!gate.isRoomPerformer(roomId, userId)) throw fail(403, 'backing-not-performer', '이 합주실의 연주자만 음원을 받을 수 있습니다.')
    const notCurrent = () => fail(404, 'backing-stale-track', '그 곡은 지금 합주실의 곡이 아닙니다.')
    const cur = gate.current(roomId)
    if (!cur || cur.track.trackId !== trackId) throw notCurrent()
    const expiresAt = new Date(now() + BACKING_URL_TTL_SEC * 1000).toISOString()
    const { origin } = cur

    if (origin.kind === 'upload') {
      if (!storage) throw unavailable()
      return { stems: [{ name: UPLOAD_STEM, url: await storage.signedGetUrl(origin.key, BACKING_URL_TTL_SEC), bytes: origin.bytes }], expiresAt }
    }

    if (!opts.stems) throw unavailable()
    // 기록이 그사이 만료·삭제됐으면 곡을 내린다(이미 받은 사람은 계속 재생된다)
    const row = await opts.stems.separations.findById(origin.separationId)
    if (!usable(row, origin.ownerUserId)) {
      gate.sourceGone(roomId, trackId, userId)
      throw fail(404, 'backing-source-gone', '곡의 원본(음원분리 기록)이 만료되었거나 삭제되었습니다.')
    }
    const stems: { name: string; url: string; bytes: number }[] = []
    for (const { name, ref } of stemRefs(row)) {
      if (!(name in origin.bytes)) continue
      const at = locate(ref, row.storage_folder)
      if (!at) throw unavailable()
      // 공개 URL로 저장된 기록은 그 URL 그대로(지금 노래방 화면과 같은 노출 수준), 그 밖에는 서명
      const url = /^https?:\/\//i.test(ref) && at.adapter.publicUrl(at.key) !== null ? ref : await at.adapter.signedGetUrl(at.key, BACKING_URL_TTL_SEC)
      stems.push({ name, url, bytes: origin.bytes[name] })
    }
    // 방에 건 뒤 기록의 스템 구성이 바뀌는 일은 없다(행은 한 번 쓰고 지울 뿐) — 그래도 어긋나면 곡을 쓸 수 없다
    if (stems.length !== cur.track.stems.length) {
      gate.sourceGone(roomId, trackId, userId)
      throw fail(404, 'backing-source-gone', '곡의 원본(음원분리 기록)이 바뀌었습니다.')
    }
    // 서명하는 사이 곡이 바뀌었으면 옛 곡의 URL을 내주지 않는다
    if (gate.current(roomId)?.track.trackId !== trackId) throw notCurrent()
    return { stems, expiresAt }
  }

  return { checkUpload, beginUpload, upload, fromStems, urls, deleteObject, sweepStartup, sweepOrphans, env, bootId, hasStorage: storage !== null, uploadsOff, isReachable: () => reachable }
}

export type BackingTrackService = ReturnType<typeof createBackingTrackService>

/** 시작 청소가 실패했을 때 다시 해 보는 간격: 1분부터 두 배씩, 6번(1·2·4·8·16·32분). 그 뒤는 매시 청소가 맡는다 */
export const BACKING_STARTUP_RETRY_MS = 60_000
export const BACKING_STARTUP_RETRIES = 6

/**
 * 시작 청소를 돌리고 매시 안전망을 건다. 시작 청소의 목록 읽기가 실패하면(일시적인 네트워크 오류, 아직 없는 버킷) 올리기가 꺼지는데,
 * 한 시간을 기다리지 않도록 짧은 간격으로 다시 해 본다(성공하면 올리기가 켜진다). 반환: 멈추는 함수(테스트용)
 */
export function scheduleBackingSweeps(service: BackingTrackService, retryBaseMs = BACKING_STARTUP_RETRY_MS, retries = BACKING_STARTUP_RETRIES): () => void {
  if (!service.hasStorage) return () => {}
  let stopped = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  const attempt = async (n: number) => {
    await service.sweepStartup()
    if (stopped || service.isReachable() || n >= retries) return
    retryTimer = setTimeout(() => { void attempt(n + 1) }, retryBaseMs * 2 ** n)
    retryTimer.unref()
  }
  void attempt(0)
  const timer = setInterval(() => { void service.sweepOrphans() }, BACKING_SWEEP_INTERVAL_MS)
  timer.unref()
  return () => {
    stopped = true
    clearTimeout(retryTimer)
    clearInterval(timer)
  }
}
