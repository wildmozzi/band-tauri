/**
 * 관객 PA(관람 방송 전용 믹스, P2-30) 세션 — React 비의존. 설계: docs/overhaul/audience-pa-design.md 2.3·2.4·3절.
 * 규칙은 순수 모듈 paLogic에 있고, 여기는 그 결과대로 서버에 보내고(구독·해제·조작) 엔진에 넣고(`engine_set_pa_*`) 타이머를 돈다.
 * 합주실(RoomProvider)이 하나 만들어 일을 알려 준다 — 데스크톱 전용 지연 묶음(nativeRuntime)에만 실린다.
 *
 * 값을 받는 때는 둘이다: PA 조절 권한이 있을 때(서버가 먼저 보낸다), 방송 중일 때(내가 구독한다 — descriptor를 보낸 연결에서만).
 * 받은 값은 내 엔진에 넣는다. 권한자는 방송 담당이 아니어도 넣는다("관객 소리 듣기"로 들으려면 필요하다 — 설계 4.2절 (4)).
 *
 * **PA의 시작·정지는 실제 방송의 시작·정지에 건다**(`broadcastStarted`·`broadcastStopped` — MixBroadcaster가 부른다). WS가 끊겨
 * 방송을 유지하는 동안에는 둘 다 불리지 않으므로 엔진의 PA 값도 구독도 그대로다.
 */
import type { PeerPa } from './engineApi'
import {
  EMPTY_PA_STATE,
  PA_ACCESS_LOST_NOTICE,
  PA_ACK_TIMEOUT_MS,
  PA_MASTER,
  PA_RATE_LIMITED_NOTICE,
  PA_RATE_RETRY_MS,
  PA_RESUBSCRIBE_MS,
  PA_SEND_BURST,
  PA_SEND_INTERVAL_MS,
  PA_SEND_RATE_PER_SEC,
  PA_START_WAIT_MS,
  PA_UNDELIVERED_NOTICE,
  applyPaAccess,
  applyPaState,
  dropPaPending,
  dropPaSent,
  localPaReset,
  localPaSet,
  markPaSent,
  paChannelOf,
  paEngineDiff,
  paSubscribeAction,
  paViewOf,
  parsePaState,
  resetPaOps,
  unsendPaPending,
  type PaState,
  type PaSubEvent,
} from './paLogic'
import { EMPTY_PA, type PaChannel, type PaView } from './paView'

/** 이 객체가 쓰는 엔진 커맨드 */
export interface PaEngine {
  setPaGain(peerId: string | null, gain: number, muted: boolean, pan?: number): Promise<unknown>
  setPaMaster(gain: number): Promise<unknown>
  setPaMonitor(enabled: boolean): Promise<unknown>
  resetPa(): Promise<unknown>
  /** 화면이 뜰 때 "관객 소리 듣기" 표시를 엔진에 맞춘다(`engine_stats.paMonitor`) */
  stats(): Promise<{ paMonitor: boolean }>
}

export interface PaHost {
  send(payload: Record<string, unknown> & { type: string }): void
  /** 시그널링이 열려 있고 방 안이다 */
  isOpen(): boolean
  /** 지금 연결의 내 clientId — 세션이 연결(`connected`)보다 늦게 만들어졌을 때 읽는다(엔진 런타임을 늦게 불러온 경우) */
  selfId?(): string | null
}

export interface PaSessionOptions {
  /** 단조 시계(ms). 테스트용 — 기본 performance.now */
  now?: () => number
}

type Timer = ReturnType<typeof setTimeout>

export class PaSession {
  private st: PaState = EMPTY_PA_STATE
  private view: PaView = EMPTY_PA
  private listening = false
  private notice: string | null = null
  private listeners = new Set<(v: PaView) => void>()
  /** 마지막으로 연결된 내 clientId(끊겨도 남는다) — 내 채널을 엔진의 내 입력(`peerId: null`)에 잇는다 */
  private selfId: string | null = null

