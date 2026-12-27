/**
 * 관람자 브릿지의 관람자 PC 관리(설계 6절, 모아 보기: mixBridge.ts). 송신 전용이고 offer는 방송 담당만 보낸다(Glare 없음).
 */
import { ICE_SERVERS, tuneOpusSdp } from '../shared/lib/webrtcAudio'
import type { MixLevels } from './engineApi'
import { buildLevelFrame, LEVELS_CHANNEL, peerTag, type LevelEntry } from './levelFrame'
import { RING_PREBUFFER_FRAMES } from './mixRing'
import { ENGINE_SAMPLE_RATE } from './engineEnv'
import { MixSourceReleasedError, type MixLease, type MixSource } from './mixSource'

// ============================================================================
// 관람자 PC 관리 (송신 전용)
// ============================================================================

type SendFn = (payload: Record<string, unknown> & { type: string }) => void

/** 테스트에서 가짜 PC를 넣을 수 있게 필요한 부분만 */
export type PeerConnectionLike = Pick<RTCPeerConnection,
  'addTransceiver' | 'createDataChannel' | 'createOffer' | 'setLocalDescription' | 'setRemoteDescription' | 'addIceCandidate' | 'close'
  | 'connectionState' | 'signalingState' | 'remoteDescription'> & {
  onicecandidate: ((e: { candidate: { toJSON(): RTCIceCandidateInit } | null }) => void) | null
  onconnectionstatechange: (() => void) | null
}

export interface MixBroadcasterOptions {
  createPeerConnection?: () => PeerConnectionLike
  /** offer 후 이 시간 안에 connected가 안 되면 닫고 다음 sync에서 다시 offer (M3) */
  connectTimeoutMs?: number
  /** 서버가 중계 메시지를 버렸다고 알린 뒤(`onRelayRateLimited`) 늦춰 보내는 시간(기본 10초) */
  relayBackoffMs?: number
  /** 늦춰 보내는 동안 중계 메시지 간격(기본 67ms ≈ 15/s — 옛 서버의 일반 버킷 충전 20/s보다 여유, ping 등 다른 메시지 몫을 남긴다) */
  relayPacedIntervalMs?: number
  /** offer를 실제로 보낸 뒤 이 시간이 지나도 answer가 없는 관람자만 알림 뒤 다시 offer(기본 3초 — answer가 늦게 와 새 PC에 옛 answer가 붙지 않게) */
  relayReofferDelayMs?: number
  /**
   * 실제 방송 시작(믹스 구독과 같이 돈다 — 끝난 뒤에 관람자에게 offer한다). 관객 PA(P2-30)가 구독을 보내고 값을 엔진에 넣는 자리다.
   * 실패해도 방송은 시작한다
   */
  onStart?: () => Promise<unknown> | void
  /** 실제 방송 정지(`onStart`를 부른 방송마다 한 번 — 이미 멈춰 있는 `stop()`에는 부르지 않는다) */
  onStop?: () => void
}

interface ViewerPeer {
  pc: PeerConnectionLike
  pendingCandidates: RTCIceCandidateInit[]
  timer: ReturnType<typeof setTimeout> | null
  /** offer를 실제로 서버에 보낸 시각(ms). 줄에서 아직 나가지 않았으면 null (#215 리뷰 M2) */
  offerSentAt: number | null
  /** 연주자별 레벨 데이터 채널(P2-32). 만들지 못했으면 null(소리만 간다) */
  levels: LevelsChannel | null
}

type LevelsChannel = Pick<RTCDataChannel, 'readyState' | 'bufferedAmount' | 'send' | 'close'>

/**
 * 이만큼 넘게 밀린 채널에는 그 틀을 보내지 않는다(막힌 관람자 몫이 쌓이지 않게 — 설계 2.3절): 틀 셋(연주자 6명 36 B × 3 = 108 B).
 * 늦은 값은 쓸모가 없으니 혼잡한 관람자에게 묵은 틀이 많아야 서넛(약 0.4초치)만 몰려 가게 한다
 */
export const LEVELS_MAX_BUFFERED_BYTES = 108

/**
 * 방송 담당 쪽 지연 힌트(설계 2.4절): 소리가 레벨보다 늦게 나가는 만큼 — 워크릿 링 미리 채움 + Opus 인코드 약 25 ms − 창 가운데 50 ms + 여유 10 ms.
 * 링 크기를 바꾸면 따라 바뀌고 관람자 코드는 그대로다
 */
export const LEVELS_HINT_MS = Math.round((RING_PREBUFFER_FRAMES / ENGINE_SAMPLE_RATE) * 1000) + 25 - 50 + 10

