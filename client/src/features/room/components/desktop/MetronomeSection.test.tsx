// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { EngineStats, MetronomeStats } from '../../../../native/engineApi'
import { OPEN_LATENCY_MEASURE_EVENT } from '../../../../native/loopbackOffsetStore'

const room = vi.hoisted(() => ({
  metronome: null,
  setHostMetronome: vi.fn(),
  metronomeVolume: 0.7,
  metronomeMuted: false,
  setMetronomeVolume: vi.fn(),
  engineStats: null as Partial<EngineStats> | null,
  isPerforming: true,
}))
vi.mock('../../state/roomHooks', () => ({ useRoomPerform: () => room, useRoomMetronome: () => room, useRoomEngineStats: (pick: (s: unknown) => unknown) => pick(room.engineStats) }))

import { MetronomeSection } from './MetronomeSection'

const metro = (over: Partial<MetronomeStats>) => ({ synced: true, outputLatencyMs: null, outputLatencySource: null, ...over }) as MetronomeStats

describe('MetronomeSection 출력 지연 보정 표시 (P2-3c)', () => {
  afterEach(() => cleanup())

  it('보정 없음이면 루프백 측정 안내와 측정 화면 열기', () => {
    room.engineStats = { metronome: metro({}) }
    const onOpen = vi.fn()
    window.addEventListener(OPEN_LATENCY_MEASURE_EVENT, onOpen)
    render(<MetronomeSection isHost={false} />)
    const line = screen.getByTestId('metronome-latency')
    expect(line.dataset.source).toBe('none')
    expect(line.textContent).toContain('루프백 측정을 하면 클릭이 더 정확해집니다')
    fireEvent.click(screen.getByRole('button', { name: '지연 측정 열기' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
    window.removeEventListener(OPEN_LATENCY_MEASURE_EVENT, onOpen)
  })

  it('드라이버 보고·루프백 측정이면 출처와 값만', () => {
    room.engineStats = { metronome: metro({ outputLatencyMs: 4.2, outputLatencySource: 'loopback' }) }
    render(<MetronomeSection isHost={false} />)
    expect(screen.getByTestId('metronome-latency').textContent).toBe('출력 지연 보정: 루프백 측정 4.2ms')
    expect(screen.queryByRole('button', { name: '지연 측정 열기' })).toBeNull()
  })

  it('옛 엔진(필드 없음)·엔진 꺼짐이면 표시하지 않는다', () => {
    room.engineStats = { metronome: { synced: true } as MetronomeStats }
    render(<MetronomeSection isHost={false} />)
    expect(screen.queryByTestId('metronome-latency')).toBeNull()
    cleanup()
    room.engineStats = null
    render(<MetronomeSection isHost={false} />)
    expect(screen.queryByTestId('metronome-latency')).toBeNull()
  })
})

describe('MetronomeSection 조작 권한', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    room.isPerforming = true
    room.metronome = null
  })

  it('방장만 시작·빠르기·박자를 조작한다 — 다른 연주자에게는 안내와 내 클릭 크기만', () => {
    room.engineStats = null
    render(<MetronomeSection isHost={false} />)
    expect(screen.queryByRole('button', { name: /메트로놈 (시작|정지)/ })).toBeNull()
    expect(screen.queryByRole('spinbutton', { name: '빠르기(BPM)' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: '박자' })).toBeNull()
    expect(screen.getByText('방장이 메트로놈을 켜면 여기서 들립니다.')).toBeTruthy()
    expect(screen.getByRole('slider', { name: '클릭 크기' })).toBeTruthy()
    cleanup()
    render(<MetronomeSection isHost />)
    expect(screen.getByRole('spinbutton', { name: '빠르기(BPM)' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: '박자' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '메트로놈 시작' }))
    expect(room.setHostMetronome).toHaveBeenCalledWith(true, 120, 4)
  })

  it('엔진이 꺼져 있으면 방장도 시작할 수 없다', () => {
    room.engineStats = null
    room.isPerforming = false
    render(<MetronomeSection isHost />)
    const start = screen.getByRole('button', { name: '메트로놈 시작' }) as HTMLButtonElement
    expect(start.disabled).toBe(true)
    expect(start.title).toBe('엔진이 켜진 뒤에 조작할 수 있습니다')
    fireEvent.click(start)
    expect(room.setHostMetronome).not.toHaveBeenCalled()
  })

  it('켜져 있으면 정지를 보내고, 내 클릭 크기·끄기는 나만 바꾼다', () => {
    room.engineStats = null
    room.metronome = { running: true, bpm: 92, beatsPerBar: 3, leaderId: null } as never
    render(<MetronomeSection isHost />)
    expect(screen.getByText('BPM, 3/4')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '메트로놈 정지' }))
    expect(room.setHostMetronome).toHaveBeenCalledWith(false, 92, 3)
    fireEvent.change(screen.getByRole('slider', { name: '클릭 크기' }), { target: { value: '0.3' } })
    expect(room.setMetronomeVolume).toHaveBeenLastCalledWith(0.3, false)
    fireEvent.click(screen.getByRole('button', { name: '클릭 소리 끄기 (나만)' }))
    expect(room.setMetronomeVolume).toHaveBeenLastCalledWith(0.7, true)
  })
})
