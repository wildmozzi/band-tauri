// 관람자의 연주자별 레벨 수신(P2-32, performer-display-design 2.2·2.4·2.5절·6절 "관람자"·"스토어")
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLevelFrame, peerTag } from '../../../native/levelFrame'
import { RoomSessionStore, initialRoomState } from './roomSessionStore'
import type { PeerInstrument } from './roomState'
import { levelsPatch } from './useWebAudioMixer'
import { DEFAULT_JITTER_BUFFER_MS, DEFAULT_OUTPUT_LATENCY_MS, levelDelayMs, LEVELS_HOLD_MS, LEVELS_MAX_QUEUE, LEVELS_STALL_MS, recentJitterBufferMs, ViewerLevels } from './viewerLevels'

const HOST = '11111111-0000-4000-8000-000000000001'
const BASS = '22222222-0000-4000-8000-000000000002'
const performer = (peerId: string): PeerInstrument => ({ peerId, nickname: peerId.slice(0, 4), instrument: 'guitar', isHost: peerId === HOST })

class FakeChannel {
  binaryType = 'blob'
  onmessage: ((e: { data: unknown }) => void) | null = null
  close = vi.fn()
  push(seq: number, levels: Record<string, number>, hintMs = 0) {
    const frame = buildLevelFrame(seq, hintMs, Object.entries(levels).map(([id, level]) => ({ tag: peerTag(id), level })))
    this.onmessage?.({ data: frame.buffer })
  }
}

class FakePc {
  report = new Map<string, unknown>()
  calls = 0
  /** 주면 getStats가 이 약속을 기다린다(느린 측정) */
  gate: Promise<void> | null = null
  async getStats() {
    this.calls++
    const report = this.report
    await this.gate
    return report as unknown as RTCStatsReport
  }
  jitter(delaySec: number, count: number) {
    this.report = new Map([['in', { type: 'inbound-rtp', kind: 'audio', jitterBufferDelay: delaySec, jitterBufferEmittedCount: count }]])
  }
}

let store: RoomSessionStore
let outputLatency: number | undefined
const shown = () => store.getSnapshot().levels.performerLevels
const near = (v: number | undefined, want: number) => expect(Math.abs((v ?? -1) - want)).toBeLessThan(want * 0.02 + 1e-9)
/** 힌트 0 + 지터 버퍼 기본 80 + 출력 지연 기본 20 */
const BASE_DELAY = DEFAULT_JITTER_BUFFER_MS + DEFAULT_OUTPUT_LATENCY_MS

function setup() {
  const levels = new ViewerLevels(store, () => outputLatency)
  const pc = new FakePc()
  const channel = new FakeChannel()
  levels.attach(pc, channel as unknown as RTCDataChannel)
  return { levels, pc, channel }
}

