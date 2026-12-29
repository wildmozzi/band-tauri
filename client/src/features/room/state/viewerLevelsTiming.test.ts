// 관람자가 보는 연주자별 레벨 막대와 소리의 시간 맞음(P2-32, performer-display-design 2.4절 "소리와 맞추기" 기대 ±50 ms —
// GOAL-COVERAGE "새 빈틈" ⑤). 가짜 시계로 "틀이 그려지는 때"와 "그 틀이 말하는 소리가 관람자 스피커에서 나는 때"를 견준다.
//
// 실제 코드로 도는 것(#381 L5 — 시험이 제 상수와 맞춰 보지 않게):
//   - 틀: 방송 담당의 `levelFrameSender`(엔진 레벨 묶음 → 틀, 힌트는 그 코드가 싣는다) → 관람자의 `ViewerLevels`
//   - 방송 담당 워크릿 링의 지연: 실제 `createMixRing`에 실제 크기(미리 채움·떠다님 한계)로 20 ms 청크를 밀어 넣고 128프레임씩 꺼내
//     **잰 값**(엔진 장치와 웹뷰 출력의 클록이 어긋나 링이 떠다닐 때의 최소·최대 포함) — 설계의 "60 ms ± 20"을 그대로 믿지 않는다
//   - 지터 버퍼 추정: 브라우저처럼 **누적값**(jitterBufferDelay·jitterBufferEmittedCount)을 내는 가짜 연결을 `ViewerLevels`가 제 주기로 잰다.
//     실제 지터 버퍼가 시간에 따라 바뀌는 경우(추정이 뒤따라간다)도 본다
// 여전히 모델인 것(실제 브라우저·스피커는 [사람] C): Opus 인코드 약 25 ms, 지터 버퍼·출력 지연이 통계가 말하는 값 그대로라는 가정,
// 레벨과 소리의 망 지연이 같다는 가정. 그래서 이 시험은 "설계 모델 안에서 ±50 ms"다.
//
// 엔진이 시각 T에 낸 레벨 묶음은 믹스 [T − 100, T]를 말한다(가운데 T − 50) — 묶음과 믹스 청크가 같이 나가는 것은 Rust 시험
// `engine::levels::tests::level_bundles_line_up_with_the_mix_they_travel_with`가 본다. 어긋남 = 그린 때 − 가운데 소리가 난 때.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ENGINE_SAMPLE_RATE } from '../../../native/engineEnv'
import { byteToLevel } from '../../../native/levelFrame'
import { LEVELS_HINT_MS, levelFrameSender } from '../../../native/mixBroadcaster'
import { createMixRing, RING_CAPACITY_FRAMES, RING_DRIFT_FRAMES, RING_HIGH_WATER_FRAMES, RING_PREBUFFER_FRAMES } from '../../../native/mixRing'
import { RoomSessionStore, initialRoomState } from './roomSessionStore'
import type { PeerInstrument } from './roomState'
import { ViewerLevels } from './viewerLevels'

const HOST = '11111111-0000-4000-8000-000000000001'
const performer = (peerId: string): PeerInstrument => ({ peerId, nickname: 'host', instrument: 'guitar', isHost: true })

/** 설계 2.4절: 창 가운데(50 ms 전)·Opus 인코드 */
const WINDOW_CENTER_MS = 50
const OPUS_ENCODE_MS = 25
const RING_PREBUFFER_MS = (RING_PREBUFFER_FRAMES / ENGINE_SAMPLE_RATE) * 1000
const RING_DRIFT_MS = (RING_DRIFT_FRAMES / ENGINE_SAMPLE_RATE) * 1000
/** 설계 기대 정확도 */
const TOLERANCE_MS = 50

/**
 * 실제 링(`createMixRing`, 워크릿에 들어가는 그 코드)의 지연을 잰다: 엔진이 20 ms 청크를 밀고 워크릿이 128프레임씩 꺼낸다.
 * `drift`는 엔진 장치 클록이 웹뷰 출력 클록보다 빠른 비율(+0.001 = 0.1% 빠름 — 링이 차오른다, 음수면 비어 간다).
 * 믹스의 한 샘플이 "만들어진 때"(그 청크가 나간 때 기준의 흐름 위치)부터 링에서 나올 때까지의 ms — 자리 잡은 뒤의 최소·최대.
 */
