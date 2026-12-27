// @vitest-environment jsdom
// 관람 수신: 연주자별 레벨의 지연 조각(viewerLevels)을 받지 못했을 때 (#376 리뷰 L2).
// 조각이 한 번 받아지면 모듈이 남으므로, 받기 실패를 흉내 내는 이 시험들은 useViewerAudio.test.tsx와 따로 둔다
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLevelFrame, LEVELS_CHANNEL, peerTag } from '../../../native/levelFrame'
import { RoomSessionStore } from './roomSessionStore'
import { useViewerAudio } from './useViewerAudio'

/** failImports만큼 import('./viewerLevels')가 실패한다 */
const lazy = vi.hoisted(() => ({ failImports: 0, tries: 0 }))
vi.mock('./viewerLevels', async (importOriginal) => {
  lazy.tries++
  if (lazy.failImports > 0) {
    lazy.failImports--
    throw new Error('Failed to fetch dynamically imported module')
  }
  return importOriginal()
})

class FakeChannel {
  binaryType = 'blob'
  onmessage: ((e: { data: unknown }) => void) | null = null
  readonly label = LEVELS_CHANNEL
  push(seq: number, levels: Record<string, number>) {
    this.onmessage?.({ data: buildLevelFrame(seq, 0, Object.entries(levels).map(([id, level]) => ({ tag: peerTag(id), level }))).buffer })
  }
}

class FakePc {
  static all: FakePc[] = []
  connectionState: RTCPeerConnectionState = 'new'
  remoteDescription: unknown = null
  ontrack: unknown = null
  onicecandidate: unknown = null
  ondatachannel: ((e: { channel: FakeChannel }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  constructor() {
    FakePc.all.push(this)
  }
  async setRemoteDescription(d: unknown) {
    this.remoteDescription = d
  }
  async addIceCandidate() {}
  async createAnswer() {
    return { type: 'answer', sdp: 'v=0\r\n' }
  }
  async setLocalDescription() {}
  async getStats() {
    return new Map<string, unknown>()
  }
  close() {}
}

const HOST = '11111111-0000-4000-8000-000000000001'
const offer = { type: 'offer', sdp: 'v=0\r\n' } as RTCSessionDescriptionInit
const levelsOf = (store: RoomSessionStore) => store.getSnapshot().levels.performerLevels

/** offer를 받고 방송 담당의 채널이 열린 것처럼 알린다 — 그동안의 조각 받기는 failImports만큼 실패한다 */
async function connect() {
  FakePc.all = []
  const store = new RoomSessionStore()
  store.update({ roster: { [HOST]: { peerId: HOST, nickname: 'host', instrument: 'guitar', isHost: false } } })
  const hook = renderHook(() => useViewerAudio({ send: vi.fn(), isAllowedSender: () => true, store }))
  const viewer = () => hook.result.current
  await act(async () => {
    await viewer().handleOffer(HOST, offer)
    await vi.dynamicImportSettled()
  })
  const channel = new FakeChannel()
  await act(async () => {
    FakePc.all[0].ondatachannel?.({ channel })
    await vi.dynamicImportSettled()
  })
  return { store, viewer, channel }
}

async function later(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
    await vi.dynamicImportSettled()
  })
}

beforeEach(() => {
  FakePc.all = []
  lazy.tries = 0
  vi.stubGlobal('RTCPeerConnection', FakePc)
  vi.useFakeTimers()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// 순서가 뜻이 있다: 조각을 한 번 받으면 그 뒤로는 실패시킬 수 없다 — 끝내 받는 시험이 마지막이다
describe('useViewerAudio: 레벨 조각을 받지 못할 때', () => {
  it('두 번 다 못 받으면 더 시도하지 않는다 — 막대 없이 본다(소리 수신은 그대로)', async () => {
    lazy.failImports = 99
    const { store, viewer, channel } = await connect()
    await later(3000)
    const tries = lazy.tries
    expect(tries).toBeGreaterThanOrEqual(2) // 처음 + 다시 한 번
    await later(10_000)
    expect(lazy.tries).toBe(tries)
    expect(channel.onmessage).toBeNull()
    expect(levelsOf(store)).toBeNull()
    expect(viewer().hasPeer(HOST)).toBe(true)
  })

  it('3초 뒤 한 번 더 받아 들고 있던 채널에 붙인다 — 그사이 닫힌 연결의 채널에는 붙이지 않는다', async () => {
    lazy.failImports = 4 // 연결마다 offer 때의 미리 받기 + 채널이 왔을 때
    const { store, viewer, channel: closed } = await connect()
    expect(closed.onmessage).toBeNull()
    act(() => viewer().closeFrom(HOST))
    // 같은 방송 담당이 다시 offer(재협상)
    await act(async () => {
      await viewer().handleOffer(HOST, offer)
      await vi.dynamicImportSettled()
    })
    const channel = new FakeChannel()
    await act(async () => {
      FakePc.all[1].ondatachannel?.({ channel })
      await vi.dynamicImportSettled()
    })
    expect(lazy.failImports).toBe(0)
    expect(channel.onmessage).toBeNull()
    await later(2900)
    expect(channel.onmessage).toBeNull()
    await later(200)
    expect(closed.onmessage).toBeNull()
    expect(channel.onmessage).not.toBeNull()
    act(() => {
      channel.push(1, { [HOST]: 0.5 })
      vi.advanceTimersByTime(101) // 지터 버퍼 기본 80 + 출력 지연 기본 20
    })
    expect(levelsOf(store)?.[HOST]).toBeGreaterThan(0.45)
  })
})
