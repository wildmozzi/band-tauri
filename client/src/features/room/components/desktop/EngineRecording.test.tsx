// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { EngineStats, RecordStats } from '../../../../native/engineApi'

const room = vi.hoisted(() => ({ engineStats: null as Partial<EngineStats> | null, isPerforming: true }))
const metro = vi.hoisted(() => ({
  metronome: null as { running: boolean; bpm: number; beatsPerBar: number; leaderId: string | null; bars?: number } | null,
  metronomeDraft: null as { bpm: number; beats: number } | null,
  setHostMetronome: vi.fn(),
}))
const api = vi.hoisted(() => ({
  engineRecordFolder: vi.fn(),
  engineRecordPickFolder: vi.fn(),
  engineRecordStart: vi.fn(),
  engineRecordStop: vi.fn(),
  engineRecordSetTrackNames: vi.fn(),
}))

vi.mock('../../state/roomHooks', () => ({
  useRoomPerform: () => room,
  useRoomMetronome: () => metro,
  useRoomEngineStats: (pick: (s: unknown) => unknown) => pick(room.engineStats),
}))
vi.mock('../../../../native/engineApi', () => ({
  ...api,
  engineErrorMessage: (e: unknown) => String(e),
}))

import { EngineRecording } from './EngineRecording'

const live: RecordStats = {
  folder: 'C:\\Music\\Band Recordings\\2026-11-11 21.00.00 방',
  format: 'wav24',
  sampleRate: 48000,
  durationSec: 65,
  bytes: 37_000_000,
  tracks: 3,
  droppedFrames: 0,
  error: null,
}

