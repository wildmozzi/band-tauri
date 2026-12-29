// 멤버별 입→귀 추정 지연(P2-8, GOAL 1절 "입→귀 총 지연"). React 밖 순수 함수.
import type { PeerStats } from '../../native/engineApi'

/** 추정에 쓰는 피어 통계 칸 */
export type EarLatencyPeer = Pick<PeerStats, 'rttMs' | 'playoutMs' | 'remoteInputBufferMs' | 'remoteInputIncludesResampler' | 'remoteFrameMs' | 'remoteCodecDelayMs' | 'peerEchoing'>

/**
 * 색 구간 — GOAL 1절 "입→귀 총 지연" 목표: 같은 도시 ≤ 25ms, 국내 원거리 ≤ 40ms.
 * ≤ goodMs 초록, ≤ fairMs 노랑, 초과 빨강. 바꿀 때는 GOAL.md 수치와 함께 바꾼다.
 */
export const EAR_LATENCY_THRESHOLDS = { goodMs: 25, fairMs: 40 } as const

export type EarLatencyLevel = 'good' | 'fair' | 'poor'

export interface EarLatencyEstimate {
  /** 추정 입→귀(ms). RTT를 모르거나 아직 재생 전(`playoutMs` = 0)이면 null */
  totalMs: number | null
  /**
   * 빠지거나 하한인 항(상대 입력 버퍼·상대 프레임 중 하나라도 모름, 상대 입력 버퍼 포화, 옛 상대의 리샘플러 몫 모름, 에코 측정 중)이 있어
   * 실제보다 작게 나올 수 있는 근사 — "≈"로 표시
   */
  approx: boolean
  /** 상대 입력 단계 보고가 u16 µs 상한(65.535ms)에 포화 — 실제는 그 이상(하한값) */
  remoteInputSaturated: boolean
  /**
   * 상대 입력 값이 장치 버퍼뿐(`remoteInputIncludesResampler` 아님 — 표식을 싣지 않는 옛 앱): 그쪽 입력 장치가 48kHz가 아니면
   * 입력 리샘플러 몫(44.1kHz 고음질 약 1.44ms)이 빠져 있다. 받는 쪽은 그쪽 장치 레이트를 모르므로 하한으로 다룬다
   */
  remoteInputPartial: boolean
  /** 내가 이 피어로 에코 측정 중(`peerEchoing`) — 받는 오디오가 되돌아오는 내 소리라 `remoteFrameMs`는 상대 몫이 아니다(생략) */
  echoMeasuring: boolean
  /** 이 피어 소리를 재생 중(`playoutMs` > 0) */
  playing: boolean
  /** 편도 근사 = RTT / 2 */
  oneWayMs: number | null
  /** 상대 입력 단계(ms, `PeerStats.remoteInputBufferMs` — 입력 장치 버퍼 + 입력 리샘플러). 상대가 옛 앱이거나 보고 없음이면 null(생략) */
  remoteInputMs: number | null
  /** 상대 송신 프레임(ms, `PeerStats.remoteFrameMs`). 아직 못 받았으면 null(생략) */
  remoteFrameMs: number | null
  /** 상대 코덱 지연(ms, `PeerStats.remoteCodecDelayMs` — Opus 2.5, PCM16 0). 아직 못 받았거나 에코 측정 중이면 null(생략) */
  codecDelayMs: number | null
  /** 내 재생 지연: `playoutMs`(지터 버퍼 + 소스 링 + 출력 장치 버퍼) */
  playoutMs: number
  /** 내 출력 리샘플러 지연(ms, `EngineStats.resampler.outDelayMs`). 출력 장치가 48kHz면 0 */
  outResampleMs: number
}

/**
 * 상대 입력 버퍼 보고의 포화값(ms). 엔진 계약(설계 2절 Ping 입력 버퍼 블록): u16 µs, 65535에서 포화 = "65.535ms 이상".
 * 포화 아래 값은 정수 µs라 바로 아래 값은 65.534 — f32 반올림을 피해 그 사이를 경계로 둔다.
 */
