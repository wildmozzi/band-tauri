/**
 * 설정 화면 테스트 모니터의 수명(#308 L4): 시작·정지, 0.1초마다 통계 읽기, 드라이버 리셋 재시작과 안내·반복 상한, 폴백 알림.
 * React 밖 컨트롤러 — AudioSettingsProvider는 만들고(`useState`), 상태를 구독하고(`useSyncExternalStore`), 이벤트(합주 시작·설정 변경)를
 * 넘기기만 한다. 시작·정지가 겹치지 않는 규칙(L8)과 리셋 다시 열기 순서는 native/settingsSync의 TestMonitorControl.
 * 지연 묶음(AudioSettingsContext 본체)에만 실린다.
 */
import { engineErrorMessage, engineStats, engineTestStart, engineTestStop, type EngineConfig } from '../../native/engineApi'
import { TestMonitorControl } from '../../native/settingsSync'
import { engineErrorText } from '../../native/engineErrors'
import type { PreparedRun } from './audioSettingsHook'
import { TestStatsStore } from './testStatsStore'

/** 루프백 보정값 저장소도 데스크톱 전용(테스트 모니터를 켤 때만 쓴다) — 데스크톱 앱은 엔진 런타임 묶음과 함께 이미 받아 둔 모듈이다 */
const loadLoopbackOffsetStore = () => import('../../native/loopbackOffsetStore')
/** 테스트 모니터의 드라이버 리셋 문구·대기·반복 상한도 데스크톱 전용 — 리셋 요청을 볼 때 받는다(#263 리뷰 M-1) */
const loadTestMonitorReset = () => import('../../native/testMonitorReset')

const TEST_POLL_MS = 100

export const ENGINE_IN_USE_MESSAGE = '합주 중에는 테스트할 수 없습니다. 연주를 멈춘 뒤 다시 시도하세요.'

export interface TestMonitorState {
  isTesting: boolean
  testError: string | null
  /** 테스트 모니터를 이번 실행에서 폴백으로 시작했을 때 알림(설정 화면에 보인다) */
  testNotice: string | null
  /**
   * 드라이버 리셋으로 다시 여는 중·다시 열었음 안내. 폴백 알림(testNotice)과 따로 둔다 — 리셋 안내가 폴백 알림을 덮어써 지우지 않고,
   * 테스트를 끄거나 다시 켜면 지운다("다시 시작했습니다"는 잠시 뒤에도 지운다) (#263 리뷰 L-1)
   */
  testResetNotice: string | null
}

export interface TestMonitorDeps {
  /** 데스크톱 앱인가(웹에서는 시작하지 않는다) */
  isNativeMode: boolean
  /** 합주 엔진이 도는가(그동안은 시작하지 않는다) */
  isEngineInUse(): boolean
  /** 이번 실행 설정(폴백 적용·검증). AudioSettingsProvider의 prepareRunConfig */
  prepareRunConfig(): Promise<PreparedRun>
  /** 이번 실행 설정이 아직 없을 때 쓸 저장값 */
  savedConfig(): EngineConfig
}

export class TestMonitorController {
  /** 엔진 통계(0.1초마다) — 설정 화면이 값을 골라 구독한다 */
  readonly stats = new TestStatsStore()
  private state: TestMonitorState = { isTesting: false, testError: null, testNotice: null, testResetNotice: null }
  private readonly listeners = new Set<() => void>()
  // 시작 중에 stop이 와도 시작이 끝난 뒤 정지 (L8: 합주 엔진 시작과 겹치지 않게)
  private readonly control: TestMonitorControl
  /** startTest가 prepareRunConfig로 고친 이번 실행 설정(저장값이 아님) */
  private runConfig: EngineConfig | null = null
  /** 테스트 모니터에서 이미 알린 폴백 문구(앱 실행마다 한 번) */
  private readonly shownNotices = new Set<string>()
  private resetNoticeTimer: ReturnType<typeof setTimeout> | null = null
  /** 이번 테스트의 리셋 재시작 반복 상한(테스트를 켤 때마다 새로 센다, #263 리뷰 L-3) */
  private resetLimiter: { allow(now: number): boolean } | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  /** 폴링을 멈출 때마다 오른다 — 응답이 늦게 온 옛 주기는 버린다 */
  private pollGen = 0

  constructor(private readonly deps: TestMonitorDeps) {
    this.control = new TestMonitorControl({
      start: async () => {
        const cfg = this.runConfig ?? this.deps.savedConfig()
        await engineTestStart(cfg)
        // 앱 재시작 뒤에도 같은 장치 구성이면 메트로놈 출력 지연 보정값을 다시 넣는다(P2-3c). 기다리지 않는다(시작 흐름을 늦추지 않게)
        void loadLoopbackOffsetStore().then((m) => m.reapplyLoopbackOffsetInBackground(cfg), () => {})
        return null
      },
      stop: () => engineTestStop(),
    })
  }

