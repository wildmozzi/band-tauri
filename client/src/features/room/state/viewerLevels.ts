/**
 * 관람자가 받는 연주자별 레벨(P2-32, performer-display-design 2.2·2.4·2.5절) — 받기·순서·늦춰 그리기·끊김 판정.
 * `useViewerAudio`가 레벨 채널을 처음 받을 때 동적 import한다(첫 화면 묶음에 싣지 않는다). 결과는 스토어 `levels.performerLevels`에만 쓴다 —
 * 웹 믹서가 갈아 끼우는 `levels.audioLevels`는 건드리지 않는다.
 *
 * - 틀에서 신원을 얻지 않는다: 표식은 서버가 준 연주자 명단(`roster`)에서 사람을 고르는 데만 쓴다.
 * - 틀마다 `방송 담당 힌트 + 내 지터 버퍼 지연(최근 측정 구간) + 출력 지연` 뒤에 그린다(소리와 맞추기).
 * - 그린 뒤 500 ms 동안 다음 틀이 없으면 "없음"(null — 막대 자리를 그리지 않는다).
 * - 연결이 닫히면(방송 담당 교체) 그릴 차례를 기다리던 틀을 모두 버리고 0으로 내린 뒤, 2초 안에 새 연결의 틀이 없으면 "없음".
 */
import { createSeqGate, parseLevelFrame, resolveLevels, SEQ_RESET_MS, type LevelEntry } from '../../../native/levelFrame'
import type { RoomSessionStore } from './roomSessionStore'

/**
 * 첫 측정(레벨 채널을 받기 시작할 때 한 번, 그 뒤 2초마다 — 모르는 동안은 50 ms부터 짧게) 전이나 그 구간에 나온 샘플이 없을 때의
 * 지터 버퍼 지연. 처음 알게 되면 이 값으로 어림해 기다리던 틀도 다시 셈한다
 */
export const DEFAULT_JITTER_BUFFER_MS = 80
/** `AudioContext.outputLatency`가 없거나 0일 때의 출력 지연 */
export const DEFAULT_OUTPUT_LATENCY_MS = 20
const MAX_OUTPUT_LATENCY_MS = 300
const MAX_DELAY_MS = 1000
/** 그린 뒤 이만큼 다음 틀이 없으면 막대를 뺀다 */
export const LEVELS_STALL_MS = SEQ_RESET_MS
/** 연결이 닫힌 뒤 막대 자리를 남겨 두는 시간(방송 담당이 바뀌는 사이 카드가 들썩이지 않게) */
export const LEVELS_HOLD_MS = 2000
/** 지터 버퍼를 아는 동안의 측정 주기 */
export const STATS_INTERVAL_MS = 2000
/**
 * 지터 버퍼를 아직 모르는 동안(붙는 순간 재생된 샘플이 없었다 등)의 첫 재측정 간격. 다시 잴 때마다 두 배로 늘려 2초에서 멈춘다
 * (50·100·200·400·800·1600 ms — 통계를 주지 않는 브라우저에서도 2초 주기보다 몇 번 더 재는 것뿐이다)
 */
export const STATS_RETRY_MS = 50
/**
 * 그릴 차례를 기다리는 틀의 상한. 정상이면 초당 10개 × 최대 지연 1초 = 10개 안팎이다 — 넘으면 가장 오래된 것부터 버린다
 * (틀을 쏟아 보내는 방송 담당이 관람자의 메모리·그리기를 붙잡지 못하게: 막대 높이 말고는 아무것도 바꾸지 못한다)
 */
export const LEVELS_MAX_QUEUE = 32

type LevelsPc = Pick<RTCPeerConnection, 'getStats'>
type LevelsChannel = Pick<RTCDataChannel, 'binaryType' | 'onmessage'>

interface Link {
  pc: LevelsPc
  channel: LevelsChannel
  accept: (seq: number, nowMs: number) => boolean
  /** 최근 측정 구간의 지터 버퍼 지연(ms). 아직 한 번도 못 쟀으면 null(그 뒤 샘플이 없던 구간은 마지막 값 유지) */
  jitterBufferMs: number | null
  /** 직전 측정의 누적값 */
  measured: { delay: number; count: number }
  /** getStats가 돌고 있다 — 겹쳐 재지 않는다(늦게 끝난 옛 측정이 새 값을 덮지 않게). 다음 측정은 끝난 뒤에 건다 */
  measuring: boolean
  /** 지터 버퍼를 모를 때 다음 재측정까지의 간격(두 배씩 늘린다) */
  retryMs: number
  /** 첫 틀을 받았다 — 그때 아직 모르면 재측정 간격을 처음(50 ms)으로 되돌린다(한 번만) */
  sawFrame: boolean
  statsTimer: ReturnType<typeof setTimeout> | null
}