export const REMOTE_INPUT_SATURATED_MS = 65.5345

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v)
const positive = (v: number | null | undefined): number | null => (finite(v) && v > 0 ? v : null)
const nonNegative = (v: number | null | undefined): number | null => (finite(v) && v >= 0 ? v : null)

/**
 * 상대 입력 → 내 귀 추정 지연. 엔진의 예산표(`band-engine/tests/sim/ear_latency.rs` `ear_latency_budget_table`)가 GOAL 1-2와 견주는
 * 값과 같은 정의다 — 코덱 지연과 리샘플러 지연이 들어 있다. 값은 모두 엔진이 준다(여기에 상수를 두지 않는다).
 *
 *   입→귀 = RTT/2 + 상대 입력 단계(장치 버퍼 + 리샘플러) + 상대 송신 프레임 + 상대 코덱 지연
 *           + 내 재생 지연(지터 버퍼 + 출력 장치 버퍼) + 내 출력 리샘플러
 *
 * 쓰는 엔진 필드(계약: docs/overhaul/native-engine-design.md, `PeerStats`/`EngineStats`):
 * | 항 | 필드 | 없을 때 |
 * |---|---|---|
 * | 편도 망 지연 | `PeerStats.rttMs` / 2 | null → 추정 불가(null) |
 * | (재생 여부) | `PeerStats.playoutMs` > 0 | 0(재생 전) → 추정 불가(null) |
 * | 상대 입력 장치 버퍼 + 입력 리샘플러 | `PeerStats.remoteInputBufferMs`(상대가 Ping으로 알림, P2-8b) | 생략, approx |
 * | 상대 송신 프레임 | `PeerStats.remoteFrameMs`(받은 Audio 헤더, P2-8b) | 생략, approx |
 * | 상대 코덱 지연 | `PeerStats.remoteCodecDelayMs`(받은 Audio가 Opus면 인코더 lookahead 2.5, PCM16이면 0) | 생략, approx |
 * | 내 지터 버퍼 + 출력 장치 버퍼 | `PeerStats.playoutMs`(벽시계 버퍼 지연 + 장치 출력 버퍼) | 엔진이 늘 보낸다(#308 L7) |
 * | 내 출력 리샘플러 | `EngineStats.resampler.outDelayMs`(출력 장치가 48kHz가 아닐 때) | 0(리샘플러 없음) |
 *
 * 모든 항이 있으면 "≈"를 뗀다 — 엔진이 보고하는 항을 모두 더한 추정이라는 뜻이지 실측값은 아니다. 드라이버가 숨긴 장치 지연,
 * 상대 워커 주기(입력 링 → 인코딩 대기)·인코딩·송신 큐 시간(보통 1ms 미만), RTT/2의 대칭 가정은 들어 있지 않다.
 * 에코 측정(`EchoReport.mouthToEarMs`)이 실측 기준이다.
 *
 * "≈"를 다시 붙이는 경우(값이 하한일 뿐이라):
 * - 상대 입력 버퍼가 포화값(65.535ms, 계약: u16 µs 포화 = "그 이상") — 더하되 근사로 둔다.
 * - 상대가 입력 단계 표식을 싣지 않는 옛 앱(`remoteInputIncludesResampler` = false) — 값이 장치 버퍼뿐이라 입력 리샘플러 몫이
 *   빠졌을 수 있다(44.1kHz 장치·고음질이면 약 1.44ms). 더하되 근사로 둔다.
 * - 내가 이 피어로 에코 측정 중(`peerEchoing`) — 받는 오디오가 되돌아오는 내 소리라 `remoteFrameMs`·`remoteCodecDelayMs`는 내 것이다. 생략한다.
 *
 * `outResampleDelayMs`는 내 엔진의 출력 리샘플러 지연(`EngineStats.resampler?.outDelayMs ?? 0`)이다.
 */