/**
 * 엔진 레벨 묶음 → 틀 → `push`(MixBroadcaster.pushLevels). 내 입력(`peerId: null`)에는 **마지막으로 알던 내 clientId**를 붙인다:
 * `selfId()`가 비어 있지 않은 값을 주면 그 값으로 바꾸고, 비어 있는 동안(시그널링 끊김 — 방송은 유지된다)은 잡아 둔 값을 쓴다.
 * 한 번도 몰랐으면 내 입력은 싣지 않는다. 틀의 seq는 엔진 seq(u32)의 아래 16비트다.
 * `wanted`가 false를 주면(받을 관람자가 없다 — 녹음만 하는 중) 틀을 만들지 않는다. 내 clientId는 그동안에도 잡아 둔다
 */
export function levelFrameSender(
  selfId: () => string | null,
  push: (frame: Uint8Array<ArrayBuffer>) => void,
  wanted: () => boolean = () => true,
): (levels: MixLevels) => void {
  let self: string | null = null
  return ({ seq, levels }) => {
    self = selfId() || self
    if (!wanted()) return
    const entries: LevelEntry[] = []
    for (const { peerId, level } of levels) {
      const id = peerId ?? self
      if (id) entries.push({ tag: peerTag(id), level })
    }
    push(buildLevelFrame(seq, LEVELS_HINT_MS, entries))
  }
}