function ringDelayMs(drift: number): { min: number; max: number } {
  const ring = createMixRing(RING_CAPACITY_FRAMES, RING_PREBUFFER_FRAMES, RING_HIGH_WATER_FRAMES, RING_DRIFT_FRAMES)
  const CHUNK = ENGINE_SAMPLE_RATE / 50
  const BLOCK = 128
  const SECONDS = 120
  const SETTLE = 60
  const left = new Float32Array(BLOCK)
  const right = new Float32Array(BLOCK)
  let chunks = 0
  let min = Infinity
  let max = -Infinity
  // 시간 단위는 웹뷰 출력 클록의 프레임. 엔진 샘플 s는 그 클록으로 s / (1 + drift)에 만들어진다
  for (let t = BLOCK; t <= SECONDS * ENGINE_SAMPLE_RATE; t += BLOCK) {
    while (((chunks + 1) * CHUNK) / (1 + drift) <= t) {
      const chunk = new Float32Array(CHUNK * 2)
      // 왼쪽 채널에 샘플 번호 + 1을 싣는다(0 = 무음과 구별, float32가 정확히 담는 범위 안)
      for (let i = 0; i < CHUNK; i++) chunk[i * 2] = chunks * CHUNK + i + 1
      ring.push(chunk)
      chunks++
    }
    ring.pull(left, right)
    if (t < SETTLE * ENGINE_SAMPLE_RATE) continue
    for (let i = 0; i < BLOCK; i++) {
      if (left[i] === 0) continue
      const d = ((t + i - (left[i] - 1) / (1 + drift)) / ENGINE_SAMPLE_RATE) * 1000
      min = Math.min(min, d)
      max = Math.max(max, d)
    }
  }
  expect(ring.stats().underruns, '링이 비었다').toBe(0)
  expect(ring.stats().trims, '링이 넘쳐 잘렸다').toBe(0)
  return { min, max }
}

class FakeChannel {
  binaryType = 'blob'
  onmessage: ((e: { data: unknown }) => void) | null = null
}

/**
 * 관람자 브라우저의 수신 통계: 실제 지터 버퍼 지연이 `jitterAt(지금)`인 연결. 브라우저처럼 누적값만 준다 —
 * 소리가 나오기 시작한 때(`playingSince`)부터 10 ms(480샘플)씩 쌓는다.
 */
