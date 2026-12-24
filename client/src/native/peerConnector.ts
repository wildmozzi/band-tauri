/**
 * 연주 세션의 피어 연결(engine_add_peer)과 실패 재시도(M1) — React 비의존. PerformSession이 하나 갖고 수명을 알려 준다
 * (PerformRelay와 같은 방식, docs/frontend-architecture.md 3절 "연주 세션의 하위 객체").
 *
 * - `add`: engine_add_peer를 세션의 큐에 넣는다. 성공·실패를 세션에 알리고, 실패하면 retryDelaysMs 간격으로 다시 시도할 때를 알린다
 *   (간격을 다 쓰면 그만둔다 — 상대가 새 descriptor를 보내면 처음부터 다시).
 * - 피어가 떠나면(`peerGone`) 그 피어의 타이머·시도 수를, 엔진이 멈추면(`stopped`) 전부를 지운다.
 *
 * 누구를 언제 등록·재시도할지(descriptor 보관, 정원, 실패 표시)는 순수 상태기계(`sessionLogic.NativeSignalMachine`)가 정하고
 * 세션이 갖는다. 여기는 엔진 호출·피어별 타이머·시도 수만 맡는다.
 */
import type { LocalDescriptor, PeerPa } from './engineApi'
import { errorText } from './performErrorText'
import type { PerformHost } from './performHost'

/** 이 객체가 쓰는 엔진 커맨드(EngineBackend의 부분) */
export interface PeerEngine {
  /** `entryLeadMs`: 입장 → 이 호출(ms, 진단 전용 — `engineAddPeer`). `pa`: 이 피어의 관객 PA 처음 값(P2-30) */
  addPeer(peerId: string, descriptor: LocalDescriptor, entryLeadMs?: number | null, pa?: PeerPa | null): Promise<unknown>
}

/** 연주 세션이 넘겨 주는 통로와 조회. 세션의 필드는 직접 만지지 않는다 */
export interface PeerConnectorHost extends Pick<PerformHost, 'generation' | 'enqueue'> {
  /**
   * 큐에서 engine_add_peer를 부르기 직전(세대가 그대로일 때만). 세션이 그 순간을 첫 소리 추적에 적고
   * 입장 → 이 호출(entryLeadMs)을 돌려준다(모르면 null)
   */
  beforeAdd(peerId: string): number | null
  /**
   * 이 피어의 관객 PA 값(P2-30) — 붙일 때 같이 넘겨, 붙은 직후 기본값(0 dB)으로 관객에게 나가는 순간을 없앤다. 받은 값이 없으면 null.
   * 큐에서 부르는 순간에 묻는다(재시도·엔진 재시작 뒤 다시 붙일 때도 그때의 값)
   */
  peerPa(peerId: string): PeerPa | null
  /** engine_add_peer 성공 */
  onAdded(peerId: string): void
  /** engine_add_peer 실패(재시도 예약 전에 부른다) */
  onAddFailed(peerId: string): void
  /** 재시도할 때가 됐다 — 세션이 아직 유효한 피어면 같은 descriptor로 `add`를 다시 부른다 */
  onRetryDue(peerId: string): void
}

export interface PeerConnectorOptions {
  /** engine_add_peer 재시도 간격. 시도 횟수 = 길이 */
  retryDelaysMs: number[]
}

export class PeerConnector {
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 피어별로 지금까지 예약한 재시도 수 */
  private attempts = new Map<string, number>()
  private readonly retryDelays: number[]

  constructor(private readonly engine: PeerEngine, private readonly host: PeerConnectorHost, opts: PeerConnectorOptions) {
    this.retryDelays = opts.retryDelaysMs
  }

  // ---------------------------------------------------------------- 수명(PerformSession이 부른다)

  /** 피어를 엔진에 등록한다(첫 등록·재시도 모두) */
  add(peerId: string, descriptor: LocalDescriptor): void {
    const gen = this.host.generation()
    const current = () => gen === this.host.generation()
    this.host.enqueue(() => {
      // 엔진 firstAudioMs의 기준(engine_add_peer 호출 시각)을 큐에서 실제로 부르는 순간에 잰다
      const lead = current() ? this.host.beforeAdd(peerId) : null
      return this.engine.addPeer(peerId, descriptor, lead, this.host.peerPa(peerId))
    })
      .then(() => {
        if (!current()) return
        this.host.onAdded(peerId)
        this.attempts.delete(peerId)
      })
      .catch((err) => {
        if (!current()) return
        console.warn(`[Native] add_peer(${peerId.slice(0, 8)}) 실패:`, errorText(err))
        this.host.onAddFailed(peerId)
        this.scheduleRetry(peerId)
      })
  }

  /** 피어가 떠났다: 걸린 재시도와 시도 수를 지운다 */
  peerGone(peerId: string): void {
    this.clearRetry(peerId)
  }

  /** 엔진이 멈췄다(정지·재시작 앞 정지) */
  stopped(): void {
    this.clearAll()
  }

  dispose(): void {
    this.clearAll()
  }

  // ---------------------------------------------------------------- 내부

  private scheduleRetry(peerId: string) {
    const attempt = this.attempts.get(peerId) ?? 0
    if (attempt >= this.retryDelays.length) {
      this.attempts.delete(peerId)
      return
    }
    this.attempts.set(peerId, attempt + 1)
    this.clearRetry(peerId, false)
    this.timers.set(peerId, setTimeout(() => {
      this.timers.delete(peerId)
      this.host.onRetryDue(peerId)
    }, this.retryDelays[attempt]))
  }

  private clearRetry(peerId: string, resetAttempts = true) {
    const t = this.timers.get(peerId)
    if (t) clearTimeout(t)
    this.timers.delete(peerId)
    if (resetAttempts) this.attempts.delete(peerId)
  }

  private clearAll() {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    this.attempts.clear()
  }
}
