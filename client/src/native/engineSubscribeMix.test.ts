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

import { engineSubscribeMix, type MixLevels } from './engineApi'

afterEach(() => {
  core.invoke.mockClear()
})

describe('engineSubscribeMix', () => {
  it('onLevels 없이 부르면 전과 같다(onChunk 채널만)', async () => {
    await engineSubscribeMix(() => {})
    const [cmd, args] = core.invoke.mock.calls[0]
    expect(cmd).toBe('engine_subscribe_mix')
    expect(Object.keys(args!)).toEqual(['onChunk'])
  })

  it('onLevels를 주면 채널을 하나 더 넘기고, 온 묶음을 그대로 전한다', async () => {
    const got: MixLevels[] = []
    const chunks: Float32Array[] = []
    await engineSubscribeMix((c) => chunks.push(c), (l) => got.push(l))
    const args = core.invoke.mock.calls[0][1] as { onChunk: InstanceType<typeof core.Channel>; onLevels: InstanceType<typeof core.Channel> }
    expect(args.onLevels).toBeInstanceOf(core.Channel)
    expect(args.onLevels).not.toBe(args.onChunk)
    const levels: MixLevels = { seq: 3, levels: [{ peerId: null, level: 0.5 }, { peerId: 'p1', level: 0.1 }] }
    args.onLevels.onmessage!(levels)
    expect(got).toEqual([levels])
    args.onChunk.onmessage!(new Float32Array([0.25, -0.25]).buffer)
    expect([...chunks[0]]).toEqual([0.25, -0.25])
  })
})
