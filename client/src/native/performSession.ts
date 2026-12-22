/**
 * 연주 세션 컨트롤러 (React 비의존, 테스트 가능).
 *
 * 엔진 수명주기 + 시그널링을 한곳에서 관리한다:
 * - start: engine_start(커맨드 큐 안) → 그 사이 stop/퇴장/clientId 변경이 있었으면 엔진을 다시 내리고 실패 처리 (H2)
 *          → start-performing 전송 → descriptor 브로드캐스트
 * - 서버가 start-performing을 거부(perform-not-approved / room-full-performers / login-required)하면 롤백 (H3)
 * - WS 끊김: 엔진은 유지. welcome.resumed면 descriptor만 재전송, 아니면 새 clientId로 재시작 (M6).
 *   재연결이 오래 안 되면 정지.
 * - engine_add_peer 실패는 백오프 재시도 (M1, 하위 객체 `PeerConnector` — peerConnector.ts), engine_stats.running=false가 이어지면 정지 (L7)
 * - 모든 엔진 커맨드(start 포함)는 하나의 큐로 직렬화 (L6)
 * - engine_stats가 장치 분실·드라이버 리셋을 알리면 정지하지 않고 엔진만 다시 연다(하위 객체 `DeviceRecovery` — deviceRecovery.ts).
 *   엔진을 멈추고 다시 여는 일(`stopForRestart`·`restartWith`)은 이 클래스에 있고, 언제·어떤 설정으로 부를지를 그 객체가 정한다.
 * - 릴레이(P1-4b) 토큰 받기·갱신은 하위 객체 `PerformRelay`(performRelay.ts)가 맡는다.
 *   서버가 ssrc-conflict를 보내면 엔진을 새 ssrc로 다시 시작한다. key-conflict(P1-1c, 다른 사용자가 내 공개키를 먼저 등록)도
 *   새 키로 재시작하고 안내한다(30초 안에 반복되면 정지). descriptor-invalid는 정지하고 안내.
 *
 * 하위 객체(`BackingSession`·`PerformRelay`·`PeerConnector`·`DeviceRecovery`): 한 가지 일의 타이머·필드를 따로 갖고, 이 클래스는 수명 이벤트
 * (`engineStarted`·`stopped`·`onStats`·`handleSignal`)만 넘긴다. `DeviceRecovery`는 `stopped` 대신 `cancel()`(바깥 정지에만 — 재시작 앞
 * 정지에는 부르지 않는다)과 `startFailed`(재시작 중의 엔진 시작 실패 사유)를 받고, 세션은 재시작 중인지 `active`로 묻는다.
 * 규칙: docs/frontend-architecture.md 3절.
 *
 * 재시작(#308 H2): 엔진 시작이 실패했을 때 무엇을 할지, 재시작이 남겨 둔 일(다시 켤 방장 메트로놈·서버에 밀린 연주 중단 알림)은
 * 순수 모듈 restartLogic의 상태 `RestartState` 하나와 그 함수로 정한다. 이 클래스는 그 결과대로 엔진·서버에 시킬 뿐이다.
 */
import type { EngineConfig, EngineStats, LocalDescriptor, MetronomeBeatUnit, MetronomeConfig, MetronomePlan, RelayConfig } from './engineApi'
import {
  clampBars,
  clampBeats,
  clampBpm,
  followConfig,
  metronomeEndDelayMs,
  metronomeErrorFromCode,
  parseMetronomeSignal,
  stoppedConfig,
  type MetronomeSignalState,
  type MetronomeView,
} from './metronomeLogic'
import { entryLeadMs, newFirstAudioTrack, noteAddPeer, notePeerLeft, noteStats, summarizeFirstAudio, type FirstAudioSummary, type FirstAudioTrack } from './firstAudio'
import { NativeSignalMachine, isValidDescriptor, type SessionAction } from './sessionLogic'
import { BackingSession, type BackingHttp } from './backingSession'
import { PerformRelay } from './performRelay'
import { PeerConnector } from './peerConnector'
import { DeviceRecovery } from './deviceRecovery'
import type { PerformHost } from './performHost'
import {
  NO_RESTART,
  enterRestart,
  forgetHostedMetronome,
  noteEngineStarted,
  noteStartFailure,
  startFailureOutcome,
  stopNoticeDue,
  stopNoticeSettled,
  type RestartState,
  type StartFailure,
} from './restartLogic'
import { errorText } from './performErrorText'
import type { BackingEngine } from './backingEngine'
import type { BackingView } from './backingLogic'
import { isBackingSignal, performErrorFromCode, DESCRIPTOR_INVALID_MESSAGE } from './performSignals'
import { KEY_CONFLICT_MESSAGE, KEY_CONFLICT_REPEAT_MESSAGE, DEVICE_RESET_RETRY_DELAYS_MS } from './performMessages'
// 웹에서도 쓰는 신호 해석·문구는 첫 묶음의 가벼운 모듈(performSignals)에, 데스크톱 연주 중에만 나오는 문구는 이 묶음의
// performMessages에 있다(웹 관람 묶음 분리, #263 리뷰 M-1). 문구·신호 해석은 그 두 모듈에서 바로 import한다