beforeEach(() => {
  vi.useFakeTimers()
  outputLatency = undefined
  store = new RoomSessionStore(initialRoomState({ roster: { [HOST]: performer(HOST), [BASS]: performer(BASS) } }))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('지연 계산', () => {
  it('힌트 + 지터 버퍼 + 출력 지연', () => {
    expect(levelDelayMs(44, 60, 0.03)).toBeCloseTo(44 + 60 + 30, 6)
  })
  it('첫 측정 전(지터 버퍼를 모른다)이면 80, outputLatency가 없거나 0이면 20', () => {
    expect(levelDelayMs(44, null, undefined)).toBe(44 + 80 + 20)
    expect(levelDelayMs(44, null, 0)).toBe(44 + 80 + 20)
  })
  it('출력 지연은 0~300 ms, 전체는 0~1000 ms로 자른다', () => {
    expect(levelDelayMs(0, 0, 2)).toBe(300)
    expect(levelDelayMs(1020, 500, 0.3)).toBe(1000)
  })
  it('지터 버퍼는 직전 측정과의 차이로: 누적 평균이 300 ms여도 최근 구간이 60 ms면 60', () => {
    // 직전: 1000개에 300초(평균 300 ms), 지금: 그 뒤 100개에 6초(60 ms)
    expect(recentJitterBufferMs({ delay: 300, count: 1000 }, { delay: 306, count: 1100 })).toBeCloseTo(60, 6)
  })
  it('그 구간에 나온 샘플이 없으면(Δcount 0) 모른다 → 80을 쓴다', () => {
    expect(recentJitterBufferMs({ delay: 300, count: 1000 }, { delay: 300, count: 1000 })).toBeNull()
    expect(levelDelayMs(0, null, undefined)).toBe(BASE_DELAY)
  })
})

describe('ViewerLevels: 받기 → 늦춰 그리기', () => {
  it('받은 틀은 지연 뒤에 스토어 performerLevels에 들어간다(그 전에는 null)', () => {
    const { channel } = setup()
    expect(channel.binaryType).toBe('arraybuffer')
    channel.push(1, { [HOST]: 0.5, [BASS]: 0.1 })
    vi.advanceTimersByTime(BASE_DELAY - 2)
    expect(shown()).toBeNull()
    vi.advanceTimersByTime(3)
    near(shown()?.[HOST], 0.5)
    near(shown()?.[BASS], 0.1)
  })

  it('방송 담당의 힌트·내 출력 지연만큼 더 늦춘다', () => {
    outputLatency = 0.15 // 블루투스
    const { channel } = setup()
    channel.push(1, { [HOST]: 0.5 }, 44)
    vi.advanceTimersByTime(44 + 80 + 150 - 2)
    expect(shown()).toBeNull()
    vi.advanceTimersByTime(3)
    near(shown()?.[HOST], 0.5)
  })

  it('지터 버퍼 지연은 2초마다 getStats의 직전 측정과의 차이로 구해 쓴다', async () => {
    const { channel, pc } = setup()
    pc.jitter(30, 100) // 첫 구간: 300 ms
    await vi.advanceTimersByTimeAsync(2000)
    pc.jitter(36, 200) // 다음 구간: 100개에 6초 = 60 ms (누적 평균은 180 ms)
    await vi.advanceTimersByTimeAsync(2000)
    expect(pc.calls).toBe(3) // 붙을 때 한 번(아직 통계 없음) + 2초마다 두 번
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(60 + 20 - 2)
    expect(shown()).toBeNull()
    vi.advanceTimersByTime(3)
    near(shown()?.[HOST], 0.5)
  })

  it('붙을 때 바로 한 번 잰다: 이미 소리가 나오던 연결이면 첫 2초도 그때까지의 평균으로 그린다(#381 L1)', async () => {
    const levels = new ViewerLevels(store, () => outputLatency)
    const pc = new FakePc()
    const channel = new FakeChannel()
    pc.jitter(3, 100) // 붙기 전까지 100개에 3초 = 30 ms
    levels.attach(pc, channel as unknown as RTCDataChannel)
    await vi.advanceTimersByTimeAsync(0)
    expect(pc.calls).toBe(1)
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(30 + 20 - 2)
    expect(shown()).toBeNull()
    vi.advanceTimersByTime(3)
    near(shown()?.[HOST], 0.5)
  })

  it('붙을 때 아직 나온 샘플이 없으면 80으로 두고, 모르는 동안 50 ms부터 두 배씩(2초까지) 다시 잰다', async () => {
    const t0 = Date.now()
    const { pc } = setup() // 통계가 계속 비어 있다(통계를 주지 않는 브라우저)
    await vi.advanceTimersByTimeAsync(0)
    expect(pc.calls).toBe(1)
    // 50 · 100 · 200 · 400 · 800 · 1600 · 2000 · 2000 ms 간격 → 누적 50 · 150 · 350 · 750 · 1550 · 3150 · 5150 · 7150
    for (const [at, calls] of [[49, 1], [50, 2], [150, 3], [350, 4], [750, 5], [1550, 6], [3150, 7], [5149, 7], [5150, 8], [7150, 9]] as const) {
      await vi.advanceTimersByTimeAsync(t0 + at - Date.now())
      expect(pc.calls, `${at} ms`).toBe(calls)
    }
  })

  it('알게 되면 2초 주기로 돌아가고, 80으로 어림해 기다리던 틀도 잰 값으로 다시 셈한다', async () => {
    const { channel, pc } = setup()
    await vi.advanceTimersByTimeAsync(0)
    channel.push(1, { [HOST]: 0.5 }) // 지금(0 ms)은 80으로 어림 → 100 ms 뒤
    pc.jitter(0.3, 10) // 50 ms의 재측정이 볼 값: 30 ms
    await vi.advanceTimersByTimeAsync(49)
    expect(shown()).toBeNull()
    await vi.advanceTimersByTimeAsync(2) // 51 ms: 다시 셈한 때(0 + 30 + 20 = 50 ms)가 지났다
    near(shown()?.[HOST], 0.5)
    const calls = pc.calls
    await vi.advanceTimersByTimeAsync(1998) // 2049 ms
    expect(pc.calls).toBe(calls) // 다음 측정은 2초 뒤
    await vi.advanceTimersByTimeAsync(1)
    expect(pc.calls).toBe(calls + 1)
  })

  it('한 번 안 뒤 샘플이 없던 2초 구간(Δcount 0)이 와도 마지막 값을 지키고 2초 주기 그대로 간다(짧은 재측정·다시 셈 없음, #383 L1)', async () => {
    const t0 = Date.now()
    const { channel, pc } = setup()
    pc.jitter(0.3, 10) // 50 ms의 재측정: 30 ms
    await vi.advanceTimersByTimeAsync(50)
    const calls = pc.calls
    // 소리가 멈춘다: 통계가 그대로(Δcount 0) — 2050 ms·4050 ms 측정은 "모름"을 내지만 30 ms를 지킨다
    await vi.advanceTimersByTimeAsync(t0 + 6000 - Date.now())
    expect(pc.calls).toBe(calls + 2) // 2050 · 4050 ms뿐(50 ms 연속 재측정이 다시 돌았으면 더 많다)
    channel.push(1, { [HOST]: 0.5 })
    await vi.advanceTimersByTimeAsync(30 + 20 - 2)
    expect(shown()).toBeNull()
    await vi.advanceTimersByTimeAsync(3) // 80으로 돌아갔으면 100 ms 뒤에 그린다
    near(shown()?.[HOST], 0.5)
    expect(pc.calls).toBe(calls + 3) // 6051 ms: 다음 측정도 2초 뒤(6050 ms)의 한 번뿐
  })

  it('첫 틀을 받을 때 아직 모르면 재측정 간격을 50 ms로 되돌린다(소리가 붙고 한참 뒤에 시작하는 연결)', async () => {
    const t0 = Date.now()
    const { channel, pc } = setup()
    await vi.advanceTimersByTimeAsync(4000) // 간격이 2초까지 늘었다(마지막 측정 3150 ms)
    const calls = pc.calls
    pc.jitter(2, 10) // 이제 소리가 나온다: 200 ms
    channel.push(1, { [HOST]: 0.5 })
    await vi.advanceTimersByTimeAsync(50)
    expect(pc.calls).toBe(calls + 1)
    // 4000 + 200 + 20 = 4220 ms에 그린다(80으로 어림했으면 4100)
    await vi.advanceTimersByTimeAsync(t0 + 4218 - Date.now())
    expect(shown()).toBeNull()
    await vi.advanceTimersByTimeAsync(3)
    near(shown()?.[HOST], 0.5)
  })

  it('틀에서 신원을 얻지 않는다: 서버 명단에 없는 표식은 그리지 않는다', () => {
    const { channel } = setup()
    channel.push(1, { [HOST]: 0.5, '99999999-0000-4000-8000-000000000009': 1 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    expect(Object.keys(shown()!)).toEqual([HOST])
  })

  it('그리는 순간의 명단을 본다: 그사이 나간 연주자는 그리지 않는다', () => {
    const { channel } = setup()
    channel.push(1, { [HOST]: 0.5, [BASS]: 0.4 })
    store.update({ roster: { [HOST]: performer(HOST) } })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    expect(Object.keys(shown()!)).toEqual([HOST])
  })

  it('늦게 온 옛 틀·깨진 틀·글자 메시지는 버린다', () => {
    const { channel } = setup()
    channel.push(5, { [HOST]: 0.5 })
    channel.push(4, { [HOST]: 1 })
    channel.onmessage?.({ data: new Uint8Array([9, 9, 9]).buffer })
    channel.onmessage?.({ data: 'hello' })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    near(shown()?.[HOST], 0.5)
  })

  it('500 ms 끊긴 뒤에는 작은 seq(방송 담당 엔진 재시작)도 받는다', () => {
    const { channel } = setup()
    channel.push(4000, { [HOST]: 0.5 })
    vi.advanceTimersByTime(700)
    channel.push(0, { [HOST]: 0.25 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    near(shown()?.[HOST], 0.25)
  })

  it('값이 그대로면 스토어를 건드리지 않는다', () => {
    const { channel } = setup()
    const listener = vi.fn()
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    store.subscribe(listener)
    channel.push(2, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('ViewerLevels: 버티기(#376 리뷰)', () => {
  it('대기 줄은 32개까지: 틀을 쏟아 보내도 줄이 자라지 않고, 오래된 것부터 버려 마지막 값이 그려진다 (L1)', () => {
    const { levels, channel } = setup()
    const sets = vi.spyOn(store, 'patch')
    for (let seq = 1; seq <= 5000; seq++) channel.push(seq, { [HOST]: seq === 5000 ? 1 : 0.1 })
    expect((levels as unknown as { queue: unknown[] }).queue).toHaveLength(LEVELS_MAX_QUEUE)
    vi.advanceTimersByTime(BASE_DELAY + 1)
    near(shown()?.[HOST], 1)
    // 같은 시각에 몰린 틀은 한 번에 그린다 — 스토어를 틀마다 깨우지 않는다
    expect(sets).toHaveBeenCalledTimes(1)
  })

  it('getStats가 2초 넘게 걸리면 겹쳐 재지 않는다 — 늦게 끝난 옛 측정이 새 값을 덮지 않는다 (L3)', async () => {
    const { channel, pc } = setup()
    let open!: () => void
    pc.gate = new Promise<void>((r) => { open = r })
    pc.jitter(30, 100) // 느린 첫 측정이 볼 값: 300 ms
    await vi.advanceTimersByTimeAsync(2000)
    pc.jitter(36, 200)
    await vi.advanceTimersByTimeAsync(4000) // 그사이 두 번의 주기는 건너뛴다
    expect(pc.calls).toBe(2) // 붙을 때 한 번 + 느린 측정 하나
    pc.gate = null
    open()
    await vi.advanceTimersByTimeAsync(2000) // 첫 측정이 끝난 뒤의 주기: 100개에 6초 = 60 ms
    expect(pc.calls).toBe(3)
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(60 + 20 - 2)
    expect(shown()).toBeNull()
    vi.advanceTimersByTime(3)
    near(shown()?.[HOST], 0.5)
  })
})

describe('ViewerLevels: 상태 넷(설계 2.5절)', () => {
  it('레벨이 500 ms 넘게 없으면 "없음"(null) — 다시 오면 다시 그린다', () => {
    const { channel } = setup()
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    expect(shown()).not.toBeNull()
    vi.advanceTimersByTime(LEVELS_STALL_MS - 5)
    expect(shown()).not.toBeNull()
    vi.advanceTimersByTime(10)
    expect(shown()).toBeNull()
    channel.push(2, { [HOST]: 0.3 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    near(shown()?.[HOST], 0.3)
  })

  it('100 ms마다 오는 동안에는 끊김으로 보지 않는다', () => {
    const { channel } = setup()
    for (let seq = 1; seq <= 20; seq++) {
      channel.push(seq, { [HOST]: seq / 40 })
      vi.advanceTimersByTime(100)
      if (seq > 2) expect(shown()).not.toBeNull()
    }
    near(shown()?.[HOST], 20 / 40) // 마지막 틀까지 제때(100 ms 뒤) 그려졌다
  })

  it('레벨이 한 번도 오지 않은 연결(옛 방송 담당 앱)은 닫혀도 null 그대로', () => {
    const { levels, pc } = setup()
    levels.detach(pc)
    expect(shown()).toBeNull()
    vi.advanceTimersByTime(LEVELS_HOLD_MS + 10)
    expect(shown()).toBeNull()
  })

  it('방송 담당 교체: 옛 연결의 대기 틀은 그려지지 않고 0으로 내려갔다가 새 연결의 첫 틀부터 다시 그린다', () => {
    const { levels, pc, channel } = setup()
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    channel.push(2, { [HOST]: 0.9 }) // 그릴 차례를 기다리는 중
    levels.detach(pc)
    expect(shown()).toEqual({}) // 0 — 자리는 남는다
    vi.advanceTimersByTime(BASE_DELAY + 50)
    expect(shown()).toEqual({}) // 옛 0.9는 그려지지 않았다
    channel.push(3, { [HOST]: 1 }) // 닫힌 채널에 늦게 온 것도 버린다
    vi.advanceTimersByTime(BASE_DELAY + 1)
    expect(shown()).toEqual({})

    const next = new FakeChannel()
    levels.attach(new FakePc(), next as unknown as RTCDataChannel)
    next.push(0, { [BASS]: 0.2 }) // 새 연결은 seq를 따로 센다
    vi.advanceTimersByTime(BASE_DELAY + 1)
    near(shown()?.[BASS], 0.2)
    // 새 틀이 그려졌으니 2초 뒤에도 막대가 남아 있다(틀이 계속 오는 동안)
    for (let seq = 1; seq < 25; seq++) {
      next.push(seq, { [BASS]: 0.2 })
      vi.advanceTimersByTime(100)
    }
    expect(shown()).not.toBeNull()
  })

  it('교체 뒤 2초 안에 새 틀이 없으면 막대 자리를 뺀다', () => {
    const { levels, pc, channel } = setup()
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    levels.detach(pc)
    vi.advanceTimersByTime(LEVELS_HOLD_MS - 10)
    expect(shown()).toEqual({})
    vi.advanceTimersByTime(20)
    expect(shown()).toBeNull()
  })

  it('다른 연결의 detach는 무시한다(늦게 닫힌 옛 연결이 새 연결의 값을 지우지 않는다)', () => {
    const { levels, channel } = setup()
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    levels.detach(new FakePc())
    near(shown()?.[HOST], 0.5)
  })

  it('관람을 그만두면(clear) 바로 비우고, 기다리던 틀·측정도 멈춘다', async () => {
    const { levels, pc, channel } = setup()
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    channel.push(2, { [HOST]: 0.9 })
    levels.clear()
    expect(shown()).toBeNull()
    await vi.advanceTimersByTimeAsync(5000)
    expect(shown()).toBeNull()
    expect(pc.calls).toBe(1) // 붙을 때의 한 번뿐 — clear 뒤에는 재지 않는다
    expect(channel.onmessage).toBeNull()
  })
})

describe('스토어: performerLevels는 웹 믹서의 audioLevels와 따로다', () => {
  it('웹 믹서 틱(66 ms — audioLevels를 통째로 갈아 끼운다)이 돌아도 performerLevels가 유지된다', () => {
    const { channel } = setup()
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    const before = shown()
    // useWebAudioMixer의 측정 틱과 같은 패치: 방송 담당 ID를 키로 방송 전체 레벨이 들어간다
    store.patch('levels', (cur) => levelsPatch(cur.audioLevels, { [HOST]: 77 }, 77))
    store.patch('levels', (cur) => levelsPatch(cur.audioLevels, { [HOST]: 12 }, 12))
    expect(shown()).toBe(before)
    // 같은 키(방송 담당)에 다른 값: 믹서 쪽은 방송 전체(0..100), 이쪽은 그 사람 악기 하나(0..1)
    expect(store.getSnapshot().derived.audioLevels[HOST]).toBe(12)
    near(shown()?.[HOST], 0.5)
    // 수신 스트림이 없어져 믹서가 비워도(`{}`) 이쪽은 그대로
    store.patch('levels', { audioLevels: {}, masterLevel: 0 })
    expect(shown()).toBe(before)
  })

  it('연결이 닫히면 performerLevels만 비고 믹서 값은 그대로', () => {
    const { levels, pc, channel } = setup()
    store.patch('levels', { audioLevels: { [HOST]: 40 }, masterLevel: 40 })
    channel.push(1, { [HOST]: 0.5 })
    vi.advanceTimersByTime(BASE_DELAY + 1)
    levels.detach(pc)
    vi.advanceTimersByTime(LEVELS_HOLD_MS + 10)
    expect(shown()).toBeNull()
    expect(store.getSnapshot().levels.audioLevels).toEqual({ [HOST]: 40 })
    expect(store.getSnapshot().levels.masterLevel).toBe(40)
  })
})
