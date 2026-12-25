/**
 * 연주 세션의 공유 메트로놈(P2-3) — React 비의존. PerformSession이 하나 갖고 수명을 알려 준다
 * (PerformRelay·PeerConnector·DeviceRecovery와 같은 방식, docs/frontend-architecture.md 3절 "연주 세션의 하위 객체").
 *
 * - 방장 쪽: 계획을 한 줄로 세워 하나씩 엔진에 넣고(`setHostPlan`) 엔진이 정한 startUs를 방에 알린다. 계획 번호,
 *   마디 수 제한 계획(P2-29)의 정지 타이머를 갖는다.
 * - 따르는 쪽: 방장의 `metronome` 신호를 기억했다가 엔진이 돌 때 적용하고, 방장이 사라지거나 계획이 다 울리면 내린다.
 * - 재시작: 엔진만 다시 여는 동안 내가 켠 메트로놈을 기억했다가 새 엔진에서 다시 켠다 — `rememberForRestart` /
 *   `restoreAfterRestart` / `forgetForRestart` 셋이 그 기억을 바꾸는 자리의 전부다(#308 H1 주의, #208 리뷰 L-2).
 *
 * 형식 검증·설정 만들기·정지 시각 계산은 순수 함수(`metronomeLogic`)에, 재시작 때 무엇을 기억할지는 `restartLogic`에 있다.
 * 여기는 타이머·순서·엔진 호출만 맡는다. 화면 상태(`PerformState.metronome`·`metronomeFinishedPlanId`·`error`)와
 * 재시작 상태(`RestartState` — #308 H2, 세션에 하나)의 주인은 세션이다: 지금 값은 host로 묻고, 바뀌면 콜백으로 알린다.
 */
import type { EngineStats, MetronomeBeatUnit, MetronomeConfig, MetronomePlan } from './engineApi'
import {
  clampBars,
  clampBeats,
  clampBpm,
  followConfig,
  metronomeEndDelayMs,
  parseMetronomeSignal,
  stoppedConfig,
  type MetronomeSignalState,
  type MetronomeView,
} from './metronomeLogic'
import { errorText } from './performErrorText'
import type { PerformHost } from './performHost'
import type { HostMetronomeTicket } from './performTypes'
import { enterRestart, forgetHostedMetronome, type HostedLimitedPlan, type RestartState } from './restartLogic'

/** 이 객체가 쓰는 엔진 커맨드(EngineBackend의 부분) */
export interface MetronomeEngine {
  /** 공유 메트로놈 계획 (engine_set_metronome, P2-3) */
  setMetronome(config: MetronomeConfig): Promise<MetronomePlan>
}

/** 연주 세션이 넘겨 주는 통로와 조회. 세션의 필드는 직접 만지지 않는다 */
export interface PerformMetronomeHost extends PerformHost {
  /** 지금 화면에 내보낸 메트로놈(PerformState.metronome). 없으면 null */
  view(): MetronomeView | null
  /** 메트로놈이 바뀌었다 → PerformState.metronome */
  onChange(metronome: MetronomeView | null): void
  /** 마디 수 제한이 있는 내 계획이 정한 마디를 다 울렸다 → PerformState.metronomeFinishedPlanId */
  onFinished(planId: number): void
  /** 방장 메트로놈 설정이 실패했다 → PerformState.error */
  onError(error: string): void
  /** 세션의 재시작 상태 — 이 객체는 그중 "다시 켤 방장 메트로놈"만 바꾼다(밀린 연주 중단 알림은 세션의 일) */
  restartState(): RestartState
  setRestartState(state: RestartState): void
}

export interface PerformMetronomeOptions {
  /** 단조 시계(ms) — 세션과 같은 시계 */
  now: () => number
}

export class PerformMetronome {
  /** 따르는 방장 메트로놈(from = 방장 엔진 peerId) */
  private remote: { from: string; state: MetronomeSignalState } | null = null
  /** 마디 수 제한이 있는 내(방장) 메트로놈이 끝나는 때 정지를 알리는 타이머(P2-29) */
  private endTimer: ReturnType<typeof setTimeout> | null = null
  /** 그 타이머를 건 계획(계획 번호, 마디 수, startUs, 정지 시각) — 재시작 때 같은 계획을 다시 걸려고 기억한다(P2-29 후속) */
  private limitedPlan: (HostedLimitedPlan & { planId: number }) | null = null
  /** 내(방장) 메트로놈 계획 번호(켤 때마다 1씩). 정지 타이머·카운트인이 "지금 계획이 내가 건 것인지" 본다(PR #294 M-1) */
  private hostPlanSeq = 0
  /** 방장 메트로놈 설정을 한 번에 하나씩(메트로놈 칸·녹음 카운트인·정지 타이머·재시작이 겹쳐도 순서대로, PR #294 M-1) */
  private hostChain: Promise<unknown> = Promise.resolve()
  private readonly now: () => number