export function estimateEarLatencyMs(ps: EarLatencyPeer, outResampleDelayMs = 0): EarLatencyEstimate {
  const echoMeasuring = ps.peerEchoing === true
  const frame = echoMeasuring ? null : positive(ps.remoteFrameMs)
  const codec = echoMeasuring ? null : nonNegative(ps.remoteCodecDelayMs)
  const input = positive(ps.remoteInputBufferMs)
  const remoteInputSaturated = input !== null && input >= REMOTE_INPUT_SATURATED_MS
  const remoteInputPartial = input !== null && ps.remoteInputIncludesResampler !== true
  const approx = frame === null || codec === null || input === null || remoteInputSaturated || remoteInputPartial
  const outResample = nonNegative(outResampleDelayMs) ?? 0
  // 엔진 계약: playoutMs는 재생 전에 0 — 그때는 내 재생 지연을 모르므로 추정하지 않는다(RTT/2만으로 과소 표시 방지)
  const playout = finite(ps.playoutMs) ? ps.playoutMs : 0
  const playing = playout > 0
  const oneWay = finite(ps.rttMs) ? ps.rttMs / 2 : null
  const totalMs = oneWay === null || !playing ? null : oneWay + (input ?? 0) + (frame ?? 0) + (codec ?? 0) + playout + outResample
  return {
    totalMs,
    approx,
    remoteInputSaturated,
    remoteInputPartial,
    echoMeasuring,
    playing,
    oneWayMs: oneWay,
    remoteInputMs: input,
    remoteFrameMs: frame,
    codecDelayMs: codec,
    playoutMs: playout,
    outResampleMs: outResample,
  }
}

/** 색 구간(EAR_LATENCY_THRESHOLDS). 값이 없으면 null */
export function earLatencyLevel(totalMs: number | null): EarLatencyLevel | null {
  if (totalMs === null) return null
  if (totalMs <= EAR_LATENCY_THRESHOLDS.goodMs) return 'good'
  if (totalMs <= EAR_LATENCY_THRESHOLDS.fairMs) return 'fair'
  return 'poor'
}

/** 채널 스트립 표시: "≈ 18 ms" / "18 ms" / "—" */
export function earLatencyValueText(est: EarLatencyEstimate): string {
  if (est.totalMs === null) return '—'
  return `${est.approx ? '≈ ' : ''}${Math.round(est.totalMs)} ms`
}

const ms1 = (v: number) => `${v.toFixed(1)}ms`

/** 진단 툴팁의 추정식 줄 */
export function earLatencyTitleLines(est: EarLatencyEstimate): string[] {
  return [
    `입→귀 추정: ${est.totalMs !== null ? `${est.approx ? '≈ ' : ''}${ms1(est.totalMs)}` : est.oneWayMs === null ? '— (RTT 없음)' : '— (재생 전)'}`,
    `  편도(RTT/2): ${est.oneWayMs === null ? '--' : ms1(est.oneWayMs)}`,
    `  상대 입력(버퍼+리샘플러): ${est.remoteInputMs === null ? '모름(생략)' : `${ms1(est.remoteInputMs)}${est.remoteInputSaturated ? ' 이상(보고 상한)' : est.remoteInputPartial ? ' 이상(옛 버전 — 리샘플러 몫 모름)' : ''}`}`,
    `  상대 프레임: ${est.echoMeasuring ? '에코 측정 중(생략)' : est.remoteFrameMs === null ? '모름(생략)' : ms1(est.remoteFrameMs)}`,
    `  상대 코덱: ${est.echoMeasuring ? '에코 측정 중(생략)' : est.codecDelayMs === null ? '모름(생략)' : ms1(est.codecDelayMs)}`,
    `  내 재생(지터 버퍼+출력): ${ms1(est.playoutMs)}`,
    ...(est.outResampleMs > 0 ? [`  내 출력 리샘플러: ${ms1(est.outResampleMs)}`] : []),
    est.approx
      ? '  ※ 모르거나 하한인 항이 있는 추정입니다(실제는 더 클 수 있음). 실측은 에코 측정.'
      : '  ※ 엔진이 보고하는 항을 모두 더한 추정입니다. 드라이버가 숨긴 장치 지연·상대 인코딩 대기·RTT 비대칭은 빠집니다. 실측은 에코 측정.',
  ]
}
