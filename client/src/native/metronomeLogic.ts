/**
 * 공유 메트로놈(P2-3) 시그널링 규칙 — React 비의존, 테스트 대상.
 *
 * - 방장: engine_set_metronome(refPeerId 없음) → 엔진이 정한 startUs(방장 엔진 시계)를 `metronome`으로 방에 알린다.
 * - 다른 연주자: `metronome { from, state }`(from = 서버가 붙인 방장 clientId = 방장 엔진 peerId)를 받으면
 *   engine_set_metronome({ ...state, refPeerId: from }). 엔진이 방장 시계 오프셋으로 클릭을 맞춘다.
 * - 서버는 방장 여부를 DB로 확인하고, 엔진을 (다시) 켠 연주자에게 현재 상태를 다시 보낸다.
 * - 마디 수 제한(P2-29): `bars`가 있으면 박 0부터 그 마디만 울리고 각 엔진이 스스로 멈춘다. 방장 앱은 마지막 박 뒤에 정지도 알린다
 *   (`bars`를 모르는 옛 앱·옛 서버에서도 멈추게 — metronomeEndDelayMs).
 */
import type { MetronomeBeatUnit, MetronomeConfig } from './engineApi'

export const METRONOME_MIN_BPM = 20
export const METRONOME_MAX_BPM = 300
export const METRONOME_MAX_BEATS = 16
export const DEFAULT_METRONOME_BPM = 120
export const DEFAULT_METRONOME_BEATS = 4
/**
 * 박 단위(박자표 분모, P2-31): 4 또는 8. BPM은 언제나 클릭 하나(박 단위 음표 하나)의 빠르기다 — 6/8 120은 8분음표 120개/분.
 * 그래서 박 시각·카운트인·끝나는 시각 계산은 분모와 무관하고, 분모를 모르는 옛 앱·옛 서버도 같은 박을 울린다(강조 자리만 다르다).
 */
export const DEFAULT_METRONOME_BEAT_UNIT: MetronomeBeatUnit = 4
/** 울릴 마디 수 범위·기본값(P2-29). 엔진 `MAX_BARS`·서버 `METRONOME_MAX_BARS`와 같다 */
export const METRONOME_MAX_BARS = 999
export const DEFAULT_METRONOME_BARS = 1
/**
 * 방장 엔진이 박 0을 "지금 + 이만큼(ms)"으로 정한다(엔진 `DEFAULT_START_LEAD_US`, 설계 1.4절 "시작 여유" — 계약값이라 같이 바꾼다).
 * 앱은 엔진 시계를 모르므로 이 값으로 끝나는 시각(정지 알림)과 카운트인 뒤 녹음 시작 시각을 잰다.
 */
export const METRONOME_START_LEAD_MS = 1000
/**
 * 카운트인 정렬 박보다 이만큼(ms) 먼저 녹음을 시작한다. 엔진이 그 박의 클릭 프레임까지 앞을 버리므로(설계 1.5절 "카운트인 정렬") 파일
 * 위치와는 상관없고, 녹음 명령(IPC)·타이머 지연을 넉넉히 덮을 만큼이면 된다. 엔진은 박까지 남은 시간 + 0.5초(최대 2초)까지 기다린다
 */
export const COUNT_IN_RECORD_LEAD_MS = 400

/** 방에 알리는 메트로놈 계획. startUs = 방장 엔진 시계(µs) 기준 박 0 */
export interface MetronomeSignalState {
  running: boolean
  bpm: number
  beatsPerBar: number
  startUs: number
  /** 울릴 마디 수(1..999). 없으면 계속 울린다(옛 앱·옛 서버는 싣지 않는다) */
  bars?: number
  /** 박 단위(P2-31). 8일 때만 싣는다 — 없으면 4 */
  beatUnit?: 8
}

/** UI가 보는 메트로놈 상태. leaderId = null이면 내가 기준(방장) */
export interface MetronomeView {
  running: boolean
  bpm: number
  beatsPerBar: number
  leaderId: string | null
  /** 울릴 마디 수. 없거나 null이면 계속 울린다 */
  bars?: number | null
  /** 박 단위(P2-31). 없으면 4 */
  beatUnit?: MetronomeBeatUnit
  /** 내(방장) 계획의 번호 — 켤 때마다 바뀐다(P2-29, 정지 타이머·녹음 카운트인이 같은 계획인지 본다). 따르는 쪽은 없다 */
  planId?: number
}

export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return DEFAULT_METRONOME_BPM
  return Math.min(METRONOME_MAX_BPM, Math.max(METRONOME_MIN_BPM, Math.round(bpm)))
}

export function clampBeats(beats: number): number {
  if (!Number.isFinite(beats)) return DEFAULT_METRONOME_BEATS
  return Math.min(METRONOME_MAX_BEATS, Math.max(1, Math.round(beats)))
}

/** 박 단위는 4 또는 8. 8이 아니면 4 */
export function clampBeatUnit(unit: unknown): MetronomeBeatUnit {
  return unit === 8 ? 8 : 4
}

export function clampBars(bars: number): number {
  if (!Number.isFinite(bars)) return DEFAULT_METRONOME_BARS
  return Math.min(METRONOME_MAX_BARS, Math.max(1, Math.round(bars)))
}

