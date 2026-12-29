// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { EngineStats, PeerStats } from '../../../../native/engineApi'

import { RoomRuntimeContext, useRoomPeerStats, type RoomActions } from '../../state/roomHooks'
import { IDLE_PERFORM, RoomSessionStore, initialRoomState } from '../../state/roomSessionStore'

// 에코 측정 대화상자는 이 테스트 대상이 아니다(열렸는지만 본다)
vi.mock('../../../settings', () => ({ EchoMeasureDialog: ({ peerName }: { peerName: string }) => <div role="dialog" aria-label={`에코 측정 ${peerName}`} /> }))
// 채널 틀을 몇 번 그렸는지 센다(통계 틱에 틀을 다시 그리지 않는지)
const renders = vi.hoisted(() => ({ strip: 0 }))
vi.mock('./ChannelStrip', async (original) => {
  const actual = await original<typeof import('./ChannelStrip')>()
  return {
    ChannelStrip: (props: import('./ChannelStrip').ChannelStripProps) => {
      renders.strip++
      return actual.ChannelStrip(props)
    },
  }
})

import { PeerStrip } from './PeerStrip'
import { engineStatsFixture, peerStatsFixture } from '../../../../native/testing/engineStats'

const mixer = { setMixVolume: vi.fn(), setMixPan: vi.fn(), setMixMuted: vi.fn() }
const nothing = () => {}
const actions = new Proxy(mixer as Record<string, () => void>, { get: (target, key: string) => target[key] ?? nothing }) as unknown as RoomActions
let mixSettingsMap: Record<string, { volume: number; pan: number; muted: boolean }> = {}
let store: RoomSessionStore

const peer = (over: Partial<PeerStats> = {}): PeerStats =>
  peerStatsFixture({
  peerId: 'bob',
  state: 'connected',
  path: 'lan',
  rttMs: 10,
  jitterMs: 0.5,
  bufferMs: 6,
  targetMs: 6,
  concealPct: 0,
  corrTimePct: 0,
  maxCorrCents: 0,
  lossPct: 0,
  late: 0,
  concealed: 0,
  level: 0,
  ...over,
  })

/** 엔진 통계 틱 하나: 스토어의 연주 세션 통계를 바꾼다 */
const tick = (stats: PeerStats | undefined, engine: Partial<EngineStats> = {}) =>
  act(() => store.patch('perform', { stats: engineStatsFixture({ running: true, devicePeriodMs: 2.7, ...engine, peers: stats ? [stats] : [] }) }))

function renderStrip(opts: { stats?: PeerStats; mixable?: boolean; onDemote?: () => void; engine?: Partial<EngineStats>; avatarUrl?: string } = {}) {
  const { stats, mixable = true, onDemote, engine, avatarUrl } = opts
  const base = initialRoomState()
  store = new RoomSessionStore({
    ...base,
    perform: { ...IDLE_PERFORM, phase: 'running', instrument: 'guitar', stats: engineStatsFixture({ running: true, devicePeriodMs: 2.7, ...engine, peers: stats ? [stats] : [] }) },
    mixer: { ...base.mixer, mixSettingsMap },
  })
  return render(
    <RoomRuntimeContext.Provider value={{ store, actions }}>
      <PeerStrip
        peerId="bob"
        info={{ peerId: 'bob', instrument: 'bass', nickname: '밥', isHost: false, ...(avatarUrl ? { avatarUrl } : {}) }}
        mixable={mixable}
        isBroadcaster={false}
        onDemote={onDemote}
      />
    </RoomRuntimeContext.Provider>,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  mixSettingsMap = {}
})

