// @vitest-environment jsdom
// 화면 배선: DesktopRoom이 조각들에 맞는 값·명령을 넘기는지 본다. 조각 자체의 동작은 각 조각의 시험이 본다(여기서는 자리만 차지하는 대역)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { RoomRuntimeContext, type RoomActions } from '../../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../../state/roomSessionStore'
import type { DetailRoom } from '../../roomDetailModel'

const hooks = vi.hoisted(() => ({ openRoomSettings: vi.fn(), chatThrows: false, headerThrows: false, infoThrows: false }))

vi.mock('../../../auth', () => ({ useAuth: () => ({ user: { id: 'user-1' }, loading: false }) }))
vi.mock('../../hooks/useRoomSettingsForm', () => ({ useRoomSettingsForm: () => ({ showRoomSettings: false, openRoomSettings: hooks.openRoomSettings }) }))
vi.mock('../../hooks/useRoomHostActions', () => ({ useRoomHostActions: () => ({ handleSyncParticipants: vi.fn(), handleDeleteRoom: vi.fn() }) }))
vi.mock('../../hooks/usePerformControls', () => ({
  usePerformControls: () => ({
    showInstrumentSelect: false, closeInstrumentSelect: vi.fn(), performBusy: false,
    handleBecomePerformer: vi.fn(), handleSelectInstrument: vi.fn(), handleStartAfterApproval: vi.fn(), handleBecomeViewer: vi.fn(),
  }),
}))
vi.mock('./performerUiLoader', () => ({
  MetronomeSection: () => <div data-testid="metronome" />,
  BackingSection: () => <div data-testid="backing" />,
  EngineRecording: ({ peers, roomTitle }: { peers: unknown; roomTitle: string }) => <div data-testid="engine-recording">{JSON.stringify({ peers, roomTitle })}</div>,
}))
vi.mock('./Mixer', () => ({
  MixerHead: ({ tabs, children }: { tabs?: { tab: string; onTab: (tab: string) => void; listening: boolean } | null; children: React.ReactNode }) => (
    <div data-testid="mixer-head" data-tab={tabs?.tab ?? 'none'} data-listening={String(tabs?.listening ?? false)}>
      {tabs && <button onClick={() => tabs.onTab(tabs.tab === 'pa' ? 'monitor' : 'pa')}>탭 바꾸기</button>}
      {children}
    </div>
  ),
  MixerStrips: ({ id }: { id?: string }) => <div data-testid="strips" data-id={id ?? ''} />,
  EchoRequests: () => <div data-testid="echo-requests" />,
}))
vi.mock('./PaMixer', () => ({
  PaBar: () => <div data-testid="pa-bar" />,
  PaAwayNotice: () => <div data-testid="pa-closed" />,
  PaStrips: ({ id }: { id?: string }) => <div data-testid="pa-strips" data-id={id ?? ''} />,
}))
vi.mock('../RequestsPopover', () => ({ RequestsPopover: () => <button>요청 팝업</button> }))
vi.mock('./AudioStatusBar', () => ({ AudioStatusBar: () => null }))
vi.mock('../RoomChat', () => ({
  RoomChat: () => {
    if (hooks.chatThrows) throw new Error('채팅 오류')
    return <aside aria-label="채팅" />
  },
}))
vi.mock('./RoomHeader', async (importOriginal) => {
  const real = await importOriginal<typeof import('./RoomHeader')>()
  return {
    RoomHeader: (props: Parameters<typeof real.RoomHeader>[0]) => {
      if (hooks.headerThrows) throw new Error('머리글 오류')
      return <real.RoomHeader {...props} />
    },
  }
})
vi.mock('../ReconnectBanner', () => ({ ReconnectBanner: () => null }))
vi.mock('../DeviceNoticeBanner', () => ({ DeviceNoticeBanner: () => null }))
vi.mock('../AudioFallbackBanner', () => ({ AudioFallbackBanner: () => null }))
vi.mock('../RoomInfoModal', () => ({
  RoomInfoModal: () => {
    if (hooks.infoThrows) throw new Error('방 정보 오류')
    return <div role="dialog" aria-label="방 정보" />
  },
}))
vi.mock('../RoomSettingsModal', () => ({ RoomSettingsModal: () => null }))
vi.mock('../RecordingsModal', () => ({ RecordingsModal: () => null }))
vi.mock('../InstrumentModals', () => ({
  InstrumentSelectModal: () => null,
  InstrumentChangeModal: ({ onRequest }: { onRequest: (instrument: string) => void }) => <button onClick={() => onRequest('bass')}>베이스로 바꾸기</button>,
}))

