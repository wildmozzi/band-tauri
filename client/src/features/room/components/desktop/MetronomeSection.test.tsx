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
  metronomeSound: 'beep',
  metronomeAccent: true,
  setMetronomeSound: vi.fn(),
  engineStats: null as Partial<EngineStats> | null,
  isPerforming: true,
}))
vi.mock('../../state/roomHooks', () => ({ useRoomPerform: () => room, useRoomMetronome: () => room, useRoomEngineStats: (pick: (s: unknown) => unknown) => pick(room.engineStats) }))

import { MetronomeSection } from './MetronomeSection'

const metro = (over: Partial<MetronomeStats>) => ({ synced: true, outputLatencyMs: null, outputLatencySource: null, ...over }) as MetronomeStats

describe('MetronomeSection 출력 지연 보정 표시 (P2-3c)', () => {
  afterEach(() => cleanup())

  const soundButton = () => screen.getByRole('button', { name: '클릭 소리 (나만)' })

  it('보정 없음이면 클릭 소리 단추에 표시, 팝업 안에 루프백 측정 안내와 측정 화면 열기', () => {
    room.engineStats = { metronome: metro({}) }
    const onOpen = vi.fn()
    window.addEventListener(OPEN_LATENCY_MEASURE_EVENT, onOpen)
    render(<MetronomeSection isHost={false} />)
    // 왼쪽 칸에는 줄을 두지 않는다(낮은 창에서 녹음 단추를 밀어내지 않게)
    expect(screen.queryByTestId('metronome-latency')).toBeNull()
    expect(soundButton().title).toBe('클릭 소리 (나만) — 출력 지연 보정 없음')
    // 화면 낭독기에는 설명으로(title은 마우스로만 보인다)
    expect(document.getElementById(soundButton().getAttribute('aria-describedby')!)?.textContent).toBe('출력 지연 보정 없음')
    fireEvent.click(soundButton())
    const line = screen.getByTestId('metronome-latency')
    expect(line.dataset.source).toBe('none')
    expect(line.textContent).toBe('출력 지연 보정: 없음지연 측정 열기')
    const open = screen.getByRole('button', { name: '지연 측정 열기' })
    expect(open.title).toBe('루프백 측정을 하면 클릭이 더 정확해집니다(연주를 멈춘 뒤).')
    fireEvent.click(open)
    expect(onOpen).toHaveBeenCalledTimes(1)
    // 측정 화면으로 넘어가며 팝업을 닫는다
    expect(screen.queryByTestId('metronome-latency')).toBeNull()
    window.removeEventListener(OPEN_LATENCY_MEASURE_EVENT, onOpen)
  })

  it('드라이버 보고·루프백 측정이면 팝업 안에 출처와 값만, 단추 표시 없음', () => {
    room.engineStats = { metronome: metro({ outputLatencyMs: 4.2, outputLatencySource: 'loopback' }) }
    render(<MetronomeSection isHost={false} />)
    expect(soundButton().title).toBe('클릭 소리 (나만)')
    expect(soundButton().hasAttribute('aria-describedby')).toBe(false)
    fireEvent.click(soundButton())
    expect(screen.getByTestId('metronome-latency').textContent).toBe('출력 지연 보정: 루프백 측정 4.2ms')
    expect(screen.queryByRole('button', { name: '지연 측정 열기' })).toBeNull()
  })

  it('엔진 꺼짐(통계 없음)이면 표시하지 않는다', () => {
    room.engineStats = null
    render(<MetronomeSection isHost={false} />)
    fireEvent.click(soundButton())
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
    expect(room.setHostMetronome).toHaveBeenCalledWith(true, 120, 4, null, 4)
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
    expect(room.setHostMetronome).toHaveBeenCalledWith(false, 92, 3, null, 4)
    fireEvent.change(screen.getByRole('slider', { name: '클릭 크기' }), { target: { value: '0.3' } })
    expect(room.setMetronomeVolume).toHaveBeenLastCalledWith(0.3, false)
    fireEvent.click(screen.getByRole('button', { name: '클릭 소리 끄기 (나만)' }))
    expect(room.setMetronomeVolume).toHaveBeenLastCalledWith(0.7, true)
  })
})