  // 구독
  private broadcasting = false
  private descriptorSent = false
  private mayBeSubscribed = false
  /** `not-broadcaster`로 거부됐다: 연주자 목록이 바뀌면 다시 구독한다 */
  private retryOnRoster = false
  private retryTimer: Timer | null = null
  /** 5초 뒤 다시 구독은 한 번뿐이다(또 거부되면 연주자 변경·descriptor·room-state에서만) — 상태를 받거나 방송·연결이 새로 시작하면 다시 쓸 수 있다 */
  private retryUsed = false
  /** 재개가 아닌 새 연결에서 권한을 갖고 있었다: 다음 `room-state` 뒤 서버에 한 번 물어 본다(서버는 권한이 있을 때만 먼저 알려 준다) */
  private verifyAccess = false
  /** 방송 시작이 첫 상태를 기다리는 중이면 그것을 끝내는 함수 */
  private waiters: (() => void)[] = []

  // 엔진
  private applied = new Map<string, string>()
  private enginePeers: ReadonlySet<string> = new Set()
  private queue: Promise<unknown> = Promise.resolve()

  // 조작
  /** 채널별로 아직 보내지 않은 바뀐 값(50 ms에 한 번, 마지막 값만) */
  private unsent = new Map<string, Partial<PaChannel>>()
  private sendTimers = new Map<string, Timer>()
  private lastSentAt = new Map<string, number>()
  private ackTimers = new Map<string, Timer>()
  private rateTimer: Timer | null = null
  /** 연결 전체의 전송 상한(토큰 버킷 — `PA_SEND_RATE_PER_SEC`·`PA_SEND_BURST`): 남은 토큰과 마지막으로 채운 때 */
  private tokens = PA_SEND_BURST
  private tokenAt: number | null = null
  private readonly now: () => number

  constructor(private readonly engine: PaEngine, private readonly host: PaHost, opts: PaSessionOptions = {}) {
    this.now = opts.now ?? (() => performance.now())
    this.selfId = host.selfId?.() ?? null
  }

  // ---------------------------------------------------------------- 상태

  getView(): PaView {
    return this.view
  }