/** 박 간격(ms) */
function beatMs(bpm: number): number {
  return 60_000 / clampBpm(bpm)
}

/**
 * 마디 수 제한 계획을 엔진에 넣은 뒤 방장 앱이 정지를 알릴 때까지(ms): 마지막 박에서 박 간격의 절반 뒤.
 * 새 앱끼리는 엔진이 스스로 멈추므로 이 정지는 화면·서버 상태 정리이고, `bars`를 모르는 옛 앱(또는 옛 서버를 거친 연주자)은
 * 이 정지로 멈춘다 — 시그널링이 박 간격의 절반보다 빠르면 같은 마디에서 멈춘다.
 */
export function metronomeEndDelayMs(bpm: number, beatsPerBar: number, bars: number): number {
  return METRONOME_START_LEAD_MS + (clampBars(bars) * clampBeats(beatsPerBar) - 0.5) * beatMs(bpm)
}

/**
 * 카운트인 정렬 박(P2-29 후속, 설계 1.5절): 카운트인 마지막 마디의 첫 박 = `(마디 − 1) × 박자`. 녹음 파일은 이 박의 클릭에서 시작한다 —
 * 노래 첫 박(카운트인 다음 마디 첫 박)은 파일의 정확히 한 마디 뒤이고, 첫 음 앞의 여린박·숨소리도 남는다
 */
export function countInAlignBeat(beatsPerBar: number, bars: number): number {
  return (clampBars(bars) - 1) * clampBeats(beatsPerBar)
}

/** 노래 첫 박의 파일 위치(초): 정렬 박에서 한 마디 뒤 */
export function countInSongStartSec(bpm: number, beatsPerBar: number): number {
  return (clampBeats(beatsPerBar) * beatMs(bpm)) / 1000
}

/** 카운트인 계획을 엔진에 넣은 뒤 녹음을 시작할 때까지(ms): 정렬 박 − 녹음 명령 여유(0 아래면 바로) */
export function countInRecordDelayMs(bpm: number, beatsPerBar: number, bars: number): number {
  return Math.max(0, METRONOME_START_LEAD_MS + countInAlignBeat(beatsPerBar, bars) * beatMs(bpm) - COUNT_IN_RECORD_LEAD_MS)
}

/** 서버가 중계한 `metronome` 메시지 검증 */
export function parseMetronomeSignal(p: Record<string, unknown>): { from: string; state: MetronomeSignalState } | null {
  if (p.type !== 'metronome' || typeof p.from !== 'string' || !p.from) return null
  const s = p.state
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null
  const { running, bpm, beatsPerBar, startUs, bars, beatUnit } = s as Record<string, unknown>
  if (typeof running !== 'boolean') return null
  if (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm < METRONOME_MIN_BPM || bpm > METRONOME_MAX_BPM) return null
  if (typeof beatsPerBar !== 'number' || !Number.isInteger(beatsPerBar) || beatsPerBar < 1 || beatsPerBar > METRONOME_MAX_BEATS) return null
  if (typeof startUs !== 'number' || !Number.isFinite(startUs) || startUs < 0) return null
  // 박 단위(P2-31): 없음·null·4는 4(싣지 않음), 8은 싣는다, 그 밖은 서버와 같이 계획 전체를 거부한다
  if (beatUnit !== undefined && beatUnit !== null && beatUnit !== 4 && beatUnit !== 8) return null
  const state: MetronomeSignalState = { running, bpm, beatsPerBar, startUs }
  if (bars !== undefined && bars !== null) {
    if (typeof bars !== 'number' || !Number.isInteger(bars) || bars < 1 || bars > METRONOME_MAX_BARS) return null
    state.bars = bars
  }
  if (beatUnit === 8) state.beatUnit = 8
  return { from: p.from, state }
}

/** 방장 계획을 따르는 엔진 설정 */
export function followConfig(from: string, s: MetronomeSignalState): MetronomeConfig {
  return {
    running: s.running,
    bpm: s.bpm,
    beatsPerBar: s.beatsPerBar,
    startUs: s.startUs,
    refPeerId: from,
    ...(s.bars ? { bars: s.bars } : {}),
    ...(s.beatUnit === 8 ? { beatUnit: 8 as const } : {}),
  }
}

/** 메트로놈 끄기(기준 무관) */
export function stoppedConfig(bpm = DEFAULT_METRONOME_BPM, beatsPerBar = DEFAULT_METRONOME_BEATS): MetronomeConfig {
  return { running: false, bpm: clampBpm(bpm), beatsPerBar: clampBeats(beatsPerBar) }
}

/** 메트로놈 관련 서버 에러 → 사용자 메시지 */
export function metronomeErrorFromCode(code: unknown, serverMessage?: unknown): string | null {
  const msg = typeof serverMessage === 'string' && serverMessage ? serverMessage : null
  if (code === 'metronome-host-only') return msg ?? '메트로놈은 방장만 조작할 수 있습니다.'
  if (code === 'metronome-invalid') return msg ?? '메트로놈 설정이 올바르지 않습니다.'
  return null
}