export interface EngineBackend {
  start(config: EngineConfig, peerId: string): Promise<LocalDescriptor>
  stop(): Promise<unknown>
  /** `entryLeadMs`: 입장 → 이 호출(ms, 진단 전용 — `engineAddPeer`) */
  addPeer(peerId: string, descriptor: LocalDescriptor, entryLeadMs?: number | null): Promise<unknown>
  /** 릴레이 설정/토큰 갱신 (engine_set_relay) */
  setRelay(relay: RelayConfig | null): Promise<unknown>
  removePeer(peerId: string): Promise<unknown>
  setPeerGain(peerId: string, gain: number, muted: boolean, pan?: number): Promise<unknown>
  setInputMuted(muted: boolean): Promise<unknown>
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

/** 이 시간 안에 key-conflict가 또 오면 재시작 반복 대신 정지 */
const KEY_CONFLICT_REPEAT_MS = 30_000

const DEFAULT_RETRY_DELAYS = [500, 1000, 2000, 4000, 8000]

export class PerformSession {
  private machine = new NativeSignalMachine()
  /** 엔진에 마지막으로 보낸 입력 뮤트 (엔진 기본값 false) */
  private engineInputMuted = false
  private state: PerformState = { phase: 'idle', instrument: null, sessionId: null, error: null, stats: null, inputMuted: false }
  private listeners = new Set<(s: PerformState) => void>()
  private queue: Promise<unknown> = Promise.resolve()
  /** start/stop 세대. stop이나 새 start가 오면 이전 start 결과는 버린다 */
  private gen = 0
  private lastStart: StartOptions | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private deadStats = 0
  /** 통계 요청이 진행 중(느린 응답): 다음 틱은 건너뛴다 — 같은 표본으로 deadStats·장치 분실 디바운스를 두 번 세지 않고 블로킹 풀에 쌓지 않는다(#214 리뷰 L4) */
  private statsInFlight = false
  /** 마지막 key-conflict 재시작 시각(ms, `now` 기준) — 반복 재시작 방지 */
  private lastKeyConflictAt = -Infinity
  /** 따르는 방장 메트로놈(from = 방장 엔진 peerId) */
  private remoteMetronome: { from: string; state: MetronomeSignalState } | null = null
  private readonly reconnectTimeoutMs: number
  private readonly deadStatsThreshold: number
  private readonly now: () => number
  /** 연주 시작 → 첫 피어 소리 추적(P1-20). 엔진을 시작할 때마다 새로, 정지하면 null */
  private firstAudio: FirstAudioTrack | null = null
  /** 마디 수 제한이 있는 내(방장) 메트로놈이 끝나는 때 정지를 알리는 타이머(P2-29) */
  private metronomeEndTimer: ReturnType<typeof setTimeout> | null = null
  /** 내(방장) 메트로놈 계획 번호(켤 때마다 1씩). 정지 타이머·카운트인이 "지금 계획이 내가 건 것인지" 본다(PR #294 M-1) */
  private hostPlanSeq = 0
  /** 방장 메트로놈 설정을 한 번에 하나씩(메트로놈 칸·녹음 카운트인·정지 타이머·재시작이 겹쳐도 순서대로, PR #294 M-1) */
  private hostMetronomeChain: Promise<unknown> = Promise.resolve()
  /** 재시작이 남겨 둔 일: 새 엔진에서 다시 켤 방장 메트로놈, 서버에 밀린 연주 중단 알림. 바꾸는 규칙은 restartLogic에 있다 */
  private restartState: RestartState = NO_RESTART
  /**
   * 바깥 정지(사용자·퇴장·다른 오류 — 재시작 앞 정지가 아닌 것)가 있을 때마다 오른다. 재시작은 앞 정지(engine_stop)를 기다린 뒤
   * 이것이 그대로인지 본다 — 그사이 사용자가 멈췄으면 엔진을 다시 열지 않는다. 세대(`gen`)로는 가릴 수 없다: 겹친 다른 재시작의
   * 시작도 세대를 올리는데, 그때는 이 재시작이 이어서 열어야 한다
   */
  private outerStops = 0
  /** 음원 함께 재생(P2-38): 서버 상태 적용·곡 적재·조작. 엔진이나 환경이 지원하지 않으면 null */
  readonly backing: BackingSession | null
  /** 릴레이 토큰(P1-4b): 받기·갱신 타이머·요청 간격 */
  private readonly relay: PerformRelay
  /** 피어 연결: engine_add_peer와 실패 재시도 타이머·시도 수 */
  private readonly peerConnector: PeerConnector
  /** 장치 분실·드라이버 리셋 자동 재시작: 디바운스·반복 상한·재시작 사다리·안내 띠 타이머 */
  private readonly deviceRecovery: DeviceRecovery<StartOptions>

