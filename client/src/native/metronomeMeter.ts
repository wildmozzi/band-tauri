/**
 * 메트로놈 박자표·클릭 소리의 화면용 값(P2-31) — 연주자 화면(지연 묶음)만 쓴다. 첫 화면 묶음에 실리는 `metronomeLogic`과 나눠 둔다
 * (첫 화면 JS 예산, e2e/bundle-budget).
 */
import type { MetronomeBeatUnit, MetronomeClickSound } from './engineApi'
import { clampBeatUnit, clampBeats } from './metronomeLogic'

/** 박자 칸에서 바로 고르는 흔한 박자(P2-31) */
export const COMMON_METERS: readonly { beats: number; unit: MetronomeBeatUnit }[] = [
  { beats: 2, unit: 4 },
  { beats: 3, unit: 4 },
  { beats: 4, unit: 4 },
  { beats: 5, unit: 4 },
  { beats: 6, unit: 8 },
  { beats: 7, unit: 8 },
  { beats: 12, unit: 8 },
]

/** 박자 표기(예: 6/8) */
export function meterLabel(beats: number, unit: MetronomeBeatUnit | undefined | null): string {
  return `${beats}/${clampBeatUnit(unit)}`
}

/**
 * 마디 안 박마다의 클릭 세기(엔진 `MetronomePlan::click_level`과 같다): 2 = 마디 첫 박, 1 = /8 박자의 묶음 첫 박, 0 = 보통.
 * /8 묶음: 3으로 나뉘면 3박씩(6/8 = 1·4, 12/8 = 1·4·7·10), 아니면 2박씩이고 홀수면 마지막 묶음이 3박(5/8 = 2+3, 7/8 = 2+2+3)
 */
export function beatLevels(beats: number, unit: MetronomeBeatUnit | undefined | null): (0 | 1 | 2)[] {
  const n = clampBeats(beats)
  const eighth = clampBeatUnit(unit) === 8
  const groupStart = (i: number) => (n % 3 === 0 ? i % 3 === 0 : n % 2 === 1 && n >= 5 ? i % 2 === 0 && i + 3 <= n : i % 2 === 0)
  return Array.from({ length: n }, (_, i) => (i === 0 ? 2 : eighth && groupStart(i) ? 1 : 0))
}

/** 클릭 소리 고르기 목록(엔진 `ClickSound`와 같은 이름) */
export const METRONOME_CLICK_SOUNDS: readonly { value: MetronomeClickSound; label: string }[] = [
  { value: 'beep', label: '삐' },
  { value: 'wood', label: '우드블록' },
  { value: 'rim', label: '림' },
]
