// @vitest-environment jsdom
// 관람 수신(useViewerAudio)의 경합: 협상 중 새 offer·퇴장, 통계 측정 중 닫힘
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildLevelFrame, LEVELS_CHANNEL, peerTag } from '../../../native/levelFrame'
import { RoomSessionStore } from './roomSessionStore'
import { useViewerAudio } from './useViewerAudio'

interface Deferred {
  resolve: () => void
  reject: (e: unknown) => void
}

/** setRemoteDescription·getStats를 테스트가 끝내 주는 가짜 RTCPeerConnection */
class FakePc {
  static all: FakePc[] = []
  connectionState: RTCPeerConnectionState = 'new'
  remoteDescription: unknown = null
  closed = false
  remoteSdp: Deferred | null = null
  stats: { resolve: (r: Map<string, unknown>) => void } | null = null
  statsCalls = 0
  ontrack: unknown = null
  onicecandidate: unknown = null
  ondatachannel: ((e: { channel: FakeChannel }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  constructor() {
    FakePc.all.push(this)
  }
  setRemoteDescription(d: unknown) {
    return new Promise<void>((resolve, reject) => {
      this.remoteSdp = {
        resolve: () => {
          this.remoteDescription = d
          resolve()
        },
        reject,
      }
    })
  }
  async addIceCandidate() {}
  async createAnswer() {
    return { type: 'answer', sdp: 'v=0\r\n' }
  }
  async setLocalDescription() {}
  getStats() {
    this.statsCalls++
    return new Promise<Map<string, unknown>>((resolve) => {
      this.stats = { resolve }
    })
  }
  close() {
    this.closed = true
  }
}

/** 방송 담당이 단 데이터 채널 흉내 */
class FakeChannel {
  binaryType = 'blob'
  onmessage: ((e: { data: unknown }) => void) | null = null
  constructor(readonly label: string) {}
  close() {}
  push(seq: number, levels: Record<string, number>) {
    this.onmessage?.({ data: buildLevelFrame(seq, 0, Object.entries(levels).map(([id, level]) => ({ tag: peerTag(id), level }))).buffer })
  }
}

const offer = { type: 'offer', sdp: 'v=0\r\n' } as RTCSessionDescriptionInit

/** 구분되는 getStats 결과(UNKNOWN과 모양이 다르다): 왕복 rttS초, 지터 jitterS초, 손실 lost / 수신 received */
function statsReport(rttS: number, jitterS: number, lost: number, received: number): Map<string, unknown> {
  return new Map<string, unknown>([
    ['cp', { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: rttS }],
    ['in', { type: 'inbound-rtp', kind: 'audio', jitter: jitterS, packetsLost: lost, packetsReceived: received }],
  ])
}

function setup() {
  const store = new RoomSessionStore()
  const send = vi.fn()
  const hook = renderHook(() => useViewerAudio({ send, isAllowedSender: () => true, store }))
  return { store, send, hook, viewer: () => hook.result.current }
}

beforeEach(() => {
  FakePc.all = []
  vi.stubGlobal('RTCPeerConnection', FakePc)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useViewerAudio', () => {
  it('같은 방송 담당의 새 offer가 먼저 끝나면, 늦게 실패한 옛 협상이 새 연결을 닫거나 실패 안내를 띄우지 않는다', async () => {
    const { store, send, viewer } = setup()
    let first!: Promise<void>
    let second!: Promise<void>
    act(() => {
      first = viewer().handleOffer('a', offer)
    })
    // 재협상(방송 담당 엔진 재시작 등): 옛 연결을 닫고 새로 받는다
    act(() => {
      second = viewer().handleOffer('a', offer)
    })
    const [oldPc, newPc] = FakePc.all
    expect(oldPc.closed).toBe(true)
    await act(async () => {
      newPc.remoteSdp!.resolve()
      await second
    })
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'answer', to: 'a' }))
    // 닫힌 옛 연결의 setRemoteDescription이 늦게 실패한다
    await act(async () => {
      oldPc.remoteSdp!.reject(new Error('InvalidStateError: closed'))
      await first
    })
    expect(newPc.closed).toBe(false)
    expect(viewer().hasPeer('a')).toBe(true)
    expect(store.getSnapshot().viewer.error).toBeNull()
    expect(store.getSnapshot().viewer.status).not.toBe('error')
    expect(send.mock.calls.filter(([p]) => p.type === 'answer')).toHaveLength(1)
  })