  constructor(private readonly engine: EngineBackend, private readonly env: SessionEnv, opts: PerformSessionOptions = {}) {
    this.reconnectTimeoutMs = opts.reconnectTimeoutMs ?? 35_000
    this.deadStatsThreshold = opts.deadStatsThreshold ?? 2
    this.now = opts.now ?? (() => performance.now())
    this.backing = engine.backing && env.backing
      ? new BackingSession(engine.backing, {
          ...env.backing,
          send: (p) => env.send(p),
          getSelfId: () => env.getSelfId(),
          getRoomId: () => env.getRoomId(),
          isRunning: () => this.state.phase === 'running',
          onChange: (backing) => this.setState({ backing }),
        })
      : null
    // 하위 객체가 함께 쓰는 통로·조회는 한 번만 만들고, 조각마다 자기 콜백을 얹는다(#313 리뷰 L-3)
    const host: PerformHost = {
      send: (p) => env.send(p),
      isRunning: () => this.state.phase === 'running',
      generation: () => this.gen,
      enqueue: (fn) => this.enqueue(fn),
    }
    this.relay = new PerformRelay(engine, {
      ...host,
      onError: (relayError) => this.setState({ relayError }),
    }, { retryMs: opts.relayRetryMs ?? 10_000, now: this.now })
    this.peerConnector = new PeerConnector(engine, {
      ...host,
      beforeAdd: (peerId) => this.noteAddPeer(peerId),
      onAdded: (peerId) => this.machine.addPeerSucceeded(peerId),
      onAddFailed: (peerId) => this.machine.addPeerFailed(peerId),
      onRetryDue: (peerId) => this.runActions(this.machine.retryAddPeer(peerId)),
    }, { retryDelaysMs: opts.retryDelaysMs ?? DEFAULT_RETRY_DELAYS })
    this.deviceRecovery = new DeviceRecovery<StartOptions>({
      isRunning: host.isRunning,
      getSelfId: () => env.getSelfId(),
      lastStart: () => this.lastStart,
      stopForRestart: () => this.stopForRestart(),
      restartWith: (start) => this.restartWith(start),
      stopWithError: (error) => this.stop({ notify: true, error }),
      gaveUp: (error) => {
        this.restartState = forgetHostedMetronome(this.restartState)
        this.env.send({ type: 'native-leave' })
        this.env.send({ type: 'stop-performing' })
        this.restartState = stopNoticeSettled(this.restartState)
        this.setState({ phase: 'idle', instrument: null, sessionId: null, error })
      },
      onNotice: (deviceNotice) => this.setState({ deviceNotice }),
    }, {
      now: this.now,
      lostPollsToRecover: this.deadStatsThreshold,
      lostDelaysMs: opts.deviceRecoveryDelaysMs ?? [500, 1500],
      lostWindowMs: opts.deviceLostWindowMs ?? 60_000,
      lostMaxRecoveries: opts.deviceLostMaxRecoveries ?? 3,
      resetWindowMs: opts.deviceResetWindowMs ?? 60_000,
      resetMaxRecoveries: opts.deviceResetMaxRecoveries ?? 8,
      resetDelaysMs: opts.deviceResetRetryDelaysMs ?? DEVICE_RESET_RETRY_DELAYS_MS,
      noticeMs: opts.deviceNoticeMs ?? 8000,
    })
  }

  // ---------------------------------------------------------------- 상태

  getState(): PerformState {
    return this.state
  }

