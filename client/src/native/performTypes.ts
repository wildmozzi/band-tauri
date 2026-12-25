/**
 * 연주 세션(`PerformSession`)의 바깥 형식 — 엔진·환경 인터페이스, 화면에 내보내는 상태, 시작 옵션(형식만 — 런타임 코드 없음).
 * performSession이 그대로 다시 내보내므로 쓰는 쪽은 `./performSession`에서 받아도 된다. 하위 객체(performMetronome 등)는
 * 세션을 import하지 않으려고 여기서 바로 받는다(docs/frontend-architecture.md 3절).
 */
import type { EngineConfig, EngineStats, LocalDescriptor, MetronomeConfig, MetronomePlan, PeerPa, RelayConfig } from './engineApi'
import type { MetronomeView } from './metronomeLogic'
import type { FirstAudioSummary } from './firstAudio'
import type { BackingHttp } from './backingSession'
import type { BackingEngine } from './backingEngine'
import type { BackingView } from './backingLogic'

export interface EngineBackend {
  start(config: EngineConfig, peerId: string): Promise<LocalDescriptor>
  stop(): Promise<unknown>
  /** `entryLeadMs`: 입장 → 이 호출(ms, 진단 전용 — `engineAddPeer`). `pa`: 이 피어의 관객 PA 처음 값(P2-30, 없으면 엔진 기본값) */
  addPeer(peerId: string, descriptor: LocalDescriptor, entryLeadMs?: number | null, pa?: PeerPa | null): Promise<unknown>
  /** 릴레이 설정/토큰 갱신 (engine_set_relay) */
  setRelay(relay: RelayConfig | null): Promise<unknown>
  removePeer(peerId: string): Promise<unknown>
  setPeerGain(peerId: string, gain: number, muted: boolean, pan?: number): Promise<unknown>
  setInputMuted(muted: boolean): Promise<unknown>
  /** 내 소리 모니터링 (engine_set_monitor) */
  setMonitor(enabled: boolean, gain: number): Promise<unknown>
  /** 마스터 볼륨 (engine_set_master_gain) */
  setMasterGain(gain: number): Promise<unknown>
  /** 공유 메트로놈 계획 (engine_set_metronome, P2-3) */
  setMetronome(config: MetronomeConfig): Promise<MetronomePlan>
  stats(): Promise<EngineStats>
  /** 음원 함께 재생(P2-38) 커맨드. 없으면 음원 신호를 받아 버린다 */
  backing?: BackingEngine
}

export type SignalOut = Record<string, unknown> & { type: string }

export interface SessionEnv {
  send(payload: SignalOut): void
  getSelfId(): string | null
  getRoomId(): string | null
  /** 지금 알고 있는 다른 연주자 id */
  getOtherPerformers(): string[]
  /** 엔진에 피어를 붙일 때 같이 넘길 그 연주자의 관객 PA 값(P2-30, paSession.peerPa). 없으면 엔진 기본값으로 붙인다 */
  peerPa?(peerId: string): PeerPa | null
  /** 음원 함께 재생(P2-38)이 쓰는 로그인 사용자(내 음량 저장)와 서버 HTTP(features가 넣어 준다) */
  backing?: { getUserId(): string | null; http(): Promise<BackingHttp> }
}

/**
 * restarting: 서버 세션은 그대로 두고 엔진만 다시 여는 중(장치 분실 자동 재시작, ssrc/key 충돌·새 clientId 재시작).
 * 화면은 연주자 상태를 유지하고(악기·연주자 항목), 사용자의 연주 시작은 무시, 연주 중단은 재시작을 취소하고 서버에 알린다 (#208 리뷰 M-1)
 */
export type PerformPhase = 'idle' | 'starting' | 'restarting' | 'running'

