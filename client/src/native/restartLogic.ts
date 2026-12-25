/**
 * 엔진만 다시 여는 "재시작"(장치 분실·드라이버 리셋·ssrc 충돌·key 충돌·새 clientId)의 상태와 판단 — 순수 함수(타이머·엔진·세션 없음).
 * `sessionLogic`처럼 표 시험을 붙인다(restartLogic.test.ts). 구조 점검 #308 H2: 리뷰마다 하나씩 늘던 깃발을 여기 두 상태로 모았다.
 *
 * 상태는 주인별로 하나씩이다(하위 객체는 세션의 필드를 만지지 않는다 — docs/frontend-architecture.md 3절):
 * - `RestartState` — 세션(`PerformSession`)의 것. 재시작이 "남겨 둔 일" 둘: 새 엔진에서 다시 켤 방장 메트로놈, 서버에 아직 못 알린 연주 중단.
 *   방장 메트로놈 쪽(`enterRestart`·`forgetHostedMetronome`)은 세션의 하위 객체 `PerformMetronome`이 host로 받아 바꾼다(performMetronome.ts).
 * - `DeviceRestartRun` — `DeviceRecovery`의 것. 장치 재시작 한 번(사유 + 마지막 시작 실패 사유). 있으면 재시작 중이고,
 *   "내 재시작이 아직 그 재시작인가"는 객체가 같은지로 본다(세대 번호를 따로 두지 않는다).
 *
 * 세션의 start/stop 세대(`gen`)는 재시작 전용이 아니라(통계·메트로놈·피어 추가도 "옛 엔진의 결과인가"를 그것으로 본다) 그대로 세션에 있다.
 */
import type { MetronomeBeatUnit } from './engineApi'
import type { MetronomeView } from './metronomeLogic'

// ---------------------------------------------------------------- 장치 재시작 한 번 (DeviceRecovery)

/** 장치 분실(deviceLost) / 드라이버 리셋 요청(deviceReset) — 다시 여는 사다리와 반복 상한이 다르다 */
export type DeviceRestartReason = 'device-lost' | 'device-reset'

export interface DeviceRestartRun {
  /** 다시 여는 사다리·반복 상한·안내 문구를 고른다(`DeviceRecovery.recover`) */
  readonly reason: DeviceRestartReason
  /** 이 재시작 중 마지막 엔진 시작 실패 사유(리셋 재시작이 전부 실패했을 때 안내에 붙인다). 재시작마다 새로 시작한다 */
  lastError: string | null
}

export function newDeviceRestartRun(reason: DeviceRestartReason): DeviceRestartRun {
  return { reason, lastError: null }
}

// ---------------------------------------------------------------- 재시작이 남겨 둔 일 (PerformSession)

/** 재시작 앞 정지에서 기억해 둔 방장 메트로놈(새 엔진에서 같은 BPM·박자로 다시 켠다) */
export interface HostedMetronomeMemo {
  bpm: number
  beatsPerBar: number
  beatUnit?: MetronomeBeatUnit
  /** 마디 수 제한 계획(P2-29 후속): 같은 계획을 남은 박만 다시 건다 — 그 마디 수·박 0 시각·정지 알림 시각 */
  limited?: HostedLimitedPlan
}

/**
 * 마디 수 제한 계획의 재시작 기억. 엔진 시계는 재시작에도 이어지므로(엔진 관리자가 원점 하나를 쥔다 — 설계 1.4절 "엔진 재시작") 같은
 * startUs를 새 엔진에 다시 걸면 남은 박만 원래 자리에 울린다
 */
export interface HostedLimitedPlan {
  bars: number
  /** 그 계획의 박 0(방장 엔진 시계 µs) */
  startUs: number
  /** 정지를 알릴 때(앱 단조 시계 ms, 마지막 박 + 반 박). 다시 켤 때 이미 지났으면 다시 켜지 않는다 */
  endsAtMs: number
}

export interface RestartState {
  readonly hostedMetronome: HostedMetronomeMemo | null
  /**
   * 재시작이 엔진을 다시 열지 못해 idle로 끝났는데 서버에는 아직 연주 중단을 알리지 않았다(재시작 앞 정지는 알리지 않는다).
   * 알리지 않으면 서버는 계속 연주자로 알고 다른 사람에게 이 사람이 연주 중으로 보인다 (#208 재리뷰 L-7)
   */
  readonly owesStopNotice: boolean
}

export const NO_RESTART: RestartState = { hostedMetronome: null, owesStopNotice: false }

/**
 * 재시작 앞 정지. 먼저 정지를 알린다(`metronomeToStop` — 따르는 쪽은 옛 엔진과의 연결이 끊기고 새 연결에서 시계를 다시 맞춰야 한다).
 * - 계속 울리던 메트로놈: 같은 BPM·박자를 기억해 새 엔진이 뜨면 새 박 0으로 다시 알린다(PR #36 M1).
 * - 마디 수 제한 계획(카운트인 등, P2-29): 처음부터 다시 세면 안 되는 일회성 계획이라 `limited`(그 계획의 startUs·마디 수·정지 시각)가
 *   있을 때만 기억하고, 새 엔진에 **같은 계획**을 다시 걸어 남은 박만 원래 자리에 울린다(P2-29 후속). 없으면 기억하지 않는다.
 * 내가 켠 메트로놈이 없으면(따르는 중·꺼짐) 아무것도 바꾸지 않는다.
 */