export class MixBroadcaster {
  private peers = new Map<string, ViewerPeer>()
  private lease: MixLease | null = null
  private active = false
  /** start/stop 세대 (M5: 빠른 start→stop→start에서 이전 acquire 결과를 버림) */
  private gen = 0
  private wantedViewers: string[] = []
  private readonly createPc: () => PeerConnectionLike
  private readonly connectTimeoutMs: number
  private readonly relayBackoffMs: number
  private readonly relayPacedIntervalMs: number
  private readonly relayReofferDelayMs: number
  private readonly onStart: MixBroadcasterOptions['onStart']
  private readonly onStop: MixBroadcasterOptions['onStop']
  /** 이 시각(ms)까지 중계 메시지를 늦춰 보낸다(서버 rate-limited 뒤) */
  private pacedUntil = 0
  private relayQueue: Parameters<SendFn>[0][] = []
  private drainTimer: ReturnType<typeof setTimeout> | null = null
  private reofferTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly source: MixSource,
    private readonly send: SendFn,
    private readonly onViewerCountChange?: (connected: number) => void,
    opts: MixBroadcasterOptions = {},
  ) {
    this.createPc = opts.createPeerConnection ?? (() => new RTCPeerConnection({ iceServers: ICE_SERVERS }) as unknown as PeerConnectionLike)
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 15_000
    this.relayBackoffMs = opts.relayBackoffMs ?? 10_000
    this.relayPacedIntervalMs = opts.relayPacedIntervalMs ?? 67
    this.relayReofferDelayMs = opts.relayReofferDelayMs ?? 3_000
    this.onStart = opts.onStart
    this.onStop = opts.onStop
  }

  get isActive(): boolean {
    return this.active
  }

  get viewerIds(): string[] {
    return [...this.peers.keys()]
  }

  hasPeer(viewerId: string): boolean {
    return this.peers.has(viewerId)
  }

  /** 방송 담당이 됨: 믹스 구독 후 현재 관람자 전원에게 offer */
  async start(viewers: string[]): Promise<void> {
    this.wantedViewers = viewers
    if (this.active) {
      this.syncViewers(viewers)
      return
    }
    this.active = true
    const gen = ++this.gen
    // 관객 PA(P2-30): 구독 → 값이 올 때까지(최대 300 ms) → 엔진 적용. 믹스 구독과 같이 돌려 offer를 늦추지 않는다
    const started = (async () => this.onStart?.())().catch((err) => console.warn('[MixBridge] 방송 시작 알림 실패:', err))
    const lease = await this.source.acquire().catch((err) => {
      if (gen === this.gen) {
        this.active = false
        this.onStop?.()
      }
      // 열기가 취소됐다(엔진 정지로 invalidate 등): 오류가 아니다 — 엔진이 다시 뜨면 방송 효과가 다시 start한다
      if (err instanceof MixSourceReleasedError) return null
      throw err
    })
    if (!lease) return
    await started
    if (gen !== this.gen || !this.active) {
      lease.release()
      return
    }
    this.lease = lease
    this.syncViewers(this.wantedViewers)
  }

  /** 방송 담당에서 내려옴(인계) 또는 연주 중단 */
  stop(): void {
    this.gen++
    if (!this.active && !this.lease) return
    this.active = false
    for (const id of [...this.peers.keys()]) this.closePeer(id)
    this.relayQueue = []
    this.pacedUntil = 0
    if (this.drainTimer) clearTimeout(this.drainTimer)
    if (this.reofferTimer) clearTimeout(this.reofferTimer)
    this.drainTimer = this.reofferTimer = null
    this.lease?.release()
    this.lease = null
    this.onStop?.()
  }

  /** 관람자 목록 변경 또는 주기적 재시도 */
  syncViewers(viewers: string[]): void {
    this.wantedViewers = viewers
    if (!this.active || !this.lease) return
    const wanted = new Set(viewers)
    for (const id of [...this.peers.keys()]) {
      if (!wanted.has(id)) this.closePeer(id)
    }
    for (const id of viewers) {
      if (!this.peers.has(id)) void this.offerTo(id)
    }
  }

  async handleAnswer(from: string, answer: RTCSessionDescriptionInit): Promise<void> {
    const peer = this.peers.get(from)
    if (!peer || peer.pc.signalingState !== 'have-local-offer') return
    try {
      await peer.pc.setRemoteDescription(answer)
      for (const c of peer.pendingCandidates) await peer.pc.addIceCandidate(c).catch(() => {})
      peer.pendingCandidates = []
    } catch (err) {
      console.warn('[MixBridge] answer 적용 실패:', err)
    }
  }

  async handleCandidate(from: string, candidate: RTCIceCandidateInit): Promise<void> {
    const peer = this.peers.get(from)
    if (!peer || !candidate?.candidate) return
    if (!peer.pc.remoteDescription) {
      peer.pendingCandidates.push(candidate)
      return
    }
    await peer.pc.addIceCandidate(candidate).catch(() => {})
  }

  /**
   * 연주자별 레벨 틀(P2-32)을 열려 있는 관람자 채널에 보낸다. 버려도 되는 값이라 밀린 채널(`bufferedAmount`가 틀 셋 초과)은 건너뛴다.
   * 엔진 채널 콜백에서 바로 불린다 — 스토어·React를 거치지 않는다
   */
  /** 레벨 채널이 열린 관람자가 있는가 — 없으면 틀을 만들 필요가 없다(levelFrameSender의 `wanted`) */
  hasLevelViewers(): boolean {
    for (const { levels } of this.peers.values()) if (levels?.readyState === 'open') return true
    return false
  }

  pushLevels(frame: Uint8Array<ArrayBuffer>): void {
    this.peers.forEach(({ levels }) => {
      if (!levels || levels.readyState !== 'open' || levels.bufferedAmount > LEVELS_MAX_BUFFERED_BYTES) return
      try {
        levels.send(frame)
      } catch {
        // 닫히는 중: 이 틀만 버린다
      }
    })
  }

  private async offerTo(viewerId: string): Promise<void> {
    const stream = this.lease?.stream
    if (!stream) return
    const pc = this.createPc()
    const peer: ViewerPeer = { pc, pendingCandidates: [], timer: null, offerSentAt: null, levels: null }
    this.peers.set(viewerId, peer)

    for (const track of stream.getAudioTracks()) {
      pc.addTransceiver(track, { direction: 'sendonly', streams: [stream] })
    }
    // 레벨 채널은 offer 전에 만든다(SDP에 m=application 구역이 실린다). 재전송·순서 없이 — 늦은 값은 쓸모가 없다.
    // 만들지 못해도 소리는 보낸다(관람자는 막대 없이 본다)
    try {
      peer.levels = pc.createDataChannel(LEVELS_CHANNEL, { ordered: false, maxRetransmits: 0 })
    } catch (err) {
      console.warn('[MixBridge] 레벨 채널 생성 실패:', viewerId.slice(0, 8), err)
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) this.sendRelay({ type: 'ice-candidate', to: viewerId, candidate: e.candidate.toJSON() })
    }
    pc.onconnectionstatechange = () => {
      if (this.peers.get(viewerId)?.pc !== pc) return
      if (pc.connectionState === 'connected' && peer.timer) {
        clearTimeout(peer.timer)
        peer.timer = null
      }
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.closePeer(viewerId)
      this.reportCount()
    }
    // answer가 안 오거나 ICE가 시작조차 안 되면 failed가 되지 않으므로 시간 제한 (M3)
    peer.timer = setTimeout(() => {
      peer.timer = null
      if (this.peers.get(viewerId)?.pc === pc && pc.connectionState !== 'connected') {
        console.warn('[MixBridge] 관람자 연결 시간 초과, 다시 시도:', viewerId.slice(0, 8))
        this.closePeer(viewerId)
      }
    }, this.connectTimeoutMs)

    try {
      const offer = await pc.createOffer()
      const tuned = { type: offer.type, sdp: tuneOpusSdp(offer.sdp ?? '', { stereo: true, maxBitrate: 128000 }) }
      await pc.setLocalDescription(tuned)
      if (this.peers.get(viewerId)?.pc !== pc) return
      this.sendRelay({ type: 'offer', to: viewerId, offer: tuned })
    } catch (err) {
      console.warn('[MixBridge] offer 생성 실패:', viewerId.slice(0, 8), err)
      if (this.peers.get(viewerId)?.pc === pc) this.closePeer(viewerId)
    }
  }

  /**
   * 서버가 이 연결의 관람 중계 메시지(offer·ice-candidate)를 속도 제한으로 버렸다(`error` `rate-limited`). 어느 메시지가 버려졌는지는
   * 모른다. 그래서 relayBackoffMs 동안 중계를 relayPacedIntervalMs 간격으로 늦춰 보낸다. 그리고 **늦춰 보내기 창마다 한 번**
   * relayReofferDelayMs 뒤, offer를 **알림 전에 실제로 보낸**(= 그 시점에 보낸 지 relayReofferDelayMs가 지난) answer 없는 관람자(offer가 버려졌을 가능성)에게만
   * offer를 다시 보낸다(#215 리뷰 M2: 줄에 남아 아직 나가지 않은 offer는 다시 만들지 않고, 창 안에서 알림이 거듭 와도 재offer를 반복하지
   * 않는다 — 옛 서버에서 진행이 멈추지 않게). 그 밖의 관람자는 연결 시간 초과(M3) 뒤 주기 sync가 다시 시도한다(시간 기반 진행).
   * 서버의 중계 버킷이 관람자 수에 비례하므로 새 서버에서는 정상이면 오지 않는다.
   * 대상 판정은 타이머가 돈 시각의 `Date.now()`가 아니라 알림 시각과 비교한다(P3-29): setTimeout은 단조 시계라 `Date.now()`로 재면
   * 1ms 일찍 도는 일이 있어, 알림 직전에 보낸 offer가 "아직 relayReofferDelayMs가 안 지났다"로 잘못 빠졌다.
   */
  onRelayRateLimited(): void {
    if (!this.active) return
    const noticeAt = Date.now()
    const inWindow = noticeAt < this.pacedUntil
    this.pacedUntil = noticeAt + this.relayBackoffMs
    if (inWindow || this.reofferTimer) return
    this.reofferTimer = setTimeout(() => {
      this.reofferTimer = null
      if (!this.active || !this.lease) return
      for (const [id, peer] of [...this.peers]) {
        // 알림 뒤에 보낸 offer는 늦춰 보내기 줄을 거쳐 나간 것이라 버려졌다고 볼 근거가 없다
        if (peer.offerSentAt === null || peer.offerSentAt > noticeAt) continue
        if (peer.pc.remoteDescription || peer.pc.connectionState === 'connected') continue
        this.closePeer(id)
        void this.offerTo(id)
      }
    }, this.relayReofferDelayMs)
  }

  /** 중계 메시지를 실제로 보낸다. offer면 그 관람자의 보낸 시각을 남긴다(재offer 대상 판정) */
  private emitRelay(m: Parameters<SendFn>[0]): void {
    this.send(m)
    if (m.type === 'offer' && typeof m.to === 'string') {
      const peer = this.peers.get(m.to)
      if (peer) peer.offerSentAt = Date.now()
    }
  }

  /** 관람 중계 메시지 보내기: 평소에는 바로, rate-limited 뒤 relayBackoffMs 동안은 줄을 세워 일정 간격으로 */
  private sendRelay(m: Parameters<SendFn>[0]): void {
    if (Date.now() >= this.pacedUntil && this.relayQueue.length === 0) {
      this.emitRelay(m)
      return
    }
    this.relayQueue.push(m)
    this.scheduleDrain()
  }

  private scheduleDrain(): void {
    if (this.drainTimer) return
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null
      const m = this.relayQueue.shift()
      if (m) this.emitRelay(m)
      if (this.relayQueue.length) this.scheduleDrain()
    }, this.relayPacedIntervalMs)
  }

  private closePeer(viewerId: string): void {
    const peer = this.peers.get(viewerId)
    if (!peer) return
    this.peers.delete(viewerId)
    // 닫힌 연결 몫으로 줄 선 중계는 버린다(새 offer가 새 후보를 만든다)
    if (this.relayQueue.length) this.relayQueue = this.relayQueue.filter((m) => m.to !== viewerId)
    if (peer.timer) clearTimeout(peer.timer)
    peer.pc.onicecandidate = null
    peer.pc.onconnectionstatechange = null
    try {
      peer.levels?.close()
    } catch {
      // 이미 닫힘
    }
    peer.levels = null
    peer.pc.close()
    this.reportCount()
  }

  private reportCount(): void {
    if (!this.onViewerCountChange) return
    let connected = 0
    this.peers.forEach((p) => {
      if (p.pc.connectionState === 'connected') connected++
    })
    this.onViewerCountChange(connected)
  }
}
