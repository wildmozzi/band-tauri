// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { EngineStats, MetronomeStats, PeerStats } from '../../../../native/engineApi'
import { cpuStatsFixture } from '../../../../native/testing/engineStats'

const room = vi.hoisted(() => ({
  engineStats: null as Partial<EngineStats> | null,
  peerEngineStats: {} as Record<string, PeerStats>,
  firstAudio: null,
  relayError: null as string | null,
  isPerforming: true,
}))
vi.mock('../../state/roomHooks', () => ({
  useRoomTelemetry: () => room,
  useRoomPerform: () => room,
  useRoomEngineStats: (pick: (s: unknown) => unknown) => pick(room.engineStats),
}))
// 진단 내보내기 버튼은 이 테스트 대상이 아니다
vi.mock('../../../settings', () => ({ DiagnosticsExportButton: () => <button>진단 내보내기</button> }))

import { EngineDiagnostics } from './EngineDiagnostics'
import { engineDiagLines } from './engineDiagLines'

const stats = (over: Partial<EngineStats> = {}): EngineStats =>
  ({ running: true, sampleRate: 48_000, deviceBuffer: 128, inputLevel: 0, outputLevel: 0, xruns: 0, estLatencyMs: 8, peers: [], cpu: cpuStatsFixture(), ...over }) as EngineStats

afterEach(() => {
  cleanup()
  room.engineStats = null
  room.peerEngineStats = {}
  room.relayError = null
})

/** TEST-SESSION 3.2·4.2: 송신 큐·릴레이 상태를 개발자 도구 없이 진단 줄에서 읽는다 */
describe('engineDiagLines — 엔진·송신 큐·릴레이', () => {
  const line = (lines: ReturnType<typeof engineDiagLines>, text: string) => lines.find((l) => l.text === text)

  it('샘플레이트·버퍼, 처리 지연·xrun은 항상 있고 xrun이 있으면 경고', () => {
    expect(engineDiagLines(stats(), null).map((l) => l.text)).toEqual(['48kHz · 버퍼 128', '처리 지연 8.0ms · xrun 0'])
    expect(line(engineDiagLines(stats({ xruns: 3 }), null), '처리 지연 8.0ms · xrun 3')?.warn).toBe(true)
  })

  it('송신 큐 p99와 릴레이 상태·RTT를 보이고, 도움말에 자세한 값', () => {
    const lines = engineDiagLines(
      stats({
        sendQueue: { p50Ms: 0.05, p99Ms: 0.31, maxMs: 0.9, packets: 400 },
        relay: { state: 'bound', addr: '203.0.113.5:5000', rttMs: 18.2, txKbps: 900, overBudget: false, autoOpus: false },
      }),
      null,
    )
    const sq = line(lines, '송신 큐 p99 0.31ms')
    expect(sq?.title).toContain('1ms 미만이면 정상')
    expect(sq?.warn).toBe(false)
    expect(line(lines, '릴레이 bound(등록됨) · RTT 18ms')?.title).toContain('relay.autoOpus')
  })

  it('릴레이 미설정·송신 없음이면 줄이 없고, 릴레이 응답 없음·송신 큐 1ms 이상은 경고', () => {
    const quiet = engineDiagLines(stats({ sendQueue: { p50Ms: 0, p99Ms: 0, maxMs: 0, packets: 0 }, relay: null }), null)
    expect(quiet.some((l) => l.text.includes('송신 큐') || l.text.includes('릴레이'))).toBe(false)
    const bad = engineDiagLines(
      stats({
        sendQueue: { p50Ms: 0.5, p99Ms: 1.4, maxMs: 3, packets: 400 },
        relay: { state: 'unreachable', addr: '203.0.113.5:5000', rttMs: null, txKbps: 0, overBudget: false, autoOpus: false },
      }),
      null,
    )
    expect(line(bad, '송신 큐 p99 1.40ms')?.warn).toBe(true)
    expect(line(bad, '릴레이 unreachable(응답 없음)')?.warn).toBe(true)
  })
})

