/**
 * 음원 함께 재생(P2-38)의 순수 로직 — 서버 메시지 해석, 서버 상태 → 엔진 계획, 엔진 통계와의 비교, 화면 상태.
 * 계약: docs/overhaul/backing-track-design.md 3절(타입의 기준은 server/src/signaling/protocol.ts). 스레드·I/O·타이머 없음.
 */
import type { BackingAction, BackingConvertWarning, BackingStats, BackingStemName, BackingTransport } from './engineApi'
import type { BackingGain } from './backingPrefs'

/** 엔진이 아는 스템 이름(engine `STEM_NAMES` 순서) */
export const BACKING_STEMS: readonly BackingStemName[] = ['vocals', 'drums', 'bass', 'piano', 'guitar', 'other', 'mix']
/** 트랙 프레임 레이트(서버·엔진 공통) */
export const BACKING_RATE = 48_000

export type BackingReadyStatus = 'loading' | 'ready' | 'error'

export interface BackingTrack {
  trackId: string
  title: string
  source: 'stems' | 'upload'
  stems: BackingStemName[]
  durationFrames: number
}

/** 서버가 준 재생 계획. 멈춰 있으면 `startUs`·`refPeerId`는 null */
export interface BackingServerTransport {
  playing: boolean
  posFrames: number
  startUs: number | null
  refPeerId: string | null
}

/** 마지막 조작(서버가 만든 값) */
export interface BackingBy {
  clientId: string
  nickname: string
  action: string
  reason?: string
  at: number
}

export interface BackingServerState {
  seq: number
  track: BackingTrack | null
  transport: BackingServerTransport
  stemsOn: Partial<Record<BackingStemName, boolean>>
  by: BackingBy
  ready: Record<string, BackingReadyStatus>
}

/** 내 엔진에 곡을 싣는 상태 */
export interface BackingLoad {
  status: 'none' | BackingReadyStatus
  /** 내려받은 비율 0..1 */
  progress: number
  /** 엔진이 잰 곡 길이(준비된 뒤). 막대·이동 한도는 이 값으로 */
  durationFrames: number | null
}

export type BackingOp = BackingAction | 'stem' | 'unload'

/** 화면이 보는 전부. 연주 세션 상태(`PerformState.backing`)로 나가 방 스토어에 미러된다 */
export interface BackingView {
  /** 서버가 돌려준 마지막 상태. 아직 없으면 null(한 번도 곡을 넣지 않은 방) */
  server: BackingServerState | null
  load: BackingLoad
  /** 보냈고 아직 서버 답이 없는 내 조작 */
  pending: BackingOp | null
  /** 내가 곡을 넣는 중(없으면 null) */
  upload: BackingUpload | null
  /** 내 음량(나만) */
  gain: BackingGain
  error: { code: string; message: string } | null
}

/**
 * 곡을 넣는 단계: 파일 확인 → (품질 경고가 있으면 답을 기다림 `confirming`) → 변환 → 올리기, 또는 기록 고르기.
 * progress는 0..1(모르면 null), `name`은 고른 파일 이름, `warning`은 `confirming`일 때 물을 경고
 */
