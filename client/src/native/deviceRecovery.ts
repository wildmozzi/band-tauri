/**
 * 연주 세션의 장치 분실·드라이버 리셋 자동 재시작(#206 후보, P1-11) — React 비의존. PerformSession이 하나 갖고 수명을 알려 준다
 * (PerformRelay·PeerConnector와 같은 방식, docs/frontend-architecture.md 3절 "연주 세션의 하위 객체").
 *
 * - 통계(`onStats`)에서 장치 분실을 가려내고(디바운스), 재시작 사다리를 돈다: 대기 → 다시 열기 → 실패하면 다음 시도.
 * - 반복 상한(장치 분실·리셋 따로), 재시작 중 표시(`active`), 대기 중 취소(`cancel`), 안내 띠와 그 타이머를 갖는다.
 *
 * 엔진을 멈추고 다시 여는 일 자체(`stopForRestart`·`restartWith` — 세대·큐·방장 메트로놈 기억)는 세션의 것이다. 여기는 그것을
 * 언제·어떤 설정으로 부를지만 정하고, 결과(안내 띠, 포기)를 콜백으로 알린다. 화면 상태(`PerformState.deviceNotice`)의 주인은 세션이다.
 */
import type { EngineConfig, EngineStats } from './engineApi'
import type { PerformHost } from './performHost'
import {
  DEVICE_RECOVERED_MESSAGE,
  DEVICE_RECOVERED_DEFAULT_MESSAGE,
  DEVICE_LOST_FAILED_MESSAGE,
  DEVICE_LOST_REPEAT_MESSAGE,
  DEVICE_RESET_RECOVERED_MESSAGE,
  DEVICE_RESET_REPEAT_MESSAGE,
  DEVICE_RESET_FAILED_MESSAGE,
} from './performMessages'
import { DEVICE_RECOVERING_MESSAGE, DEVICE_RESET_RECOVERING_MESSAGE } from './performSignals'

/** 같은 드라이버의 기본 장치(장치 id null, 입력 채널 처음부터) — 쓰던 장치가 사라졌을 때 */
export function withDefaultDevices(config: EngineConfig): EngineConfig {
  return {
    ...config,
    inputDevice: null,
    outputDevice: null,
    inputChannels: config.channels === 2 ? [0, 1] : [0],
  }
}

/** 리셋 재시작이 모두 실패했을 때 안내: 고정 문구 + (있으면) 마지막 엔진 시작 실패 사유 */
export function deviceResetFailedMessage(lastError: string | null): string {
  return lastError ? `${DEVICE_RESET_FAILED_MESSAGE} (${lastError})` : DEVICE_RESET_FAILED_MESSAGE
}

/** 다시 열 때 쓰는 시작 설정에서 이 객체가 보는 부분(세션의 StartOptions) */
export interface RecoverableStart {
  config: EngineConfig
}

/** 연주 세션이 넘겨 주는 통로와 조회. 세션의 필드는 직접 만지지 않는다 */
export interface DeviceRecoveryHost<S extends RecoverableStart> extends Pick<PerformHost, 'isRunning'> {
  /** 지금 clientId — 시도 중에 바뀌었으면(재연결) 그 시도는 세지 않는다 */
  getSelfId(): string | null
  /** 마지막으로 엔진을 연 설정. 없으면 재시작하지 않는다 */
  lastStart(): S | null
  /** 서버에 알리지 않고 엔진만 멈춘다(재시작 앞 정지 — phase는 'restarting') */
  stopForRestart(): Promise<void>
  /** 엔진을 opts로 다시 연다. 성공하면 true */
  restartWith(opts: S): Promise<boolean>
  /** 반복 상한을 넘었다: 연주를 멈추고(서버에 알림) 안내한다. 세션의 정지는 `cancel()`을 부른다 */
  stopWithError(error: string): Promise<void>
  /** 모든 시도가 실패했다: 세션이 서버에 연주 중단을 알리고(재시작 앞 정지는 알리지 않았다) idle로 내린다 */
  gaveUp(error: string): void
  /** 안내 띠가 바뀌었다 → PerformState.deviceNotice */
  onNotice(notice: string | null): void
}