  constructor(private readonly engine: MetronomeEngine, private readonly host: PerformMetronomeHost, opts: PerformMetronomeOptions) {
    this.now = opts.now
  }

  // ---------------------------------------------------------------- 수명(PerformSession이 부른다)

  /** 엔진이 떴다(시작·재시작). 엔진이 뜨기 전에 받은 방장 메트로놈이 있으면 적용한다(서버도 descriptor를 받으면 다시 보내 준다) */
  engineStarted(): void {
    if (this.remote) this.applyRemote()
  }

  /**
   * 엔진이 멈췄다(정지·재시작 앞 정지). 연주자가 아니면 서버가 메트로놈을 보내지 않으므로 잊는다(다시 시작하면 서버가 현재 상태를
   * 보내 준다). 세션이 같은 때 PerformState.metronome을 지우므로 따로 알리지 않는다
   */
  stopped(): void {
    this.remote = null
    this.clearEndTimer()
  }

  dispose(): void {
    this.clearEndTimer()
  }

  /** 서버 metronome(방장의 계획) */
  handleSignal(payload: Record<string, unknown>): void {
    const msg = parseMetronomeSignal(payload)
    if (!msg) {
      console.warn('[Native] 잘못된 metronome 무시')
      return
    }
    this.remote = msg
    // 다른 사람(새 방장)의 계획이 왔다: 내가 켰던 제한 계획의 정지 알림은 보내지 않는다
    this.clearEndTimer()
    this.host.onChange(
      msg.state.running
        ? {
            running: true,
            bpm: msg.state.bpm,
            beatsPerBar: msg.state.beatsPerBar,
            leaderId: msg.from,
            ...(msg.state.bars ? { bars: msg.state.bars } : {}),
            ...(msg.state.beatUnit === 8 ? { beatUnit: 8 as const } : {}),
          }
        : null,
    )
    if (this.host.isRunning()) this.applyRemote()
  }

  /** 서버가 내 메트로놈을 받지 않았다(방장 아님 등): 내 클릭도 끈다(방 안에서 나만 울리지 않게). 안내는 세션이 한다 */
  rejected(): void {
    const m = this.host.view()
    if (!m || m.leaderId !== null) return
    this.clearEndTimer()
    this.host.onChange(null)
    if (this.host.isRunning()) {
      this.host.enqueue(() => this.engine.setMetronome(stoppedConfig(m.bpm, m.beatsPerBar))).catch(() => {})
    }
  }

  /** 연주자가 떠났다. 방장(메트로놈 기준)이 사라지면 시각 기준이 없다 → 멈춤 */
  peerGone(peerId: string): void {
    if (this.remote?.from !== peerId) return
    const { state } = this.remote
    this.remote = null
    this.host.onChange(null)
    if (this.host.isRunning()) {
      this.host.enqueue(() => this.engine.setMetronome(stoppedConfig(state.bpm, state.beatsPerBar))).catch(() => {})
    }
  }

  /**
   * 엔진 통계(500ms). 따르는 쪽: 엔진이 마디 수 제한 계획을 다 울렸다고 알리면(`finished`) 화면에서 내린다(P2-29). 방장 앱의 정지
   * 알림이 늦거나 오지 않아도(방장 끊김), 다 끝난 계획을 늦게 받았어도(늦은 참가) "울리는 중"으로 남지 않는다.
   * 통계가 지금 따르는 계획의 것인지 startUs·bars로 확인한다(새 계획을 넣기 전에 출발한 통계 응답을 거른다).
   */
  onStats(stats: EngineStats): void {
    const remote = this.remote
    const m = stats.metronome
    if (!remote?.state.running || !remote.state.bars || !m?.finished) return
    if (m.startUs !== remote.state.startUs || (m.bars ?? null) !== remote.state.bars || m.refPeerId !== remote.from) return
    this.remote = null
    if (this.host.view()?.leaderId === remote.from) this.host.onChange(null)
  }

  // ---------------------------------------------------------------- 방장