  subscribe(listener: (s: PerformState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private setState(patch: Partial<PerformState>) {
    const wasIdle = this.state.phase === 'idle'
    this.state = { ...this.state, ...patch }
    for (const l of this.listeners) l(this.state)
    // 연주가 끝나는 길이 여럿이라(정지·거부·시작 실패·장치 재시작 포기) 여기서 한 번에 본다
    if (!wasIdle && patch.phase === 'idle') this.backing?.stopped()
  }

  get peers(): string[] {
    return this.machine.peers
  }

  /** 엔진 커맨드 직렬화. 실패는 호출자에게 전달하되 큐는 계속 진행 */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  // ---------------------------------------------------------------- 시작/정지

  /** 사용자가 시작하는 경로. 새 세션이므로 key-conflict 반복 판정을 초기화한다(PR #48 L2) */
  async start(opts: StartOptions): Promise<boolean> {
    return this.startEngine(opts, true)
  }

  /** userInitiated=false는 restart()(ssrc/key 충돌, 새 clientId) 경로: key-conflict 반복 판정을 이어 간다 */
  private async startEngine(opts: StartOptions, userInitiated: boolean): Promise<boolean> {
    if (this.state.phase === 'running') return true
    if (this.state.phase === 'starting') return false
    // 재시작 중에는 사용자의 시작을 받지 않는다(재시작이 그 엔진을 끄고 옛 설정으로 다시 열던 경합, #208 리뷰 M-1)
    if (this.state.phase === 'restarting' && userInitiated) return false
    if (userInitiated) {
      this.lastKeyConflictAt = -Infinity
      this.restartState = forgetHostedMetronome(this.restartState) // 옛 재시작이 남긴 방장 메트로놈을 새 세션에 켜지 않는다 (#208 리뷰 L-2)
    }
    const selfId = this.env.getSelfId()
    const roomId = this.env.getRoomId()
    if (!selfId || !roomId) {
      this.setState({ error: '합주실에 연결되지 않았습니다.' })
      return false
    }

    const gen = ++this.gen
    this.lastStart = opts
    // 재시작 중이면 'restarting'을 유지한다(연주자 화면 유지). 사용자 시작은 'starting'
    const restarting = this.state.phase === 'restarting'
    this.setState({ phase: restarting ? 'restarting' : 'starting', error: null, instrument: opts.instrument, sessionId: selfId })
    // 연주 시작(P1-20): 지금 알고 있는 연주자는 이 시각부터, 뒤에 들어오는 연주자는 처음 추가한 시각부터 잰다
    this.firstAudio = newFirstAudioTrack(this.now(), this.env.getOtherPerformers())

    // 시작·검사·확정을 한 큐 작업 안에서 끝낸다. 그래야 사이에 끼어든 stop/재시작과 순서가 꼬이지 않는다.
    return this.enqueue(async () => {
      let descriptor: LocalDescriptor
      try {
        descriptor = await this.engine.start(opts.config, selfId)
      } catch (err) {
        if (gen === this.gen) {
          // 장치 분실 재시작의 시도 실패는 오류로 보이지 않는다 — 다음 시도(기본 장치)를 하거나 전부 실패하면 안내한다 (#208 리뷰 L-4)
          if (this.deviceRecovery.active) this.deviceRecovery.startFailed(errorText(err))
          this.handleStartFailure('engine-error', userInitiated, roomId, `오디오 엔진 시작 실패: ${errorText(err)}`)
        }
        return false
      }

      // 시작하는 동안 정지/퇴장/재연결이 있었으면 방금 연 엔진을 다시 닫는다 (H2)
      const stale = gen !== this.gen || this.env.getSelfId() !== selfId || this.env.getRoomId() !== roomId
      if (stale || !isValidDescriptor(descriptor)) {
        await this.engine.stop().catch(() => {})
        if (gen === this.gen) {
          this.gen++
          if (stale) this.handleStartFailure('superseded', userInitiated, roomId, null)
          else this.handleStartFailure('invalid-descriptor', userInitiated, roomId, '엔진이 올바르지 않은 연결 정보를 반환했습니다.')
        }
        return false
      }

      this.deadStats = 0
      this.restartState = noteEngineStarted(this.restartState)
      this.deviceRecovery.engineStarted()
      this.relay.engineStarted(descriptor.ssrc)
      this.setState({ phase: 'running' })
      // 엔진이 뜬 뒤에 연주 시작 알림 → descriptor 브로드캐스트 (서버가 연주자로 인정해야 중계함)
      this.env.send({ type: 'start-performing', instrument: opts.instrument, nickname: opts.nickname, isHost: opts.isHost })
      this.runActions(this.machine.started(selfId, descriptor, this.env.getOtherPerformers()))
      // 엔진 제어값은 엔진을 껐다 켜도 남는다: 멈춘 사이 켠·푼 뮤트를 맞춘다(화면은 켜짐인데 엔진은 무음으로 남지 않게)
      if (this.state.inputMuted || this.engineInputMuted) this.sendInputMuted().catch(() => {})
      // 엔진이 뜨기 전에 받은 방장 메트로놈이 있으면 적용(서버도 descriptor를 받으면 다시 보내 준다)
      if (this.remoteMetronome) this.applyRemoteMetronome()
      this.backing?.engineStarted()
      return true
    })
  }

  /**
   * 지금 세대의 엔진 시작이 실패했다: 장치 재시작이 이어 가면 'restarting'을 유지하고, 아니면 idle로 내린다(restartLogic.startFailureOutcome).
   * 재시작 경로가 스스로 멈춘 것이면 서버에 알릴 것이 밀렸다고 적어 둔다 — 알리는 것은 restart()가 한다
   */
  private handleStartFailure(failure: StartFailure, userInitiated: boolean, roomId: string, error: string | null): void {
    const outcome = startFailureOutcome(failure, {
      userInitiated,
      deviceRestart: this.deviceRecovery.active,
      sameRoom: this.env.getRoomId() === roomId,
    })
    if (outcome === 'keep-restarting') {
      this.setState({ phase: 'restarting' })
      return
    }
    this.restartState = noteStartFailure(this.restartState, outcome)
    this.setState({ phase: 'idle', instrument: null, sessionId: null, error })
  }

  /**
   * notify=true면 native-leave + stop-performing 전송.
   * forRestart는 재시작(장치 분실·ssrc/key 충돌·새 clientId)이 안에서 부르는 정지만 쓴다: phase를 'restarting'으로 두고(악기 유지)
   * 서버에 알리지 않는다. 그 밖의 정지(사용자·퇴장·다른 오류)는 진행 중인 재시작을 그만두게 하고, 재시작 중이었으면 서버에도 알린다
   */
  async stop(opts: { notify?: boolean; error?: string | null; forRestart?: boolean } = {}): Promise<void> {
    const { notify = true, error = null, forRestart = false } = opts
    if (!forRestart) {
      this.outerStops++
      this.deviceRecovery.cancel() // 진행 중인 장치 재시작을 그만두게 한다(대기 중인 반복문 포함, #263 리뷰 L-4)
      this.restartState = forgetHostedMetronome(this.restartState) // (#208 리뷰 L-2)
    }
    // 재시작 중(서버는 아직 연주자로 안다)에 멈추면 서버에도 연주 중단을 알린다
    const wasRunning = this.state.phase === 'running' || (this.state.phase === 'restarting' && !forRestart)
    if (this.state.phase === 'idle') {
      if (error) this.setState({ error })
      this.backing?.stopped() // 연주를 멈춘 뒤 방을 나가면 남겨 둔 곡을 내린다
      return
    }
    this.gen++ // 진행 중인 start는 완료 시 엔진을 닫고 실패 처리한다
    this.machine.stopped()
    this.peerConnector.stopped()
    this.clearReconnectTimer()
    this.relay.stopped()
    // 연주자가 아니면 서버가 메트로놈을 보내지 않으므로 잊는다(다시 시작하면 서버가 현재 상태를 보내 준다)
    this.firstAudio = null
    this.remoteMetronome = null
    this.clearMetronomeEndTimer()
    if (forRestart) this.setState({ phase: 'restarting', stats: null, error, relayError: null, metronome: null, firstAudio: null })
    else this.setState({ phase: 'idle', instrument: null, sessionId: null, stats: null, error, relayError: null, metronome: null, firstAudio: null })
    if (wasRunning && notify) {
      this.env.send({ type: 'native-leave' })
      this.env.send({ type: 'stop-performing' })
    }
    // 바깥 정지가 방금 알렸거나, 알림 없는 정지(서버가 먼저 연주자에서 내림)면 재시작이 밀어 둔 알림은 더 없다 (PR #321 리뷰 L-1)
    if (!forRestart && (wasRunning || !notify)) this.restartState = stopNoticeSettled(this.restartState)
    if (wasRunning) {
      await this.enqueue(() => this.engine.stop()).catch((err) => console.warn('[Native] engine_stop 실패:', errorText(err)))
    }
  }

  /** 악기 변경이 승인됨 (재시작 시에도 새 악기로) */
  updateInstrument(instrument: string): void {
    if (this.lastStart) this.lastStart = { ...this.lastStart, instrument }
    if (this.state.phase !== 'idle') this.setState({ instrument })
  }

  clearError(): void {
    if (this.state.error) this.setState({ error: null })
  }

  // ---------------------------------------------------------------- 시그널링

  /** native-descriptor / native-leave / 연주 거부 에러를 처리했으면 true */
  handleSignal(payload: Record<string, unknown>): boolean {
    const from = typeof payload.from === 'string' ? payload.from : null
    if (payload.type === 'native-descriptor') {
      if (!from || this.state.phase !== 'running') return true
      if (!isValidDescriptor(payload.descriptor)) {
        console.warn('[Native] 잘못된 descriptor 무시:', from.slice(0, 8))
        return true
      }
      this.runActions(this.machine.descriptorReceived(from, payload.descriptor))
      return true
    }
    if (payload.type === 'native-leave') {
      if (from) this.peerGone(from)
      return true
    }
    if (payload.type === 'relay-token') {
      this.relay.handleSignal(payload)
      return true
    }
    if (payload.type === 'metronome') {
      this.metronomeReceived(payload)
      return true
    }
    if (isBackingSignal(payload)) {
      this.backing?.handleSignal(payload)
      return true
    }
    if (payload.type === 'error') {
      const metroError = metronomeErrorFromCode(payload.code, payload.message)
      if (metroError) {
        // 서버가 내 메트로놈을 받지 않았다: 내 클릭도 끈다(방 안에서 나만 울리지 않게)
        const m = this.state.metronome
        if (m && m.leaderId === null) {
          this.clearMetronomeEndTimer()
          this.setState({ metronome: null })
          if (this.state.phase === 'running') {
            this.enqueue(() => this.engine.setMetronome(stoppedConfig(m.bpm, m.beatsPerBar))).catch(() => {})
          }
        }
        this.setState({ error: metroError })
        return true
      }
    }
    if (payload.type === 'error' && payload.code === 'ssrc-conflict') {
      // 같은 방 다른 연주자가 내 ssrc를 쓴다: 서버는 descriptor를 중계하지 않았다 → 새 ssrc로 재시작
      if (this.state.phase === 'running') void this.restart()
      return true
    }
    if (payload.type === 'error' && payload.code === 'key-conflict') {
      // 같은 방 다른 사용자가 내 엔진 공개키를 먼저 등록했다(위장·선점, P1-1c): 서버는 중계하지 않았다 → 새 키로 재시작.
      // 새 키는 엔진이 매번 새로 만들므로 다시 충돌할 수 없다. 짧은 시간에 또 오면 반복하지 않고 멈춘다.
      if (this.state.phase !== 'running') return true
      const now = this.now()
      if (now - this.lastKeyConflictAt < KEY_CONFLICT_REPEAT_MS) {
        void this.stop({ notify: true, error: KEY_CONFLICT_REPEAT_MESSAGE })
        return true
      }
      this.lastKeyConflictAt = now
      const outerStops = this.outerStops
      void this.restart().then(() => {
        // 그사이 사용자가 멈췄다가 다시 시작했으면 지금 도는 것은 이 재시작이 연 연주가 아니다 — 안내를 붙이지 않는다 (PR #322 리뷰 L-1).
        // 엔진 명령이 한 줄(큐)이라 지금은 이 재시작이 사용자의 새 시작보다 먼저 끝나 닿지 않는 순서다 — 그 순서가 바뀌어도 틀리지 않게 막아 둔다
        if (this.state.phase === 'running' && outerStops === this.outerStops) this.setState({ error: KEY_CONFLICT_MESSAGE })
      })
      return true
    }
    if (payload.type === 'error' && payload.code === 'descriptor-invalid') {
      // 서버가 중계하지 않았다 → 아무와도 연결되지 않은 채 '연주 중'으로 남지 않게 정지하고 안내(PR #48 L3)
      void this.stop({ notify: true, error: DESCRIPTOR_INVALID_MESSAGE })
      return true
    }
    if (payload.type === 'error') {
      const mapped = performErrorFromCode(payload.code, payload.message)
      if (!mapped) return false
      if (this.state.phase !== 'idle' && mapped.rollback) {
        // 서버가 연주자로 인정하지 않았으므로 stop-performing은 보내지 않는다
        void this.stop({ notify: false, error: mapped.message })
      } else {
        this.setState({ error: mapped.message })
      }
      return true
    }
    return false
  }

  performerAppeared(peerId: string): void {
    if (this.state.phase !== 'running') return
    this.runActions(this.machine.performerAppeared(peerId))
  }

  peerGone(peerId: string): void {
    this.peerConnector.peerGone(peerId)
    // 방장(메트로놈 기준)이 사라지면 시각 기준이 없다 → 멈춤
    if (this.remoteMetronome?.from === peerId) {
      const { state } = this.remoteMetronome
      this.remoteMetronome = null
      this.setState({ metronome: null })
      if (this.state.phase === 'running') {
        this.enqueue(() => this.engine.setMetronome(stoppedConfig(state.bpm, state.beatsPerBar))).catch(() => {})
      }
    }
    // 들리기 전에 떠난 연주자는 다시 들어오면 그 재입장부터 잰다(#120 L-5). 큐에 넣어 앞서 대기 중인 add_peer 뒤에 적용한다
    const gen = this.gen
    this.enqueue(async () => {
      if (gen === this.gen && this.firstAudio) this.firstAudio = notePeerLeft(this.firstAudio, peerId)
    }).catch(() => {})
    this.runActions(this.machine.peerGone(peerId))
  }

  // ---------------------------------------------------------------- WS 연결

  /** WS 끊김: 엔진은 유지(UDP 메시는 계속 동작). 일정 시간 안에 재연결이 없으면 정지 */
  connectionLost(): void {
    if (this.state.phase === 'idle') return
    this.clearReconnectTimer()
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.stop({ notify: false, error: '시그널링 서버 연결이 끊겨 연주를 중단했습니다.' })
    }, this.reconnectTimeoutMs)
  }