class FakePc {
  private delaySec = 0
  private count = 0
  private upTo: number
  constructor(private jitterAt: (nowMs: number) => number, playingSince: number) {
    this.upTo = playingSince
  }
  async getStats() {
    for (; this.upTo + 10 <= Date.now(); this.upTo += 10) {
      this.count += 480
      this.delaySec += 480 * (this.jitterAt(this.upTo) / 1000)
    }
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
  /** 관람자의 실제 지터 버퍼 지연(시각의 함수) */
  jitterAt: (nowMs: number) => number
  /** 관람자의 실제 출력 지연(`AudioContext.outputLatency`) */
  outputMs: number
  /** 방송 담당 워크릿 링의 지연(`ringDelayMs`로 잰 값) */
  ringMs: number
  /** 레벨 채널이 붙기 전에 소리가 이미 나오고 있던 시간(음수면 붙고 나서 그만큼 뒤에 소리가 나오기 시작한다) */
  playingBeforeMs: number
  /** 틀을 보내기 전에 기다리는 시간 */
  settleMs: number
}

/**
 * 100 ms마다 틀 `frames`개를 보내고 틀마다의 어긋남(ms, + = 막대가 소리보다 늦다)을 돌려준다.
 * 틀마다 다른 값을 실어 "언제 그 값이 그려졌는가"를 1 ms 걸음으로 잰다.
 */
async function drawErrors(c: Case, frames = 20): Promise<number[]> {
  const levels = new ViewerLevels(store, () => c.outputMs / 1000, () => Date.now())
  const channel = new FakeChannel()
  await vi.advanceTimersByTimeAsync(Math.max(0, c.playingBeforeMs))
  levels.attach(new FakePc(c.jitterAt, Date.now() - c.playingBeforeMs), channel as unknown as RTCDataChannel)
  await vi.advanceTimersByTimeAsync(c.settleMs)
  // 방송 담당 쪽 실제 경로: 엔진 레벨 묶음 → 틀(힌트는 그 코드가 싣는다) → 채널
  const send = levelFrameSender(() => HOST, (frame) => channel.onmessage?.({ data: frame.buffer }))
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
    send({ seq: k + 1, levels: [{ peerId: null, level }] })
    // 그 틀이 말하는 창 가운데의 소리가 관람자 스피커에서 나는 때(도착 시각 기준 — 망 지연은 양쪽에 같다)
    sent.push({ level, soundAt: Date.now() - WINDOW_CENTER_MS + c.ringMs + OPUS_ENCODE_MS + c.jitterAt(Date.now()) + c.outputMs, drawnAt: null })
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
const signed = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(0)}`

describe('레벨 막대와 소리의 시간 맞음(±50 ms, 설계 모델 안에서)', () => {
  // 실제 링 코드로 잰 지연: 클록이 맞을 때, 엔진 장치가 0.1% 느릴 때·빠를 때(실제 장치의 어긋남은 보통 0.01% 안팎 — 넉넉히 잡았다)
  const ring = { slow: ringDelayMs(-0.001), even: ringDelayMs(0), fast: ringDelayMs(0.001) }
  const ringCases = [ring.slow.min, ring.even.min, ring.even.max, ring.fast.max]

  it('방송 담당 힌트는 설계 값 45 ms다(60 + 25 − 50 + 여유 10)', () => {
    expect(LEVELS_HINT_MS).toBe(RING_PREBUFFER_MS + OPUS_ENCODE_MS - WINDOW_CENTER_MS + 10)
    expect(LEVELS_HINT_MS).toBe(45)
  })

  it('실제 링의 지연은 설계가 힌트에 넣은 값(미리 채움 60 ms)에서 떠다님 한계(±20 ms) 안에 있다', () => {
    const f = (r: { min: number; max: number }) => `${r.min.toFixed(1)}~${r.max.toFixed(1)}`
    console.log(`LEVEL-RING 링 지연(ms, 실제 createMixRing): 클록 맞음 ${f(ring.even)} · 엔진 0.1% 느림 ${f(ring.slow)} · 엔진 0.1% 빠름 ${f(ring.fast)}`)
    // 128프레임 블록 하나(2.7 ms)만큼의 꺼내기 위상 여유
    const block = (128 / ENGINE_SAMPLE_RATE) * 1000
    for (const r of [ring.slow, ring.even, ring.fast]) {
      expect(r.min).toBeGreaterThanOrEqual(RING_PREBUFFER_MS - RING_DRIFT_MS - block)
      expect(r.max).toBeLessThanOrEqual(RING_PREBUFFER_MS + RING_DRIFT_MS + block)
    }
    expect(Math.abs(ring.even.min - RING_PREBUFFER_MS)).toBeLessThanOrEqual(block)
  })

  // 지터 버퍼 20(유선)·80(기본 가정)·200(불안정한 회선) × 출력 지연 20(유선 스피커)·150(블루투스) × 잰 링 지연의 최소~최대
  for (const jitterMs of [20, 80, 200]) {
    for (const outputMs of [20, 150]) {
      it(`지터 버퍼 ${jitterMs} ms · 출력 지연 ${outputMs} ms: 모든 틀이 ±${TOLERANCE_MS} ms 안`, async () => {
        const seen: string[] = []
        for (const ringMs of ringCases) {
          const errors = await drawErrors({ jitterAt: () => jitterMs, outputMs, ringMs, playingBeforeMs: 1000, settleMs: 4000 })
          const w = worst(errors)
          seen.push(`링 ${ringMs.toFixed(1)}: ${signed(w)}`)
          expect(Math.abs(w), `링 지연 ${ringMs} ms에서 가장 크게 어긋난 틀 ${w} ms`).toBeLessThanOrEqual(TOLERANCE_MS)
        }
        console.log(`LEVEL-DRAW 지터 버퍼 ${jitterMs} · 출력 ${outputMs} ms → 어긋남(ms, + = 막대가 늦다) ${seen.join(' · ')}`)
      })
    }
  }

  it('가운데 값: 추정이 맞고 링이 떠 있지 않으면 어긋남은 힌트의 여유(10 ms) 안팎이다', async () => {
    const errors = await drawErrors({ jitterAt: () => 80, outputMs: 20, ringMs: RING_PREBUFFER_MS, playingBeforeMs: 1000, settleMs: 4000 })
    // 힌트 45 → 틀에 4 ms 단위로 실려 44, 그리기 타이머 1 ms 걸음: 10 − 1 ± 1
    for (const e of errors) expect(e).toBeGreaterThanOrEqual(7)
    for (const e of errors) expect(e).toBeLessThanOrEqual(11)
  })

  // 추정은 "최근 2초 구간의 평균"이라 실제 지터 버퍼가 바뀌는 동안은 뒤따라간다: 초당 10 ms씩 60 → 140 ms로 느는 회선과 그 반대
  it('지터 버퍼가 바뀌는 동안(초당 10 ms)에도 ±50 ms 안이다 — 추정이 누적 통계로 뒤따라간다', async () => {
    // 실행마다 그 실행의 시작에서 5초 뒤(= 틀을 보내기 시작할 때)부터 8초에 걸쳐 바뀐다
    const ramp = (from: number, to: number, t0: number) => (now: number) => from + (to - from) * Math.min(1, Math.max(0, (now - t0 - 5000) / 8000))
    const seen: string[] = []
    for (const [name, from, to] of [['느는 중', 60, 140], ['주는 중', 140, 60]] as const) {
      for (const ringMs of [ringCases[0], ringCases[ringCases.length - 1]]) {
        const errors = await drawErrors({ jitterAt: ramp(from, to, Date.now()), outputMs: 20, ringMs, playingBeforeMs: 1000, settleMs: 4000 }, 80)
        const lo = Math.min(...errors)
        const hi = Math.max(...errors)
        seen.push(`${name} · 링 ${ringMs.toFixed(1)}: ${signed(lo)}~${signed(hi)}`)
        expect(Math.max(Math.abs(lo), Math.abs(hi)), `${name} 링 ${ringMs}: ${lo}~${hi} ms`).toBeLessThanOrEqual(TOLERANCE_MS)
      }
    }
    console.log(`LEVEL-DRAW 지터 버퍼가 바뀌는 중 → 어긋남(ms) ${seen.join(' · ')}`)
  })

  // #381 L1: 레벨 채널이 붙을 때 바로 한 번 잰다 — 소리가 이미 나오고 있었으면 첫 틀부터 실제 지터 버퍼로 그린다(전에는 2초 동안 80으로 어림했다)
  it('붙자마자(첫 2초): 소리가 이미 나오고 있었으면 지터 버퍼 20·200 ms에서도 첫 틀부터 ±50 ms 안', async () => {
    const first = async (jitterMs: number) => worst(await drawErrors({ jitterAt: () => jitterMs, outputMs: 20, ringMs: RING_PREBUFFER_MS, playingBeforeMs: 500, settleMs: 0 }, 5))
    const low = await first(20)
    const high = await first(200)
    console.log(`LEVEL-DRAW 붙자마자(소리가 0.5초 먼저 나옴): 지터 버퍼 20 ms면 ${signed(low)} ms, 200 ms면 ${signed(high)} ms`)
    expect(Math.abs(low)).toBeLessThanOrEqual(TOLERANCE_MS)
    expect(Math.abs(high)).toBeLessThanOrEqual(TOLERANCE_MS)
  })

  // 붙는 순간 아직 재생된 샘플이 하나도 없으면(설계 2.4절 "첫 측정 전이나 Δcount가 0이면 80") 80으로 어림하되, 모르는 동안 50 ms부터
  // 짧게 다시 재고 처음 알게 되면 기다리던 틀도 다시 셈한다 — 전(#381)에는 다음 주기(2초)까지 80이라 실제 20 ms면 +69, 200 ms면 −111 ms였다.
  it('붙는 순간 재생된 샘플이 없어도(지터 버퍼 모름 → 짧게 다시 잰다) 지터 버퍼 20·80·200 ms에서 첫 틀부터 ±50 ms 안', async () => {
    const before = async (jitterMs: number) => worst(await drawErrors({ jitterAt: () => jitterMs, outputMs: 20, ringMs: RING_PREBUFFER_MS, playingBeforeMs: 0, settleMs: 0 }, 5))
    const mid = await before(80)
    const low = await before(20)
    const high = await before(200)
    console.log(`LEVEL-DRAW 붙는 순간 재생된 샘플 없음(짧게 다시 잼): 실제 20 ms면 ${signed(low)} ms, 80 ms면 ${signed(mid)} ms, 200 ms면 ${signed(high)} ms`)
    for (const e of [low, mid, high]) expect(Math.abs(e)).toBeLessThanOrEqual(TOLERANCE_MS)
  })

  // 소리(와 틀)가 붙고 나서 한참 뒤에 시작하는 연결: 재측정 간격이 이미 늘어 있어도 첫 틀을 받으면 다시 50 ms부터 잰다
  it('소리와 틀이 붙고 0.7초·3초 뒤에 시작해도 지터 버퍼 20·200 ms에서 첫 틀부터 ±50 ms 안', async () => {
    const seen: string[] = []
    for (const lateMs of [700, 3000]) {
      for (const jitterMs of [20, 200]) {
        const w = worst(await drawErrors({ jitterAt: () => jitterMs, outputMs: 20, ringMs: RING_PREBUFFER_MS, playingBeforeMs: -lateMs, settleMs: lateMs }, 5))
        seen.push(`${lateMs} ms 뒤 · 지터 버퍼 ${jitterMs}: ${signed(w)}`)
        expect(Math.abs(w), `${lateMs} ms 뒤 시작, 지터 버퍼 ${jitterMs} ms: ${w} ms`).toBeLessThanOrEqual(TOLERANCE_MS)
      }
    }
    console.log(`LEVEL-DRAW 붙은 뒤에 소리가 시작 → 어긋남(ms) ${seen.join(' · ')}`)
  })
})
