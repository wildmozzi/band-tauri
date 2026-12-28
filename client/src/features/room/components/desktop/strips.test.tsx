// @vitest-environment jsdom
// 내 채널·전체 채널·레벨 막대·방송 녹음: 누르면 맞는 명령이 나가는지, 레벨이 리렌더 없이 그려지는지
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RoomRuntimeContext, type RoomActions } from '../../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../../state/roomSessionStore'
import { BroadcastRecording } from './BroadcastRecording'
import { LevelMeter } from '../LevelMeter'
import { MasterStrip } from './MasterStrip'
import { MyStrip } from './MyStrip'

const actions = {
  setMonitor: vi.fn(),
  toggleInputMuted: vi.fn(),
  setMasterVolume: vi.fn(),
  toggleMasterMute: vi.fn(),
  setMasterPan: vi.fn(),
  startRecording: vi.fn(),
  stopRecording: vi.fn(),
  deleteRecording: vi.fn(),
}
let store: RoomSessionStore

/** 진짜 스토어와 선택자 훅으로 그린다(명령만 가짜) */
function renderInRoom(ui: React.ReactElement) {
  return render(<RoomRuntimeContext.Provider value={{ store, actions: actions as unknown as RoomActions }}>{ui}</RoomRuntimeContext.Provider>)
}