  it('협상 중 퇴장(closeAll)하면 옛 협상은 answer를 보내지 않는다', async () => {
    const { send, viewer } = setup()
    let first!: Promise<void>
    act(() => {
      first = viewer().handleOffer('a', offer)
    })
    act(() => viewer().closeAll())
    await act(async () => {
      FakePc.all[0].remoteSdp!.resolve()
      await first
    })
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'answer' }))
  })

  it('통계를 기다리는 사이 닫힌 연결의 회선 통계를 다시 넣지 않는다', async () => {
    vi.useFakeTimers()
    const { store, viewer } = setup()
    let p!: Promise<void>
    act(() => {
      p = viewer().handleOffer('a', offer)
    })
    await act(async () => {
      FakePc.all[0].remoteSdp!.resolve()
      await p
    })
    FakePc.all[0].connectionState = 'connected'
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(FakePc.all[0].stats).not.toBeNull()
    act(() => viewer().closeFrom('a'))
    await act(async () => {
      FakePc.all[0].stats!.resolve(new Map())
    })
    expect(store.getSnapshot().viewer.networkStats).toEqual({})
  })

  it('통계를 기다리는 사이 같은 발신자가 재협상하면 옛 연결의 통계를 새 연결 자리에 넣지 않는다', async () => {
    vi.useFakeTimers()
    const { store, viewer } = setup()
    let p!: Promise<void>
    act(() => {
      p = viewer().handleOffer('a', offer)
    })
    await act(async () => {
      FakePc.all[0].remoteSdp!.resolve()
      await p
    })
    const oldPc = FakePc.all[0]
    oldPc.connectionState = 'connected'
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(oldPc.stats).not.toBeNull()
    // 재협상: 같은 id 'a'로 새 연결 (옛 연결은 닫힘)
    act(() => {
      void viewer().handleOffer('a', offer)
    })
    expect(FakePc.all).toHaveLength(2)
    expect(viewer().hasPeer('a')).toBe(true)
    // 옛 연결의 측정값은 UNKNOWN과 구분되는 값(지연 25ms·지터 12ms·손실 3)이라 새면 바로 보인다
    await act(async () => {
      oldPc.stats!.resolve(statsReport(0.04, 0.012, 3, 97))
    })
    const leaked = store.getSnapshot().viewer.networkStats.a
    expect(leaked?.jitter ?? null).not.toBe(12)
    expect(leaked?.packetsLost ?? 0).not.toBe(3)
    expect(leaked?.audioLatency ?? null).not.toBe(25)
    // 다음 틱에는 새 연결을 잰다(측정 시작 시점 목록에 들어 있다)
    const newPc = FakePc.all[1]
    newPc.connectionState = 'connected'
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(newPc.stats).not.toBeNull()
    expect(oldPc.statsCalls).toBe(1)
    await act(async () => {
      newPc.stats!.resolve(statsReport(0.02, 0.004, 0, 100))
    })
    expect(store.getSnapshot().viewer.networkStats.a).toEqual({ audioLatency: 15, jitter: 4, packetsLost: 0, packetLossRate: 0, quality: expect.any(String) })
  })

  it('측정이 2초 넘게 걸리면 다음 틱은 건너뛴다(겹친 측정이 더 오래된 값으로 덮지 않게)', async () => {
    vi.useFakeTimers()
    const { store, viewer } = setup()
    let p!: Promise<void>
    act(() => {
      p = viewer().handleOffer('a', offer)
    })
    await act(async () => {
      FakePc.all[0].remoteSdp!.resolve()
      await p
    })
    const pc = FakePc.all[0]
    pc.connectionState = 'connected'
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(pc.statsCalls).toBe(1)
    // 첫 측정이 아직 진행 중: 다음 틱은 getStats를 다시 부르지 않는다
    const first = pc.stats!
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(pc.statsCalls).toBe(1)
    await act(async () => {
      first.resolve(statsReport(0.04, 0.012, 3, 97))
    })
    expect(store.getSnapshot().viewer.networkStats.a?.jitter).toBe(12)
    // 끝난 뒤에는 다시 잰다
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(pc.statsCalls).toBe(2)
  })
})