  /**
   * welcome 수신. resumed && 같은 id → 엔진 유지, descriptor만 다시 브로드캐스트(끊긴 동안 놓친 교환 보완).
   * 그 외(새 clientId) → 이전 세션은 서버에서 사라졌으므로 새 id로 엔진 재시작.
   * 호출자는 이 전에 join(rejoin)을 보내 둬야 한다(서버는 클라이언트별로 순서대로 처리).
   */
  async welcome(clientId: string, resumed: boolean): Promise<void> {
    this.clearReconnectTimer()
    if (this.state.phase === 'idle') return
    // 장치 분실 재시작 중이면 그 재시작에 맡긴다: 재시작은 엔진을 열 때 지금 clientId를 읽어 start-performing·descriptor를
    // 다시 알리므로 재개(같은 id)든 새 id든 따로 다시 열 필요가 없다. 여기서 또 열면 재시작이 그 엔진을 끄고 다시 열어
    // 피어 재연결이 한 번 더 일어났다 (#208 재리뷰 L-6)
    if (this.deviceRecovery.active) return
    if (resumed && clientId === this.state.sessionId && this.state.phase === 'running') {
      this.backing?.resumed()
      this.runActions(this.machine.reannounce(this.env.getOtherPerformers()))
      return
    }
    await this.restart()
  }