beforeEach(() => {
  store = new RoomSessionStore(initialRoomState())
  store.patch('connection', { clientId: 'me', nickname: '도윤' })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('MyStrip', () => {
  const me = { peerId: 'me', nickname: '도윤', instrument: 'guitar', isHost: false }

  it('프로필 사진(P2-32): 있으면 사진, 없거나 못 불러오면 이름 첫 글자', () => {
    const photo = 'https://cdn.example/avatars/u1/1-x.webp'
    const strip = () => screen.getByRole('group', { name: '내 채널' })
    const { rerender } = renderInRoom(<MyStrip info={me} />)
    expect(strip().querySelector('img')).toBeNull()
    expect(strip().textContent).toContain('도')
    rerender(<RoomRuntimeContext.Provider value={{ store, actions: actions as unknown as RoomActions }}><MyStrip info={{ ...me, avatarUrl: photo }} /></RoomRuntimeContext.Provider>)
    const img = strip().querySelector('img')!
    expect(img.getAttribute('src')).toBe(photo)
    fireEvent.error(img)
    expect(strip().querySelector('img')).toBeNull()
  })

  it('마이크 버튼은 입력 뮤트를 뒤집고, 꺼져 있으면 눌린 모양이다', () => {
    renderInRoom(<MyStrip info={me} />)
    const mic = screen.getByRole('button', { name: /^마이크 끄기/ })
    expect(mic.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(mic)
    expect(actions.toggleInputMuted).toHaveBeenCalledTimes(1)
    act(() => store.patch('perform', { inputMuted: true }))
    expect(mic.getAttribute('aria-pressed')).toBe('true')
  })

  it('모니터링 버튼은 켜짐을 뒤집어 지금 음량과 함께 보내고, 꺼져 있으면 페이더가 꺼진다', () => {
    store.patch('local', { isMonitoringEnabled: false, monitorGain: 0.5 })
    renderInRoom(<MyStrip info={me} />)
    const toggle = screen.getByRole('button', { name: '모니터링' })
    const fader = screen.getByRole('slider', { name: '모니터링 음량' }) as HTMLInputElement
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(fader.disabled).toBe(true)
    expect(screen.getByText('꺼짐')).toBeTruthy()
    fireEvent.click(toggle)
    expect(actions.setMonitor).toHaveBeenLastCalledWith(true, 0.5)

    act(() => store.patch('local', { isMonitoringEnabled: true }))
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(fader.disabled).toBe(false)
    expect(screen.getByText('−6 dB')).toBeTruthy()
    fireEvent.click(toggle)
    expect(actions.setMonitor).toHaveBeenLastCalledWith(false, 0.5)
    fireEvent.change(fader, { target: { value: '0.8' } })
    expect(actions.setMonitor).toHaveBeenLastCalledWith(true, 0.8)
  })

  it('이름·악기와 방장·방송 담당 표시', () => {
    renderInRoom(<MyStrip info={{ ...me, isHost: true }} />)
    expect(screen.getByText('기타, 나')).toBeTruthy()
    expect(screen.getByRole('img', { name: '방장' })).toBeTruthy()
    expect(screen.queryByRole('img', { name: /믹스 송출 중/ })).toBeNull()
  })
})

describe('MasterStrip', () => {
  it('음소거 버튼은 전체 음소거를 뒤집고, 페이더는 전체 음량을 보낸다. 패닝은 없다', () => {
    store.patch('mixer', { masterVolume: 0.5 })
    renderInRoom(<MasterStrip />)
    const mute = screen.getByRole('button', { name: '음소거' })
    expect(mute.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText('−6 dB')).toBeTruthy()
    fireEvent.click(mute)
    expect(actions.toggleMasterMute).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByRole('slider', { name: '전체 음량' }), { target: { value: '0.9' } })
    expect(actions.setMasterVolume).toHaveBeenCalledWith(0.9)
    expect(screen.queryByRole('slider', { name: /패닝/ })).toBeNull()

    act(() => store.patch('mixer', { masterMuted: true }))
    expect(mute.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('group', { name: '전체 채널' }).textContent).toContain('음소거')
  })
})

describe('LevelMeter (useRoomLevel)', () => {
  it('스토어의 레벨이 바뀌면 막대를 바로 그린다 — 연주자별·전체, 리렌더 없이', () => {
    let renders = 0
    function Counted() {
      renders++
      return (
        <>
          <LevelMeter peerId="bob" label="밥 레벨" />
          <LevelMeter peerId={null} label="전체 출력 레벨" />
        </>
      )
    }
    store.patch('levels', { audioLevels: { bob: 55 }, masterLevel: 20 })
    renderInRoom(<Counted />)
    const bob = screen.getByRole('meter', { name: '밥 레벨' })
    const master = screen.getByRole('meter', { name: '전체 출력 레벨' })
    expect(bob.getAttribute('aria-valuenow')).toBe('55')
    expect(master.getAttribute('aria-valuenow')).toBe('20')
    const rendersAfterMount = renders

    store.patch('levels', { audioLevels: { bob: 80 }, masterLevel: 64 })
    expect(bob.getAttribute('aria-valuenow')).toBe('80')
    expect(master.getAttribute('aria-valuenow')).toBe('64')
    // 켜진 칸도 그 높이까지다(가리는 양 20% — kit Meter)
    expect((bob.querySelector('[data-part="bar"]') as HTMLElement).style.getPropertyValue('--ui-meter-shift')).toBe('20.00')
    // 목록에 없는 연주자는 0
    store.patch('levels', { audioLevels: {} })
    expect(bob.getAttribute('aria-valuenow')).toBe('0')
    expect(renders).toBe(rendersAfterMount)
  })

  it('화면에서 빠지면 구독을 푼다', () => {
    store.patch('levels', { audioLevels: { bob: 10 } })
    const { unmount } = renderInRoom(<LevelMeter peerId="bob" label="밥 레벨" />)
    const meter = screen.getByRole('meter', { name: '밥 레벨' })
    unmount()
    store.patch('levels', { audioLevels: { bob: 90 } })
    expect(meter.getAttribute('aria-valuenow')).toBe('10')
  })
})

describe('BroadcastRecording', () => {
  it('녹음 전에는 시작, 녹음 중에는 중지를 부르고 시간을 보인다. 녹음한 것이 있으면 목록을 연다', () => {
    const onOpenRecordings = vi.fn()
    renderInRoom(<BroadcastRecording onOpenRecordings={onOpenRecordings} />)
    expect(screen.queryByRole('button', { name: /녹음 목록/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '녹음' }))
    expect(actions.startRecording).toHaveBeenCalledTimes(1)
    expect(actions.stopRecording).not.toHaveBeenCalled()

    act(() => store.patch('recording', { isRecording: true, recordingDuration: 65 }))
    expect(screen.getByRole('status').textContent).toBe('1:05')
    fireEvent.click(screen.getByRole('button', { name: '녹음 중지' }))
    expect(actions.stopRecording).toHaveBeenCalledTimes(1)
    expect(actions.startRecording).toHaveBeenCalledTimes(1)

    act(() => store.patch('recording', { isRecording: false, recordings: [{ id: 'r1', url: 'blob:x', timestamp: 0, duration: 65, mimeType: 'audio/webm' }] as never }))
    fireEvent.click(screen.getByRole('button', { name: '녹음 목록 (1)' }))
    expect(onOpenRecordings).toHaveBeenCalledTimes(1)
  })
})
