/**
 * 음원 함께 재생(P2-38) 화면의 표시용 순수 함수 — 시간·누가 무엇을 했는지·준비 상태·상태 글. 데스크톱 연주자 묶음(performerUi)에만 실린다.
 * 계약: docs/overhaul/backing-track-design.md 3.4절(준비)·4절(화면).
 */
import { BACKING_RATE, type BackingBy, type BackingReadyStatus, type BackingStatus, type BackingUpload } from '../../../../native/backingLogic'
import type { BackingStemName } from '../../../../native/engineApi'

/** 트랙 프레임(48 kHz) → `m:ss` */
export function backingTime(frames: number): string {
  const sec = Math.max(0, Math.floor(frames / BACKING_RATE))
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

export const BACKING_STEM_LABELS: Record<BackingStemName, string> = {
  vocals: '보컬',
  drums: '드럼',
  bass: '베이스',
  piano: '피아노',
  guitar: '기타',
  other: '그 외',
  mix: '전체',
}

const ACTIONS: Record<string, string> = {
  load: '곡을 넣음',
  play: '재생함',
  pause: '일시정지함',
  seek: '위치를 옮김',
  stem: '트랙을 켜거나 끔',
  unload: '곡을 내림',
}

/** 마지막 조작 한 줄("서연님이 재생함"). 서버가 스스로 한 일(기준 이탈·원본 없음)은 따로 안내하므로 null */
export function backingByText(by: BackingBy, selfId: string | null): string | null {
  if (by.action === 'ended') return '곡이 끝났습니다'
  const did = ACTIONS[by.action]
  if (!did || by.reason) return null
  return by.clientId && by.clientId === selfId ? `내가 ${did}` : `${by.nickname || '연주자'}님이 ${did}`
}

export interface BackingReadiness {
  ready: number
  total: number
  /** 아직 준비되지 않은 사람들("받는 중: 하린 · 앱 업데이트 필요: 민재"). 모두 준비됐으면 null */
  waiting: string | null
}

/**
 * 준비 상태. `performers`는 연주자 전원(나 포함), `silent`는 준비를 한 번도 알리지 않은 연주자(음원을 모르는 옛 앱).
 * 기다리지 않고 재생하므로(설계 3.4절) 막지 않고 누가 아직인지만 보인다
 */
export function backingReadiness(
  ready: Record<string, BackingReadyStatus>,
  performers: { id: string; name: string }[],
  silent: readonly string[],
): BackingReadiness {
  const groups: Record<'loading' | 'error' | 'old', string[]> = { loading: [], error: [], old: [] }
  let done = 0
  for (const p of performers) {
    const status = ready[p.id]
    if (status === 'ready') done++
    else if (status === 'error') groups.error.push(p.name)
    else if (silent.includes(p.id)) groups.old.push(p.name)
    else groups.loading.push(p.name)
  }
  const parts = [
    groups.loading.length ? `받는 중: ${groups.loading.join(', ')}` : '',
    groups.error.length ? `받지 못함: ${groups.error.join(', ')}` : '',
    groups.old.length ? `앱 업데이트 필요: ${groups.old.join(', ')}` : '',
  ].filter(Boolean)
  return { ready: done, total: performers.length, waiting: parts.length ? parts.join(' · ') : null }
}

/** 재생 시간 자리에 대신 보일 짧은 상태 글(없으면 시간을 보인다) */
export function backingStatusLabel(status: BackingStatus, loadProgress: number): string | null {
  switch (status) {
    case 'downloading':
      return `받는 중 ${Math.round(loadProgress * 100)}%`
    case 'waiting-sync':
      return '맞추는 중'
    case 'error':
      return '받지 못함'
    default:
      return null
  }
}

/** 곡을 넣는 단계의 글("변환 중 42%") */
export function backingUploadLabel(upload: BackingUpload): string {
  const pct = upload.progress === null ? '' : ` ${Math.round(upload.progress * 100)}%`
  switch (upload.phase) {
    case 'checking':
      return '파일 확인 중'
    case 'confirming':
      return '확인이 필요합니다'
    case 'converting':
      return `변환 중${pct}`
    case 'uploading':
      return '올리는 중'
    case 'choosing':
      return '곡을 넣는 중'
  }
}

/** 기록의 날짜("12. 3.") */
export function backingDate(iso: string): string {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? '' : new Date(t).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })
}

/** 화면 어디에나 같은 글로 보이는 헤드폰 안내(설계 4절) */
export const BACKING_HEADPHONE_HINT = '헤드폰으로 들으세요. 스피커로 들으면 음원이 마이크로 들어가 다른 사람·관람자·녹음에 섞입니다.'

/** 고를 수 있는 파일(엔진이 여는 형식 — 설계 1.5절) */
export const BACKING_FILE_ACCEPT = 'audio/*,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus'