  /** 서버 쪽 세션은 그대로 두고 엔진만 새로 시작(새 clientId 또는 새 ssrc) */
  private async restart(): Promise<void> {
    const last = this.lastStart
    if (!last) {
      await this.stop({ notify: false })
      return
    }
    const ok = await this.restartWith(last)
    // 다시 열지 못해 멈췄다(엔진 시작 실패 등): 재시작 앞 정지는 서버에 알리지 않았으므로 지금 알린다 —
    // 아니면 서버는 계속 연주자로 알고 다른 사람에게 이 사람이 연주 중으로 보였다 (#208 재리뷰 L-7).
    // 그사이 사용자가 멈췄거나(이미 알림) 장치 재시작이 이어받았으면 보내지 않는다
    if (stopNoticeDue(this.restartState, { restarted: ok, idle: this.state.phase === 'idle', deviceRestart: this.deviceRecovery.active })) {
      this.restartState = stopNoticeSettled(this.restartState)
      this.env.send({ type: 'native-leave' })
      this.env.send({ type: 'stop-performing' })
    }
  }

  /** 방장 메트로놈을 기억해 둔 채(따르는 쪽에는 정지를 알리고) 알림 없이 엔진을 멈춘다(재시작 앞 단계) */
  private async stopForRestart(): Promise<void> {
    const { state, metronomeToStop } = enterRestart(this.restartState, this.state.metronome)
    this.restartState = state
    if (metronomeToStop) {
      this.env.send({ type: 'metronome', state: { running: false, bpm: metronomeToStop.bpm, beatsPerBar: metronomeToStop.beatsPerBar, startUs: 0 } })
    }
    await this.stop({ notify: false, forRestart: true })
  }

  /** 엔진을 (멈추고) opts로 다시 시작. 성공하면 true — 기억해 둔 방장 메트로놈을 새 엔진에서 다시 켠다 */
  private async restartWith(opts: StartOptions): Promise<boolean> {
    if (this.state.phase === 'running' || this.state.phase === 'starting') {
      const outerStops = this.outerStops
      await this.stopForRestart()
      // 엔진이 멈추기를 기다리는 사이 사용자가 멈췄다(또는 방을 나갔다): 그 정지가 서버에 알렸고 연주는 끝났다 — 여기서 다시 열면
      // 멈춘 연주가 되살아나 start-performing이 다시 나갔다. 멈춘 뒤 사용자가 다시 시작했어도 그 시작에 맡긴다
      if (outerStops !== this.outerStops) return false
    }
    if (!(await this.startEngine(opts, false))) return false
    const hosted = this.restartState.hostedMetronome
    this.restartState = forgetHostedMetronome(this.restartState)
    if (hosted) await this.setHostMetronome(true, hosted.bpm, hosted.beatsPerBar, null, hosted.beatUnit)
    return true
  }

  // ---------------------------------------------------------------- 엔진 제어

  setPeerGain(peerId: string, gain: number, muted: boolean, pan?: number): void {
    if (this.state.phase !== 'running') return
    this.enqueue(() => this.engine.setPeerGain(peerId, gain, muted, pan)).catch((err) => console.warn('[Native] gain 실패:', errorText(err)))
  }

  setInputMuted(muted: boolean): void {
    this.setState({ inputMuted: muted })
    if (this.state.phase !== 'running') return
    this.sendInputMuted().catch((err) => console.warn('[Native] 입력 뮤트 실패:', errorText(err)))
  }

  private sendInputMuted(): Promise<unknown> {
    const muted = this.state.inputMuted
    this.engineInputMuted = muted
    return this.enqueue(() => this.engine.setInputMuted(muted))
  }

  // ---------------------------------------------------------------- 공유 메트로놈 (P2-3)

  private metronomeReceived(payload: Record<string, unknown>): void {
    const msg = parseMetronomeSignal(payload)
    if (!msg) {
      console.warn('[Native] 잘못된 metronome 무시')
      return
    }
    this.remoteMetronome = msg
    // 다른 사람(새 방장)의 계획이 왔다: 내가 켰던 제한 계획의 정지 알림은 보내지 않는다
    this.clearMetronomeEndTimer()
    this.setState({
      metronome: msg.state.running
        ? {
            running: true,
            bpm: msg.state.bpm,
            beatsPerBar: msg.state.beatsPerBar,
            leaderId: msg.from,
            ...(msg.state.bars ? { bars: msg.state.bars } : {}),
            ...(msg.state.beatUnit === 8 ? { beatUnit: 8 as const } : {}),
          }
        : null,
    })
    if (this.state.phase === 'running') this.applyRemoteMetronome()
  }