describe('EngineDiagnostics — 줄 그리기', () => {
  it('엔진 줄을 그리고 경고 줄을 표시한다. 통계가 없으면 확인 중', () => {
    room.engineStats = stats({ xruns: 2 })
    render(<EngineDiagnostics peers={[]} isHost={false} />)
    expect(screen.getByText('48kHz · 버퍼 128').dataset.warn).toBeUndefined()
    expect(screen.getByText('처리 지연 8.0ms · xrun 2').dataset.warn).toBe('true')
    cleanup()
    room.engineStats = null
    render(<EngineDiagnostics peers={[]} isHost={false} />)
    expect(screen.getByText('엔진 상태 확인 중')).toBeTruthy()
  })

  it('연주 중이 아니어도 진단 내보내기는 있다(엔진 통계 대신 안내)', () => {
    room.isPerforming = false
    render(<EngineDiagnostics peers={[]} isHost={false} />)
    expect(screen.getByText(/연주 중이 아니라 엔진 통계가 없습니다/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '진단 내보내기' })).toBeTruthy()
    room.isPerforming = true
  })

  it('관람 중에는 연주자 연결 줄을 그리지 않는다(엔진 피어가 없는데 "연결 중"으로 보이지 않게)', () => {
    room.isPerforming = false
    render(<EngineDiagnostics peers={[{ peerId: 'bob', name: '밥' }]} isHost={false} />)
    expect(screen.queryByRole('list', { name: '연주자 연결' })).toBeNull()
    expect(screen.queryByText(/밥/)).toBeNull()
    cleanup()
    room.isPerforming = true
    render(<EngineDiagnostics peers={[{ peerId: 'bob', name: '밥' }]} isHost={false} />)
    expect(screen.getByRole('list', { name: '연주자 연결' }).textContent).toBe('밥 연결 중 · 연결 정보 교환 중')
  })

  it('연주자 연결 줄: 상태·RTT·지터·버퍼·손실·경로, 통계 전이면 교환 중, 실패면 안내', () => {
    room.engineStats = stats()
    const ps = { peerId: 'bob', state: 'connected', path: 'lan', rttMs: 12, jitterMs: 0.4, bufferMs: 5, lossPct: 0.25, late: 0, concealed: 0 } as PeerStats
    room.peerEngineStats = { bob: ps, carol: { ...ps, peerId: 'carol', state: 'failed', path: null } }
    render(
      <EngineDiagnostics
        peers={[
          { peerId: 'bob', name: '밥' },
          { peerId: 'carol', name: '캐롤' },
          { peerId: 'dave', name: '데이브' },
        ]}
        isHost={false}
      />,
    )
    const [bob, carol, dave] = screen.getAllByRole('listitem').slice(-3)
    expect(bob.textContent).toBe('밥 연결됨 · RTT 12ms · 지터 0.4ms · 버퍼 5ms · 손실 0.3% · LAN')
    expect(bob.getAttribute('title')).toContain('RTT: 12ms')
    expect(carol.textContent).toContain('캐롤 연결 실패 (직접 연결 불가')
    expect(carol.dataset.warn).toBe('true')
    expect(dave.textContent).toBe('데이브 연결 중 · 연결 정보 교환 중')
  })
})