import { DesktopRoom } from './DesktopRoom'

const ROOM: DetailRoom = {
  id: 'room-1', title: '금요일 잼', description: null, host_id: 'host-1', max_participants: 8, current_participants: 2,
  status: 'open', genre: '록', tags: [], free_join: true, instrument_slots: [{ instrument: 'guitar', count: 2 }],
}

const spies = { requestInstrumentChange: vi.fn(), resumeAllAudioContexts: vi.fn() }
const nothing = () => {}
const actions = new Proxy(spies as Record<string, () => void>, { get: (target, key: string) => target[key] ?? nothing }) as unknown as RoomActions
let store: RoomSessionStore

/** 내가 기타로 연주 중이고 밥(닉네임 없는 연주자 하나 더)이 함께 있는 방 */
function performingStore() {
  const s = new RoomSessionStore(initialRoomState())
  s.patch('connection', { clientId: 'me', nickname: '도윤', peers: ['bob', 'anon1234'] })
  s.update({
    roster: {
      bob: { peerId: 'bob', nickname: '밥', instrument: 'drums', isHost: false },
      anon1234: { peerId: 'anon1234', nickname: '', instrument: 'bass', isHost: false },
    },
    perform: { ...initialRoomState().perform, phase: 'running', instrument: 'guitar', sessionId: 'me' },
  })
  return s
}

const renderRoom = (isHost: boolean) =>
  render(
    <MemoryRouter>
      <RoomRuntimeContext.Provider value={{ store, actions }}>
        <DesktopRoom room={ROOM} hostNickname="방장" isHost={isHost} onLeave={() => {}} />
      </RoomRuntimeContext.Provider>
    </MemoryRouter>,
  )

beforeEach(() => {
  store = performingStore()
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  Object.assign(hooks, { chatThrows: false, headerThrows: false, infoThrows: false })
})