  subscribe(listener: (v: PaView) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit() {
    this.view = paViewOf(this.st, this.listening, this.notice)
    for (const l of this.listeners) l(this.view)
  }

  // ---------------------------------------------------------------- 합주실이 알려 주는 일

  /** 시그널링 연결·인증이 끝났다. 재개(같은 clientId)가 아니면 새 연결이다: 조작 번호·기록을 비우고 descriptor를 다시 보낼 때까지 구독하지 않는다 */
  connected(clientId: string, resumed: boolean): void {
    const same = resumed && clientId === this.selfId
    this.selfId = clientId
    if (same) return
    this.descriptorSent = false
    this.mayBeSubscribed = false
    this.retryUsed = false
    this.verifyAccess = this.st.canControl
    this.clearOpTimers()
    this.st = resetPaOps(this.st)
    this.emit()
  }

  /** 연주 세션이 서버로 보낸 메시지를 본다: descriptor를 모두에게 보냈으면 그 연결에서 구독할 수 있고, 엔진을 내렸다고 알렸으면 다시 못 한다 */
  sessionSent(type: string, to: unknown): void {
    if (type === 'native-descriptor' && to === undefined) {
      this.descriptorSent = true
      this.trySubscribe('descriptor')
    } else if (type === 'native-leave' || type === 'stop-performing') {
      this.descriptorSent = false
    }
  }

  /** `room-state`를 받았다(입장·세션 재개·재연결): 방송 중이면 다시 구독해 끊긴 사이 바뀐 값을 받고, 아니면 남았을지 모를 옛 구독을 지운다 */
  roomState(): void {
    this.trySubscribe('room-state')
    // 끊긴 사이 권한을 잃었으면 서버는 새 연결에 아무것도 보내지 않는다: 물어서 `pa-not-allowed`면 탭을 닫는다
    if (this.verifyAccess && this.host.isOpen()) {
      this.verifyAccess = false
      if (this.st.canControl) this.host.send({ type: 'pa-mix-get' })
    }
  }

  /** 연주자 목록이 바뀌었다(`performer-updated`·`participant-left`): 방송 담당이 아니라고 거부됐었으면 다시 구독한다 */
  performersChanged(): void {
    if (this.retryOnRoster) this.trySubscribe('retry')
  }

  /** 엔진에 붙은 피어 목록이 바뀌었다(엔진이 꺼지면 빈 목록): 새로 붙은 피어에 값을 넣는다 */
  engineChanged(peerIds: readonly string[]): void {
    this.enginePeers = new Set(peerIds)
    this.syncEngine()
  }

  /**
   * 실제 방송 시작(관람자 브릿지를 켠다 — offer 전에 부른다). 구독을 보내고 첫 상태를 최대 300 ms 기다려 엔진에 넣은 뒤 끝난다.
   * 오지 않으면(옛 서버·거부·회선 지연) 기본 믹스로 시작하고 값은 오는 대로 넣는다. 권한자는 이미 값을 갖고 있어 기다리지 않는다
   */
  broadcastStarted(): Promise<unknown> {
    this.broadcasting = true
    this.retryUsed = false
    const sent = this.trySubscribe('broadcast-start')
    if (this.st.canControl && this.st.server) return this.queue
    if (!sent) {
      console.info('[PA] 구독을 보낼 수 없어 기본 믹스로 방송을 시작합니다')
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.waiters = this.waiters.filter((w) => w !== done)
        resolve(this.queue)
      }
      const timer = setTimeout(() => {
        console.info(`[PA] ${PA_START_WAIT_MS} ms 안에 관객 PA 값이 오지 않아 기본 믹스로 방송을 시작합니다`)
        done()
      }, PA_START_WAIT_MS)
      this.waiters.push(done)
    })
  }

  /**
   * 실제 방송 정지(인계·연주 중단 — 끊겨 유지하는 동안은 불리지 않는다). 구독을 풀고, 권한자가 아니면 받은 값을 버리고 엔진을 기본값으로 돌린다.
   * 권한자는 값을 계속 갖고 엔진에도 둔다(들어 볼 수 있어야 한다)
   */
  broadcastStopped(): void {
    if (!this.broadcasting) return
    this.broadcasting = false
    this.retryOnRoster = false
    this.retryUsed = false
    this.clearRetry()
    this.releaseWaiters()
    if (this.host.isOpen() && this.mayBeSubscribed) {
      this.mayBeSubscribed = false
      this.host.send({ type: 'pa-mix-unsubscribe' })
    }
    if (this.st.canControl) return
    this.st = { ...this.st, server: null }
    this.resetEngine()
    this.emit()
  }

  /** 방을 나갔다: 받은 값·권한·구독 기록을 모두 버리고 엔진을 기본값으로 돌린다 */
  leftRoom(): void {
    this.broadcasting = false
    this.descriptorSent = false
    this.mayBeSubscribed = false
    this.retryOnRoster = false
    this.retryUsed = false
    this.verifyAccess = false
    this.clearRetry()
    this.releaseWaiters()
    this.clearOpTimers()
    this.st = EMPTY_PA_STATE
    this.notice = null
    this.resetEngine()
    this.emit()
  }

  /** `pa-mix-state`·`pa-mix-access`·`pa-*` 에러를 처리했으면 true */
  handleSignal(p: Record<string, unknown>): boolean {
    if (p.type === 'pa-mix-state') {
      const msg = parsePaState(p)
      // 방송을 그만둔 뒤 늦게 온 구독자용 상태는 버린다(권한 없는 사람은 값을 갖지 않는다)
      if (!msg || (!msg.canControl && !this.broadcasting)) return true
      const next = applyPaState(this.st, msg)
      if (next === this.st) return true
      this.st = next
      this.retryOnRoster = false
      this.retryUsed = false
      this.verifyAccess = false
      this.clearRetry()
      for (const key of [...this.ackTimers.keys()]) if (!(key in next.pending)) this.clearAck(key)
      // 늦게 전달된다는 안내는 밀린 조작이 모두 확인되면 지운다
      if (this.notice === PA_RATE_LIMITED_NOTICE && Object.keys(next.pending).length === 0) this.notice = null
      if (this.notice === PA_ACCESS_LOST_NOTICE && next.canControl) this.notice = null
      this.syncEngine()
      this.releaseWaiters()
      this.emit()
      return true
    }
    if (p.type === 'pa-mix-access') {
      if (typeof p.canControl === 'boolean') this.access(p.canControl)
      return true
    }
    if (p.type !== 'error') return false
    switch (p.code) {
      case 'pa-not-allowed':
        // 권한이 없어졌다(조작·조회가 거부됐다): 탭을 닫는다
        this.access(false)
        return true
      case 'pa-subscribe-rejected':
        // 권한 거부가 아니다 — 탭·화면은 그대로 두고 다시 구독한다(다음 descriptor·room-state, not-broadcaster면 연주자 변경·5초 뒤 한 번)
        console.info('[PA] 구독이 거부됐습니다 — 방송은 기본 믹스로 나갑니다:', p.reason)
        this.releaseWaiters()
        if (p.reason === 'not-broadcaster' && this.broadcasting) {
          this.retryOnRoster = true
          if (!this.retryUsed && !this.retryTimer) {
            this.retryUsed = true
            this.retryTimer = setTimeout(() => {
              this.retryTimer = null
              this.trySubscribe('retry')
            }, PA_RESUBSCRIBE_MS)
          }
        }
        return true
      case 'pa-invalid':
      case 'pa-unknown-channel':
        // 어느 조작인지 서버가 알려 주지 않는다: 보낸 뒤 확인 안 된 조작을 서버 값으로 되돌린다(아직 보내지 않은 값은 둔다)
        console.warn('[PA] 조작이 거부됐습니다:', p.code)
        this.revertSent()
        return true
      case 'pa-rate-limited':
        // 되돌리지 않고 마지막 값을 잠시 뒤 한 번 더 보낸다. 서버가 어느 조작을 버렸는지 모르므로 확인 안 된 것을 모두
        // "아직 보내지 않음"으로 돌린다 — 뒤 번호의 확인(`ackOp`)이 버려진 조작의 기록을 지우지 못하게
        this.st = unsendPaPending(this.st)
        for (const [key, pending] of Object.entries(this.st.pending)) {
          this.unsent.set(key, key === PA_MASTER ? { gain: pending.value.gain } : pending.value)
        }
        if (Object.keys(this.st.pending).length) this.notice = PA_RATE_LIMITED_NOTICE
        this.emit()
        this.rateTimer ??= setTimeout(() => {
          this.rateTimer = null
          this.resendPending()
        }, PA_RATE_RETRY_MS)
        return true
      default:
        return false
    }
  }

  // ---------------------------------------------------------------- 조작 (권한자)

  /** 채널(peerId) 또는 전체 음량(`PA_MASTER` — `gain`만)을 바꾼다. 내 화면·엔진에 바로 넣고 서버에 보낸다. 권한이 없거나 끊겨 있으면 false */
  set(target: string, patch: Partial<PaChannel>): boolean {
    if (!this.host.isOpen()) return false
    const r = localPaSet(this.st, target, patch)
    if (!r) return false
    this.st = r.state
    if (this.notice !== PA_RATE_LIMITED_NOTICE) this.notice = null
    this.unsent.set(target, { ...this.unsent.get(target), ...patch })
    this.armAck(target)
    if (!this.sendTimers.has(target)) {
      const wait = PA_SEND_INTERVAL_MS - (this.now() - (this.lastSentAt.get(target) ?? -Infinity))
      if (wait <= 0) this.flushSend(target)
      else this.sendTimers.set(target, setTimeout(() => {
        this.flushSend(target)
        this.emit()
      }, wait))
    }
    this.syncEngine()
    this.emit()
    return true
  }

  /** 기본값으로(전원 0 dB·가운데·음소거 해제, 전체 0 dB) */
  reset(): boolean {
    if (!this.host.isOpen()) return false
    const r = localPaReset(this.st)
    if (!r) return false
    this.clearOpTimers()
    this.st = r.state
    this.notice = null
    this.host.send({ type: 'pa-mix-reset', op: r.op })
    for (const key of Object.keys(r.state.pending)) this.armAck(key)
    this.syncEngine()
    this.emit()
    return true
  }

  /** "관객 소리 듣기"(내 엔진만의 일 — 끊겨 있어도 된다). 켜는 것은 권한자만 */
  setListening(enabled: boolean): void {
    if (enabled === this.listening || (enabled && !this.st.canControl)) return
    this.listening = enabled
    this.enqueue(() => this.engine.setPaMonitor(enabled))
    this.emit()
  }

  /** 화면이 뜰 때 한 번: 엔진이 듣는 중이면(화면만 다시 그려진 경우) 표시를 맞춘다 */
  syncListening(): void {
    this.engine.stats().then((s) => {
      // 옛 엔진·통계를 주지 않는 환경이면 값이 없다 — 그대로 둔다
      if (typeof s?.paMonitor !== 'boolean' || s.paMonitor === this.listening) return
      this.listening = s.paMonitor
      this.emit()
    }).catch(() => {})
  }

  dismissNotice(): void {
    if (!this.notice) return
    this.notice = null
    this.emit()
  }

  /** 엔진에 피어를 붙일 때 같이 넘길 그 연주자의 PA 값(gain·pan 모두 — pan을 빼면 엔진이 가운데로 돌린다). 받은 값이 없으면 null */
  peerPa(peerId: string): PeerPa | null {
    const c = paChannelOf(this.st, peerId)
    return c && { gain: c.gain, muted: c.muted, pan: c.pan }
  }

  dispose(): void {
    this.clearRetry()
    this.releaseWaiters()
    this.clearOpTimers()
    this.listeners.clear()
  }

  // ---------------------------------------------------------------- 내부

  private access(canControl: boolean) {
    const had = this.st
    this.st = applyPaAccess(this.st, canControl, this.broadcasting)
    if (this.st === had) return
    if (canControl && this.notice === PA_ACCESS_LOST_NOTICE) this.notice = null
    if (!canControl) {
      this.clearOpTimers()
      // 갖고 있던 권한을 잃었을 때만 알린다(탭이 닫힌 이유 — 화면이 닫을 수 있다)
      this.notice = had.canControl ? PA_ACCESS_LOST_NOTICE : null
      // 방송 중이면 구독자로 계속 받는다(값은 엔진에 두고 화면에서만 뺀다). 아니면 값을 버리고 엔진도 기본값으로.
      // "관객 소리 듣기"는 어느 쪽이든 끈다 — 탭이 사라져 화면에서는 끌 길이 없다
      if (this.broadcasting) {
        this.syncEngine()
        this.setListening(false)
      } else this.resetEngine()
    }
    this.emit()
  }

  private trySubscribe(event: PaSubEvent): boolean {
    const action = paSubscribeAction(event, {
      broadcasting: this.broadcasting,
      descriptorSent: this.descriptorSent,
      mayBeSubscribed: this.mayBeSubscribed,
      open: this.host.isOpen(),
    })
    if (!action) return false
    this.mayBeSubscribed = action === 'subscribe'
    this.host.send({ type: action === 'subscribe' ? 'pa-mix-subscribe' : 'pa-mix-unsubscribe' })
    return action === 'subscribe'
  }

  private releaseWaiters() {
    for (const w of [...this.waiters]) w()
  }

  private clearRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  private enqueue(fn: () => Promise<unknown>): Promise<unknown> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  /** 지금 상태와 엔진에 넣은 값의 차이를 엔진에 보낸다 */
  private syncEngine() {
    for (const call of paEngineDiff(this.st, this.selfId, this.enginePeers, this.applied)) {
      if (call.kind === 'master') {
        this.enqueue(() => this.engine.setPaMaster(call.gain)).catch(() => this.applied.delete(PA_MASTER))
        continue
      }
      const sent = this.applied.get(call.key)
      // 실패(그새 떠난 피어 — engine-peer-unknown 등)면 기록을 지워 다음에 다시 넣는다
      this.enqueue(() => this.engine.setPaGain(call.peerId, call.gain, call.muted, call.pan)).catch(() => {
        if (this.applied.get(call.key) === sent) this.applied.delete(call.key)
      })
    }
  }

  private resetEngine() {
    this.applied.clear()
    this.listening = false
    this.enqueue(() => this.engine.resetPa()).catch(() => {})
  }

  private flushSend(key: string) {
    const timer = this.sendTimers.get(key)
    if (timer) clearTimeout(timer)
    this.sendTimers.delete(key)
    const patch = this.unsent.get(key)
    if (!patch) return
    // 그 사이 채널이 사라졌으면(연주자가 나갔다) 보내지 않고 기록을 버린다
    if (key !== PA_MASTER && !paChannelOf(this.st, key)) {
      this.unsent.delete(key)
      this.clearAck(key)
      this.st = dropPaPending(this.st, key)
      return
    }
    // 연결 전체 상한: 자리가 없으면 버리지 않고 자리가 날 때 다시 온다(그 사이의 조작은 `unsent`에 합쳐져 마지막 값만 나간다)
    const wait = this.takeSendSlot()
    if (wait > 0) {
      this.sendTimers.set(key, setTimeout(() => {
        this.flushSend(key)
        this.emit()
      }, wait))
      return
    }
    this.unsent.delete(key)
    // 번호는 보내는 순간 붙인다(전송 순서 = 번호 순서 — paLogic 머리말)
    const sent = markPaSent(this.st, key)
    if (!sent) return
    this.st = sent.state
    this.lastSentAt.set(key, this.now())
    this.sendSet(key, sent.op, patch)
    this.armAck(key)
  }

  /** 전송 자리 하나를 쓴다. 자리가 있으면 0, 없으면 다음 자리까지 기다릴 시간(ms) */
  private takeSendSlot(): number {
    const t = this.now()
    if (this.tokenAt !== null) this.tokens = Math.min(PA_SEND_BURST, this.tokens + ((t - this.tokenAt) * PA_SEND_RATE_PER_SEC) / 1000)
    this.tokenAt = t
    if (this.tokens >= 1) {
      this.tokens -= 1
      return 0
    }
    return Math.max(1, Math.ceil(((1 - this.tokens) * 1000) / PA_SEND_RATE_PER_SEC))
  }

  private sendSet(key: string, op: number, patch: Partial<PaChannel>) {
    this.host.send(key === PA_MASTER ? { type: 'pa-mix-set', op, target: PA_MASTER, gain: patch.gain } : { type: 'pa-mix-set', op, target: { peerId: key }, ...patch })
  }

  /** 속도 제한 뒤: 아직 보내지 않은 것으로 돌려 둔 채널의 지금 값을 새 번호로 보낸다(50 ms 자리를 기다리는 채널은 제 타이머가 보낸다) */
  private resendPending() {
    if (!this.host.isOpen()) return
    for (const [key, p] of Object.entries(this.st.pending)) {
      if (p.op === null && !this.sendTimers.has(key)) this.flushSend(key)
    }
    this.emit()
  }

  /** 이 채널의 조작이 2초 안에 확인되지 않으면 서버 값으로 되돌리고 알린다(조작·전송마다 다시 건다) */
  private armAck(key: string) {
    this.clearAck(key)
    this.ackTimers.set(key, setTimeout(() => {
      this.ackTimers.delete(key)
      const next = dropPaPending(this.st, key)
      if (next === this.st) return
      this.st = next
      this.unsent.delete(key)
      const timer = this.sendTimers.get(key)
      if (timer) clearTimeout(timer)
      this.sendTimers.delete(key)
      this.notice = PA_UNDELIVERED_NOTICE
      this.syncEngine()
      this.emit()
    }, PA_ACK_TIMEOUT_MS))
  }

  private clearAck(key: string) {
    const t = this.ackTimers.get(key)
    if (t) clearTimeout(t)
    this.ackTimers.delete(key)
  }

  private revertSent() {
    const next = dropPaSent(this.st)
    if (next === this.st) return
    this.st = next
    for (const key of [...this.ackTimers.keys()]) if (!(key in next.pending)) this.clearAck(key)
    this.syncEngine()
    this.emit()
  }

  /** 조작 쪽 타이머·아직 보내지 않은 값을 모두 지운다(기록 `pending`은 부른 쪽이 정한다) */
  private clearOpTimers() {
    for (const t of this.sendTimers.values()) clearTimeout(t)
    for (const t of this.ackTimers.values()) clearTimeout(t)
    if (this.rateTimer) clearTimeout(this.rateTimer)
    this.rateTimer = null
    this.sendTimers.clear()
    this.ackTimers.clear()
    this.unsent.clear()
    this.lastSentAt.clear()
  }
}

/** 합주실(RoomProvider·배선 훅)이 쓰는 표면 */
export type PaSessionApi = Pick<
  PaSession,
  | 'getView' | 'subscribe' | 'connected' | 'sessionSent' | 'roomState' | 'performersChanged' | 'engineChanged'
  | 'broadcastStarted' | 'broadcastStopped' | 'leftRoom' | 'handleSignal' | 'peerPa' | 'syncListening' | 'dispose'
  | 'set' | 'reset' | 'setListening' | 'dismissNotice'
>
/** 화면(C2)이 쓰는 조작 */
export type PaCommands = Pick<PaSession, 'set' | 'reset' | 'setListening' | 'dismissNotice'>