describe('PeerStrip 입→귀 추정 지연 (P2-8)', () => {
  it('"≈ NN ms"와 색 구간, 계산식·RTT는 도움말에', () => {
    renderStrip({ stats: peer({ rttMs: 10, playoutMs: 12 }) })
    const ear = screen.getByTestId('ear-latency')
    expect(ear.textContent).toBe('≈ 17 ms')
    expect(ear.dataset.level).toBe('good')
    const title = ear.parentElement?.getAttribute('title') ?? ''
    expect(title).toContain('입→귀 추정: ≈ 17.0ms')
    expect(title).toContain('RTT: 10ms')
  })

  it('40ms 넘으면 나쁨, 25~40 보통', () => {
    renderStrip({ stats: peer({ rttMs: 40, playoutMs: 25 }) })
    expect(screen.getByTestId('ear-latency').dataset.level).toBe('poor')
    cleanup()
    renderStrip({ stats: peer({ rttMs: 20, playoutMs: 20 }) })
    expect(screen.getByTestId('ear-latency').dataset.level).toBe('fair')
  })

  it('RTT 없으면 "—"', () => {
    renderStrip({ stats: peer({ rttMs: null, playoutMs: 12 }) })
    const ear = screen.getByTestId('ear-latency')
    expect(ear.textContent).toBe('—')
    expect(ear.dataset.level).toBe('unknown')
  })

  it('연결 전(통계 없음)·재연결·실패면 지연 대신 연결 상태를 보인다', () => {
    renderStrip({ stats: undefined })
    expect(screen.queryByTestId('ear-latency')).toBeNull()
    expect(screen.getByText('연결 중')).toBeTruthy()
    cleanup()
    renderStrip({ stats: peer({ state: 'failed', path: null }) })
    const failed = screen.getByText('연결 실패')
    expect(failed.dataset.state).toBe('failed')
    expect(failed.getAttribute('title')).toContain('직접 연결 불가')
  })

  it('손실이 있거나 서버 경유면 지연 앞에 점으로 알린다', () => {
    renderStrip({ stats: peer({ playoutMs: 12, lossPct: 2.34 }) })
    expect(screen.getByRole('img', { name: '손실 2.3%' })).toBeTruthy()
    cleanup()
    renderStrip({ stats: peer({ playoutMs: 12, path: 'relay' }) })
    expect(screen.getByRole('img', { name: '서버 경유 — 지연 증가' })).toBeTruthy()
    cleanup()
    renderStrip({ stats: peer({ playoutMs: 12 }) })
    expect(screen.queryByRole('img', { name: /손실|서버 경유/ })).toBeNull()
  })
})