  /**
   * 따르는 쪽: 엔진이 마디 수 제한 계획을 다 울렸다고 알리면(`finished`) 화면에서 내린다(P2-29). 방장 앱의 정지 알림이 늦거나
   * 오지 않아도(방장 끊김), 다 끝난 계획을 늦게 받았어도(늦은 참가) "울리는 중"으로 남지 않는다.
   * 통계가 지금 따르는 계획의 것인지 startUs·bars로 확인한다(새 계획을 넣기 전에 출발한 통계 응답을 거른다).
   */
  private clearFinishedRemoteMetronome(stats: EngineStats): void {
    const remote = this.remoteMetronome
    const m = stats.metronome
    if (!remote?.state.running || !remote.state.bars || !m?.finished) return
    if (m.startUs !== remote.state.startUs || (m.bars ?? null) !== remote.state.bars || m.refPeerId !== remote.from) return
    this.remoteMetronome = null
    if (this.state.metronome?.leaderId === remote.from) this.setState({ metronome: null })
  }

  private applyRemoteMetronome(): void {
    const m = this.remoteMetronome
    if (!m) return
    const gen = this.gen
    this.enqueue(async () => {
      if (gen !== this.gen) return null
      return this.engine.setMetronome(followConfig(m.from, m.state))
    }).catch((err) => console.warn('[Native] 메트로놈 적용 실패:', errorText(err)))
  }

  /**
   * 방장: 메트로놈 시작(또는 BPM·박자 변경 = 새 박 0으로 다시 시작)·정지. 엔진이 정한 startUs를 방에 알린다.
   * 서버가 방장 여부를 DB로 확인한다(아니면 metronome-host-only 에러 → 내 클릭도 끈다).
   * `bars`(P2-29)를 주면 그 마디만 울리고 멈춘다: 엔진마다 스스로 멈추고, 이 앱은 마지막 박에서 박 간격의 절반 뒤에 정지도 알린다
   * (화면·서버 상태 정리, `bars`를 모르는 옛 앱·옛 서버 호환).
   */
  async setHostMetronome(running: boolean, bpm: number, beatsPerBar: number, bars?: number | null, beatUnit?: MetronomeBeatUnit): Promise<boolean> {
    return (await this.setHostMetronomePlan(running, bpm, beatsPerBar, bars, beatUnit)) !== null
  }

  /**
   * setHostMetronome과 같고, 성공하면 켠 계획의 번호와 명령 뒤 지난 시간을 돌려준다(실패·엔진 꺼짐이면 null).
   * 호출은 한 줄로 세워 하나씩 처리한다: 겹친 두 호출의 앞 호출이 건 정지 타이머가 뒤 계획을 끊지 않게(PR #294 M-1)
   */
  setHostMetronomePlan(running: boolean, bpm: number, beatsPerBar: number, bars?: number | null, beatUnit?: MetronomeBeatUnit): Promise<HostMetronomeTicket | null> {
    const run = this.hostMetronomeChain.then(() => this.applyHostMetronome(running, bpm, beatsPerBar, bars, beatUnit))
    this.hostMetronomeChain = run.catch(() => null)
    return run
  }

  private async applyHostMetronome(
    running: boolean,
    bpm: number,
    beatsPerBar: number,
    bars?: number | null,
    beatUnit?: MetronomeBeatUnit,
  ): Promise<HostMetronomeTicket | null> {
    if (this.state.phase !== 'running') return null
    const gen = this.gen
    this.clearMetronomeEndTimer()
    const config: MetronomeConfig = {
      running,
      bpm: clampBpm(bpm),
      beatsPerBar: clampBeats(beatsPerBar),
      ...(running && bars ? { bars: clampBars(bars) } : {}),
      ...(running && beatUnit === 8 ? { beatUnit: 8 as const } : {}),
    }
    let plan: MetronomePlan
    let issuedAt = this.now()
    try {
      plan = await this.enqueue(() => {
        issuedAt = this.now()
        return this.engine.setMetronome(config)
      })
    } catch (err) {
      if (gen === this.gen) this.setState({ error: `메트로놈 설정 실패: ${errorText(err)}` })
      return null
    }
    if (gen !== this.gen) return null
    // 기다리는 사이 다른 경로(서버 거부 등)가 타이머를 걸었을 수는 없지만, 새 계획 앞에서는 언제나 옛 타이머를 지운다
    this.clearMetronomeEndTimer()
    this.remoteMetronome = null
    const planBars = running && plan.bars ? plan.bars : null
    // 박 단위(P2-31): 엔진이 적용했다고 돌려준 값만 알린다(옛 엔진은 모르고 4로 울린다)
    const planUnit = running && plan.beatUnit === 8 ? ({ beatUnit: 8 } as const) : {}
    const planId = running ? ++this.hostPlanSeq : null
    this.setState({
      metronome: running && planId !== null
        ? { running, bpm: plan.bpm, beatsPerBar: plan.beatsPerBar, leaderId: null, planId, ...(planBars ? { bars: planBars } : {}), ...planUnit }
        : null,
    })
    this.env.send({
      type: 'metronome',
      state: { running: plan.running, bpm: plan.bpm, beatsPerBar: plan.beatsPerBar, startUs: plan.startUs, ...(planBars ? { bars: planBars } : {}), ...planUnit },
    })
    if (planBars && planId !== null) {
      // 엔진이 박 0을 정한 것은 이 응답보다 앞이라, 지금부터 재면 정지는 조금 늦는 쪽이다(마지막 박을 자르지 않는다)
      this.metronomeEndTimer = setTimeout(() => {
        this.metronomeEndTimer = null
        const m = this.state.metronome
        // 지금 계획이 이 타이머를 건 계획일 때만 멈춘다(그사이 다시 켰거나 바뀌었으면 그 계획의 일이다)
        if (gen !== this.gen || this.state.phase !== 'running' || !m || m.leaderId !== null || m.planId !== planId) return
        this.setState({ metronomeFinishedPlanId: planId })
        void this.stopHostPlanIfCurrent(planId, plan.bpm, plan.beatsPerBar)
      }, metronomeEndDelayMs(plan.bpm, plan.beatsPerBar, planBars))
    }
    return { planId, sinceIssuedMs: Math.max(0, this.now() - issuedAt) }
  }

