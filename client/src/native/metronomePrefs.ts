/**
 * 내 클릭 설정 저장값(로컬 전용 — 각자 취향): 볼륨·뮤트(PR #36 L5)와 클릭 소리·첫 박 강조(P2-31). 방을 다시 들어와도·앱을 다시 켜도
 * 유지하고, 앱 시작·로그인 사용자 변경 때 화면과 엔진에 한 번 밀어 넣어 둘이 어긋나지 않게 한다.
 *
 * 데스크톱 앱에서만 쓴다: RoomProvider(앱 전역, 첫 화면 묶음)는 이 모듈을 `isNativeApp()`일 때 동적 import만 한다(PR #296 리뷰 M-1 —
 * 웹 관람자가 받지 않게). 값으로 정적 import하면 첫 화면 묶음에 다시 실린다(nativeSplit.test, e2e bundle-budget).
 */
import { engineErrorMessage, engineSetMetronomeGain, engineSetMetronomeSound, type MetronomeClickSound } from './engineApi'

/** 엔진 클릭 볼륨 기본값(engine_set_metronome_gain) */
export const DEFAULT_METRONOME_VOLUME = 0.8

/** localStorage 부분집합(테스트 주입용) */
export type MetronomePrefsStorage = Pick<Storage, 'getItem' | 'setItem'>

/** 내 클릭 볼륨·뮤트 */
export interface MetronomeGainPrefs {
  volume: number
  muted: boolean
}

/** 내 클릭 소리·첫 박 강조 */
export interface MetronomeSoundPrefs {
  sound: MetronomeClickSound
  /** 마디 첫 박(과 /8 묶음 첫 박)을 다른 소리로 강조한다. 끄면 모든 박이 같다 */
  accent: boolean
}

/** 화면 상태(`RoomSessionStore`의 local)에 넣는 모양 */
export interface MetronomeLocalPatch {
  metronomeVolume?: number
  metronomeMuted?: boolean
  metronomeSound?: MetronomeClickSound
  metronomeAccent?: boolean
}

const METRONOME_GAIN_KEY_PREFIX = 'band.metronomeGain.'
const METRONOME_SOUND_KEY_PREFIX = 'band.metronomeSound.'

/** 사용자별 저장 키. 로그인 전이면 'guest' */
export function metronomeGainKey(userId: string | null | undefined): string {
  return METRONOME_GAIN_KEY_PREFIX + (userId || 'guest')
}

/** 사용자별 저장 키. 로그인 전이면 'guest' */
export function metronomeSoundKey(userId: string | null | undefined): string {
  return METRONOME_SOUND_KEY_PREFIX + (userId || 'guest')
}

export function defaultMetronomeGainPrefs(): MetronomeGainPrefs {
  return { volume: DEFAULT_METRONOME_VOLUME, muted: false }
}

export function defaultMetronomeSoundPrefs(): MetronomeSoundPrefs {
  return { sound: 'beep', accent: true }
}

/** UI 슬라이더 범위(0..1)로 자른다. 숫자가 아니면 기본값 */
export function clampMetronomeVolume(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_METRONOME_VOLUME
  return Math.max(0, Math.min(1, v))
}

const CLICK_SOUNDS: readonly MetronomeClickSound[] = ['beep', 'wood', 'rim']

function parseClickSound(v: unknown): MetronomeClickSound {
  return CLICK_SOUNDS.includes(v as MetronomeClickSound) ? (v as MetronomeClickSound) : 'beep'
}