/** 그릴 지연(ms): 힌트 + 지터 버퍼(모르면 80) + 출력 지연(초 단위 값, 없거나 0이면 20 — 0~300으로 자른다), 전체를 0~1000으로 자른다 */
export function levelDelayMs(hintMs: number, jitterBufferMs: number | null, outputLatencySec: number | undefined): number {
  const out = outputLatencySec && outputLatencySec > 0 ? Math.min(MAX_OUTPUT_LATENCY_MS, outputLatencySec * 1000) : DEFAULT_OUTPUT_LATENCY_MS
  return Math.max(0, Math.min(MAX_DELAY_MS, hintMs + (jitterBufferMs ?? DEFAULT_JITTER_BUFFER_MS) + out))
}

/** 직전 측정과의 차이로 구한 최근 구간의 지터 버퍼 지연(ms). 그 구간에 나온 샘플이 없으면 null */
export function recentJitterBufferMs(prev: { delay: number; count: number }, next: { delay: number; count: number }): number | null {
  const count = next.count - prev.count
  const delay = next.delay - prev.delay
  return count > 0 && delay >= 0 ? (delay / count) * 1000 : null
}

/** 같은 값인가 — 그대로면 스토어를 건드리지 않는다. (공용 shallowEqual을 import하면 그 모듈이 첫 화면 쪽에 제 묶음으로 갈라진다) */
function sameLevels(a: Record<string, number> | null, b: Record<string, number> | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}

export class ViewerLevels {
  private link: Link | null = null
  /** `at` = 그릴 때. 받은 때·힌트는 지터 버퍼를 처음 알게 됐을 때 다시 셈하려고 둔다 */
  private queue: { at: number; receivedAt: number; hintMs: number; entries: LevelEntry[] }[] = []
  private drawTimer: ReturnType<typeof setTimeout> | null = null
  private stallTimer: ReturnType<typeof setTimeout> | null = null
  private holdTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly store: RoomSessionStore,
    /** 재생에 쓰는 AudioContext의 outputLatency(초) */
    private readonly outputLatency: () => number | undefined = () => undefined,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** 방송 담당의 연결에 달린 레벨 채널을 받기 시작한다. 이미 받던 연결이 있으면 그쪽은 닫힌 것으로 다룬다 */
  attach(pc: LevelsPc, channel: LevelsChannel): void {
    if (this.link) this.detach(this.link.pc)
    channel.binaryType = 'arraybuffer'
    const link: Link = {
      pc,
      channel,
      accept: createSeqGate(),
      jitterBufferMs: null,
      measured: { delay: 0, count: 0 },
      measuring: false,
      retryMs: STATS_RETRY_MS,
      sawFrame: false,
      statsTimer: null,
    }
    this.link = link
    channel.onmessage = (e) => this.receive(link, e.data)
    // 첫 주기(2초)를 기다리지 않고 바로 한 번 잰다: 이미 소리가 나오고 있으면 그때까지의 평균으로 시작한다.
    // 아직 나온 샘플이 없으면 80으로 두고 50 ms부터 짧게 다시 잰다 — 알게 되면 기다리던 틀도 그 값으로 다시 셈한다
    void this.measure(link)
  }

