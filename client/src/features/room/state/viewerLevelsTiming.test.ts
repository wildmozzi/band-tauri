// 관람자가 보는 연주자별 레벨 막대와 소리의 시간 맞음(P2-32, performer-display-design 2.4절 "소리와 맞추기" 기대 ±50 ms —
// GOAL-COVERAGE "새 빈틈" ⑤). 가짜 시계·가짜 수신 통계로 "틀이 그려지는 때"와 "그 틀이 말하는 소리가 관람자 스피커에서 나는 때"를 견준다.
//
// 모델(설계 2.4절의 수치 그대로 — 실제 WebRTC·스피커는 [사람] 확인이다):
//   엔진이 시각 T에 낸 레벨 묶음은 [T − 100, T]의 소리를 말한다(가운데 T − 50). 엔진 쪽에서 묶음과 믹스 청크가 같이 나가는 것은
//   Rust 시험 `engine::levels::tests::level_bundles_line_up_with_the_mix_they_travel_with`가 본다.
//   - 소리: 웹뷰 워크릿 링 미리 채움(60 ms, 떠다님 ±20 ms) → Opus 인코드(약 25 ms) → 망 → 관람자 지터 버퍼 → 출력 지연
//   - 레벨: 데이터 채널로 바로(같은 망 지연) → 관람자가 `힌트 + 지터 버퍼(최근 측정) + 출력 지연` 뒤에 그린다
//   어긋남 = 그린 때 − 가운데 소리가 난 때. 망 지연은 양쪽에 같이 들어가 빠진다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ENGINE_SAMPLE_RATE } from '../../../native/engineEnv'
import { buildLevelFrame, byteToLevel, peerTag } from '../../../native/levelFrame'
import { LEVELS_HINT_MS } from '../../../native/mixBroadcaster'
import { RING_PREBUFFER_FRAMES } from '../../../native/mixRing'
import { RoomSessionStore, initialRoomState } from './roomSessionStore'
import type { PeerInstrument } from './roomState'
import { ViewerLevels } from './viewerLevels'

const HOST = '11111111-0000-4000-8000-000000000001'
const performer = (peerId: string): PeerInstrument => ({ peerId, nickname: 'host', instrument: 'guitar', isHost: true })

/** 설계 2.4절: 창 가운데(50 ms 전)·워크릿 링 미리 채움·Opus 인코드 */
const WINDOW_CENTER_MS = 50
const RING_PREBUFFER_MS = (RING_PREBUFFER_FRAMES / ENGINE_SAMPLE_RATE) * 1000
const OPUS_ENCODE_MS = 25
/** 설계 기대 정확도 */
const TOLERANCE_MS = 50

class FakeChannel {
  binaryType = 'blob'
  onmessage: ((e: { data: unknown }) => void) | null = null
}

/** 관람자 브라우저의 수신 통계: 지터 버퍼 지연이 `jitterMs`인 연결(2초마다 100개씩 내보낸다) */
class FakePc {
  private delaySec = 0
  private count = 0
  constructor(private jitterMs: number) {}
  async getStats() {
    this.count += 100
    this.delaySec += (this.jitterMs / 1000) * 100
    return new Map([['in', { type: 'inbound-rtp', kind: 'audio', jitterBufferDelay: this.delaySec, jitterBufferEmittedCount: this.count }]]) as unknown as RTCStatsReport
  }
}

let store: RoomSessionStore
const shown = () => store.getSnapshot().levels.performerLevels?.[HOST]

beforeEach(() => {
  vi.useFakeTimers()
  store = new RoomSessionStore(initialRoomState({ roster: { [HOST]: performer(HOST) } }))
})
afterEach(() => {
  vi.useRealTimers()
})

interface Case {
  /** 관람자의 실제 지터 버퍼 지연 */
  jitterMs: number
  /** 관람자의 실제 출력 지연(`AudioContext.outputLatency`) */
  outputMs: number
  /** 방송 담당 워크릿 링이 미리 채움에서 떠 있는 양(설계: ±20 ms, 맞추지 않는다) */
  ringFloatMs: number
  /** 틀을 보내기 전에 기다리는 시간 — 2초마다 도는 수신 통계 측정이 끝났는가 */
  settleMs: number
}

/**
 * 100 ms마다 틀 `frames`개를 보내고 틀마다의 어긋남(ms, + = 막대가 소리보다 늦다)을 돌려준다.
 * 틀마다 다른 값을 실어 "언제 그 값이 그려졌는가"를 1 ms 걸음으로 잰다.
 */