export interface DeviceRecoveryOptions {
  /** 단조 시계(ms) — 세션과 같은 시계 */
  now: () => number
  /** deviceLost를 이만큼 연속으로 봐야 재시작한다(디바운스 — 세션의 deadStatsThreshold) */
  lostPollsToRecover: number
  /** 장치 분실 뒤 재시작 시도 전 대기(ms). 시도 횟수 = 길이 */
  lostDelaysMs: number[]
  /** 이 시간(ms) 안에 장치 분실이 lostMaxRecoveries번을 넘으면 자동 재시작 대신 정지 */
  lostWindowMs: number
  lostMaxRecoveries: number
  /** 드라이버 리셋 재시작의 반복 상한 — 장치 분실과 따로 센다(#261 리뷰 M1) */
  resetWindowMs: number
  resetMaxRecoveries: number
  /** 드라이버 리셋 재시작의 시도 전 대기(ms). 시도 횟수 = 길이, 모두 같은 장치로 연다(#261 재리뷰 M1) */
  resetDelaysMs: number[]
  /** 재시작 성공 안내를 보여 줄 시간(ms) */
  noticeMs: number
}

export class DeviceRecovery<S extends RecoverableStart> {
  /** 장치 분실 자동 재시작 중. 바깥(사용자·퇴장)에서 stop하면 false가 되어 재시작을 그만둔다 */
  private recovering = false
  /**
   * 장치 재시작(recover) 세대. 재시작을 시작할 때와 바깥 정지(사용자·퇴장) 때 오른다 — 대기 중이던 옛 반복문이
   * 깨어났을 때 그사이 정지 → 다시 시작 → 새 재시작이 있었으면(recovering이 다시 true) 제 것이 아님을 안다(#263 리뷰 L-4)
   */
  private epoch = 0
  /** deviceLost를 연속으로 본 폴링 수(디바운스) */
  private lostPolls = 0
  /** 최근 장치 분실 시각들(반복 판정) */
  private lostTimes: number[] = []
  /** 최근 드라이버 리셋 재시작 시각들(반복 판정, 장치 분실과 따로) */
  private resetTimes: number[] = []
  /** 장치 재시작 중 마지막 엔진 시작 실패 사유(리셋 재시작이 전부 실패했을 때 안내에 붙인다) */
  private lastError: string | null = null
  /**
   * 세션에 마지막으로 알린 안내 띠 — `PerformState.deviceNotice`의 사본. 전제: 세션은 deviceNotice를 `onNotice`로만 쓴다.
   * 세션이 (`stop()` 등에서) deviceNotice를 직접 지우면 이 사본과 어긋나, 같은 문구를 다시 띄울 때 "바뀌지 않았다"로 보고 알리지 않는다
   */
  private notice: string | null = null
  private noticeTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly host: DeviceRecoveryHost<S>, private readonly opts: DeviceRecoveryOptions) {}

  // ---------------------------------------------------------------- 수명(PerformSession이 부른다)

  /** 장치 재시작이 돌고 있는가 — 세션은 그동안 시작 실패를 오류로 보이지 않고, welcome·restart()의 다시 열기를 이 재시작에 맡긴다 */
  get active(): boolean {
    return this.recovering
  }

  /** 엔진이 떴다(시작·재시작) */
  engineStarted(): void {
    this.lostPolls = 0
  }

  /** 재시작 중의 엔진 시작이 실패했다(세션은 오류로 보이지 않는다, #208 리뷰 L-4) — 사유만 기억한다 */
  startFailed(error: string): void {
    this.lastError = error
  }

  /**
   * 바깥 정지(사용자·퇴장·다른 오류 — 재시작 앞 정지는 아님): 진행 중인 재시작을 그만두게 하고 안내 띠를 내린다.
   * 대기 중인 재시작 반복문은 깨어나서 그만둔다 — 그 뒤 새 재시작이 시작돼 있어도(#263 리뷰 L-4)
   */
  cancel(): void {
    this.epoch++
    if (this.recovering) {
      this.recovering = false
      this.setNotice(null)
    }
  }

  /**
   * 엔진 통계(500ms, 세션이 세대·phase를 확인한 뒤 부른다). 장치 분실이면 true — 세션은 이 표본을 "엔진이 죽었다"로 세지 않는다.
   *
   * 장치 분실(헤드폰 연결로 기본 장치 변경, 공유 모드 포맷 변경, USB 분리): 합주를 끝내지 않고 엔진만 다시 연다.
   * 복구되지 않는 스트림 오류(streamFailed)와 원인 모를 정지는 세션이 정지한다 (#206 후보, 엔진 계약 native-engine-design.md deviceLost)
   * 한 번의 통계로는 재시작하지 않는다: 콜백이 잠깐(1초) 멈춘 것도 deviceLost로 보이고 곧 풀린다 —
   * 재시작은 피어 재연결·메트로놈 새 박 0·녹음 종료를 부르므로 lostPollsToRecover번 연속일 때만 (#208 리뷰 L-1)
   * 드라이버 리셋 요청(deviceReset, P1-11)은 엔진이 이미 디바운스했고 풀리지 않는 값이라 첫 통계에서 바로 다시 연다
   */
  onStats(stats: EngineStats): boolean {
    if (stats.running || !stats.deviceLost || stats.streamFailed || !this.host.lastStart()) {
      this.lostPolls = 0
      return false
    }
    this.lostPolls++
    if (stats.deviceReset || this.lostPolls >= this.opts.lostPollsToRecover) {
      this.lostPolls = 0
      void this.recover(stats.deviceReset ? 'reset' : 'lost')
    }
    return true
  }

  dispose(): void {
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.noticeTimer = null
  }

  // ---------------------------------------------------------------- 내부

  /**
   * 장치 분실 자동 재시작. 서버 세션·연주자 상태는 그대로 두고(stop-performing을 보내지 않음) 엔진만 다시 연다 — 같은 clientId라
   * 다른 연주자는 새 descriptor로 다시 붙고, 관람 방송은 엔진이 다시 뜨면 방송 담당이 다시 offer한다.
   * 짧은 시간에 반복되면(장치가 계속 흔들림) 재시작하지 않고 정지한다. 사유에 따라 다시 여는 사다리가 다르다:
   * - 'lost'(장치 분실): 1) 같은 설정으로 다시 시도, 2) 장치를 지정했으면 마지막 시도는 기본 장치로(쓰던 장치가 사라졌을 수 있다),
   *   3) 모두 실패하면 정지·안내. 반복 상한 60초에 3번.
   * - 'reset'(드라이버 리셋 요청 — ASIO 제어판 버퍼 크기 변경 등, 엔진 deviceReset): 장치는 그대로 있고 드라이버가 재설정하느라
   *   잠깐 열리지 않을 뿐이다. **같은 장치로만** 간격을 늘려 가며 여러 번 시도하고(resetDelaysMs), 모두 실패해도 기본 장치로
   *   넘어가지 않는다 — ASIO의 "기본 장치"는 목록의 첫 드라이버(ASIO4ALL 등)라 조용히 다른 드라이버로 바뀌고 lastStart가 그것으로
   *   굳었다(#261 재리뷰 M1). 실패하면 DEVICE_RESET_FAILED_MESSAGE로 정지하고 lastStart(쓰던 장치 설정)는 그대로 둔다.
   *   반복 상한은 장치 분실과 따로 더 넉넉하게 센다(기본 60초에 8번, #261 리뷰 M1).
   * 저장된 장치가 이 PC에 없어 시작할 때 기본 장치로 여는 폴백(#251, prepareRunConfig)은 이 경로와 무관하다(연주 시작 전 판단).
   */
  private async recover(reason: 'lost' | 'reset'): Promise<void> {
    const last = this.host.lastStart()
    if (this.recovering || !last || !this.host.isRunning()) return
    const isReset = reason === 'reset'
    const now = this.opts.now()
    const [windowMs, max] = isReset ? [this.opts.resetWindowMs, this.opts.resetMaxRecoveries] : [this.opts.lostWindowMs, this.opts.lostMaxRecoveries]
    const times = (isReset ? this.resetTimes : this.lostTimes).filter((t) => now - t < windowMs)
    times.push(now)
    if (isReset) this.resetTimes = times
    else this.lostTimes = times
    if (times.length > max) {
      await this.host.stopWithError(isReset ? DEVICE_RESET_REPEAT_MESSAGE : DEVICE_LOST_REPEAT_MESSAGE)
      return
    }

    this.recovering = true
    const epoch = ++this.epoch
    // 바깥 정지(사용자·퇴장)가 있었으면 이 반복문은 끝이다 — 그 뒤 다시 시작해 새 재시작이 돌고 있어도 끼어들지 않는다(#263 리뷰 L-4)
    const cancelled = () => epoch !== this.epoch || !this.recovering
    this.lastError = null
    this.setNotice(isReset ? DEVICE_RESET_RECOVERING_MESSAGE : DEVICE_RECOVERING_MESSAGE)
    // 참고(#208 리뷰 L-5): 장치 분실에서 기본 장치로 대체해 성공하면 lastStart가 기본 장치 설정이 된다 — 이후 재시작(ssrc/clientId)도
    // 지금 실제로 쓰는 장치로 연다(사라진 장치를 다시 고르지 않음). 사용자가 다시 시작하면 그때 설정을 쓴다.
    // 리셋 재시작은 늘 `last` 그대로 열므로 lastStart가 바뀌지 않는다
    const delays = isReset ? this.opts.resetDelaysMs : this.opts.lostDelaysMs
    const hasExplicitDevice = last.config.inputDevice !== null || last.config.outputDevice !== null
    let retriedForNewId = false
    for (let i = 0; i < delays.length; i++) {
      const useDefault = !isReset && hasExplicitDevice && i === delays.length - 1
      const opts: S = useDefault ? { ...last, config: withDefaultDevices(last.config) } : last
      if (this.host.isRunning()) await this.host.stopForRestart()
      await new Promise((r) => setTimeout(r, delays[i]))
      if (cancelled()) return // 그 사이 사용자가 멈추거나 나갔다
      const idBefore = this.host.getSelfId()
      const ok = await this.host.restartWith(opts)
      if (cancelled()) return
      // 시도 중에 clientId가 바뀌어(재연결) 버려진 시도는 세지 않고 같은 시도를 한 번 더 한다(새 id로)
      if (!ok && this.host.getSelfId() !== idBefore && !retriedForNewId) {
        retriedForNewId = true
        i--
        continue
      }
      if (ok) {
        this.recovering = false
        const recovered = isReset ? DEVICE_RESET_RECOVERED_MESSAGE : DEVICE_RECOVERED_MESSAGE
        this.setNotice(useDefault ? DEVICE_RECOVERED_DEFAULT_MESSAGE : recovered, this.opts.noticeMs)
        return
      }
      if (isReset) console.warn(`[Native] 드라이버 리셋 재시작 ${i + 1}/${delays.length}번째 시도 실패: ${this.lastError ?? '알 수 없음'}`)
    }
    // 모두 실패: 세션이 서버에 연주 중단을 알린다(재시작 앞 정지는 알리지 않았다)
    this.recovering = false
    this.setNotice(null)
    // 리셋: 다른 장치로 바꾸지 않았다는 것과 마지막 실패 사유를 알린다. lastStart는 쓰던 장치 그대로다
    this.host.gaveUp(isReset ? deviceResetFailedMessage(this.lastError) : DEVICE_LOST_FAILED_MESSAGE)
  }

  private setNotice(notice: string | null, clearAfterMs?: number) {
    if (this.noticeTimer) clearTimeout(this.noticeTimer)
    this.noticeTimer = null
    if (this.notice !== notice) {
      this.notice = notice
      this.host.onNotice(notice)
    }
    if (notice && clearAfterMs !== undefined) {
      this.noticeTimer = setTimeout(() => {
        this.noticeTimer = null
        if (this.notice === notice) {
          this.notice = null
          this.host.onNotice(null)
        }
      }, clearAfterMs)
    }
  }
}
