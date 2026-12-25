// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { EngineStats, RecordStats } from '../../../../native/engineApi'

const room = vi.hoisted(() => ({ engineStats: null as Partial<EngineStats> | null, isPerforming: true }))
const metro = vi.hoisted(() => ({
  metronome: null as { running: boolean; bpm: number; beatsPerBar: number; leaderId: string | null; bars?: number | null; planId?: number } | null,
  metronomeDraft: null as { bpm: number; beats: number } | null,
  metronomeFinishedPlanId: null as number | null,
  engineRestarting: false,
  setHostMetronome: vi.fn(),
  setHostMetronomePlan: vi.fn(),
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
    api.engineRecordStop.mockResolvedValue({ ...live, channels: 2, startedAtMs: 0, tracks: [], error: null, markers: 3, markersFile: 'markers.json', alignedBeat: null })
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
    metro.metronomeFinishedPlanId = null
    metro.engineRestarting = false
    metro.setHostMetronome.mockResolvedValue(true)
    // 실제 세션처럼 결과를 돌려주기 전에 방 상태(내 계획, planId)를 바꾼다
    let seq = 0
    metro.setHostMetronomePlan.mockImplementation(async (running: boolean, bpm: number, beatsPerBar: number, bars?: number | null) => {
      if (!running) {
        metro.metronome = null
        return { planId: null, sinceIssuedMs: 0, startUs: null }
      }
      const planId = ++seq
      metro.metronome = { running, bpm, beatsPerBar, leaderId: null, planId, ...(bars ? { bars } : {}) }
      return { planId, sinceIssuedMs: 0, startUs: 5_000_000 + planId }
    })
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
    localStorage.setItem('band.recordCountIn.guest', JSON.stringify({ enabled: true, bars: 2, clickDuring: true }))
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
    expect(JSON.parse(localStorage.getItem('band.recordCountIn.guest') ?? '{}')).toEqual({ enabled: true, bars: 2, clickDuring: true })
    cleanup()
    render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    expect(box('녹음 전 카운트인').checked).toBe(true)
    expect((screen.getByRole('spinbutton', { name: '카운트인 마디 수' }) as HTMLInputElement).value).toBe('2')
  })

  it('방장: 카운트인 마디만 울리는 계획을 켜고(메트로놈 칸의 빠르기·박자) 마지막 마디 첫 박에 맞춰 녹음한다(P2-29 후속 정렬)', async () => {
    vi.useFakeTimers()
    localStorage.setItem('band.recordCountIn.guest', JSON.stringify({ enabled: true, bars: 2, clickDuring: false }))
    metro.metronomeDraft = { bpm: 120, beats: 3 }
    const view = render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(0)
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
    // 2마디만 울리고 멈추는 계획(메트로놈 칸의 "정한 마디만 울리기"와 별개)
    expect(metro.setHostMetronomePlan).toHaveBeenCalledTimes(1)
    expect(metro.setHostMetronomePlan).toHaveBeenLastCalledWith(true, 120, 3, 2, 4)
    expect(screen.getByRole('status').textContent).toContain('카운트인 2마디 · 120 BPM 3/4')
    expect(screen.getByRole('button', { name: '카운트인 취소' })).toBeTruthy()
    expect(box('녹음 전 카운트인').disabled).toBe(true)
    // 정렬 박 = 둘째 마디 첫 박(박 3): 시작 여유 1000 + 3박 × 500ms − 녹음 명령 여유 400ms = 2100ms
    await vi.advanceTimersByTimeAsync(2090)
    expect(api.engineRecordStart).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20)
    expect(api.engineRecordStart).toHaveBeenCalledTimes(1)
    // 엔진이 그 계획(startUs)의 박 3 클릭에 모든 트랙을 맞춘다
    expect(api.engineRecordStart.mock.calls[0][0]).toMatchObject({ align: { startUs: 5_000_001, beat: 3 } })
    expect(screen.getByRole('button', { name: '녹음 정지' })).toBeTruthy()
    // 정한 마디만 울린 계획은 스스로 끝났다(방 상태 null): 녹음을 멈춰도 메트로놈을 다시 건드리지 않는다
    metro.metronomeFinishedPlanId = 1
    metro.metronome = null
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '녹음 정지' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(api.engineRecordStop).toHaveBeenCalledTimes(1)
    expect(metro.setHostMetronome).not.toHaveBeenCalled()
  })

  it('방장: 녹음 시작 시각은 엔진 명령 뒤 응답까지 걸린 시간을 빼고 잰다(PR #294 L-2)', async () => {
    vi.useFakeTimers()
    localStorage.setItem('band.recordCountIn.guest', JSON.stringify({ enabled: true, bars: 1, clickDuring: false }))
    const impl = metro.setHostMetronomePlan.getMockImplementation()!
    metro.setHostMetronomePlan.mockImplementationOnce(async (...a: Parameters<typeof impl>) => ({ ...(await impl(...a)), sinceIssuedMs: 50 }))
    render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    // 정렬 박 0(1마디 카운트인의 첫 박): 1000 + 0 − 400 − 50 = 550ms
    await vi.advanceTimersByTimeAsync(545)
    expect(api.engineRecordStart).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10)
    expect(api.engineRecordStart).toHaveBeenCalledTimes(1)
  })

  it('방장: 카운트인 계획이 정상으로 끝났다는 알림이 녹음 시작보다 먼저 와도 녹음한다(PR #294 M-2)', async () => {
    // 정렬(P2-29 후속) 뒤로는 녹음이 마지막 마디 첫 박 앞에 시작해 계획 끝(마지막 박 + 반 박)보다 늘 먼저다. 그래도 끝 알림이
    // 먼저 오면(타이머 지연) 정상으로 본다
    vi.useFakeTimers()
    localStorage.setItem('band.recordCountIn.guest', JSON.stringify({ enabled: true, bars: 2, clickDuring: false }))
    metro.metronomeDraft = { bpm: 60, beats: 4 }
    const view = render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(0)
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
    // 녹음 시작 = 1000 + 4박 × 1000 − 400 = 4600ms. 그 앞에 끝 알림이 왔다고 친다
    await vi.advanceTimersByTimeAsync(4500)
    metro.metronomeFinishedPlanId = 1
    metro.metronome = null
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
    expect(screen.getByRole('button', { name: '카운트인 취소' })).toBeTruthy()
    await vi.advanceTimersByTimeAsync(110)
    expect(api.engineRecordStart).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/중간에 멈춰/)).toBeNull()
  })

  describe('세는 중에 카운트인 계획이 끊기면 녹음하지 않는다(PR #294 M-2)', () => {
    const begin = async () => {
      vi.useFakeTimers()
      localStorage.setItem('band.recordCountIn.guest', JSON.stringify({ enabled: true, bars: 1, clickDuring: false }))
      const view = render(<EngineRecording peers={[]} roomTitle="방" isHost />)
      fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
      await vi.advanceTimersByTimeAsync(0)
      view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
      expect(screen.getByRole('button', { name: '카운트인 취소' })).toBeTruthy()
      await vi.advanceTimersByTimeAsync(500)
      return view
    }
    const expectAborted = async (view: ReturnType<typeof render>, message = true) => {
      view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(api.engineRecordStart).not.toHaveBeenCalled()
      expect(screen.queryByRole('button', { name: '카운트인 취소' })).toBeNull()
      if (message) expect(screen.getByRole('alert').textContent).toContain('카운트인(메트로놈)이 중간에 멈춰')
    }

    it('엔진 재시작(restarting)', async () => {
      const view = await begin()
      metro.engineRestarting = true
      metro.metronome = null
      await expectAborted(view)
      // 끊긴 계획은 이 녹음의 것이 아니다: 다시 켜지 않는다
      expect(metro.setHostMetronome).not.toHaveBeenCalled()
    })

    it('메트로놈 칸에서 정지', async () => {
      const view = await begin()
      metro.metronome = null
      await expectAborted(view)
    })

    it('메트로놈 칸에서 다른 빠르기로 다시 시작(새 계획) — 새 계획은 끄지 않는다', async () => {
      const view = await begin()
      metro.metronome = { running: true, bpm: 90, beatsPerBar: 4, leaderId: null, planId: 99 }
      await expectAborted(view)
      expect(metro.setHostMetronome).not.toHaveBeenCalled()
    })

    it('서버가 방장 전용으로 거부(세션이 내 메트로놈을 끔)', async () => {
      const view = await begin()
      metro.metronome = null // metronome-host-only → 세션이 metronome: null
      await expectAborted(view)
    })

    it('방을 나감(언마운트)', async () => {
      const view = await begin()
      view.unmount()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(api.engineRecordStart).not.toHaveBeenCalled()
    })

    it('연주(엔진) 중단', async () => {
      const view = await begin()
      room.isPerforming = false
      metro.metronome = null
      await expectAborted(view, false)
    })
  })

  it('카운트인 설정은 사용자별로 기억한다(PR #294 L-3)', () => {
    localStorage.setItem('band.recordCountIn.u-1', JSON.stringify({ enabled: true, bars: 3, clickDuring: false }))
    const view = render(<EngineRecording peers={[]} roomTitle="방" isHost userId="u-1" />)
    expect(box('녹음 전 카운트인').checked).toBe(true)
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost userId="u-2" />)
    expect(box('녹음 전 카운트인').checked).toBe(false)
    fireEvent.click(box('녹음 전 카운트인'))
    expect(JSON.parse(localStorage.getItem('band.recordCountIn.u-2') ?? '{}')).toMatchObject({ enabled: true, bars: 1 })
    expect(JSON.parse(localStorage.getItem('band.recordCountIn.u-1') ?? '{}')).toMatchObject({ enabled: true, bars: 3 })
  })

  it('방장: "녹음 중에도 클릭"이면 계속 울리는 계획으로 켜고, 녹음을 멈출 때 같이 끈다', async () => {
    vi.useFakeTimers()
    localStorage.setItem('band.recordCountIn.guest', JSON.stringify({ enabled: true, bars: 1, clickDuring: true }))
    const view = render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(0)
    // 기본 120BPM 4/4, 마디 수 제한 없음(계속 울림)
    expect(metro.setHostMetronomePlan).toHaveBeenLastCalledWith(true, 120, 4, null, 4)
    view.rerender(<EngineRecording peers={[]} roomTitle="방" isHost />)
    // 정렬 박 0: 1000 − 400 = 600ms
    await vi.advanceTimersByTimeAsync(610)
    expect(api.engineRecordStart).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '녹음 정지' }))
    await vi.advanceTimersByTimeAsync(0)
    expect(api.engineRecordStop).toHaveBeenCalledTimes(1)
    expect(metro.setHostMetronome).toHaveBeenCalledTimes(1)
    expect(metro.setHostMetronome).toHaveBeenLastCalledWith(false, 120, 4)
  })

  it('방장: 세는 중에 다시 누르면 녹음하지 않고 메트로놈도 끈다, 메트로놈을 켜지 못하면 녹음하지 않는다', async () => {
    vi.useFakeTimers()
    localStorage.setItem('band.recordCountIn.guest', JSON.stringify({ enabled: true, bars: 1, clickDuring: false }))
    render(<EngineRecording peers={[]} roomTitle="방" isHost />)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(500)
    fireEvent.click(screen.getByRole('button', { name: '카운트인 취소' }))
    expect(metro.setHostMetronome).toHaveBeenLastCalledWith(false, 120, 4)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.engineRecordStart).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '멀티트랙 녹음' })).toBeTruthy()
    // 직접 취소는 "중간에 멈춤" 안내를 띄우지 않는다
    expect(screen.queryByText(/중간에 멈춰/)).toBeNull()

    metro.setHostMetronomePlan.mockResolvedValue(null)
    fireEvent.click(screen.getByRole('button', { name: '멀티트랙 녹음' }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.engineRecordStart).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('카운트인(메트로놈)을 시작하지 못해')
  })
})