export interface BackingUpload {
  phase: 'checking' | 'confirming' | 'converting' | 'uploading' | 'choosing'
  progress: number | null
  name?: string
  warning?: BackingConvertWarning
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isFrames = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const isStem = (v: unknown): v is BackingStemName => BACKING_STEMS.includes(v as BackingStemName)

function parseReady(v: unknown): Record<string, BackingReadyStatus> {
  const out: Record<string, BackingReadyStatus> = {}
  if (!isObject(v)) return out
  for (const [id, s] of Object.entries(v)) if (s === 'loading' || s === 'ready' || s === 'error') out[id] = s
  return out
}

/** `backing-state` 본문. 모양이 틀리면 null(무시한다 — 틀린 상태를 엔진에 넣지 않는다) */
export function parseBackingState(p: Record<string, unknown>): BackingServerState | null {
  const { seq, track, transport: t, by } = p
  if (!isFrames(seq) || !isObject(t) || !isObject(by) || typeof t.playing !== 'boolean' || !isFrames(t.posFrames)) return null
  // 재생이면 시작 시각과 기준이 꼭 있다
  if (t.playing && (!isFrames(t.startUs) || typeof t.refPeerId !== 'string')) return null
  let parsed: BackingTrack | null = null
  if (track !== null) {
    if (!isObject(track) || typeof track.trackId !== 'string' || !isFrames(track.durationFrames) || !Array.isArray(track.stems)) return null
    parsed = {
      trackId: track.trackId,
      title: typeof track.title === 'string' ? track.title : '',
      source: track.source === 'upload' ? 'upload' : 'stems',
      stems: track.stems.filter(isStem),
      durationFrames: track.durationFrames,
    }
  }
  const stemsOn: BackingServerState['stemsOn'] = {}
  if (isObject(p.stemsOn)) for (const [name, on] of Object.entries(p.stemsOn)) if (isStem(name)) stemsOn[name] = on !== false
  return {
    seq,
    track: parsed,
    transport: t.playing
      ? { playing: true, posFrames: t.posFrames, startUs: t.startUs as number, refPeerId: t.refPeerId as string }
      : { playing: false, posFrames: t.posFrames, startUs: null, refPeerId: null },
    stemsOn,
    by: {
      clientId: typeof by.clientId === 'string' ? by.clientId : '',
      nickname: typeof by.nickname === 'string' ? by.nickname : '',
      action: typeof by.action === 'string' ? by.action : '',
      ...(typeof by.reason === 'string' ? { reason: by.reason } : {}),
      at: typeof by.at === 'number' ? by.at : 0,
    },
    ready: parseReady(p.ready),
  }
}

export function parseBackingReady(p: Record<string, unknown>): { trackId: string; ready: Record<string, BackingReadyStatus> } | null {
  return typeof p.trackId === 'string' && isObject(p.ready) ? { trackId: p.trackId, ready: parseReady(p.ready) } : null
}

/** 서버 계획 → 엔진 계획. 기준이 나면 엔진에는 null(내 시계)로 넘긴다(설계 3.2절) */
export function engineTransportOf(t: BackingServerTransport, selfId: string | null): BackingTransport {
  if (!t.playing) return { playing: false, posFrames: t.posFrames }
  return { playing: true, posFrames: t.posFrames, startUs: t.startUs, refPeerId: t.refPeerId === selfId ? null : t.refPeerId }
}

/**
 * 엔진이 이 서버 계획을 따르고 있는가(N1). 통계의 `posFrames`·`startUs`·`refPeerId`는 **계획 값**이지만 `playing`은 **지금 상태**라
 * (곡 끝이면 계획이 재생이어도 false) 비교에 쓰지 않는다 — 계획이 재생인지는 `startUs`가 있는지로 안다. 엔진은 위치를 곡 길이로 자른다
 */
export function followsServerPlan(stats: BackingStats, s: BackingServerState, selfId: string | null): boolean {
  if (stats.trackId !== s.track?.trackId) return false
  const want = engineTransportOf(s.transport, selfId)
  return (
    stats.posFrames === Math.min(want.posFrames, stats.durationFrames) &&
    stats.startUs === (want.startUs ?? null) &&
    stats.refPeerId === (want.refPeerId ?? null)
  )
}

export type BackingStatus =
  | 'empty' | 'converting' | 'uploading' | 'downloading' | 'ready' | 'playing' | 'paused' | 'ended' | 'waiting-sync' | 'error'

/** 화면 상태 하나(설계 4절 `data-status`). 지금 곡의 상태가 먼저고, 곡이 없을 때만 올리기 단계를 보인다 */
export function backingStatusOf(view: BackingView | null, stats: BackingStats | null): BackingStatus {
  const track = view?.server?.track
  if (!view || !track) {
    if (!view?.upload) return 'empty'
    return view.upload.phase === 'uploading' || view.upload.phase === 'choosing' ? 'uploading' : 'converting'
  }
  if (view.load.status === 'error') return 'error'
  if (view.load.status !== 'ready' || stats?.trackId !== track.trackId) return 'downloading'
  if (stats.state === 'playing' && !stats.synced) return 'waiting-sync'
  return stats.state
}
