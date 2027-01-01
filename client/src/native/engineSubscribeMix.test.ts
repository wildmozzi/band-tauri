// @vitest-environment jsdom
// engine_subscribe_mix 래퍼(P2-32 계약 — native-engine-design 4절): onLevels는 선택 인자다. 없으면 인자에 싣지 않고(엔진이 레벨을 계산하지 않는다),
// 있으면 채널을 하나 더 넘겨 묶음을 그대로 전한다
import { afterEach, describe, expect, it, vi } from 'vitest'

const core = vi.hoisted(() => {
  class Channel {
    onmessage: ((data: unknown) => void) | null = null
  }
  return { Channel, invoke: vi.fn<(cmd: string, args?: Record<string, unknown>) => Promise<null>>(async () => null) }
})
vi.mock('@tauri-apps/api/core', () => ({ invoke: core.invoke, Channel: core.Channel }))
vi.stubGlobal('isTauri', true)

import { engineStats, engineSubscribeMix, engineUnsubscribeMix, watchEngineStats, type EngineStats, type MixLevels } from './engineApi'

afterEach(() => {
  core.invoke.mockClear()
})

describe('engineSubscribeMix', () => {
  it('onLevels 없이 부르면 전과 같다(onChunk 채널만)', async () => {
    await engineSubscribeMix(41, () => {})
    const [cmd, args] = core.invoke.mock.calls[0]
    expect(cmd).toBe('engine_subscribe_mix')
    expect(Object.keys(args!)).toEqual(['subscriptionId', 'onChunk'])
    expect(args!.subscriptionId).toBe(41)
  })

  it('onLevels를 주면 채널을 하나 더 넘기고, 온 묶음을 그대로 전한다', async () => {
    const got: MixLevels[] = []
    const chunks: Float32Array[] = []
    await engineSubscribeMix(42, (c) => chunks.push(c), (l) => got.push(l))
    expect(core.invoke.mock.calls[0][1]!.subscriptionId).toBe(42)
    const args = core.invoke.mock.calls[0][1] as unknown as { onChunk: InstanceType<typeof core.Channel>; onLevels: InstanceType<typeof core.Channel> }
    expect(args.onLevels).toBeInstanceOf(core.Channel)
    expect(args.onLevels).not.toBe(args.onChunk)
    const levels: MixLevels = { seq: 3, levels: [{ peerId: null, level: 0.5 }, { peerId: 'p1', level: 0.1 }] }
    args.onLevels.onmessage!(levels)
    expect(got).toEqual([levels])
    args.onChunk.onmessage!(new Float32Array([0.25, -0.25]).buffer)
    expect([...chunks[0]]).toEqual([0.25, -0.25])
  })

  it('해제는 그 구독의 번호를 싣는다(엔진은 그 번호가 지금 구독일 때만 끝낸다)', async () => {
    await engineUnsubscribeMix(42)
    expect(core.invoke.mock.calls[0]).toEqual(['engine_unsubscribe_mix', { subscriptionId: 42 }])
  })
})

describe('watchEngineStats', () => {
  it('누가 부른 것이든 통계의 답이 올 때마다 알리고, 그만 보면 알리지 않는다', async () => {
    const stats = { running: true, mixTap: { subscriptionId: 42 } } as unknown as EngineStats
    core.invoke.mockImplementation(async () => stats as unknown as null)
    const seen: EngineStats[] = []
    const stop = watchEngineStats((s) => seen.push(s))
    expect(await engineStats()).toBe(stats)
    await Promise.all([engineStats(), engineStats()]) // 겹친 호출은 한 번만 간다
    expect(seen).toEqual([stats, stats])
    stop()
    await engineStats()
    expect(seen).toHaveLength(2)
    core.invoke.mockImplementation(async () => null)
  })
})