  /**
   * 방장: 메트로놈 시작(또는 BPM·박자 변경 = 새 박 0으로 다시 시작)·정지. 엔진이 정한 startUs를 방에 알린다.
   * 서버가 방장 여부를 DB로 확인한다(아니면 metronome-host-only 에러 → `rejected`).
   * `bars`(P2-29)를 주면 그 마디만 울리고 멈춘다: 엔진마다 스스로 멈추고, 이 앱은 마지막 박에서 박 간격의 절반 뒤에 정지도 알린다
   * (화면·서버 상태 정리, `bars`를 모르는 옛 앱·옛 서버 호환).
   * 성공하면 켠 계획의 번호와 명령 뒤 지난 시간을 돌려준다(실패·엔진 꺼짐이면 null).
   * 호출은 한 줄로 세워 하나씩 처리한다: 겹친 두 호출의 앞 호출이 건 정지 타이머가 뒤 계획을 끊지 않게(PR #294 M-1)
   */
  setHostPlan(running: boolean, bpm: number, beatsPerBar: number, bars?: number | null, beatUnit?: MetronomeBeatUnit): Promise<HostMetronomeTicket | null> {
    const run = this.hostChain.then(() => this.applyHost(running, bpm, beatsPerBar, bars, beatUnit))
    this.hostChain = run.catch(() => null)
    return run
  }

  // ---------------------------------------------------------------- 재시작 (엔진만 다시 여는 동안의 방장 메트로놈)

  /**
   * 재시작 앞 정지 직전: 내가 켠 메트로놈이 있으면 따르는 쪽에 정지를 알리고(옛 엔진의 startUs로 계속 돌지 않게) 기억해 둔다.
   * 무엇을 알리고 기억할지는 `restartLogic.enterRestart`가 정한다(마디 수 제한 계획은 정지만 알린다)
   */
  rememberForRestart(): void {
    const view = this.host.view()
    const lp = this.limitedPlan
    const limited = lp && view?.planId === lp.planId ? { bars: lp.bars, startUs: lp.startUs, endsAtMs: lp.endsAtMs } : null
    const { state, metronomeToStop } = enterRestart(this.host.restartState(), view, limited)
    this.host.setRestartState(state)
    if (metronomeToStop) {
      this.host.send({ type: 'metronome', state: { running: false, bpm: metronomeToStop.bpm, beatsPerBar: metronomeToStop.beatsPerBar, startUs: 0 } })
    }
  }

  /**
   * 재시작이 엔진을 다시 띄웠다: 기억해 둔 방장 메트로놈을 새 엔진에서 다시 켠다. 기억은 켜기 전에 버린다.
   * 계속 울리던 메트로놈은 새 박 0으로, 마디 수 제한 계획은 같은 startUs로(남은 박만 원래 자리에 — 엔진 시계는 이어진다) 다시 걸고
   * 정지 알림도 원래 시각에 맞춘다. 제한 계획의 정지 시각이 이미 지났으면(다 울렸다) 다시 켜지 않는다(P2-29 후속)
   */
  async restoreAfterRestart(): Promise<void> {
    const hosted = this.host.restartState().hostedMetronome
    this.forgetForRestart()
    if (!hosted) return
    const { limited } = hosted
    if (!limited) {
      await this.setHostPlan(true, hosted.bpm, hosted.beatsPerBar, null, hosted.beatUnit)
      return
    }
    if (limited.endsAtMs <= this.now()) return
    const run = this.hostChain.then(() => this.applyHost(true, hosted.bpm, hosted.beatsPerBar, limited.bars, hosted.beatUnit, limited))
    this.hostChain = run.catch(() => null)
    await run
  }

  /**
   * 기억을 버린다. 재시작이 아닌 길로 연주가 끝나거나 새로 시작될 때(사용자 시작·바깥 정지·장치 재시작 포기) 세션이 부른다 —
   * 옛 재시작이 남긴 BPM을 다음 연주·다음 재시작이 저절로 켜지 않게 (#208 리뷰 L-2)
   */
  forgetForRestart(): void {
    this.host.setRestartState(forgetHostedMetronome(this.host.restartState()))
  }

  // ---------------------------------------------------------------- 내부

  private applyRemote(): void {
    const m = this.remote
    if (!m) return
    const gen = this.host.generation()
    this.host.enqueue(async () => {
      if (gen !== this.host.generation()) return null
      return this.engine.setMetronome(followConfig(m.from, m.state))
    }).catch((err) => console.warn('[Native] 메트로놈 적용 실패:', errorText(err)))
  }

