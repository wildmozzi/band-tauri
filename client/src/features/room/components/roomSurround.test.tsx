// @vitest-environment jsdom
// 합주실 둘레의 조각: 미니 플레이어, 안내 띠(재연결·장치·기본 장치 폴백), 입장 전 안내(비밀번호·정원·종료) — 역할·이름으로 찾는다
import { act, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { OPEN_AUDIO_SETTINGS_EVENT } from '../../../native/audioSettingsEvents'
import { DEVICE_RECOVERING_MESSAGE } from '../../../native/performSignals'
import { patchRoomDetailCache, roomKeys, type DetailRoom, type JoinError } from '../../rooms'
import { createQueryWrapper } from '../../../shared/test/queryWrapper'
import { RoomRuntimeContext, type RoomActions } from '../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../state/roomSessionStore'
import { AudioFallbackBanner } from './AudioFallbackBanner'
import { DeviceNoticeBanner } from './DeviceNoticeBanner'
import { FloatingMiniPlayer } from './FloatingMiniPlayer'
import { ReconnectBanner } from './ReconnectBanner'
import { EntryState, RoomPasswordGate } from './RoomEntry'

const spies = {
  setMonitor: vi.fn(), toggleMasterMute: vi.fn(), exitMiniPlayerMode: vi.fn(), returnToRoom: vi.fn<() => string | null>(() => 'room-1'), reenterRoom: vi.fn(),
}
const nothing = () => {}
const actions = new Proxy(spies as Record<string, () => void>, { get: (target, key: string) => target[key] ?? nothing }) as unknown as RoomActions
let store: RoomSessionStore
let query: ReturnType<typeof createQueryWrapper>

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const inRoom = (ui: ReactElement) =>
  render(
    <MemoryRouter initialEntries={['/elsewhere']}>
      <RoomRuntimeContext.Provider value={{ store, actions }}>{ui}</RoomRuntimeContext.Provider>
      <Where />
    </MemoryRouter>,
    { wrapper: query.wrapper },
  )
const where = () => screen.getByTestId('where').textContent
const button = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  // 방에 들어와 있고(나 + 연주자 둘 + 관람자 하나) 다른 화면으로 나가 있다
  query = createQueryWrapper()
  store = new RoomSessionStore(initialRoomState())
  store.patch('connection', { signalStatus: 'connected', clientId: 'me', currentRoomId: 'room-1', roomJoined: true, peers: ['doyun', 'seoyeon', 'v1'] })
  store.update({
    roster: {
      doyun: { peerId: 'doyun', nickname: '도윤', instrument: 'guitar', isHost: true },
      seoyeon: { peerId: 'seoyeon', nickname: '서연', instrument: 'bass', isHost: false },
    },
    miniPlayer: { active: true },
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('FloatingMiniPlayer', () => {
  const mini = () => screen.queryByRole('region', { name: '미니 플레이어' })
  const count = (title: string) => screen.getByTitle(title).textContent

  it('미니 플레이어 모드가 아니거나 방이 없으면 그리지 않는다', () => {
    inRoom(<FloatingMiniPlayer />)
    expect(mini()).not.toBeNull()
    act(() => store.update({ miniPlayer: { active: false } }))
    expect(mini()).toBeNull()
    act(() => {
      store.update({ miniPlayer: { active: true } })
      store.patch('connection', { currentRoomId: null })
    })
    expect(mini()).toBeNull()
  })

  it('수신 상태와 인원: 연주자 수와 방에 있는 사람 수(나 포함)', () => {
    inRoom(<FloatingMiniPlayer />)
    expect(mini()!.textContent).toContain('대기')
    expect(count('연주자 2명')).toBe('2')
    expect(count('방에 있는 사람 4명')).toBe('4')
    act(() => store.patch('viewer', { status: 'live' }))
    expect(mini()!.textContent).toContain('LIVE')
  })

  describe('방 이름', () => {
    const room = (id: string, title: string): DetailRoom => ({
      id, title, description: null, host_id: 'doyun', max_participants: 8, current_participants: 4,
      status: 'open', genre: null, tags: [], free_join: true, instrument_slots: [],
    })
    const know = (id: string, title: string) => query.client.setQueryData(roomKeys.detail(id), room(id, title))

    it('지금 들어가 있는 방의 이름을 보이고, 방장이 이름을 바꾸면 따라 바뀐다', async () => {
      know('room-1', '금요일 밤 잼')
      know('room-2', '다른 방')
      inRoom(<FloatingMiniPlayer />)
      expect(within(mini()!).getByText('금요일 밤 잼')).toBeTruthy()
      expect(within(mini()!).queryByText('다른 방')).toBeNull()
      act(() => patchRoomDetailCache(query.client, 'room-1', { title: '토요일 낮 잼' }))
      expect(await within(mini()!).findByText('토요일 낮 잼')).toBeTruthy()
      expect(within(mini()!).queryByText('금요일 밤 잼')).toBeNull()
    })

    it('보이는 동안에만 방 상세를 본다 — 합주실 안에서는 방 화면만 조회한다', () => {
      know('room-1', '금요일 밤 잼')
      const watching = () => query.client.getQueryCache().find({ queryKey: roomKeys.detail('room-1') })!.getObserversCount()
      act(() => store.update({ miniPlayer: { active: false } }))
      inRoom(<FloatingMiniPlayer />)
      expect(watching()).toBe(0)
      act(() => store.update({ miniPlayer: { active: true } }))
      expect(watching()).toBe(1)
      act(() => store.update({ miniPlayer: { active: false } }))
      expect(watching()).toBe(0)
    })

    it('다른 방으로 옮기면 그 방의 이름이다', () => {
      know('room-1', '금요일 밤 잼')
      know('room-2', '다른 방')
      inRoom(<FloatingMiniPlayer />)
      act(() => store.patch('connection', { currentRoomId: 'room-2' }))
      expect(within(mini()!).getByText('다른 방')).toBeTruthy()
      expect(within(mini()!).queryByText('금요일 밤 잼')).toBeNull()
    })

    it('긴 이름은 화면에서 잘려도 전체 이름을 도움말로 달고, "합주실로 돌아가기"의 설명이 전체 이름이다', () => {
      const long = '아주 긴 합주실 이름 '.repeat(8).trim()
      know('room-1', long)
      inRoom(<FloatingMiniPlayer />)
      expect(screen.getByTitle(long).textContent).toBe(long)
      expect(document.getElementById(button('합주실로 돌아가기').getAttribute('aria-describedby')!)!.textContent).toBe(long)
    })

    it('이름을 아직 모르면 이름 없이 그린다 (빈 자리·끊긴 설명 없음)', () => {
      inRoom(<FloatingMiniPlayer />)
      expect(mini()!.textContent).toContain('대기')
      expect(button('합주실로 돌아가기').getAttribute('aria-describedby')).toBeNull()
    })
  })

  it('수신 오류는 이유를 도움말로 단다', () => {
    store.patch('viewer', { status: 'error', error: '방장이 나를 관람자로 전환했습니다' })
    inRoom(<FloatingMiniPlayer />)
    expect(screen.getByTitle('방장이 나를 관람자로 전환했습니다').textContent).toBe('에러')
  })

  it('빈 곳이나 "합주실로 돌아가기"를 누르면 돌아간다(방으로 이동). 돌아갈 방이 없으면 그대로', () => {
    inRoom(<FloatingMiniPlayer />)
    fireEvent.click(mini()!)
    expect(spies.returnToRoom).toHaveBeenCalledTimes(1)
    expect(where()).toBe('/rooms/room-1')
    cleanup()
    spies.returnToRoom.mockReturnValueOnce(null)
    inRoom(<FloatingMiniPlayer />)
    fireEvent.click(button('합주실로 돌아가기'))
    expect(spies.returnToRoom).toHaveBeenCalledTimes(2)
    expect(where()).toBe('/elsewhere')
  })

  it('음소거: 누르면 전체 음소거를 뒤집고 돌아가지는 않는다. 이름이 상태를 따른다', () => {
    inRoom(<FloatingMiniPlayer />)
    fireEvent.click(button('음소거'))
    expect(spies.toggleMasterMute).toHaveBeenCalledTimes(1)
    expect(spies.returnToRoom).not.toHaveBeenCalled()
    expect(where()).toBe('/elsewhere')
    act(() => store.patch('mixer', { masterMuted: true }))
    expect(screen.queryByRole('button', { name: '음소거' })).toBeNull()
    expect(button('음소거 해제')).toBeTruthy()
  })

  it('나가기: 방을 나가고 돌아가지는 않는다', () => {
    inRoom(<FloatingMiniPlayer />)
    fireEvent.click(button('합주실 나가기'))
    expect(spies.exitMiniPlayerMode).toHaveBeenCalledTimes(1)
    expect(spies.returnToRoom).not.toHaveBeenCalled()
    expect(spies.toggleMasterMute).not.toHaveBeenCalled()
  })

  it('모니터링 버튼은 연주 중일 때만 — 지금 상태의 반대와 지금 음량을 넘기고, 나도 연주자로 센다', () => {
    inRoom(<FloatingMiniPlayer />)
    expect(screen.queryByRole('button', { name: /모니터링/ })).toBeNull()
    act(() => {
      store.patch('perform', { phase: 'running', instrument: 'drums' })
      store.patch('local', { isMonitoringEnabled: true, monitorGain: 0.6 })
    })
    expect(count('연주자 3명')).toBe('3')
    fireEvent.click(button('모니터링 끄기'))
    expect(spies.setMonitor).toHaveBeenLastCalledWith(false, 0.6)
    expect(spies.returnToRoom).not.toHaveBeenCalled()
    act(() => store.patch('local', { isMonitoringEnabled: false }))
    fireEvent.click(button('모니터링 켜기'))
    expect(spies.setMonitor).toHaveBeenLastCalledWith(true, 0.6)
  })

  it('시그널링 표시: 재연결 중은 상태, 연결 끊김·밀려남은 경고로 알리고 평상시에는 없다', () => {
    inRoom(<FloatingMiniPlayer />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => store.patch('connection', { signalStatus: 'connecting' }))
    expect(screen.getByRole('status').textContent).toBe('재연결 중')
    expect(screen.getByRole('status').getAttribute('title')).toContain('눌러서 합주실로 돌아가기')
    act(() => store.patch('connection', { signalStatus: 'gave-up' }))
    expect(screen.getByRole('alert').textContent).toBe('연결 끊김')
    act(() => store.patch('connection', { signalStatus: 'replaced' }))
    expect(screen.getByRole('alert').textContent).toBe('다른 곳에서 입장')
  })

  it('다시 입장하지 못함: 자동으로 다시 시도 중이면 상태, 방이 없어졌으면 종료됨, 그 밖에는 입장하지 못함', () => {
    const error = (over: Partial<JoinError>): JoinError => ({ code: 'room-full', roomId: 'room-1', remainingAttempts: null, retryAfterMs: null, ...over })
    store.patch('connection', { joinError: error({ code: 'password-busy', autoRetry: true }) })
    inRoom(<FloatingMiniPlayer />)
    expect(screen.getByRole('status').textContent).toBe('다시 입장 중')
    act(() => store.patch('connection', { joinError: error({ code: 'room-not-found' }) }))
    expect(screen.getByRole('alert').textContent).toBe('합주실 종료됨')
    expect(screen.getByRole('alert').getAttribute('title')).toContain('합주실이 종료되었거나 찾을 수 없습니다')
    act(() => store.patch('connection', { joinError: error({ code: 'room-full' }) }))
    expect(screen.getByRole('alert').textContent).toBe('입장하지 못함')
  })
})

describe('ReconnectBanner', () => {
  const banner = () => screen.queryByTestId('reconnect-banner')

  it('평상시에는 없고, 재연결 중에는 상태로 알린다(엔진이 돌면 오디오는 계속된다고 덧붙인다)', () => {
    inRoom(<ReconnectBanner />)
    expect(banner()).toBeNull()
    act(() => store.patch('connection', { signalStatus: 'connecting' }))
    expect(banner()!.getAttribute('role')).toBe('status')
    expect(banner()!.dataset.kind).toBe('reconnecting')
    expect(banner()!.textContent).toBe('서버 연결이 끊겨 다시 연결하는 중…')
    expect(screen.queryByRole('button')).toBeNull()
    act(() => store.patch('perform', { phase: 'running', instrument: 'drums' }))
    expect(banner()!.textContent).toBe('서버 연결이 끊겨 다시 연결하는 중… (오디오는 계속됩니다)')
  })

  it('포기: 경고와 "다시 입장"', () => {
    store.patch('connection', { signalStatus: 'gave-up' })
    inRoom(<ReconnectBanner />)
    expect(banner()!.getAttribute('role')).toBe('alert')
    expect(banner()!.textContent).toContain('서버 연결이 끊겼습니다')
    fireEvent.click(button('다시 입장'))
    expect(spies.reenterRoom).toHaveBeenCalledTimes(1)
  })

  it('밀려남: 한 번 확인한 뒤에만 다시 입장한다. 취소하면 처음으로', () => {
    store.patch('connection', { signalStatus: 'replaced' })
    inRoom(<ReconnectBanner />)
    expect(banner()!.dataset.kind).toBe('replaced')
    fireEvent.click(button('여기서 다시 입장'))
    expect(spies.reenterRoom).not.toHaveBeenCalled()
    expect(banner()!.textContent).toContain('다른 창이나 기기의 연결은 종료됩니다')
    fireEvent.click(button('취소'))
    expect(spies.reenterRoom).not.toHaveBeenCalled()
    fireEvent.click(button('여기서 다시 입장'))
    fireEvent.click(button('확인'))
    expect(spies.reenterRoom).toHaveBeenCalledTimes(1)
  })
})

describe('DeviceNoticeBanner · AudioFallbackBanner', () => {
  it('장치 안내: 없으면 그리지 않고, 다시 여는 중은 주의·끝난 뒤는 안내 모양이다', () => {
    inRoom(<DeviceNoticeBanner />)
    expect(screen.queryByTestId('device-notice')).toBeNull()
    act(() => store.patch('perform', { deviceNotice: DEVICE_RECOVERING_MESSAGE }))
    expect(screen.getByTestId('device-notice').getAttribute('role')).toBe('status')
    expect(screen.getByTestId('device-notice').textContent).toBe(DEVICE_RECOVERING_MESSAGE)
    expect(screen.getByTestId('device-notice').dataset.tone).toBe('warn')
    act(() => store.patch('perform', { deviceNotice: '오디오 장치를 다시 열었습니다.' }))
    expect(screen.getByTestId('device-notice').dataset.tone).toBe('info')
  })

  it('기본 장치 폴백 알림: 연주 중일 때만 보이고, 오디오 설정을 열거나 닫는다', () => {
    const opened = vi.fn()
    window.addEventListener(OPEN_AUDIO_SETTINGS_EVENT, opened)
    store.patch('local', { audioFallbackNotice: '저장된 장치가 없어 기본 장치로 시작했습니다.' })
    inRoom(<AudioFallbackBanner />)
    expect(screen.queryByTestId('audio-fallback-notice')).toBeNull()
    act(() => store.patch('perform', { phase: 'running', instrument: 'drums' }))
    expect(screen.getByTestId('audio-fallback-notice').textContent).toContain('저장된 장치가 없어 기본 장치로 시작했습니다.')
    fireEvent.click(button('오디오 설정'))
    expect(opened).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('audio-fallback-notice')).toBeTruthy()
    fireEvent.click(button('닫기'))
    expect(screen.queryByTestId('audio-fallback-notice')).toBeNull()
    expect(opened).toHaveBeenCalledTimes(1)
    window.removeEventListener(OPEN_AUDIO_SETTINGS_EVENT, opened)
  })
})

describe('RoomPasswordGate · EntryState', () => {
  const handlers = { onPasswordInput: vi.fn(), onSubmit: vi.fn((e: { preventDefault: () => void }) => e.preventDefault()), onRetry: vi.fn(), onLeave: vi.fn() }
  const error = (code: JoinError['code'], over: Partial<JoinError> = {}): JoinError => ({ code, roomId: 'room-1', remainingAttempts: null, retryAfterMs: null, ...over })
  const gate = (joinError: JoinError, passwordInput = '') => render(<RoomPasswordGate title="금요일 잼" joinError={joinError} passwordInput={passwordInput} {...handlers} />)
  const card = () => screen.getByRole('region', { name: '합주실 입장' })
  /** 입력칸의 설명(aria-describedby) */
  const reasonOf = (input: HTMLElement) => document.getElementById(input.getAttribute('aria-describedby')!)!.textContent

  it('비밀번호를 처음 묻는다: 안내(경고 아님), 비어 있으면 입장이 꺼져 있고, 쓰면 값을 넘긴다', () => {
    gate(error('password-required'))
    expect(card().textContent).toContain('금요일 잼')
    expect(card().textContent).toContain('비밀번호가 걸린 합주실입니다')
    expect(screen.queryByRole('alert')).toBeNull()
    expect((button('입장') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('합주실 비밀번호'), { target: { value: 'secret' } })
    expect(handlers.onPasswordInput).toHaveBeenCalledWith('secret')
    fireEvent.click(button('목록으로'))
    expect(handlers.onLeave).toHaveBeenCalledTimes(1)
    expect(handlers.onSubmit).not.toHaveBeenCalled()
    // 안내가 입력칸의 설명이고, 아직 잘못된 값은 아니다
    const input = screen.getByLabelText('합주실 비밀번호')
    expect(reasonOf(input)).toContain('비밀번호가 걸린 합주실입니다')
    expect(input.hasAttribute('aria-invalid')).toBe(false)
    expect(document.activeElement).toBe(input)
  })

  it('비밀번호가 틀렸다: 경고로 알리고, 입장을 누르면 제출한다', () => {
    gate(error('password-invalid', { remainingAttempts: 4 }), 'wrong')
    expect(screen.getByRole('alert').textContent).toContain('남은 시도 4회')
    const input = screen.getByLabelText('합주실 비밀번호')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(reasonOf(input)).toContain('남은 시도 4회')
    expect(document.activeElement).toBe(input)
    expect((button('입장') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button('입장'))
    expect(handlers.onSubmit).toHaveBeenCalledTimes(1)
  })

  it('너무 많이 틀려 잠겼다: 입력칸과 입장이 꺼진다', () => {
    gate(error('password-rate-limited', { retryAfterMs: 120_000 }), 'x')
    expect(screen.getByRole('alert').textContent).toContain('약 2분 뒤')
    expect((screen.getByLabelText('합주실 비밀번호') as HTMLInputElement).disabled).toBe(true)
    expect((button('입장') as HTMLButtonElement).disabled).toBe(true)
  })

  it('정원 초과·방 조회 실패: 목록으로와 다시 시도. 방 종료: 목록으로만', () => {
    gate(error('room-full'))
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.queryByLabelText('합주실 비밀번호')).toBeNull()
    fireEvent.click(button('다시 시도'))
    expect(handlers.onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(button('목록으로'))
    expect(handlers.onLeave).toHaveBeenCalledTimes(1)
    cleanup()
    gate(error('room-unavailable', { autoRetry: false }))
    expect(button('다시 시도')).toBeTruthy()
    cleanup()
    gate(error('room-not-found'))
    expect(screen.getByRole('alert').textContent).toContain('합주실이 종료되었거나 찾을 수 없습니다')
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
    expect(button('목록으로')).toBeTruthy()
  })

  it('EntryState: 기다리는 안내는 상태, 실패는 경고로 읽어 주고 버튼을 단다', () => {
    render(<EntryState busy>서버에 연결 중...</EntryState>)
    expect(screen.getByRole('status').textContent).toBe('서버에 연결 중...')
    cleanup()
    render(
      <EntryState alert actions={<button type="button">다시 시도</button>}>
        연결에 실패했습니다.
      </EntryState>,
    )
    expect(screen.getByRole('alert').textContent).toContain('연결에 실패했습니다.')
    expect(button('다시 시도')).toBeTruthy()
  })
})
