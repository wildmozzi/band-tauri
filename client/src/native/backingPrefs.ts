/**
 * 내 음원 음량(전체·뮤트·트랙별) 저장값 — 로컬 전용, 사용자별. 트랙별 음량은 스템 이름으로 기억해 곡이 바뀌어도 같은 이름이면 이어진다
 * (backing-track-design.md 4절). 저장소가 막혔거나 깨졌으면 기본값으로 동작한다.
 */
import type { BackingStemName } from './engineApi'
import { BACKING_STEMS } from './backingLogic'

export interface BackingGain {
  /** 0..1 */
  gain: number
  muted: boolean
  /** 적지 않은 트랙은 1 */
  stems: Partial<Record<BackingStemName, number>>
}

export const DEFAULT_BACKING_GAIN: BackingGain = { gain: 1, muted: false, stems: {} }

export const backingGainKey = (userId: string | null): string => `band.backingGain.${userId || 'guest'}`

const clamp = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1)

export function normalizeBackingGain(v: unknown): BackingGain {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const raw = (o.stems && typeof o.stems === 'object' ? o.stems : {}) as Record<string, unknown>
  const stems: BackingGain['stems'] = {}
  for (const name of BACKING_STEMS) if (name in raw) stems[name] = clamp(raw[name])
  return { gain: clamp(o.gain), muted: o.muted === true, stems }
}

export function loadBackingGain(userId: string | null): BackingGain {
  try {
    return normalizeBackingGain(JSON.parse(window.localStorage.getItem(backingGainKey(userId)) ?? 'null'))
  } catch {
    return DEFAULT_BACKING_GAIN
  }
}

export function saveBackingGain(userId: string | null, gain: BackingGain): void {
  try {
    window.localStorage.setItem(backingGainKey(userId), JSON.stringify(gain))
  } catch {
    // 저장하지 못해도 이번 실행에는 그대로 쓴다
  }
}