describe('DesktopRoom 배선', () => {
  it('연주 중: 메트로놈·엔진 녹음·에코 요청 안내가 있고, 엔진 녹음에는 다른 연주자의 id와 이름(없으면 "연주자 abcd")·방 제목이 간다', () => {
    renderRoom(false)
    expect(screen.getByTestId('metronome')).toBeTruthy()
    expect(screen.getByTestId('backing')).toBeTruthy()
    expect(screen.getByTestId('echo-requests')).toBeTruthy()
    expect(JSON.parse(screen.getByTestId('engine-recording').textContent!)).toEqual({
      peers: [
        { peerId: 'bob', name: '밥' },
        { peerId: 'anon1234', name: '연주자 anon' },
      ],
      roomTitle: '금요일 잼',
    })
    expect(screen.getByText('연주자 3/6, 관람 0명')).toBeTruthy()
  })

  it('관람 중: 메트로놈·엔진 녹음 대신 방송 녹음', () => {
    store = new RoomSessionStore(initialRoomState())
    renderRoom(false)
    expect(screen.queryByTestId('metronome')).toBeNull()
    expect(screen.queryByTestId('backing')).toBeNull()
    expect(screen.queryByTestId('engine-recording')).toBeNull()
    expect(screen.getByRole('region', { name: '방송 녹음' })).toBeTruthy()
  })

  it('방장이 아니면 요청 팝업·방 설정이 없고, 악기 변경을 고르면 요청을 보낸다', () => {
    renderRoom(false)
    expect(screen.queryByRole('button', { name: '요청 팝업' })).toBeNull()
    expect(screen.queryByRole('button', { name: '방 설정' })).toBeNull()
    expect(screen.queryByRole('button', { name: '베이스로 바꾸기' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '악기 변경' }))
    fireEvent.click(screen.getByRole('button', { name: '베이스로 바꾸기' }))
    expect(spies.requestInstrumentChange).toHaveBeenCalledWith('bass')
  })

  it('방장: 요청 팝업이 있고, 방 설정 버튼이 설정 창을 연다', () => {
    renderRoom(true)
    expect(screen.getByRole('button', { name: '요청 팝업' })).toBeTruthy()
    expect(hooks.openRoomSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '방 설정' }))
    expect(hooks.openRoomSettings).toHaveBeenCalledTimes(1)
  })

  it('관객 PA(P2-30): 조절 권한이 없으면 머리줄에 탭을 넘기지 않고(방장 화면이어도 — 권한은 서버가 준 canControl), 개인 믹서만 그린다', () => {
    renderRoom(true)
    expect(screen.getByTestId('mixer-head').dataset.tab).toBe('none')
    expect(screen.getByTestId('strips').dataset.id).toBe('')
    expect(screen.queryByTestId('pa-strips')).toBeNull()
    expect(screen.queryByTestId('pa-bar')).toBeNull()
  })

  it('관객 PA(P2-30): 권한이 있으면 탭을 넘기고, 관객 PA 탭에서는 개인 믹서 대신 관객 PA 믹서와 도구 줄을 그린다', () => {
    store.update({ pa: { ...store.getSnapshot().pa, canControl: true, epoch: 'e1', listening: true } })
    renderRoom(false)
    expect(screen.getByTestId('mixer-head').dataset.tab).toBe('monitor')
    expect(screen.getByTestId('strips').dataset.id).toBe('mixer-panel-monitor')
    expect(screen.getByTestId('pa-closed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '탭 바꾸기' }))
    expect(screen.getByTestId('mixer-head').dataset).toMatchObject({ tab: 'pa', listening: 'true' })
    expect(screen.getByTestId('pa-strips').dataset.id).toBe('mixer-panel-pa')
    expect(screen.getByTestId('pa-bar')).toBeTruthy()
    expect(screen.queryByTestId('strips')).toBeNull()
  })

  it('화면 어디든 누르면 막혀 있던 소리 재생을 푼다', () => {
    renderRoom(false)
    expect(spies.resumeAllAudioContexts).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('heading', { level: 1, name: '금요일 잼' }))
    expect(spies.resumeAllAudioContexts).toHaveBeenCalledTimes(1)
  })
})

describe('조각의 실행 오류는 그 자리에서 끝난다 (#343 재리뷰 L-a)', () => {
  let error: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => error.mockRestore())

  it('채팅이 던지면 채팅 칸에만 안내가 뜬다 — 머리글(나가기)·믹서·메트로놈은 그대로, 다시 시도로 돌아온다', () => {
    hooks.chatThrows = true
    renderRoom(false)
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('button', { name: '나가기' })).toBeTruthy()
    expect(screen.getByTestId('strips')).toBeTruthy()
    expect(screen.getByTestId('metronome')).toBeTruthy()
    hooks.chatThrows = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByRole('complementary', { name: '채팅' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('머리글이 던지면 그 자리에 다시 시도와 나가기가 남는다 — 믹서는 그대로', () => {
    hooks.headerThrows = true
    const onLeave = vi.fn()
    render(
      <MemoryRouter>
        <RoomRuntimeContext.Provider value={{ store, actions }}>
          <DesktopRoom room={ROOM} hostNickname="방장" isHost={false} onLeave={onLeave} />
        </RoomRuntimeContext.Provider>
      </MemoryRouter>,
    )
    expect(screen.getByRole('alert').textContent).toContain('머리글을 그리다가 문제가 생겼습니다')
    expect(screen.getByTestId('strips')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '나가기' }))
    expect(onLeave).toHaveBeenCalledTimes(1)
    hooks.headerThrows = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByRole('heading', { name: '금요일 잼' })).toBeTruthy()
  })

  it('방 정보 창이 던지면 안내(다시 시도·닫기)만 뜨고 화면은 그대로 — 닫으면 안내도 사라진다', () => {
    hooks.infoThrows = true
    renderRoom(false)
    fireEvent.click(screen.getByRole('button', { name: '방 정보' }))
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByTestId('strips')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('alert')).toBeNull()
    hooks.infoThrows = false
    fireEvent.click(screen.getByRole('button', { name: '방 정보' }))
    expect(screen.getByRole('dialog', { name: '방 정보' })).toBeTruthy()
  })
})