describe('EngineRecording', () => {
  beforeEach(() => {
    room.engineStats = { recording: null }
    room.isPerforming = true
    api.engineRecordFolder.mockResolvedValue('C:\\Music\\Band Recordings')
    api.engineRecordStart.mockResolvedValue(live)
    api.engineRecordSetTrackNames.mockResolvedValue(undefined)
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('시작하면 연주자 이름·믹스 옵션을 엔진에 넘긴다', async () => {
    render(<EngineRecording peers={[{ peerId: 'u-1', name: '앨리스' }]} roomTitle="방" />)
    expect(await screen.findByText(/Band Recordings/)).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: /멀티트랙 녹음/ }))
    await vi.waitFor(() => expect(api.engineRecordStart).toHaveBeenCalledTimes(1))
    const opts = api.engineRecordStart.mock.calls[0][0]
    expect(opts).toMatchObject({ includeMix: true, localName: '나', trackNames: { 'u-1': '앨리스' }, format: 'wav24' })
    expect(opts.name).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2} 방$/)
  })

  it('녹음 중에는 시간·용량·트랙과 버림 경고를 보이고, 정지하면 요약을 보인다', async () => {
    room.engineStats = { recording: { ...live, droppedFrames: 2400 } }
    api.engineRecordStop.mockResolvedValue({ ...live, channels: 2, startedAtMs: 0, tracks: [], error: null })
    const { rerender } = render(<EngineRecording peers={[]} />)
    expect(screen.getByText('1:05 · 37.0 MB · 3트랙')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('50ms')
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /녹음 정지/ }))
    await vi.waitFor(() => expect(api.engineRecordStop).toHaveBeenCalledTimes(1))
    room.engineStats = { recording: null }
    rerender(<EngineRecording peers={[]} />)
    expect(await screen.findByText(/저장됨 · 0트랙 · 1:05/)).toBeTruthy()
  })

  it('폴더를 바꾸면 보이고, 설정 저장에 실패하면 이번 실행만 쓴다고 알린다(#212)', async () => {
    api.engineRecordPickFolder.mockResolvedValueOnce({ folder: 'D:\\Rec', saveError: null })
    render(<EngineRecording peers={[]} />)
    fireEvent.click(await screen.findByRole('button', { name: /폴더 변경/ }))
    expect(await screen.findByText(/D:\\Rec/)).toBeTruthy()
    expect(screen.queryByText(/저장하지 못했습니다/)).toBeNull()
    api.engineRecordPickFolder.mockResolvedValueOnce({ folder: 'E:\\Rec', saveError: 'Access is denied' })
    fireEvent.click(screen.getByRole('button', { name: /폴더 변경/ }))
    expect(await screen.findByText(/E:\\Rec/)).toBeTruthy()
    expect(await screen.findByText(/저장하지 못했습니다.*Access is denied/)).toBeTruthy()
    // #214 리뷰 L3: 다른 폴더를 골라 저장에 성공하면 경고가 사라진다(고르기 실패 경고도 같다)
    api.engineRecordPickFolder.mockResolvedValueOnce({ folder: 'F:\\Rec', saveError: null })
    fireEvent.click(screen.getByRole('button', { name: /폴더 변경/ }))
    expect(await screen.findByText(/F:\\Rec/)).toBeTruthy()
    expect(screen.queryByText(/저장하지 못했습니다/)).toBeNull()
    api.engineRecordPickFolder.mockRejectedValueOnce('대화상자 오류')
    fireEvent.click(screen.getByRole('button', { name: /폴더 변경/ }))
    expect(await screen.findByText(/폴더를 고를 수 없습니다: 대화상자 오류/)).toBeTruthy()
    api.engineRecordPickFolder.mockResolvedValueOnce({ folder: 'G:\\Rec', saveError: null })
    fireEvent.click(screen.getByRole('button', { name: /폴더 변경/ }))
    expect(await screen.findByText(/G:\\Rec/)).toBeTruthy()
    expect(screen.queryByText(/폴더를 고를 수 없습니다/)).toBeNull()
  })

  it('폴더를 바꿔도 직전 녹음 안내(저장된 세션 폴더)는 남는다(#212 리뷰 L4)', async () => {
    room.engineStats = { recording: live }
    api.engineRecordStop.mockResolvedValue({ ...live, channels: 2, startedAtMs: 0, tracks: [], error: null })
    const { rerender } = render(<EngineRecording peers={[]} />)
    fireEvent.click(screen.getByRole('button', { name: /녹음 정지/ }))
    await vi.waitFor(() => expect(api.engineRecordStop).toHaveBeenCalledTimes(1))
    room.engineStats = { recording: null }
    rerender(<EngineRecording peers={[]} />)
    expect(await screen.findByText(/저장됨 · 0트랙/)).toBeTruthy()
    api.engineRecordPickFolder.mockResolvedValueOnce({ folder: 'D:\\Other', saveError: null })
    fireEvent.click(screen.getByRole('button', { name: /폴더 변경/ }))
    expect(await screen.findByText(/D:\\Other/)).toBeTruthy()
    expect(screen.getByText(/저장됨 · 0트랙/)).toBeTruthy()
  })

  it('엔진이 꺼져 있으면 시작할 수 없고, 엔진 정지로 끝난 녹음을 알린다', async () => {
    room.engineStats = { recording: live }
    const { rerender } = render(<EngineRecording peers={[]} />)
    room.engineStats = { recording: null }
    room.isPerforming = false
    rerender(<EngineRecording peers={[]} />)
    expect(await screen.findByText(/엔진 정지/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /멀티트랙 녹음/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('시작 실패를 보여 준다', async () => {
    api.engineRecordStart.mockRejectedValue('이미 녹음 중입니다')
    render(<EngineRecording peers={[]} />)
    fireEvent.click(screen.getByRole('button', { name: /멀티트랙 녹음/ }))
    expect((await screen.findByRole('alert')).textContent).toBe('녹음을 시작할 수 없습니다: 이미 녹음 중입니다')
  })
  it('시작 응답 직후(다음 통계 폴링 전)에도 녹음 중으로 보인다', async () => {
    render(<EngineRecording peers={[]} />)
    fireEvent.click(screen.getByRole('button', { name: /멀티트랙 녹음/ }))
    const btn = await screen.findByRole('button', { name: /녹음 정지/ })
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByText('1:05 · 37.0 MB · 3트랙')).toBeTruthy()
  })

  it('정지 뒤 늦게 온 폴링 응답(같은 세션)은 무시하고 정지 요약을 덮어쓰지 않는다', async () => {
    room.engineStats = { recording: live }
    api.engineRecordStop.mockResolvedValue({ ...live, channels: 2, startedAtMs: 0, tracks: [], error: null })
    const { rerender } = render(<EngineRecording peers={[]} />)
    fireEvent.click(screen.getByRole('button', { name: /녹음 정지/ }))
    expect(await screen.findByText(/저장됨 · 0트랙/)).toBeTruthy()
    // 정지 전에 출발한 폴링이 정지 뒤 도착
    room.engineStats = { recording: { ...live, durationSec: 66 } }
    rerender(<EngineRecording peers={[]} />)
    expect(screen.getByRole('button', { name: /멀티트랙 녹음/ })).toBeTruthy()
    room.engineStats = { recording: null }
    rerender(<EngineRecording peers={[]} />)
    expect(screen.getByText(/저장됨 · 0트랙/)).toBeTruthy()
    expect(screen.queryByText(/엔진 정지/)).toBeNull()
  })

  it('녹음 중에 들어온 연주자 이름을 엔진에 더한다', async () => {
    room.engineStats = { recording: live }
    const { rerender } = render(<EngineRecording peers={[{ peerId: 'u-1', name: '앨리스' }]} />)
    await vi.waitFor(() => expect(api.engineRecordSetTrackNames).toHaveBeenCalledWith({ 'u-1': '앨리스' }))
    rerender(<EngineRecording peers={[{ peerId: 'u-1', name: '앨리스' }]} />)
    rerender(<EngineRecording peers={[{ peerId: 'u-1', name: '앨리스' }, { peerId: 'u-2', name: '밥' }]} />)
    await vi.waitFor(() => expect(api.engineRecordSetTrackNames).toHaveBeenLastCalledWith({ 'u-1': '앨리스', 'u-2': '밥' }))
    expect(api.engineRecordSetTrackNames).toHaveBeenCalledTimes(2)
  })

  it('FLAC을 고르면 그 형식으로 시작하고 선택을 기억하며, 녹음 중에는 바꿀 수 없다(P2-4a)', async () => {
    localStorage.removeItem('band.recordFormat')
    const { unmount } = render(<EngineRecording peers={[]} />)
    const select = screen.getByRole('combobox', { name: '녹음 파일 형식' }) as HTMLSelectElement
    expect(select.value).toBe('wav24')
    fireEvent.change(select, { target: { value: 'flac' } })
    fireEvent.click(screen.getByRole('button', { name: /멀티트랙 녹음/ }))
    await vi.waitFor(() => expect(api.engineRecordStart).toHaveBeenCalledTimes(1))
    expect(api.engineRecordStart.mock.calls[0][0]).toMatchObject({ format: 'flac' })
    unmount()
    room.engineStats = { recording: { ...live, format: 'flac' } }
    render(<EngineRecording peers={[]} />)
    const again = screen.getByRole('combobox', { name: '녹음 파일 형식' }) as HTMLSelectElement
    expect(again.value).toBe('flac')
    expect(again.disabled).toBe(true)
    localStorage.removeItem('band.recordFormat')
  })

  it('정지 요약에 끊김 구간 수를 보인다(P2-4a)', async () => {
    room.engineStats = { recording: live }
    api.engineRecordStop.mockResolvedValue({ ...live, channels: 2, startedAtMs: 0, tracks: [], error: null, markers: 3, markersFile: 'markers.json' })
    render(<EngineRecording peers={[]} />)
    fireEvent.click(screen.getByRole('button', { name: /녹음 정지/ }))
    expect(await screen.findByText(/끊김 구간 3곳\(markers\.json\)/)).toBeTruthy()
  })

  it('녹음 중이 아니면 이름을 보내지 않는다', async () => {
    render(<EngineRecording peers={[{ peerId: 'u-1', name: '앨리스' }]} />)
    expect(await screen.findByText(/Band Recordings/)).toBeTruthy()
    expect(api.engineRecordSetTrackNames).not.toHaveBeenCalled()
  })
})

describe('EngineRecording 녹음 전 카운트인 (P2-29)', () => {
  const countInGroup = () => screen.queryByRole('group', { name: '녹음 전 카운트인' })
  const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement

  beforeEach(() => {
    localStorage.clear()
    room.engineStats = { recording: null }
    room.isPerforming = true
    metro.metronome = null
    metro.metronomeDraft = null
    metro.setHostMetronome.mockResolvedValue(true)
    api.engineRecordFolder.mockResolvedValue('C:\\Music\\Band Recordings')
    api.engineRecordStart.mockResolvedValue(live)
    api.engineRecordStop.mockResolvedValue({ ...live, channels: 2, startedAtMs: 0, tracks: [], error: null })
    api.engineRecordSetTrackNames.mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    vi.clearAllMocks()
  })

  it('방장이 아니면 카운트인 설정이 없고, 누르면 메트로놈을 건드리지 않고 바로 녹음한다', async () => {
    // 방장 PC에서 켜 둔 설정이 남아 있어도(같은 PC의 다른 방) 방장이 아니면 쓰지 않는다
    localStorage.setItem('band.recordCountIn', JSON.stringify({ enabled: true, bars: 2, clickDuring: true }))
    metro.metronome = { running: true, bpm: 100, beatsPerBar: 4, leaderId: 'host' }
    render(<EngineRecording peers={[]} roomTitle="방" />)
    expect(countInGroup()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.waitFor(() => expect(api.engineRecordStart).toHaveBeenCalledTimes(1))
    expect(metro.setHostMetronome).not.toHaveBeenCalled()
    // 정지해도 방장 메트로놈은 그대로
    room.engineStats = { recording: live }
    cleanup()
    render(<EngineRecording peers={[]} roomTitle="방" />)
    fireEvent.click(screen.getByRole('button', { name: '녹음 정지' }))
    await vi.waitFor(() => expect(api.engineRecordStop).toHaveBeenCalledTimes(1))
    expect(metro.setHostMetronome).not.toHaveBeenCalled()
  })

  it('방장: 기본은 끔(바로 녹음) — 켜면 1마디·녹음 중 클릭 끔이 기본이고 선택을 기억한다', async () => {
    render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    expect(box('녹음 전 카운트인').checked).toBe(false)
    expect(screen.queryByRole('spinbutton', { name: '카운트인 마디 수' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.waitFor(() => expect(api.engineRecordStart).toHaveBeenCalledTimes(1))
    expect(metro.setHostMetronome).not.toHaveBeenCalled()
    cleanup()

    render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(box('녹음 전 카운트인'))
    expect((screen.getByRole('spinbutton', { name: '카운트인 마디 수' }) as HTMLInputElement).value).toBe('1')
    expect(box('녹음 중에도 클릭').checked).toBe(false)
    fireEvent.change(screen.getByRole('spinbutton', { name: '카운트인 마디 수' }), { target: { value: '2' } })
    fireEvent.click(box('녹음 중에도 클릭'))
    expect(JSON.parse(localStorage.getItem('band.recordCountIn') ?? '{}')).toEqual({ enabled: true, bars: 2, clickDuring: true })
    cleanup()
    render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    expect(box('녹음 전 카운트인').checked).toBe(true)
    expect((screen.getByRole('spinbutton', { name: '카운트인 마디 수' }) as HTMLInputElement).value).toBe('2')
  })

  it('방장: 카운트인 마디만 울리는 계획을 켜고(메트로놈 칸의 빠르기·박자) 끝나기 직전에 녹음을 시작한다', async () => {
    vi.useFakeTimers()
    localStorage.setItem('band.recordCountIn', JSON.stringify({ enabled: true, bars: 2, clickDuring: false }))
    metro.metronomeDraft = { bpm: 120, beats: 3 }
    const view = render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(0)
    metro.metronome = { running: true, bpm: 120, beatsPerBar: 3, leaderId: null, bars: 2 }
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
    // 2마디만 울리고 멈추는 계획(메트로놈 칸의 "정한 마디만 울리기"와 별개)
    expect(metro.setHostMetronome).toHaveBeenCalledTimes(1)
    expect(metro.setHostMetronome).toHaveBeenLastCalledWith(true, 120, 3, 2)
    expect(screen.getByRole('status').textContent).toContain('카운트인 2마디 · 120 BPM 3/4')
    expect(screen.getByRole('button', { name: '카운트인 취소' })).toBeTruthy()
    expect(box('녹음 전 카운트인').disabled).toBe(true)
    // 시작 여유 1000 + 6박 × 500ms − 앞머리 200ms = 3800ms
    await vi.advanceTimersByTimeAsync(3790)
    expect(api.engineRecordStart).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20)
    expect(api.engineRecordStart).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '녹음 정지' })).toBeTruthy()
    // 정한 마디만 울린 계획은 스스로 끝났다(방 상태 null): 녹음을 멈춰도 메트로놈을 다시 건드리지 않는다
    metro.metronome = null
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '녹음 정지' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(api.engineRecordStop).toHaveBeenCalledTimes(1)
    expect(metro.setHostMetronome).toHaveBeenCalledTimes(1)
  })

  it('방장: "녹음 중에도 클릭"이면 계속 울리는 계획으로 켜고, 녹음을 멈출 때 같이 끈다', async () => {
    vi.useFakeTimers()
    localStorage.setItem('band.recordCountIn', JSON.stringify({ enabled: true, bars: 1, clickDuring: true }))
    const view = render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(0)
    // 기본 120BPM 4/4, 마디 수 제한 없음(계속 울림)
    expect(metro.setHostMetronome).toHaveBeenLastCalledWith(true, 120, 4, null)
    metro.metronome = { running: true, bpm: 120, beatsPerBar: 4, leaderId: null }
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
    // 1000 + 4박 × 500 − 200 = 2800ms
    await vi.advanceTimersByTimeAsync(2810)
    expect(api.engineRecordStart).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '녹음 정지' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(api.engineRecordStop).toHaveBeenCalledTimes(1)
    expect(metro.setHostMetronome).toHaveBeenCalledTimes(2)
    expect(metro.setHostMetronome).toHaveBeenLastCalledWith(false, 120, 4)
  })

  it('방장: 세는 중에 다시 누르면 녹음하지 않고 메트로놈도 끈다, 메트로놈을 켜지 못하면 녹음하지 않는다', async () => {
    vi.useFakeTimers()
    localStorage.setItem('band.recordCountIn', JSON.stringify({ enabled: true, bars: 1, clickDuring: false }))
    render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(500)
    fireEvent.click(screen.getByRole('button', { name: '카운트인 취소' }))
    expect(metro.setHostMetronome).toHaveBeenLastCalledWith(false, 120, 4)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.engineRecordStart).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '멀티트랙 녹음' })).toBeTruthy()

    metro.setHostMetronome.mockResolvedValue(false)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.engineRecordStart).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('카운트인(메트로놈)을 시작하지 못해')
  })
})
