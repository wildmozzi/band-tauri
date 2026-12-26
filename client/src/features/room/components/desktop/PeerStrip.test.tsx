// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { EngineStats, PeerStats } from '../../../../native/engineApi'

const mixer = vi.hoisted(() => ({
  mixSettingsMap: {} as Record<string, { volume: number; pan: number; muted: boolean }>,
  setMixVolume: vi.fn(),
  setMixPan: vi.fn(),
  setMixMuted: vi.fn(),
}))
vi.mock('../../state/roomHooks', () => ({ useRoomMixer: () => mixer, useRoomLevel: () => {} }))
// 에코 측정 대화상자는 이 테스트 대상이 아니다(열렸는지만 본다)
vi.mock('../../../settings', () => ({ EchoMeasureDialog: ({ peerName }: { peerName: string }) => <div role="dialog" aria-label={`에코 측정 ${peerName}`} /> }))

import { PeerStrip } from './PeerStrip'
import { peerStatsFixture } from '../../../../native/testing/engineStats'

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

function renderStrip(opts: { stats?: PeerStats; mixable?: boolean; onDemote?: () => void; engine?: Partial<EngineStats> | null; avatarUrl?: string } = {}) {
  const { stats, mixable = true, onDemote, engine = { devicePeriodMs: 2.7 }, avatarUrl } = opts
  return render(
    <PeerStrip
      peerId="bob"
      info={{ peerId: 'bob', instrument: 'bass', nickname: '밥', isHost: false, ...(avatarUrl ? { avatarUrl } : {}) }}
      mixable={mixable}
      isBroadcaster={false}
      stats={stats}
      engine={engine as EngineStats | null}
      relayError={null}
      onDemote={onDemote}
    />,
  )
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  mixer.mixSettingsMap = {}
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
    mixer.mixSettingsMap = { bob: { volume: 0.5, pan: -0.2, muted: false } }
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
    mixer.mixSettingsMap = { bob: { volume: 1, pan: 0, muted: true } }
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