  getState = (): TestMonitorState => this.state

  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify)
    return () => this.listeners.delete(notify)
  }

  /** 켜는 중·켜짐·리셋으로 다시 여는 중 */
  get isBusy(): boolean {
    return this.control.isActive || this.control.isStarting || this.control.isRestarting
  }

  start = async (): Promise<void> => {
    if (!this.deps.isNativeMode || this.isBusy) return
    if (this.deps.isEngineInUse()) {
      this.patch({ testError: ENGINE_IN_USE_MESSAGE })
      return
    }
    // 시작 전 검증은 이번 실행 설정(prepareRunConfig가 폴백 적용 뒤 다시 검증)으로 한다 — 저장값 검증을 먼저 하면
    // 폴백으로 풀릴 문제(예: 기본 입력 장치가 바뀌어 채널이 모자람)에서 막힌다(#251 리뷰 Low-4)
    const run = await this.deps.prepareRunConfig()
    if (run.issues.length > 0) {
      this.patch({ testError: run.issues[0].message })
      return
    }
    this.patch({ testError: null })
    this.showResetNotice(null)
    this.resetLimiter = null
    this.runConfig = run.config
    try {
      await this.control.start()
      this.setTesting(this.control.isActive)
      // 테스트 모니터 알림은 앱 실행마다 한 번(합주실 띠와 따로 센다 — #251 리뷰 Low-5)
      if (run.notice && !this.shownNotices.has(run.notice)) {
        this.shownNotices.add(run.notice)
        this.patch({ testNotice: run.notice })
      }
    } catch (err) {
      this.patch({ testError: engineErrorText(err) })
    }
  }

  stop = async (): Promise<void> => {
    this.setTesting(false)
    this.stats.set(null)
    this.showResetNotice(null)
    try {
      await this.control.stop()
    } catch (err) {
      console.warn('[AudioSettings] 테스트 정지 실패:', engineErrorMessage(err))
    }
  }

  /**
   * 설정이 바뀌었다: 이전 설정의 테스트는 의미가 없으므로 중지. 드라이버 리셋으로 다시 여는 대기 중에도(켜짐·켜는 중이 둘 다 아닌 창)
   * 멈춘다 — 안 그러면 옛 설정으로 다시 켜진다(#263 리뷰 L-2)
   */
  configChanged(): void {
    if (this.isBusy) void this.stop()
  }

  /** Provider가 내려갈 때: 폴링·안내 타이머를 멈춘다(엔진 테스트는 끄지 않는다 — 예전 동작). 다시 켜면 다시 돈다 */
  dispose(): void {
    this.stopPolling()
    if (this.resetNoticeTimer) clearTimeout(this.resetNoticeTimer)
    this.resetNoticeTimer = null
  }

  private patch(next: Partial<TestMonitorState>): void {
    this.state = { ...this.state, ...next }
    this.listeners.forEach((notify) => notify())
  }

  private setTesting(on: boolean): void {
    if (on) this.startPolling()
    else this.stopPolling()
    if (this.state.isTesting !== on) this.patch({ isTesting: on })
  }

  private showResetNotice(notice: string | null, clearAfterMs?: number): void {
    if (this.resetNoticeTimer) clearTimeout(this.resetNoticeTimer)
    this.resetNoticeTimer = null
    this.patch({ testResetNotice: notice })
    if (notice && clearAfterMs !== undefined) {
      this.resetNoticeTimer = setTimeout(() => {
        this.resetNoticeTimer = null
        this.patch({ testResetNotice: null })
      }, clearAfterMs)
    }
  }

  private stopPolling(): void {
    if (this.pollTimer === null) return
    this.pollGen++
    clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  private startPolling(): void {
    if (this.pollTimer !== null) return
    const gen = this.pollGen
    const cancelled = () => gen !== this.pollGen
    // 앞 요청이 아직이면(느린 응답) 이번 주기는 건너뛰고 마지막 표시를 둔다(#214 리뷰 L4)
    let inFlight = false
    this.pollTimer = setInterval(async () => {
      if (inFlight) return
      inFlight = true
      try {
        const s = await engineStats()
        if (cancelled()) return
        // 드라이버 리셋 요청(ASIO 제어판에서 버퍼 크기 변경 등, 엔진 deviceReset): 버퍼를 맞춰 보는 가장 흔한 자리가 이 테스트
        // 모니터다 — 합주와 같은 규칙으로 같은 장치만 다시 연다(#261 재리뷰 L4). 다시 여는 동안은 옛 통계를 그대로 둔다
        if (s?.deviceReset) {
          if (this.control.isRestarting) return
          // 문구·대기·상한은 지연 묶음(웹 첫 화면에 싣지 않는다). 못 받으면 다음 주기에 다시 온다(엔진은 deviceReset을 계속 보고한다)
          const reset = await loadTestMonitorReset()
          if (cancelled() || this.control.isRestarting) return
          // 끝없이 다시 열지 않는다: 짧은 시간에 너무 자주 오면 멈추고 알린다(#263 리뷰 L-3)
          const limiter = (this.resetLimiter ??= new reset.TestResetLimiter())
          if (!limiter.allow(Date.now())) {
            await this.stop()
            this.patch({ testError: reset.TEST_RESET_REPEAT_MESSAGE })
            return
          }
          this.showResetNotice(reset.TEST_RESET_RESTARTING_MESSAGE)
          const r = await this.control.restart(reset.TEST_RESET_RETRY_DELAYS_MS)
          if (r === 'restarted') this.showResetNotice(reset.TEST_RESET_RESTARTED_MESSAGE, reset.TEST_RESET_NOTICE_MS)
          else if (r === 'failed') {
            this.showResetNotice(null)
            this.setTesting(false)
            this.stats.set(null)
            this.patch({ testError: reset.TEST_RESET_FAILED_MESSAGE })
          }
          // 'cancelled'(다시 여는 사이 테스트를 끔·설정 변경·합주 시작): 그 정지(stop)가 안내를 이미 지웠다(#263 리뷰 L-1)
          return
        }
        this.stats.set(s)
      } catch {
        // 무시
      } finally {
        inFlight = false
      }
    }, TEST_POLL_MS)
  }
}