async function drawErrors(c: Case, frames = 20): Promise<number[]> {
  const levels = new ViewerLevels(store, () => c.outputMs / 1000, () => Date.now())
  const channel = new FakeChannel()
  levels.attach(new FakePc(c.jitterMs), channel as unknown as RTCDataChannel)
  await vi.advanceTimersByTimeAsync(c.settleMs)
  const sent: { level: number; soundAt: number; drawnAt: number | null }[] = []
  // 1 ms씩 가며 지금 그려진 값이 어느 틀의 것인지 본다(지연이 100 ms를 넘으면 앞 틀이 뒤 틀의 구간에 그려진다 — 값으로 찾는다)
  const step = async (ms: number) => {
    for (let i = 0; i < ms; i++) {
      await vi.advanceTimersByTimeAsync(1)
      const now = shown()
      for (const p of sent) if (p.drawnAt === null && now !== undefined && Math.abs(now - p.level) < 1e-9) p.drawnAt = Date.now()
    }
  }
  for (let k = 0; k < frames; k++) {
    const level = byteToLevel(100 + k) // 틀마다 다른 값(틀의 1바이트 눈금 그대로 — 오가도 값이 같다)
    channel.onmessage?.({ data: buildLevelFrame(k + 1, LEVELS_HINT_MS, [{ tag: peerTag(HOST), level }]).buffer })
    // 그 틀이 말하는 창 가운데의 소리가 관람자 스피커에서 나는 때(도착 시각 기준 — 망 지연은 양쪽에 같다)
    sent.push({ level, soundAt: Date.now() - WINDOW_CENTER_MS + RING_PREBUFFER_MS + c.ringFloatMs + OPUS_ENCODE_MS + c.jitterMs + c.outputMs, drawnAt: null })
    await step(100)
  }
  // 마지막 틀들이 그려질 때까지(틀을 더 보내지 않으므로 500 ms 뒤에는 막대가 빠진다 — 그 전에 다 그려진다: 지연 상한은 힌트 + 200 + 150)
  await step(450)
  levels.clear()
  return sent.map((p) => {
    expect(p.drawnAt, `틀(값 ${p.level})이 그려지지 않았다`).not.toBeNull()
    return p.drawnAt! - p.soundAt
  })
}

const worst = (errors: number[]) => errors.reduce((m, e) => (Math.abs(e) > Math.abs(m) ? e : m), 0)

describe('레벨 막대와 소리의 시간 맞음(±50 ms)', () => {
  it('방송 담당 힌트는 설계 값 45 ms다(60 + 25 − 50 + 여유 10)', () => {
    expect(LEVELS_HINT_MS).toBe(RING_PREBUFFER_MS + OPUS_ENCODE_MS - WINDOW_CENTER_MS + 10)
    expect(LEVELS_HINT_MS).toBe(45)
  })

  // 지터 버퍼 20(유선)·80(기본 가정)·200(불안정한 회선) × 출력 지연 20(유선 스피커)·150(블루투스) × 링이 떠 있는 양 −20·0·+20
  for (const jitterMs of [20, 80, 200]) {
    for (const outputMs of [20, 150]) {
      it(`지터 버퍼 ${jitterMs} ms · 출력 지연 ${outputMs} ms: 수신 통계를 한 번 잰 뒤에는 모든 틀이 ±${TOLERANCE_MS} ms 안`, async () => {
        const seen: string[] = []
        for (const ringFloatMs of [-20, 0, 20]) {
          const errors = await drawErrors({ jitterMs, outputMs, ringFloatMs, settleMs: 4000 })
          const w = worst(errors)
          seen.push(`링 ${ringFloatMs >= 0 ? '+' : ''}${ringFloatMs}: ${w >= 0 ? '+' : ''}${w.toFixed(0)}`)
          expect(Math.abs(w), `링 ${ringFloatMs} ms에서 가장 크게 어긋난 틀 ${w} ms`).toBeLessThanOrEqual(TOLERANCE_MS)
        }
        console.log(`LEVEL-DRAW 지터 버퍼 ${jitterMs} · 출력 ${outputMs} ms → 어긋남(ms, + = 막대가 늦다) ${seen.join(' · ')}`)
      })
    }
  }

  it('가운데 값: 추정이 맞고 링이 떠 있지 않으면 어긋남은 힌트의 여유(10 ms) 안팎이다', async () => {
    const errors = await drawErrors({ jitterMs: 80, outputMs: 20, ringFloatMs: 0, settleMs: 4000 })
    // 힌트 45 → 틀에 4 ms 단위로 실려 44, 그리기 타이머 1 ms 걸음: 10 − 1 ± 1
    for (const e of errors) expect(e).toBeGreaterThanOrEqual(7)
    for (const e of errors) expect(e).toBeLessThanOrEqual(11)
  })

  // 알려진 한계(설계 2.4절 "첫 측정 전이면 80"): 연결 뒤 첫 수신 통계 측정(2초) 전에는 지터 버퍼를 모른다. 실제 지터 버퍼가 80 ms에서
  // 멀면 그 2초 동안은 ±50 ms를 벗어난다 — 조용히 통과시키지 않고 값으로 적어 둔다(고치면 이 단언을 바꾼다).
  it('첫 측정 전 2초: 지터 버퍼가 80 ms면 맞고, 20 ms·200 ms면 ±50 ms를 벗어난다(알려진 한계)', async () => {
    const before = async (jitterMs: number) => worst(await drawErrors({ jitterMs, outputMs: 20, ringFloatMs: 0, settleMs: 0 }, 5))
    expect(Math.abs(await before(80))).toBeLessThanOrEqual(TOLERANCE_MS)
    const low = await before(20) // 80으로 어림 → 막대가 60 ms 더 늦다
    const high = await before(200) // 80으로 어림 → 막대가 120 ms 덜 늦춰져 이르다
    console.log(`LEVEL-DRAW 첫 측정 전(지터 버퍼 모름 → 80): 실제 20 ms면 ${low.toFixed(0)} ms, 실제 200 ms면 ${high.toFixed(0)} ms`)
    expect(low).toBeGreaterThan(TOLERANCE_MS)
    expect(low).toBeLessThanOrEqual(75)
    expect(high).toBeLessThan(-TOLERANCE_MS)
    expect(high).toBeGreaterThanOrEqual(-115)
  })
})