  private async applyHost(
    running: boolean,
    bpm: number,
    beatsPerBar: number,
    bars?: number | null,
    beatUnit?: MetronomeBeatUnit,
    /** 재시작 뒤 다시 거는 마디 수 제한 계획: 그 startUs로 걸고 정지 알림도 원래 시각에(P2-29 후속) */
    resume?: HostedLimitedPlan,
  ): Promise<HostMetronomeTicket | null> {
    if (!this.host.isRunning()) return null
    const gen = this.host.generation()
    this.clearEndTimer()
    const config: MetronomeConfig = {
      running,
      bpm: clampBpm(bpm),
      beatsPerBar: clampBeats(beatsPerBar),
      ...(running && bars ? { bars: clampBars(bars) } : {}),
      ...(running && beatUnit === 8 ? { beatUnit: 8 as const } : {}),
      ...(running && resume ? { startUs: resume.startUs } : {}),
    }
    let plan: MetronomePlan
    let issuedAt = this.now()
    try {
      plan = await this.host.enqueue(() => {
        issuedAt = this.now()
        return this.engine.setMetronome(config)
      })
    } catch (err) {
      if (gen === this.host.generation()) this.host.onError(`메트로놈 설정 실패: ${errorText(err)}`)
      return null
    }
    if (gen !== this.host.generation()) return null
    // 기다리는 사이 다른 경로(서버 거부 등)가 타이머를 걸었을 수는 없지만, 새 계획 앞에서는 언제나 옛 타이머를 지운다
    this.clearEndTimer()
    this.remote = null
    const planBars = running && plan.bars ? plan.bars : null
    // 박 단위(P2-31): 엔진이 적용했다고 돌려준 값만 알린다(옛 엔진은 모르고 4로 울린다)
    const planUnit = running && plan.beatUnit === 8 ? ({ beatUnit: 8 } as const) : {}
    const planId = running ? ++this.hostPlanSeq : null
    this.host.onChange(
      running && planId !== null
        ? { running, bpm: plan.bpm, beatsPerBar: plan.beatsPerBar, leaderId: null, planId, ...(planBars ? { bars: planBars } : {}), ...planUnit }
        : null,
    )
    this.host.send({
      type: 'metronome',
      state: { running: plan.running, bpm: plan.bpm, beatsPerBar: plan.beatsPerBar, startUs: plan.startUs, ...(planBars ? { bars: planBars } : {}), ...planUnit },
    })
    if (planBars && planId !== null) {
      // 엔진이 박 0을 정한 것은 이 응답보다 앞이라, 지금부터 재면 정지는 조금 늦는 쪽이다(마지막 박을 자르지 않는다).
      // 재시작 뒤 다시 건 계획은 원래 정지 시각 그대로
      const delay = resume ? Math.max(0, resume.endsAtMs - this.now()) : metronomeEndDelayMs(plan.bpm, plan.beatsPerBar, planBars)
      this.limitedPlan = { planId, bars: planBars, startUs: plan.startUs, endsAtMs: this.now() + delay }
      this.endTimer = setTimeout(() => {
        this.endTimer = null
        const m = this.host.view()
        // 지금 계획이 이 타이머를 건 계획일 때만 멈춘다(그사이 다시 켰거나 바뀌었으면 그 계획의 일이다)
        if (gen !== this.host.generation() || !this.host.isRunning() || !m || m.leaderId !== null || m.planId !== planId) return
        this.host.onFinished(planId)
        void this.stopHostPlanIfCurrent(planId, plan.bpm, plan.beatsPerBar)
      }, delay)
    }
    return { planId, sinceIssuedMs: Math.max(0, this.now() - issuedAt), startUs: running ? plan.startUs : null }
  }

  /**
   * 마디 제한 계획의 정지. 줄에 선 뒤 차례가 왔을 때 지금 계획이 여전히 planId인지 다시 본다 —
   * 새 계획은 줄에서 시작할 때 옛 타이머를 지우므로 지금은 겹치지 않지만, 정지가 줄 뒤에 선 사이 계획이 바뀌어도
   * 새 계획을 끄지 않게 한 번 더 막는다(PR #294 재리뷰 Low)
   */
  private stopHostPlanIfCurrent(planId: number, bpm: number, beatsPerBar: number): Promise<HostMetronomeTicket | null> {
    const run = this.hostChain.then(() => {
      const m = this.host.view()
      if (!m || m.leaderId !== null || m.planId !== planId) return null
      return this.applyHost(false, bpm, beatsPerBar)
    })
    this.hostChain = run.catch(() => null)
    return run
  }

  private clearEndTimer() {
    if (this.endTimer) clearTimeout(this.endTimer)
    this.endTimer = null
    this.limitedPlan = null
  }
}
