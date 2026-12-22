/**
 * 연주 세션의 릴레이 토큰 관리(P1-4b) — React 비의존. PerformSession이 하나 갖고 수명을 알려 준다(BackingSession과 같은 방식,
 * docs/frontend-architecture.md 3절 "연주 세션의 하위 객체").
 *
 * - 서버 relay-token(내 ssrc)이 오면 engine_set_relay, 받은 시각 + expiresIn 기준 만료 60초 전에 relay-token-request.
 * - 요청에 응답이 없으면(WS 순단 등) retryMs마다 다시 요청한다. 새 토큰이 오면 타이머가 다시 잡힌다.
 * - 엔진이 릴레이를 expired/unreachable로 보고하면 갱신 시각을 기다리지 않고 바로 다시 요청한다(retryMs에 한 번까지).
 *
 * 형식 검증·갱신 시각 계산은 순수 함수(`relayLogic`)에 있고, 여기는 타이머·요청 간격·엔진 호출만 맡는다.
 * 상태(`PerformState.relayError`)는 세션이 갖는다 — 이 객체는 바뀔 때 `onError`로 알리기만 한다.
 */
import type { EngineStats, RelayConfig } from './engineApi'
import { errorText } from './performErrorText'
import { parseRelayToken, relayNeedsNewToken, relayRefreshDelayMs } from './relayLogic'

/** 이 객체가 쓰는 엔진 커맨드(EngineBackend의 부분) */
export interface RelayEngine {
  /** 릴레이 설정/토큰 갱신 (engine_set_relay) */
  setRelay(relay: RelayConfig | null): Promise<unknown>
}

/** 연주 세션이 넘겨 주는 통로와 조회. 세션의 필드는 직접 만지지 않는다 */
export interface PerformRelayHost {
  send(payload: Record<string, unknown> & { type: string }): void
  /** 연주 세션의 엔진이 돌고 있는가 */
  isRunning(): boolean
  /** 세션의 start/stop 세대. 기다리는 사이 바뀌었으면 그 결과는 옛 엔진의 것이라 버린다 */
  generation(): number
  /** 세션의 엔진 커맨드 큐(시작·정지와 한 줄로) */
  enqueue<T>(fn: () => Promise<T>): Promise<T>
  /** 마지막 engine_set_relay 실패 사유가 바뀌었다(성공하면 null) → PerformState.relayError */
  onError(error: string | null): void
}

export interface PerformRelayOptions {
  /** relay-token-request에 응답이 없을 때 다시 요청하는 간격 */
  retryMs: number
  /** 단조 시계(ms) — 세션과 같은 시계 */
  now: () => number
}

export class PerformRelay {
  /** 지금 엔진의 ssrc (relay-token 대조용). 엔진이 꺼져 있으면 null */
  private localSsrc: number | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** 마지막 relay-token-request 시각(ms, `now` 기준) — 엔진 상태로 인한 즉시 요청의 간격 제한 */
  private lastRequestAt = -Infinity
  /** 세션에 마지막으로 알린 실패 사유 */
  private error: string | null = null
  private readonly retryMs: number
  private readonly now: () => number

  constructor(private readonly engine: RelayEngine, private readonly host: PerformRelayHost, opts: PerformRelayOptions) {
    this.retryMs = opts.retryMs
    this.now = opts.now
  }

  // ---------------------------------------------------------------- 수명(PerformSession이 부른다)

  /** 엔진이 떴다(시작·재시작). 이 ssrc의 토큰만 받는다 */
  engineStarted(ssrc: number): void {
    this.localSsrc = ssrc
  }

  /** 엔진이 멈췄다(정지·재시작 앞 정지). 세션이 같은 때 relayError를 지우므로 따로 알리지 않는다 */
  stopped(): void {
    this.clearTimer()
    this.localSsrc = null
    this.lastRequestAt = -Infinity
    this.error = null
  }

  dispose(): void {
    this.clearTimer()
  }

  /** 서버 relay-token */
  handleSignal(payload: Record<string, unknown>): void {
    const msg = parseRelayToken(payload)
    if (!msg) {
      console.warn('[Native] 잘못된 relay-token 무시')
      return
    }
    // 이전 엔진(재시작 전 ssrc)에 대한 토큰은 버린다. 엔진도 ssrc를 다시 확인한다.
    if (!this.host.isRunning() || msg.ssrc !== this.localSsrc) return
    const gen = this.host.generation()
    const current = () => gen === this.host.generation()
    const config = { addr: msg.addr, token: msg.token, expiresInSec: msg.expiresIn, ...(msg.bindKey ? { bindKey: msg.bindKey } : {}) }
    this.host.enqueue(async () => {
      if (!current()) return null
      try {
        const r = await this.engine.setRelay(config)
        if (current() && this.error) this.setError(null)
        return r
      } catch (err) {
        if (current()) this.setError(errorText(err))
        throw err
      }
    }).catch((err) => console.warn('[Native] 릴레이 설정 실패:', errorText(err)))
    // 내 시계가 아니라 받은 시각 + 남은 수명 기준(시계 오차, M1)
    this.scheduleRefresh(relayRefreshDelayMs(msg.expiresIn))
  }

  /**
   * 엔진 통계(500ms): 엔진이 릴레이를 expired/unreachable로 보고하면(만료, 릴레이가 토큰을 거부해 응답 없음) 갱신 시각을
   * 기다리지 않고 바로 새 토큰을 요청한다(retryMs에 한 번까지). 응답이 없으면 기존 재시도 타이머가 이어 받는다.
   */
  onStats(stats: EngineStats): void {
    if (!relayNeedsNewToken(stats.relay)) return
    if (this.now() - this.lastRequestAt < this.retryMs) return
    this.requestToken()
    this.scheduleRefresh(this.retryMs)
  }

  // ---------------------------------------------------------------- 내부

  private setError(error: string | null) {
    this.error = error
    this.host.onError(error)
  }

  /** 갱신 요청 후 응답이 없으면(WS 순단 등) 다시 요청한다. 새 토큰이 오면 타이머가 다시 잡힌다 */
  private scheduleRefresh(delayMs: number) {
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      if (!this.host.isRunning()) return
      this.requestToken()
      this.scheduleRefresh(this.retryMs)
    }, delayMs)
  }

  private requestToken() {
    this.lastRequestAt = this.now()
    this.host.send({ type: 'relay-token-request' })
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