describe('useViewerAudio 연주자별 레벨(P2-32)', () => {
  const HOST = '11111111-0000-4000-8000-000000000001'
  const NEXT = '22222222-0000-4000-8000-000000000002'
  /** 지터 버퍼 기본 80 + 출력 지연 기본 20 (힌트 0) */
  const DELAY = 100
  const levelsOf = (store: RoomSessionStore) => store.getSnapshot().levels.performerLevels
  const performer = (peerId: string) => ({ peerId, nickname: peerId.slice(0, 4), instrument: 'guitar', isHost: false })

  /** offer를 받아 협상을 끝내고, 방송 담당이 단 채널이 열린 것처럼 알린다. 레벨 묶음(지연 조각)을 받을 때까지 기다린다 */
  async function connect(viewer: () => ReturnType<typeof useViewerAudio>, from: string, label = LEVELS_CHANNEL) {
    const before = FakePc.all.length
    let p!: Promise<void>
    act(() => {
      p = viewer().handleOffer(from, offer)
    })
    const pc = FakePc.all[before]
    await act(async () => {
      pc.remoteSdp!.resolve()
      await p
    })
    const channel = new FakeChannel(label)
    await act(async () => {
      pc.ondatachannel?.({ channel })
      await vi.dynamicImportSettled()
    })
    return { pc, channel }
  }

  function levelSetup() {
    vi.useFakeTimers()
    const s = setup()
    s.store.update({ roster: { [HOST]: performer(HOST), [NEXT]: performer(NEXT) } })
    return s
  }

  it("이름이 'levels'인 채널만 받는다 — 받은 틀은 지연 뒤에 스토어 performerLevels에 들어간다(audioLevels는 건드리지 않는다)", async () => {
    const { store, viewer } = levelSetup()
    const other = await connect(viewer, HOST, 'chat')
    expect(other.channel.onmessage).toBeNull()
    other.pc.ondatachannel?.({ channel: new FakeChannel('LEVELS') })

    const { channel } = await connect(viewer, HOST)
    expect(channel.onmessage).not.toBeNull()
    expect(channel.binaryType).toBe('arraybuffer')
    act(() => {
      channel.push(1, { [HOST]: 0.5 })
      vi.advanceTimersByTime(DELAY + 1)
    })
    expect(levelsOf(store)?.[HOST]).toBeGreaterThan(0.45)
    expect(store.getSnapshot().levels.audioLevels).toEqual({})
  })

  it('방송 담당 교체(다른 연주자의 offer): 옛 연결의 대기 틀은 그려지지 않고 0 → 새 연결의 값', async () => {
    const { store, viewer } = levelSetup()
    const old = await connect(viewer, HOST)
    act(() => {
      old.channel.push(1, { [HOST]: 0.5 })
      vi.advanceTimersByTime(DELAY + 1)
      old.channel.push(2, { [HOST]: 1 }) // 그릴 차례를 기다리는 중에 인계
    })
    const next = await connect(viewer, NEXT)
    expect(old.pc.closed).toBe(true)
    expect(old.pc.ondatachannel).toBeNull()
    expect(levelsOf(store)).toEqual({})
    act(() => {
      vi.advanceTimersByTime(DELAY + 50)
    })
    expect(levelsOf(store)).toEqual({})
    act(() => {
      next.channel.push(0, { [NEXT]: 0.25 })
      vi.advanceTimersByTime(DELAY + 1)
    })
    expect(levelsOf(store)?.[NEXT]).toBeGreaterThan(0.22)
    expect(levelsOf(store)?.[HOST]).toBeUndefined()
  })

  it('연결이 닫히면(closeFrom) 0으로 내려가 2초 뒤 비고, 관람을 그만두면(closeAll) 바로 비운다', async () => {
    const { store, viewer } = levelSetup()
    const { channel } = await connect(viewer, HOST)
    act(() => {
      channel.push(1, { [HOST]: 0.5 })
      vi.advanceTimersByTime(DELAY + 1)
    })
    await act(async () => {
      viewer().closeFrom(HOST)
      await vi.dynamicImportSettled()
    })
    expect(levelsOf(store)).toEqual({})
    act(() => {
      vi.advanceTimersByTime(2100)
    })
    expect(levelsOf(store)).toBeNull()

    const again = await connect(viewer, HOST)
    act(() => {
      again.channel.push(1, { [HOST]: 0.5 })
      vi.advanceTimersByTime(DELAY + 1)
    })
    expect(levelsOf(store)).not.toBeNull()
    await act(async () => {
      viewer().closeAll()
      await vi.dynamicImportSettled()
    })
    expect(levelsOf(store)).toBeNull()
  })

  it('레벨 채널이 없는 방송 담당(옛 앱)이면 performerLevels는 null 그대로 — 소리 수신은 그대로', async () => {
    const { store, viewer } = levelSetup()
    let p!: Promise<void>
    act(() => {
      p = viewer().handleOffer(HOST, offer)
    })
    await act(async () => {
      FakePc.all[0].remoteSdp!.resolve()
      await p
      await vi.dynamicImportSettled()
    })
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(levelsOf(store)).toBeNull()
    expect(viewer().hasPeer(HOST)).toBe(true)
  })
})