  /** 그 연결이 닫혔다: 기다리던 틀을 버리고 0으로 내린다. 2초 안에 새 틀이 그려지지 않으면 막대를 뺀다 */
  detach(pc: LevelsPc): void {
    if (this.link?.pc !== pc) return
    this.dropLink()
    if (this.store.getSnapshot().levels.performerLevels === null) return
    this.write({})
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null
      this.write(null)
    }, LEVELS_HOLD_MS)
  }

  /** 관람을 그만뒀다(퇴장·연주 시작·언마운트): 바로 비운다 */
  clear(): void {
    this.dropLink()
    this.write(null)
  }

  private dropLink(): void {
    const link = this.link
    this.link = null
    if (link) {
      if (link.statsTimer) clearTimeout(link.statsTimer)
      link.statsTimer = null
      link.channel.onmessage = null
    }
    this.queue = []
    for (const t of [this.drawTimer, this.stallTimer, this.holdTimer]) if (t) clearTimeout(t)
    this.drawTimer = this.stallTimer = this.holdTimer = null
  }

  private receive(link: Link, data: unknown): void {
    if (this.link !== link || !(data instanceof ArrayBuffer)) return
    const frame = parseLevelFrame(data)
    const now = this.now()
    if (!frame || !link.accept(frame.seq, now)) return
    // 지연 추정이 줄어도 앞 틀보다 먼저 그리지 않는다
    const at = Math.max(now + levelDelayMs(frame.hintMs, link.jitterBufferMs, this.outputLatency()), this.queue[this.queue.length - 1]?.at ?? 0)
    this.queue.push({ at, receivedAt: now, hintMs: frame.hintMs, entries: frame.entries })
    if (this.queue.length > LEVELS_MAX_QUEUE) this.queue.shift()
    this.scheduleDraw()
    // 첫 틀 = 방송이 실제로 흐르기 시작했다: 그때까지 지터 버퍼를 모르면(재측정 간격이 이미 늘었을 수 있다) 다시 짧게 잰다
    if (!link.sawFrame) {
      link.sawFrame = true
      if (link.jitterBufferMs === null) {
        link.retryMs = STATS_RETRY_MS
        if (!link.measuring) this.scheduleMeasure(link)
      }
    }
  }

  /**
   * 지터 버퍼를 처음 알게 됐다(연결당 한 번): 80으로 어림해 기다리던 틀을 새 값으로 다시 셈한다(순서는 그대로).
   * 이미 지난 틀은 바로 그린다 — 여럿이 한꺼번에 지나면 마지막 것만 그려 가운데 틀은 건너뛸 수 있다
   */
  private replan(link: Link): void {
    let prev = 0
    for (const q of this.queue) {
      q.at = Math.max(q.receivedAt + levelDelayMs(q.hintMs, link.jitterBufferMs, this.outputLatency()), prev)
      prev = q.at
    }
    if (this.drawTimer) clearTimeout(this.drawTimer)
    this.drawTimer = null
    this.scheduleDraw()
  }

  /** 다음 측정을 건다: 지터 버퍼를 알면 2초 뒤, 모르면 짧게(재측정마다 두 배, 2초까지) */
  private scheduleMeasure(link: Link): void {
    if (this.link !== link) return
    if (link.statsTimer) clearTimeout(link.statsTimer)
    let ms = STATS_INTERVAL_MS
    if (link.jitterBufferMs === null) {
      ms = link.retryMs
      link.retryMs = Math.min(STATS_INTERVAL_MS, link.retryMs * 2)
    } else {
      link.retryMs = STATS_RETRY_MS
    }
    link.statsTimer = setTimeout(() => {
      link.statsTimer = null
      void this.measure(link)
    }, ms)
  }

  private scheduleDraw(): void {
    if (this.drawTimer || this.queue.length === 0) return
    this.drawTimer = setTimeout(() => {
      this.drawTimer = null
      this.draw()
    }, Math.max(0, this.queue[0].at - this.now()))
  }

  private draw(): void {
    const now = this.now()
    let due: LevelEntry[] | null = null
    // 타이머가 1 ms 일찍 도는 일이 있어 여유를 둔다(다시 0 ms 타이머를 거는 헛돌기를 막는다)
    while (this.queue.length && this.queue[0].at <= now + 1) due = this.queue.shift()!.entries
    if (due) {
      // 누가 연주자인지는 그리는 순간의 서버 명단이 정한다
      this.write(resolveLevels(due, Object.keys(this.store.getSnapshot().roster)))
      if (this.holdTimer) clearTimeout(this.holdTimer)
      this.holdTimer = null
      if (this.stallTimer) clearTimeout(this.stallTimer)
      this.stallTimer = setTimeout(() => {
        this.stallTimer = null
        // 그릴 틀이 남아 있으면 그 틀이 다시 건다
        if (this.queue.length === 0) this.write(null)
      }, LEVELS_STALL_MS)
    }
    this.scheduleDraw()
  }

  private write(levels: Record<string, number> | null): void {
    this.store.patch('levels', (cur) => (sameLevels(cur.performerLevels, levels) ? {} : { performerLevels: levels }))
  }

  private async measure(link: Link): Promise<void> {
    if (link.measuring) return
    link.measuring = true
    try {
      const report = await link.pc.getStats()
      if (this.link !== link) return
      const wasUnknown = link.jitterBufferMs === null
      report.forEach((r) => {
        if (r.type !== 'inbound-rtp' || r.kind !== 'audio' || typeof r.jitterBufferDelay !== 'number' || typeof r.jitterBufferEmittedCount !== 'number') return
        const next = { delay: r.jitterBufferDelay, count: r.jitterBufferEmittedCount }
        // 한 번 안 뒤에는 샘플이 나오지 않은 구간(Δcount 0 — 소리가 잠깐 멈춤)이 와도 마지막으로 잰 값을 지킨다:
        // 다시 "모름"(80)으로 돌아가 짧은 재측정·다시 셈을 되풀이하지 않고 2초 주기 그대로 간다
        const recent = recentJitterBufferMs(link.measured, next)
        if (recent !== null) link.jitterBufferMs = recent
        link.measured = next
      })
      if (wasUnknown && link.jitterBufferMs !== null && this.queue.length) this.replan(link)
    } catch {
      // 닫히는 중: 다음 측정에서
    } finally {
      link.measuring = false
      this.scheduleMeasure(link)
    }
  }
}