describe('MetronomeSection 정한 마디만 울리기 (P2-29)', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    room.metronome = null
  })

  it('끄면(기본) 계속 울리고, 켜면 기본 1마디 — 고친 마디 수로 시작한다', async () => {
    room.engineStats = null
    render(<MetronomeSection isHost />)
    // 누른 뒤 처리 중(버튼 잠김)이 풀릴 때까지 기다린다
    const pressStart = async () => {
      const button = screen.getByRole('button', { name: '메트로놈 시작' }) as HTMLButtonElement
      fireEvent.click(button)
      await vi.waitFor(() => expect(button.disabled).toBe(false))
    }
    const limit = screen.getByRole('checkbox', { name: '정한 마디만 울리기' }) as HTMLInputElement
    expect(limit.checked).toBe(false)
    expect(screen.queryByRole('spinbutton', { name: '울릴 마디 수' })).toBeNull()
    await pressStart()
    expect(room.setHostMetronome).toHaveBeenLastCalledWith(true, 120, 4, null, 4)

    fireEvent.click(limit)
    const bars = screen.getByRole('spinbutton', { name: '울릴 마디 수' }) as HTMLInputElement
    expect(bars.value).toBe('1')
    await pressStart()
    expect(room.setHostMetronome).toHaveBeenLastCalledWith(true, 120, 4, 1, 4)
    fireEvent.change(bars, { target: { value: '4' } })
    await pressStart()
    expect(room.setHostMetronome).toHaveBeenLastCalledWith(true, 120, 4, 4, 4)
    // 비우면 마지막 값으로 돌아간다(끝없이 울리게 하려면 체크를 끈다)
    fireEvent.change(bars, { target: { value: '' } })
    fireEvent.blur(bars)
    expect(bars.value).toBe('4')
    fireEvent.click(limit)
    await pressStart()
    expect(room.setHostMetronome).toHaveBeenLastCalledWith(true, 120, 4, null, 4)
  })

  it('정한 마디만 울리는 중이면 마디 수를 보이고(따르는 쪽도), 방장 칸은 그 값을 따른다', () => {
    room.engineStats = null
    room.metronome = { running: true, bpm: 92, beatsPerBar: 3, leaderId: 'h', bars: 2 } as never
    render(<MetronomeSection isHost={false} />)
    expect(screen.getByText('BPM, 3/4, 2마디만')).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: '정한 마디만 울리기' })).toBeNull()
    cleanup()
    room.metronome = { running: true, bpm: 92, beatsPerBar: 3, leaderId: null, bars: 2 } as never
    render(<MetronomeSection isHost />)
    expect((screen.getByRole('checkbox', { name: '정한 마디만 울리기' }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('spinbutton', { name: '울릴 마디 수' }) as HTMLInputElement).value).toBe('2')
    // 값을 고치면 "적용"이 뜨고 새 마디 수로 다시 시작한다
    expect(screen.queryByRole('button', { name: '적용' })).toBeNull()
    fireEvent.change(screen.getByRole('spinbutton', { name: '울릴 마디 수' }), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: '적용' }))
    expect(room.setHostMetronome).toHaveBeenLastCalledWith(true, 92, 3, 3, 4)
  })
})

describe('MetronomeSection 박자·클릭 소리 (P2-31)', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
    room.metronome = null
    room.metronomeAccent = true
  })

  const levels = () => Array.from(screen.getByTestId('metronome-beats').children).map((el) => (el as HTMLElement).dataset.level).join('')

  it('흔한 박자가 목록 맨 위에 있고, /8은 박 단위 8로 시작한다', async () => {
    room.engineStats = null
    render(<MetronomeSection isHost />)
    const meter = screen.getByRole('combobox', { name: '박자' }) as HTMLSelectElement
    const values = Array.from(meter.options).map((o) => o.value)
    expect(values.slice(0, 8)).toEqual(['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '12/8', '-'])
    expect(meter.options[7].disabled).toBe(true)
    // 나머지는 한 번씩(1/4..16/4, 1/8..16/8 — 흔한 것은 위에만)
    expect(values.length).toBe(8 + 32 - 7)
    expect(new Set(values).size).toBe(values.length)
    expect(meter.value).toBe('4/4')
    fireEvent.change(meter, { target: { value: '6/8' } })
    expect(screen.getByText('BPM, 6/8')).toBeTruthy()
    expect(levels()).toBe('200100')
    const start = screen.getByRole('button', { name: '메트로놈 시작' }) as HTMLButtonElement
    fireEvent.click(start)
    await vi.waitFor(() => expect(start.disabled).toBe(false))
    expect(room.setHostMetronome).toHaveBeenLastCalledWith(true, 120, 6, null, 8)
    fireEvent.change(meter, { target: { value: '9/8' } })
    expect(screen.getByText('BPM, 9/8')).toBeTruthy()
    expect(levels()).toBe('200100100')
  })

  it('따르는 쪽은 방장의 /8 박자를 보이고, 첫 박 강조를 끄면 칸도 강조하지 않는다', () => {
    room.engineStats = null
    room.metronome = { running: true, bpm: 100, beatsPerBar: 7, beatUnit: 8, leaderId: 'h' } as never
    render(<MetronomeSection isHost={false} />)
    expect(screen.getByText('BPM, 7/8')).toBeTruthy()
    expect(levels()).toBe('2010100')
    cleanup()
    room.metronomeAccent = false
    render(<MetronomeSection isHost={false} />)
    expect(levels()).toBe('0000000')
  })

  it('클릭 소리·첫 박 강조는 나만 바꾼다(방장이 아니어도)', () => {
    room.engineStats = null
    render(<MetronomeSection isHost={false} />)
    fireEvent.click(screen.getByRole('button', { name: '클릭 소리 (나만)' }))
    fireEvent.change(screen.getByRole('combobox', { name: '클릭 소리' }), { target: { value: 'wood' } })
    expect(room.setMetronomeSound).toHaveBeenLastCalledWith('wood', true)
    fireEvent.click(screen.getByRole('checkbox', { name: '첫 박 강조' }))
    expect(room.setMetronomeSound).toHaveBeenLastCalledWith('beep', false)
    expect(room.setHostMetronome).not.toHaveBeenCalled()
  })
})