describe('PeerStrip 엔진 통계 틱마다 다시 그리는 범위', () => {
  it('레벨만 바뀐 틱에는 아무것도 다시 그리지 않고, 지연 글자가 바뀌면 맨 아래 줄만 다시 그린다(채널 틀은 그대로)', () => {
    renderStrip({ stats: peer({ rttMs: 10, playoutMs: 12 }) })
    const mounted = renders.strip
    const ear = screen.getByTestId('ear-latency')
    tick(peer({ rttMs: 10, playoutMs: 12, level: 0.8 }))
    tick(peer({ rttMs: 10, playoutMs: 12, level: 0.3 }))
    expect(renders.strip).toBe(mounted)
    expect(ear.textContent).toBe('≈ 17 ms')
    // 회선 값이 바뀌면 글자와 도움말이 따라 바뀐다 — 틀(페이더·패닝·메뉴 단추)은 다시 그리지 않는다
    tick(peer({ rttMs: 30, playoutMs: 12, level: 0.3 }))
    expect(screen.getByTestId('ear-latency').textContent).toBe('≈ 27 ms')
    expect(screen.getByTestId('ear-latency').parentElement?.getAttribute('title')).toContain('RTT: 30ms')
    expect(renders.strip).toBe(mounted)
  })

  it('연결 상태가 바뀌면 틀도 다시 그린다(에코 측정 단추가 따라 바뀐다)', () => {
    renderStrip({ stats: peer({ state: 'connecting' }) })
    const mounted = renders.strip
    tick(peer({ state: 'connected', playoutMs: 12 }))
    expect(renders.strip).toBe(mounted + 1)
    fireEvent.click(screen.getByRole('button', { name: '밥 메뉴' }))
    expect((screen.getByRole('button', { name: '에코 측정' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('열어 둔 채널 메뉴의 연결 자세히는 틱마다 새 값이다', () => {
    renderStrip({ stats: peer({ rttMs: 10, playoutMs: 12 }) })
    fireEvent.click(screen.getByRole('button', { name: '밥 메뉴' }))
    expect(screen.getByRole('dialog', { name: '밥 메뉴' }).textContent).toContain('RTT: 10ms')
    tick(peer({ rttMs: 22, playoutMs: 12 }))
    expect(screen.getByRole('dialog', { name: '밥 메뉴' }).textContent).toContain('RTT: 22ms')
  })

  it('코덱·리샘플러 지연이 입→귀에 들어간다: Opus 2.5ms + 내 출력 리샘플러', () => {
    const stats = peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteInputBufferMs: 2.5, remoteCodecDelayMs: 2.5 })
    // 내 장치 44.1kHz·고음질 리샘플러: 입력 69/48 = 1.44, 출력 58/44.1 = 1.32
    renderStrip({ stats, engine: { resampler: { quality: 'highQuality', inDelayMs: 69 / 48, outDelayMs: 58 / 44.1 } } })
    // 5 + 2.5 + 5 + 2.5 + 12 + 1.32 = 28.32
    const ear = screen.getByTestId('ear-latency')
    expect(ear.textContent).toBe('28 ms')
    expect(ear.dataset.level).toBe('fair')
    const title = ear.parentElement?.getAttribute('title') ?? ''
    expect(title).toContain('상대 코덱: 2.5ms')
    expect(title).toContain('내 출력 리샘플러: 1.3ms')
  })

  it('옛 버전 상대(입력 값이 장치 버퍼뿐)는 "≈"로 보인다 — 지금 버전으로 바뀌면 뗀다', () => {
    const old = peer({ rttMs: 10, playoutMs: 12, remoteFrameMs: 5, remoteInputBufferMs: 10, remoteCodecDelayMs: 2.5, remoteInputIncludesResampler: false })
    renderStrip({ stats: old })
    const ear = screen.getByTestId('ear-latency')
    expect(ear.textContent).toBe('≈ 35 ms')
    expect(ear.parentElement?.getAttribute('title')).toContain('이상(옛 버전 — 리샘플러 몫 모름)')
    tick({ ...old, remoteInputBufferMs: 10 + 69 / 48, remoteInputIncludesResampler: true })
    expect(screen.getByTestId('ear-latency').textContent).toBe('36 ms')
  })

  it('통계와 무관한 스토어 변경에는 고르는 함수를 다시 부르지 않는다 — 통계가 바뀌면 한 번 부른다(리뷰 #384 L3)', () => {
    const pick = vi.fn((stats: PeerStats | undefined) => stats?.rttMs ?? null)
    const Probe = () => <output>{String(useRoomPeerStats('bob', pick))}</output>
    renderStrip({ stats: peer({ rttMs: 10 }) })
    render(<RoomRuntimeContext.Provider value={{ store, actions }}><Probe /></RoomRuntimeContext.Provider>)
    const picked = pick.mock.calls.length
    expect(picked).toBeGreaterThan(0)
    // 레벨·채팅 같은 다른 조각이 바뀐다: 통계는 그대로
    act(() => store.patch('levels', { masterLevel: 41 }))
    act(() => store.patch('levels', { masterLevel: 12 }))
    expect(pick).toHaveBeenCalledTimes(picked)
    tick(peer({ rttMs: 22 }))
    expect(pick).toHaveBeenCalledTimes(picked + 1)
    expect(screen.getByText('22')).toBeTruthy()
    // 내 엔진 값(출력 리샘플러)만 바뀌어도 다시 고른다
    const same = store.getSnapshot().perform.stats!
    act(() => store.patch('perform', { stats: { ...same, resampler: { quality: 'highQuality', inDelayMs: 69 / 48, outDelayMs: 58 / 44.1 } } }))
    expect(pick.mock.calls.length).toBeGreaterThan(picked + 1)
  })
})

describe('PeerStrip 프로필 사진 (P2-32)', () => {
  it('사진이 있으면 사진을, 없거나 못 불러오면 이름 첫 글자를 보인다 — 관람 중(mixable=false)에도 같다', () => {
    for (const mixable of [true, false]) {
      const none = renderStrip({ mixable })
      expect(none.container.querySelector('img')).toBeNull()
      none.unmount()
      const { container, unmount } = renderStrip({ mixable, avatarUrl: 'https://cdn.example/avatars/bob/1-x.webp' })
      const img = container.querySelector('img')!
      expect(img.getAttribute('src')).toBe('https://cdn.example/avatars/bob/1-x.webp')
      fireEvent.error(img)
      expect(container.querySelector('img')).toBeNull()
      unmount()
    }
  })
})

describe('PeerStrip 믹서 조작', () => {
  it('연주 중이면 음량(dB)·패닝·음소거를 그 연주자에게 보낸다', () => {
    mixSettingsMap = { bob: { volume: 0.5, pan: -0.2, muted: false } }
    renderStrip({ stats: peer({ playoutMs: 12 }) })
    const strip = within(screen.getByRole('group', { name: '밥 채널' }))
    expect(strip.getByText('−6 dB')).toBeTruthy()
    expect(strip.getByText('왼 20')).toBeTruthy()
    fireEvent.change(strip.getByRole('slider', { name: '밥 음량' }), { target: { value: '0.8' } })
    expect(mixer.setMixVolume).toHaveBeenCalledWith('bob', 0.8)
    fireEvent.change(strip.getByRole('slider', { name: '밥 패닝' }), { target: { value: '0.3' } })
    expect(mixer.setMixPan).toHaveBeenCalledWith('bob', 0.3)
    fireEvent.click(strip.getByRole('button', { name: '음소거' }))
    expect(mixer.setMixMuted).toHaveBeenCalledWith('bob', true)
  })

  it('음소거 중이면 버튼이 눌려 있고 음량·패닝은 꺼진다', () => {
    mixSettingsMap = { bob: { volume: 1, pan: 0, muted: true } }
    renderStrip({ stats: peer({ playoutMs: 12 }) })
    expect(screen.getByRole('button', { name: '음소거' }).getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByRole('slider', { name: '밥 음량' }) as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByRole('slider', { name: '밥 패닝' }) as HTMLInputElement).disabled).toBe(true)
  })

  it('관람 중이면 이름·악기만 보이고 조작·메뉴가 없다', () => {
    renderStrip({ mixable: false })
    const strip = within(screen.getByRole('group', { name: '밥 채널' }))
    expect(strip.getByText('베이스')).toBeTruthy()
    expect(strip.queryByRole('slider')).toBeNull()
    expect(strip.queryByRole('button')).toBeNull()
  })

  it('채널 메뉴에서 에코 측정을 연다(연결된 뒤에만)', () => {
    renderStrip({ stats: peer({ state: 'connecting' }) })
    fireEvent.click(screen.getByRole('button', { name: '밥 메뉴' }))
    expect((screen.getByRole('button', { name: '에코 측정' }) as HTMLButtonElement).disabled).toBe(true)
    cleanup()
    renderStrip({ stats: peer({ playoutMs: 12 }) })
    fireEvent.click(screen.getByRole('button', { name: '밥 메뉴' }))
    fireEvent.click(screen.getByRole('button', { name: '에코 측정' }))
    expect(screen.getByRole('dialog', { name: '에코 측정 밥' })).toBeTruthy()
  })
})

describe('PeerStrip 관람자로 내리기 (P2-9)', () => {
  const openMenu = () => fireEvent.click(screen.getByRole('button', { name: '밥 메뉴' }))

  it('방장 화면(onDemote 있음)에만 있고, 확인 단계를 거쳐야 보낸다', () => {
    const onDemote = vi.fn()
    renderStrip({ mixable: false, onDemote })
    openMenu()
    fireEvent.click(screen.getByRole('button', { name: '관람자로 내리기' }))
    expect(onDemote).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: '관람자로 내리기 확인' }).textContent).toContain('밥님의 연주를 멈추고 관람자로 내릴까요?')
    fireEvent.click(screen.getByRole('button', { name: '내리기' }))
    expect(onDemote).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('취소하면 보내지 않고 버튼으로 돌아간다', () => {
    const onDemote = vi.fn()
    renderStrip({ mixable: false, onDemote })
    openMenu()
    fireEvent.click(screen.getByRole('button', { name: '관람자로 내리기' }))
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(onDemote).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '관람자로 내리기' })).toBeTruthy()
  })

  it('방장이 아니면(onDemote 없음) 메뉴에 내리기가 없다', () => {
    renderStrip({ stats: peer({ playoutMs: 12 }) })
    openMenu()
    expect(screen.queryByRole('button', { name: '관람자로 내리기' })).toBeNull()
  })
})