export interface PerformState {
  phase: PerformPhase
  instrument: string | null
  /** 엔진을 시작할 때 쓴 clientId */
  sessionId: string | null
  error: string | null
  stats: EngineStats | null
  inputMuted: boolean
  /** 마지막 engine_set_relay 실패 사유(성공하면 null). 'failed' 안내에서 "릴레이 서버 없음"과 구분한다 */
  relayError?: string | null
  /** 공유 메트로놈(P2-3). 켜진 적 없거나 엔진이 꺼지면 null */
  metronome?: MetronomeView | null
  /** 연주 시작 → 첫 피어 소리(P1-20, 가장 빠른/가장 늦은 피어). 연주 중이 아니거나 피어가 없으면 null */
  firstAudio?: FirstAudioSummary | null
  /**
   * 마디 수 제한이 있는 내(방장) 메트로놈 계획이 정한 마디를 다 울려 정상으로 끝났으면 그 계획 번호(MetronomeView.planId, P2-29).
   * 녹음 카운트인이 "다 세고 끝남"과 "중간에 멈춤·바뀜(정지·재시작·거부)"을 구분하는 데 쓴다. 없으면 null
   */
  metronomeFinishedPlanId?: number | null
  /**
   * 오디오 장치 분실(deviceLost) 뒤 자동 재시작 안내(#206 후보). 재시작하는 동안·직후 잠시 보인다. 없으면 null.
   * error와 달리 엔진 정지·시작으로 지워지지 않는다(재시작 중에도 띠를 유지)
   */
  deviceNotice?: string | null
  /** 음원 함께 재생(P2-38). 연주 중이 아니면 null. 재생 위치·동기는 `stats.backing`에 있다 */
  backing?: BackingView | null
}

/** 방장 메트로놈 설정 결과(P2-29). planId는 켠 계획의 번호(MetronomeView.planId, 정지면 null) */
export interface HostMetronomeTicket {
  planId: number | null
  /** 엔진에 명령을 넘긴 때부터 이 결과가 나올 때까지(ms) — 엔진이 박 0을 정한 것은 그 사이라, 앱 타이머는 이만큼 빼고 잰다 */
  sinceIssuedMs: number
  /** 엔진이 정한 박 0 시각(방장 엔진 시계 µs, 정지면 null) — 녹음 카운트인 정렬(`RecordOptions.align`)이 이 계획을 가리킨다 */
  startUs: number | null
}

export interface StartOptions {
  instrument: string
  config: EngineConfig
  nickname: string
  isHost: boolean
}

export interface PerformSessionOptions {
  /** engine_add_peer 재시도 간격 */
  retryDelaysMs?: number[]
  /** WS가 끊긴 뒤 이 시간 안에 welcome이 없으면 연주 정지 (서버 재개 유예 30초 + 여유) */
  reconnectTimeoutMs?: number
  /** engine_stats.running=false가 몇 번 연속이면 엔진이 죽은 것으로 볼지 */
  deadStatsThreshold?: number
  /** relay-token-request에 응답이 없을 때 다시 요청하는 간격 */
  relayRetryMs?: number
  /** 단조 시계(ms). 테스트용 — 기본 performance.now */
  now?: () => number
  /** 장치 분실 뒤 재시작 시도 전 대기(ms). 시도 횟수 = 길이 (기본 2회: 0.5초, 1.5초) */
  deviceRecoveryDelaysMs?: number[]
  /** 이 시간(ms) 안에 장치 분실이 deviceLostMaxRecoveries번을 넘으면 자동 재시작 대신 정지 (장치가 계속 흔들림) */
  deviceLostWindowMs?: number
  deviceLostMaxRecoveries?: number
  /**
   * 드라이버 리셋 요청(deviceReset) 재시작의 반복 상한 — 장치 분실과 따로 센다(#261 리뷰 M1). 리셋은 사용자가 제어판에서 일부러 하는
   * 조작이라 버퍼를 몇 번 맞춰 보는 것만으로 끊기면 안 된다. 그래도 드라이버가 리셋을 끝없이 보내는 경우를 막으려고 상한은 둔다.
   * 이 시간(ms) 안에 deviceResetMaxRecoveries번을 넘으면 정지
   */
  deviceResetWindowMs?: number
  deviceResetMaxRecoveries?: number
  /**
   * 드라이버 리셋 재시작의 시도 전 대기(ms). 시도 횟수 = 길이, 모두 **같은 장치**로 연다(기본 5회: 0.5·1·1.5·2·3초 = 대기 합 8초).
   * 드라이버는 제어판 변경 직후 스스로 재설정하느라 잠깐 열리지 않을 수 있다 — 장치 분실과 달리 기본 장치로 넘어가지 않는다(#261 재리뷰 M1)
   */
  deviceResetRetryDelaysMs?: number[]
  /** 재시작 성공 안내를 보여 줄 시간(ms) */
  deviceNoticeMs?: number
}