describe('EngineDiagnostics — 메트로놈 동기 줄 (TEST-SESSION 3.5절 5번 — Console 대신 화면)', () => {
  const metro = (over: Partial<MetronomeStats>) => ({ synced: true, outputLatencyMs: null, outputLatencySource: null, ...over }) as MetronomeStats
  const counts = { lateClicks: 0, skippedClicks: 2, shiftedClicks: 1 }
  const show = (metronome: MetronomeStats, isHost = false) => {
    room.engineStats = stats({ metronome })
    render(<EngineDiagnostics peers={[]} isHost={isHost} />)
  }

  it('따르는 쪽: 동기·시계 RTT·기울기·클릭 수, 오프셋(엔진 시작 시각 차)은 도움말에만 (#253 리뷰 M-1)', () => {
    show(metro({ running: true, refPeerId: 'host', clockRttMs: 2.137, clockOffsetMs: 83421.3712, driftPpm: -12.34, ...counts }))
    const line = screen.getByTestId('metronome-sync')
    expect(line.textContent).toBe('동기됨 · 시계 RTT 2.1ms · 기울기 -12.3ppm · 늦은 클릭 0 · 뺀 박 2 · 옮긴 클릭 1')
    expect(line.textContent).not.toContain('오프셋')
    expect(line.dataset.warn).toBeUndefined()
    const title = line.getAttribute('title')!
    expect(title).toContain('동기(synced): 맞춤')
    expect(title).toContain('방장 시계와 왕복(clockRttMs): 2.1ms')
    expect(title).toContain('시계 기울기(driftPpm): -12.3ppm')
    expect(title).toContain('엔진 시작 시각 차(clockOffsetMs = 방장 시계 − 내 시계): +83421.37ms — 두 PC가 엔진을 켠 시각 차이라 수 초~수 분이 정상(동기 오차 아님)')
    expect(title).toContain('옮긴 클릭(shiftedClicks): 1')
  })

  it('방장은 isHost로 판정(refPeerId로 추론하지 않음): 기준 시계, 늦은 클릭이 있으면 경고 (#253 리뷰 L-1)', () => {
    show(metro({ running: true, refPeerId: null, clockRttMs: null, clockOffsetMs: 0, ...counts, lateClicks: 3 }), true)
    const line = screen.getByTestId('metronome-sync')
    expect(line.textContent).toBe('시계 기준(방장) · 늦은 클릭 3 · 뺀 박 2 · 옮긴 클릭 1')
    expect(line.dataset.warn).toBe('true')
    expect(line.getAttribute('title')).toContain('내가 기준 시계(방장)')
    expect(line.getAttribute('title')).not.toContain('clockOffsetMs')
    cleanup()
    // 방장이 아닌데 기준 피어가 없으면 방장으로 보이지 않는다
    show(metro({ running: true, synced: false, refPeerId: null, clockRttMs: null, clockOffsetMs: null, ...counts }))
    expect(screen.getByTestId('metronome-sync').textContent).toBe('기준 시계 없음(방장 계획 대기) · 늦은 클릭 0 · 뺀 박 2 · 옮긴 클릭 1')
    expect(screen.getByTestId('metronome-sync').dataset.warn).toBe('true')
  })

  it('옛 엔진 방장(시계 없음)이면 맞출 수 없음 + 경고, 시계 표본 전이면 맞추는 중·—', () => {
    show(metro({ running: true, synced: false, refPeerId: 'host', refClockUnsupported: true, clockRttMs: null, clockOffsetMs: null, ...counts }))
    expect(screen.getByTestId('metronome-sync').textContent).toBe('시계 맞출 수 없음(방장 앱이 옛 버전) · 늦은 클릭 0 · 뺀 박 2 · 옮긴 클릭 1')
    expect(screen.getByTestId('metronome-sync').dataset.warn).toBe('true')
    cleanup()
    show(metro({ running: true, synced: false, refPeerId: 'host', refClockUnsupported: false, clockRttMs: null, clockOffsetMs: null, driftPpm: null, ...counts }))
    expect(screen.getByTestId('metronome-sync').textContent).toBe('시계 맞추는 중 · 시계 RTT — · 기울기 — · 늦은 클릭 0 · 뺀 박 2 · 옮긴 클릭 1')
    expect(screen.getByTestId('metronome-sync').getAttribute('title')).toContain('동기(synced): 맞추는 중')
  })

  it('메트로놈이 꺼졌거나 엔진 통계가 없으면 줄이 없다', () => {
    show(metro({ running: false, ...counts }))
    expect(screen.queryByTestId('metronome-sync')).toBeNull()
    cleanup()
    room.engineStats = null
    render(<EngineDiagnostics peers={[]} isHost={false} />)
    expect(screen.queryByTestId('metronome-sync')).toBeNull()
  })
})