export function enterRestart(
  state: RestartState,
  metronome: MetronomeView | null | undefined,
  limited?: HostedLimitedPlan | null,
): { state: RestartState; metronomeToStop: HostedMetronomeMemo | null } {
  if (!metronome || metronome.leaderId !== null || !metronome.running) return { state, metronomeToStop: null }
  const hosted: HostedMetronomeMemo = { bpm: metronome.bpm, beatsPerBar: metronome.beatsPerBar, beatUnit: metronome.beatUnit }
  if (!metronome.bars) return { state: { ...state, hostedMetronome: hosted }, metronomeToStop: hosted }
  const memo = limited && limited.bars === metronome.bars ? { ...hosted, limited } : null
  return { state: memo ? { ...state, hostedMetronome: memo } : state, metronomeToStop: hosted }
}

/**
 * 기억한 방장 메트로놈을 버린다: 다시 켰을 때(재시작 성공), 그리고 재시작이 아닌 길로 연주가 끝나거나 새로 시작될 때
 * (사용자 시작·바깥 정지·장치 재시작 포기) — 옛 재시작이 남긴 BPM을 다음 연주·다음 재시작이 저절로 켜지 않게 (#208 리뷰 L-2)
 */
export function forgetHostedMetronome(state: RestartState): RestartState {
  return state.hostedMetronome ? { ...state, hostedMetronome: null } : state
}

/** 엔진 시작이 실패한 모양 */
export type StartFailure =
  /** engine_start가 오류를 냈다 */
  | 'engine-error'
  /** 엔진은 떴지만 시작하는 동안 정지·퇴장·재연결(clientId 변경)이 있었다 — 방금 연 엔진은 닫았다 */
  | 'superseded'
  /** 엔진이 올바르지 않은 연결 정보를 돌려줬다 — 방금 연 엔진은 닫았다 */
  | 'invalid-descriptor'

export type StartFailureOutcome =
  /** 장치 재시작이 이어 간다: phase는 'restarting' 그대로, 오류로 보이지 않는다(다음 시도를 하거나 전부 실패하면 안내, #208 리뷰 L-4) */
  | 'keep-restarting'
  /** idle로 내린다. 서버는 이미 알고 있거나(사용자 시작은 아직 연주자가 아니다) 알릴 필요가 없다(퇴장·재연결) */
  | 'idle'
  /** idle로 내리고, 서버에 연주 중단을 알려야 한다(`owesStopNotice`) — 재시작 경로가 스스로 멈춘 경우 */
  | 'idle-unannounced'

export interface StartFailureContext {
  /** 사용자가 누른 시작인가(아니면 재시작 경로) */
  userInitiated: boolean
  /** 장치 재시작이 돌고 있는가(`DeviceRecovery.active`) */
  deviceRestart: boolean
  /** 시작할 때의 방에 아직 있는가 — 'engine-error'에서는 보지 않는다 */
  sameRoom: boolean
}

/**
 * 엔진 시작 실패 뒤의 처리. 호출 전제: 그 시작이 아직 지금 세대의 것이다(옛 세대의 실패는 상태를 건드리지 않는다).
 *
 * | 실패 | 장치 재시작 중 | 그 밖의 재시작 | 사용자 시작 |
 * |---|---|---|---|
 * | engine-error | 이어 감 | idle + 알림 필요 | idle |
 * | invalid-descriptor | 같은 방이면 이어 감, 아니면 idle + 알림 필요 | idle + 알림 필요 | idle |
 * | superseded | 같은 방이면(새 clientId뿐) 이어 감 — 다음 시도가 새 id로 연다. 아니면 idle | idle | idle |
 */
export function startFailureOutcome(failure: StartFailure, ctx: StartFailureContext): StartFailureOutcome {
  if (ctx.deviceRestart && (failure === 'engine-error' || ctx.sameRoom)) return 'keep-restarting'
  if (!ctx.userInitiated && failure !== 'superseded') return 'idle-unannounced'
  return 'idle'
}

export function noteStartFailure(state: RestartState, outcome: StartFailureOutcome): RestartState {
  return outcome === 'idle-unannounced' && !state.owesStopNotice ? { ...state, owesStopNotice: true } : state
}

/** 엔진이 떴다(곧 start-performing을 다시 보낸다): 서버가 아는 것과 다시 맞으므로 밀린 알림은 없다 */
export function noteEngineStarted(state: RestartState): RestartState {
  return state.owesStopNotice ? { ...state, owesStopNotice: false } : state
}

/**
 * 재시작이 끝난 자리에서: 밀린 연주 중단 알림을 지금 보낼 것인가.
 * 다시 열지 못해 멈춘 채(idle)일 때만 — 겹친 다른 재시작이 아직 엔진을 여는 중이거나 이미 띄웠으면 보내지 않고(그 재시작이 잇는다),
 * 장치 재시작이 이어받았으면 그쪽이 끝을 알린다. 사용자가 그사이 멈춘 것은 이미 알렸다(그 정지는 밀린 알림을 만들지 않는다)
 */
export function stopNoticeDue(state: RestartState, now: { restarted: boolean; idle: boolean; deviceRestart: boolean }): boolean {
  return state.owesStopNotice && !now.restarted && now.idle && !now.deviceRestart
}

/**
 * 밀린 알림이 풀렸다: 방금 연주 중단을 알렸거나(재시작 끝·바깥 정지·장치 재시작 포기), 서버가 먼저 연주자에서 내렸다
 * (연주 거부·재연결 시간 초과 — 알림 없는 정지). "서버가 아직 모른다"는 그 뒤로 참이 아니다 (PR #321 리뷰 L-1)
 */
export function stopNoticeSettled(state: RestartState): RestartState {
  return state.owesStopNotice ? { ...state, owesStopNotice: false } : state
}