  /**
   * 마디 제한 계획의 정지. 줄에 선 뒤 차례가 왔을 때 지금 계획이 여전히 planId인지 다시 본다 —
   * 새 계획은 줄에서 시작할 때 옛 타이머를 지우므로 지금은 겹치지 않지만, 정지가 줄 뒤에 선 사이 계획이 바뀌어도
   * 새 계획을 끄지 않게 한 번 더 막는다(PR #294 재리뷰 Low)
   */
  private stopHostPlanIfCurrent(planId: number, bpm: number, beatsPerBar: number): Promise<HostMetronomeTicket | null> {
    const run = this.hostMetronomeChain.then(() => {
      const m = this.state.metronome
      if (!m || m.leaderId !== null || m.planId !== planId) return null
      return this.applyHostMetronome(false, bpm, beatsPerBar)
    })
    this.hostMetronomeChain = run.catch(() => null)
    return run
  }

  private clearMetronomeEndTimer() {
    if (this.metronomeEndTimer) clearTimeout(this.metronomeEndTimer)
    this.metronomeEndTimer = null
  }

  /** 주기 호출(500ms). engine_stats.running=false가 이어지면 엔진이 죽은 것으로 보고 정지 (L7) */
  async pollStats(): Promise<void> {
    if (this.state.phase !== 'running') return
    const gen = this.gen
    // 통계 요청은 명령 큐 밖이라 그사이 재추가와 겹칠 수 있다: 요청 순간의 add 시각과 비교한다(#120 L-4)
    const addedAtAtRequest = this.firstAudio?.addedAt
    if (this.statsInFlight) return
    let stats: EngineStats
    this.statsInFlight = true
    try {
      stats = await this.engine.stats()
    } catch {
      return
    } finally {
      this.statsInFlight = false
    }
    if (gen !== this.gen || this.state.phase !== 'running') return
    // 장치 분실·드라이버 리셋은 정지하지 않고 엔진만 다시 연다(DeviceRecovery가 디바운스·재시작). "엔진이 죽었다"로 세지 않는다
    if (this.deviceRecovery.onStats(stats)) {
      this.deadStats = 0
      return
    }
    if (!stats.running) {
      // 복구되지 않는 스트림 오류(streamFailed)와 원인 모를 정지
      this.deadStats++
      if (this.deadStats >= this.deadStatsThreshold) {
        await this.stop({ notify: true, error: '오디오 엔진이 멈췄습니다 (장치 분리 등). 연주를 다시 시작해주세요.' })
      }
      return
    }
    this.deadStats = 0
    if (this.firstAudio) this.firstAudio = noteStats(this.firstAudio, stats.peers, addedAtAtRequest)
    this.setState({ stats, firstAudio: summarizeFirstAudio(this.firstAudio, stats.peers) })
    this.clearFinishedRemoteMetronome(stats)
    this.backing?.onStats(stats)
    this.relay.onStats(stats)
  }

  dispose(): void {
    this.deviceRecovery.dispose()
    this.clearMetronomeEndTimer()
    this.peerConnector.dispose()
    this.clearReconnectTimer()
    this.relay.dispose()
    if (this.state.phase !== 'idle') void this.stop({ notify: true })
  }

  // ---------------------------------------------------------------- 내부

  private runActions(actions: SessionAction[]) {
    for (const action of actions) {
      switch (action.kind) {
        case 'broadcast':
          this.env.send({ type: 'native-descriptor', descriptor: action.descriptor })
          break
        case 'sendTo':
          this.env.send({ type: 'native-descriptor', to: action.peerId, descriptor: action.descriptor })
          break
        case 'addPeer':
          this.peerConnector.add(action.peerId, action.descriptor)
          break
        case 'removePeer':
          this.enqueue(() => this.engine.removePeer(action.peerId)).catch((err) => console.warn('[Native] remove_peer 실패:', errorText(err)))
          break
        case 'rejectPeer':
          console.warn('[Native] 최대 연주자 수 초과 — 자리가 나면 연결:', action.peerId.slice(0, 8))
          break
      }
    }
  }

  /**
   * 큐에서 engine_add_peer를 부르는 순간(PeerConnector가 알린다): 엔진 firstAudioMs의 기준 시각을 첫 소리 추적에 적는다.
   * 입장 → 이 호출(entryLeadMs)도 같은 순간으로 돌려줘 엔진에 넘긴다 — 진단 결과표가 "입장 후 첫 소리"를 가른다(GOAL 3-3)
   */
  private noteAddPeer(peerId: string): number | null {
    if (!this.firstAudio) return null
    const now = this.now()
    this.firstAudio = noteAddPeer(this.firstAudio, peerId, now)
    return entryLeadMs(this.firstAudio, peerId, now)
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }
}