/** 저장된 JSON 객체 읽기. 저장소가 없거나(프라이빗 모드 등) 비었거나 깨졌으면 null */
function readObject(storage: MetronomePrefsStorage | null, key: string): Record<string, unknown> | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(key)
    const v = raw ? (JSON.parse(raw) as unknown) : null
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** 저장. 실패(용량·차단)는 무시하고 false */
function writeObject(storage: MetronomePrefsStorage | null, key: string, value: object): boolean {
  if (!storage) return false
  try {
    storage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

/** 볼륨 저장값 읽기. 저장소가 없거나 깨졌으면 기본값 — 실패해도 동작한다 */
export function loadMetronomeGain(storage: MetronomePrefsStorage | null, userId: string | null | undefined): MetronomeGainPrefs {
  const v = readObject(storage, metronomeGainKey(userId))
  return v ? { volume: clampMetronomeVolume(v.volume), muted: v.muted === true } : defaultMetronomeGainPrefs()
}

export function saveMetronomeGain(storage: MetronomePrefsStorage | null, userId: string | null | undefined, prefs: MetronomeGainPrefs): boolean {
  return writeObject(storage, metronomeGainKey(userId), { volume: clampMetronomeVolume(prefs.volume), muted: prefs.muted === true })
}

/** 소리 저장값 읽기. 저장소가 없거나 깨졌으면 기본값(삐, 강조 켬) */
export function loadMetronomeSound(storage: MetronomePrefsStorage | null, userId: string | null | undefined): MetronomeSoundPrefs {
  const v = readObject(storage, metronomeSoundKey(userId))
  return v ? { sound: parseClickSound(v.sound), accent: v.accent !== false } : defaultMetronomeSoundPrefs()
}

export function saveMetronomeSound(storage: MetronomePrefsStorage | null, userId: string | null | undefined, prefs: MetronomeSoundPrefs): boolean {
  return writeObject(storage, metronomeSoundKey(userId), { sound: parseClickSound(prefs.sound), accent: prefs.accent !== false })
}

/** 브라우저 localStorage. 접근이 막힌 환경이면 null */
export function browserMetronomePrefsStorage(): MetronomePrefsStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

// 엔진 제어값은 엔진 재시작 간에도 유지되므로 연주 중이 아니어도 보낸다. 옛 엔진(커맨드 없음)의 실패는 경고만
const pushGain = (p: MetronomeGainPrefs) =>
  engineSetMetronomeGain(p.volume, p.muted).catch((err) => console.warn('[Native] 메트로놈 볼륨 실패:', engineErrorMessage(err)))
const pushSound = (p: MetronomeSoundPrefs) =>
  engineSetMetronomeSound(p.sound, p.accent).catch((err) => console.warn('[Native] 메트로놈 소리 실패:', engineErrorMessage(err)))

/** 앱 시작·로그인 사용자 변경: 저장값을 화면(`apply`)과 엔진에 한 번 맞춘다 */
export function restoreMetronomePrefs(userId: string | null | undefined, apply: (patch: MetronomeLocalPatch) => void): void {
  const storage = browserMetronomePrefsStorage()
  const gain = loadMetronomeGain(storage, userId)
  const sound = loadMetronomeSound(storage, userId)
  apply({ metronomeVolume: gain.volume, metronomeMuted: gain.muted, metronomeSound: sound.sound, metronomeAccent: sound.accent })
  pushGain(gain)
  pushSound(sound)
}

/** 사용자가 고친 클릭 볼륨: 엔진에 적용하고 저장한다(화면 상태는 부르는 쪽이 바로 바꾼다 — 슬라이더가 끊기지 않게) */
export function chooseMetronomeGain(userId: string | null | undefined, prefs: MetronomeGainPrefs): void {
  const gain = { volume: clampMetronomeVolume(prefs.volume), muted: prefs.muted }
  pushGain(gain)
  saveMetronomeGain(browserMetronomePrefsStorage(), userId, gain)
}

/** 사용자가 고른 클릭 소리·첫 박 강조: 엔진에 적용하고 저장한다(화면 상태는 부르는 쪽이 바로 바꾼다) */
export function chooseMetronomeSound(userId: string | null | undefined, prefs: MetronomeSoundPrefs): void {
  pushSound(prefs)
  saveMetronomeSound(browserMetronomePrefsStorage(), userId, prefs)
}
