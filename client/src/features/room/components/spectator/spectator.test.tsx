// @vitest-environment jsdom
// 웹 관람 화면 배선: 진짜 스토어·선택자 훅으로 그리고 명령만 가짜. 대화상자·방장 도구는 쓸 때 받는 조각이라 처음에는 findBy로 기다린다.
// "없다"를 보는 시험은 그 조각을 먼저 받아 둔 뒤에 본다(받기 전이라 없는 것과 구별 — #272 리뷰 M-4)
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { RoomRuntimeContext, type RoomActions } from '../../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../../state/roomSessionStore'
import type { DetailRoom } from '../../roomDetailModel'

const hooks = vi.hoisted(() => ({
  openRoomSettings: vi.fn(),
  showRoomSettings: false,
  handleSyncParticipants: vi.fn(),
  handleDeleteRoom: vi.fn(),
  copyText: vi.fn(),
  auth: { user: { id: 'user-1' } as { id: string } | null, loading: false },
}))
vi.mock('../../../auth', () => ({ useAuth: () => hooks.auth }))
vi.mock('../../hooks/useCopyNotice', () => ({ useCopyNotice: () => ({ copyNotice: null, copyText: hooks.copyText }) }))
vi.mock('../../hooks/useRoomSettingsForm', () => ({
  useRoomSettingsForm: () => ({ showRoomSettings: hooks.showRoomSettings, openRoomSettings: hooks.openRoomSettings }),
}))
vi.mock('../../hooks/useRoomHostActions', () => ({
  useRoomHostActions: () => ({ handleSyncParticipants: hooks.handleSyncParticipants, handleDeleteRoom: hooks.handleDeleteRoom }),
}))
vi.mock('../../../../shared/lib/brand', async (original) => ({ ...(await original<object>()), DESKTOP_DOWNLOAD_URL: 'https://download.test/app' }))
// 가짜 대화상자: 받은 props를 글과 버튼으로 드러낸다(배선을 본다)
vi.mock('../RoomInfoModal', () => ({
  RoomInfoModal: (p: {
    participantCount: number
    isHost: boolean
    getInstrumentUsage: (id: string) => number
    onCopy: (text: string, label: string) => void
    onSyncParticipants: () => void
    onDeleteRoom: () => void
    onClose: () => void
  }) => (
    <div role="dialog" aria-label="방 정보">
      <span>{p.participantCount}명</span>
      <span>{p.isHost ? '방장 화면' : '관람자 화면'}</span>
      <span>기타 {p.getInstrumentUsage('guitar')}명</span>
      <button onClick={() => p.onCopy('ABC123', '방 코드')}>코드 복사</button>
      <button onClick={p.onSyncParticipants}>인원 맞추기</button>
      <button onClick={p.onDeleteRoom}>방 삭제</button>
      <button onClick={p.onClose}>닫기</button>
    </div>
  ),
}))
vi.mock('../RoomSettingsModal', () => ({ RoomSettingsModal: () => <div role="dialog" aria-label="합주실 설정" /> }))
vi.mock('../RecordingsModal', () => ({
  RecordingsModal: (p: { recordings: { id: string }[]; onDelete: (id: string) => void; onClose: () => void }) => (
    <div role="dialog" aria-label="녹음 목록">
      <span>{p.recordings.length}개</span>
      <button onClick={() => p.onDelete(p.recordings[0].id)}>첫 녹음 삭제</button>
      <button onClick={p.onClose}>닫기</button>
    </div>
  ),
}))
vi.mock('../ReconnectBanner', () => ({ ReconnectBanner: () => <div data-testid="reconnect-banner" /> }))

import { BroadcastCard } from './BroadcastCard'
import { PerformerCards } from './PerformerCards'
import { REQUEST_NOTICE_MS, SpectatorRoom } from './SpectatorRoom'
import { broadcastStatus, roomMetaLine } from './spectatorModel'

const ROOM: DetailRoom = {
  id: 'room-1', title: '금요일 잼', description: '셔플 위주로 편하게 연주해요.', host_id: 'host-1', max_participants: 8, current_participants: 4,
  status: 'open', genre: '블루스', tags: [], free_join: true, instrument_slots: [{ instrument: 'guitar', count: 2 }],
}

const spies = {
  setMasterVolume: vi.fn(), toggleMasterMute: vi.fn(), startRecording: vi.fn(), stopRecording: vi.fn(), deleteRecording: vi.fn(),
  demotePerformer: vi.fn(), dismissHostActionError: vi.fn(), resumeAllAudioContexts: vi.fn(), sendChatMessage: vi.fn(),
  dismissRequestNotice: vi.fn(), approveRequest: vi.fn(),
}
const nothing = () => {}
const actions = new Proxy(spies as Record<string, () => void>, { get: (target, key: string) => target[key] ?? nothing }) as unknown as RoomActions
let store: RoomSessionStore

const inRoom = (ui: React.ReactElement) =>
  render(
    <MemoryRouter>
      <RoomRuntimeContext.Provider value={{ store, actions }}>{ui}</RoomRuntimeContext.Provider>
    </MemoryRouter>,
  )
const renderRoom = (isHost = false) => inRoom(<SpectatorRoom room={ROOM} hostNickname="도윤" isHost={isHost} onLeave={onLeave} />)
const onLeave = vi.fn()

beforeEach(() => {
  hooks.showRoomSettings = false
  hooks.auth = { user: { id: 'user-1' }, loading: false }
  // 방장 도윤과 서연이 연주하고, 나와 다른 관람자 둘이 본다
  store = new RoomSessionStore(initialRoomState())
  store.patch('connection', { clientId: 'me', nickname: '수아', peers: ['doyun', 'seoyeon', 'v1', 'v2'] })
  store.update({
    roster: {
      doyun: { peerId: 'doyun', nickname: '도윤', instrument: 'guitar', isHost: true },
      seoyeon: { peerId: 'seoyeon', nickname: '서연', instrument: 'bass', isHost: false },
    },
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('spectatorModel', () => {
  const live = { rtcStatus: 'live' as const, rtcError: null, hasAnyPerformer: true, network: undefined }
  const net = (quality: 'good' | 'fair' | 'poor', audioLatency: number | null = 38) => ({ audioLatency, jitter: 3, packetsLost: 0, packetLossRate: 0, quality })

  it('broadcastStatus: 연주자가 없으면 수신 상태와 상관없이 대기', () => {
    expect(broadcastStatus({ ...live, hasAnyPerformer: false })).toEqual({ state: 'idle', dot: null, text: '연주가 시작되면 소리가 들려요', hint: null })
  })

  it('broadcastStatus: 듣는 중 — 지연을 알면 숫자로, 회선이 나쁘면 점 색과 설명', () => {
    expect(broadcastStatus(live)).toEqual({ state: 'live', dot: 'ok', text: '합주를 듣고 있어요', hint: '연주보다 조금 늦게 들려요' })
    expect(broadcastStatus({ ...live, network: net('good') }).hint).toBe('약 38ms 늦게 들려요')
    expect(broadcastStatus({ ...live, network: net('fair') })).toMatchObject({ dot: 'warn', hint: '연결이 고르지 않아요 · 약 38ms 늦게 들려요' })
    expect(broadcastStatus({ ...live, network: net('poor', null) })).toMatchObject({ dot: 'bad', hint: '연결이 불안정해요 · 연주보다 조금 늦게 들려요' })
  })

  it('broadcastStatus: 연결 중·기다리는 중·받지 못함', () => {
    expect(broadcastStatus({ ...live, rtcStatus: 'connecting' })).toMatchObject({ state: 'connecting', dot: 'warn', text: '합주 방송에 연결하는 중…' })
    expect(broadcastStatus({ ...live, rtcStatus: 'idle' })).toMatchObject({ state: 'idle', dot: 'warn', hint: '방송 담당 연주자의 믹스를 기다리고 있어요' })
    expect(broadcastStatus({ ...live, rtcStatus: 'error', rtcError: '연결 실패' })).toEqual({ state: 'error', dot: 'bad', text: '합주 방송을 받지 못했어요', hint: '연결 실패' })
  })

  it('roomMetaLine', () => {
    expect(roomMetaLine('블루스', '도윤', 12)).toBe('블루스, 방장 도윤, 관람 12명')
    expect(roomMetaLine(null, null, 0)).toBe('기타, 방장 …, 관람 0명')
  })
})

describe('BroadcastCard', () => {
  const card = () => inRoom(<BroadcastCard hasAnyPerformer onOpenRecordings={onOpenRecordings} />)
  const onOpenRecordings = vi.fn()
  const status = () => screen.getByTestId('broadcast-status')

  it('듣는 상태를 글과 data-status로 보인다 — 방송 스트림의 회선 통계를 쓴다', () => {
    card()
    expect(status().dataset.status).toBe('idle')
    act(() => {
      store.patch('viewer', { status: 'live', remoteAudioMap: { doyun: {} as MediaStream }, networkStats: { doyun: { audioLatency: 42, jitter: 2, packetsLost: 0, packetLossRate: 0, quality: 'good' } } })
      store.patch('connection', { signalStatus: 'connected', currentRoomId: 'room-1' })
    })
    expect(status().dataset.status).toBe('live')
    expect(status().textContent).toBe('합주를 듣고 있어요')
    expect(screen.getByText('약 42ms 늦게 들려요')).toBeTruthy()
  })

  it('음소거는 전체 음소거를 뒤집고, 음량은 전체 음량을 보낸다(미니 플레이어와 같은 값)', () => {
    store.patch('mixer', { masterVolume: 0.4 })
    card()
    const mute = screen.getByRole('button', { name: '음소거' })
    const volume = screen.getByRole('slider', { name: '음량' }) as HTMLInputElement
    expect(mute.getAttribute('aria-pressed')).toBe('false')
    expect(volume.value).toBe('0.4')
    expect(screen.getByText('40%')).toBeTruthy()
    fireEvent.click(mute)
    expect(spies.toggleMasterMute).toHaveBeenCalledTimes(1)
    fireEvent.change(volume, { target: { value: '0.9' } })
    expect(spies.setMasterVolume).toHaveBeenCalledWith(0.9)
    act(() => store.patch('mixer', { masterMuted: true }))
    expect(mute.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('꺼짐')).toBeTruthy()
  })

  it('녹음 전에는 시작, 녹음 중에는 중지를 부르고 시간을 보인다. 녹음한 것이 있으면 목록을 연다', () => {
    card()
    expect(screen.queryByRole('button', { name: /녹음 목록/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '녹음' }))
    expect(spies.startRecording).toHaveBeenCalledTimes(1)
    expect(spies.stopRecording).not.toHaveBeenCalled()
    act(() => store.patch('recording', { isRecording: true, recordingDuration: 65 }))
    expect(screen.getByText('1:05')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '녹음 중지' }))
    expect(spies.stopRecording).toHaveBeenCalledTimes(1)
    expect(spies.startRecording).toHaveBeenCalledTimes(1)
    act(() => store.patch('recording', { isRecording: false, recordings: [{ id: 'r1' }] as never }))
    fireEvent.click(screen.getByRole('button', { name: '녹음 목록 (1)' }))
    expect(onOpenRecordings).toHaveBeenCalledTimes(1)
  })

  it('레벨 막대는 전체 출력 레벨을 리렌더 없이 그린다', () => {
    store.patch('levels', { masterLevel: 30 })
    card()
    const meter = screen.getByRole('meter', { name: '방송 소리 레벨' })
    expect(meter.getAttribute('aria-valuenow')).toBe('30')
    store.patch('levels', { masterLevel: 75 })
    expect(meter.getAttribute('aria-valuenow')).toBe('75')
  })
})

describe('PerformerCards', () => {
  const cards = (isHost: boolean) => inRoom(<PerformerCards isHost={isHost} />)

  it('연주자 수와 카드(이름·악기), 방장·방송 담당 표시', () => {
    cards(false)
    expect(screen.getByRole('heading', { name: '연주자 2명' })).toBeTruthy()
    const [doyun, seoyeon] = screen.getAllByRole('listitem')
    expect(doyun.textContent).toContain('도윤')
    expect(doyun.textContent).toContain('기타')
    expect(within(doyun).getByRole('img', { name: '방장' })).toBeTruthy()
    // 방송 담당은 방장 연주자(selectBroadcaster)
    expect(within(doyun).getByRole('img', { name: '관람자에게 믹스를 송출하는 연주자' })).toBeTruthy()
    expect(within(seoyeon).queryByRole('img')).toBeNull()
    expect(seoyeon.textContent).toContain('베이스')
  })

  describe('연주자별 레벨 막대(P2-32, 설계 2.5절)', () => {
    const bar = (card: HTMLElement) => card.querySelector<HTMLElement>('[data-orientation="horizontal"]')
    // 켜진 칸을 가리는 양(%) — 0이면 가득, 102면 꺼짐(kit Meter)
    const fill = (card: HTMLElement) => {
      const n = Math.abs(Number(/translateX\((-?[\d.]+)%\)/.exec(bar(card)?.querySelector<HTMLElement>('[data-part="window"]')?.style.transform ?? '')?.[1]))
      return n === 102 ? '102' : n.toFixed(2)
    }
    const setLevels = (performerLevels: Record<string, number> | null) => act(() => store.patch('levels', { performerLevels }))

    it('레벨이 오지 않으면(연결 없음·옛 방송 담당 앱) 막대 자리를 그리지 않는다', async () => {
      cards(false)
      await act(async () => {})
      for (const card of screen.getAllByRole('listitem')) expect(bar(card)).toBeNull()
    })

    it('레벨이 오면 카드마다 막대가 움직인다 — 장식이라 읽어 주지 않는다', async () => {
      cards(false)
      setLevels({ doyun: 1, seoyeon: 10 ** (-30 / 20) })
      await waitFor(() => expect(bar(screen.getAllByRole('listitem')[0])).not.toBeNull())
      const [doyun, seoyeon] = screen.getAllByRole('listitem')
      expect(bar(doyun)!.getAttribute('aria-hidden')).toBe('true')
      expect(bar(doyun)!.getAttribute('role')).toBeNull()
      expect(fill(doyun)).toBe('0.00') // 0 dB: 가득
      expect(fill(seoyeon)).toBe('50.00') // −30 dB: 절반(dB 눈금)
      // 오를 때는 바로
      setLevels({ doyun: 1, seoyeon: 1 })
      expect(fill(seoyeon)).toBe('0.00')
    })

    it('방송 담당 카드의 막대는 그 사람 악기의 레벨이다 — 믹서가 쓰는 방송 전체 레벨(audioLevels)과 다른 값을 그린다', async () => {
      cards(false)
      // 웹 믹서: 방송 담당(도윤) ID를 키로 방송 전체 레벨 90
      act(() => store.patch('levels', { audioLevels: { doyun: 90 }, masterLevel: 90 }))
      setLevels({ doyun: 10 ** (-30 / 20), seoyeon: 0 })
      await waitFor(() => expect(bar(screen.getAllByRole('listitem')[0])).not.toBeNull())
      expect(fill(screen.getAllByRole('listitem')[0])).toBe('50.00')
      // 믹서 틱이 audioLevels를 갈아 끼워도 막대는 그대로
      act(() => store.patch('levels', { audioLevels: { doyun: 10 }, masterLevel: 10 }))
      expect(fill(screen.getAllByRole('listitem')[0])).toBe('50.00')
    })

    it('방송 담당이 바뀌는 사이(빈 값)에는 0으로 내려간 막대가 자리를 지키고, 레벨이 없어지면(null) 자리도 뺀다', async () => {
      cards(false)
      setLevels({ doyun: 1 })
      await waitFor(() => expect(bar(screen.getAllByRole('listitem')[0])).not.toBeNull())
      // 관객 PA에서 음소거됐거나 틀에 없는 연주자는 0 — 따로 표시하지 않는다
      expect(fill(screen.getAllByRole('listitem')[1])).toBe('102')
      setLevels({})
      for (const card of screen.getAllByRole('listitem')) expect(bar(card)).not.toBeNull()
      setLevels(null)
      for (const card of screen.getAllByRole('listitem')) expect(bar(card)).toBeNull()
    })
  })

  it('프로필 사진(P2-32): 사진이 있는 연주자는 사진, 없으면 이름 첫 글자, 못 불러오면 첫 글자로 돌아간다', () => {
    const photo = 'https://cdn.example/avatars/user-s/1-x.webp'
    store.update((s) => ({ roster: { ...s.roster, seoyeon: { ...s.roster.seoyeon, avatarUrl: photo } } }))
    cards(false)
    const [doyun, seoyeon] = screen.getAllByRole('listitem')
    expect(doyun.querySelector('img')).toBeNull()
    expect(doyun.firstElementChild?.textContent).toBe('도')
    const img = seoyeon.querySelector('img')!
    expect(img.getAttribute('src')).toBe(photo)
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
    fireEvent.error(img)
    expect(seoyeon.querySelector('img')).toBeNull()
    expect(seoyeon.firstElementChild?.textContent).toBe('서')
    // 사진이 바뀌면(participant-updated) 새 주소로 다시 그린다
    act(() => store.update((s) => ({ roster: { ...s.roster, seoyeon: { ...s.roster.seoyeon, avatarUrl: `${photo}?2` } } })))
    expect(screen.getAllByRole('listitem')[1].querySelector('img')?.getAttribute('src')).toBe(`${photo}?2`)
  })

  it('연주자가 없으면 안내만', () => {
    store.update({ roster: {} })
    cards(true)
    expect(screen.getByRole('heading', { name: '연주자 0명' })).toBeTruthy()
    expect(screen.getByText('아직 연주자가 없어요. 연주가 시작되면 여기에 보여요.')).toBeTruthy()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('방장이 아니면 내리기 메뉴가 없다', async () => {
    // 메뉴 조각을 먼저 받아 둔다(방장 화면) — 그 뒤로는 그릴 메뉴가 있으면 바로 그려진다
    cards(true)
    await screen.findByRole('button', { name: '서연 메뉴' })
    cleanup()
    cards(false)
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /메뉴/ })).toBeNull()
    // 받아 둔 뒤라 방장 화면은 기다리지 않고 메뉴를 그린다(위 "없다"가 받기 전이라 없는 것이 아님을 보인다)
    cleanup()
    cards(true)
    expect(screen.getByRole('button', { name: '서연 메뉴' })).toBeTruthy()
  })

  it('방장은 다른 연주자만 확인을 거쳐 내린다(방장 자신의 카드에는 메뉴가 없다)', async () => {
    cards(true)
    fireEvent.click(await screen.findByRole('button', { name: '서연 메뉴' }))
    expect(screen.queryByRole('button', { name: '도윤 메뉴' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '관람자로 내리기' }))
    expect(spies.demotePerformer).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: '관람자로 내리기 확인' }).textContent).toContain('서연님의 연주를 멈추고 관람자로 내릴까요?')
    fireEvent.click(screen.getByRole('button', { name: '내리기' }))
    expect(spies.demotePerformer).toHaveBeenCalledWith('seoyeon')
  })
})

describe('SpectatorRoom 배선', () => {
  it('제목과 "장르, 방장, 관람 n명"(연주자를 뺀 사람 수), 방 소개, 앱 받기 링크, 재연결 띠 자리', () => {
    renderRoom()
    expect(screen.getByRole('heading', { level: 1, name: '금요일 잼' })).toBeTruthy()
    // 방에 5명(나 + 4) 중 연주자 2명
    expect(screen.getByText('블루스, 방장 도윤, 관람 3명')).toBeTruthy()
    expect(screen.getByText('셔플 위주로 편하게 연주해요.')).toBeTruthy()
    expect(screen.getByRole('link', { name: '앱 받아서 연주하기' }).getAttribute('href')).toBe('https://download.test/app')
    expect(screen.getByTestId('reconnect-banner')).toBeTruthy()
    expect(screen.getByRole('region', { name: '합주 방송' })).toBeTruthy()
    expect(screen.getByRole('complementary', { name: '채팅' })).toBeTruthy()
  })

  it('나가기는 onLeave, 방 정보는 대화상자를 연다(참여자 수는 나 포함)', async () => {
    renderRoom()
    fireEvent.click(screen.getByRole('button', { name: '나가기' }))
    expect(onLeave).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '방 정보' }))
    const info = await screen.findByRole('dialog', { name: '방 정보' })
    expect(within(info).getByText('5명')).toBeTruthy()
  })

  it('방 정보 대화상자 배선: 방장 여부·악기별 인원·복사·인원 맞추기·방 삭제·닫기', async () => {
    renderRoom(true)
    fireEvent.click(screen.getByRole('button', { name: '방 정보' }))
    const info = await screen.findByRole('dialog', { name: '방 정보' })
    expect(within(info).getByText('방장 화면')).toBeTruthy()
    // 기타는 도윤 한 명(서연은 베이스)
    expect(within(info).getByText('기타 1명')).toBeTruthy()
    fireEvent.click(within(info).getByRole('button', { name: '코드 복사' }))
    expect(hooks.copyText).toHaveBeenCalledWith('ABC123', '방 코드')
    fireEvent.click(within(info).getByRole('button', { name: '인원 맞추기' }))
    expect(hooks.handleSyncParticipants).toHaveBeenCalledTimes(1)
    expect(hooks.handleDeleteRoom).not.toHaveBeenCalled()
    fireEvent.click(within(info).getByRole('button', { name: '방 삭제' }))
    expect(hooks.handleDeleteRoom).toHaveBeenCalledTimes(1)
    fireEvent.click(within(info).getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    cleanup()
    renderRoom(false)
    fireEvent.click(screen.getByRole('button', { name: '방 정보' }))
    expect(within(screen.getByRole('dialog', { name: '방 정보' })).getByText('관람자 화면')).toBeTruthy()
  })

  it('방송 카드는 연주자가 있을 때만 듣는 상태를 보인다(연주자가 없으면 수신 중이어도 대기)', () => {
    act(() => store.patch('viewer', { status: 'live', remoteAudioMap: { doyun: {} as MediaStream } }))
    renderRoom()
    expect(screen.getByTestId('broadcast-status').dataset.status).toBe('live')
    act(() => store.update({ roster: {} }))
    expect(screen.getByTestId('broadcast-status').dataset.status).toBe('idle')
    expect(screen.getByTestId('broadcast-status').textContent).toBe('연주가 시작되면 소리가 들려요')
  })

  it('방장: 새 참여 요청 알림 — 요청 보기는 머리글로 올라가며 알림을 닫고, 알림 닫기는 닫기만 한다', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const request = { oderId: 'v1', nickname: '지호', instrument: 'vocal', timestamp: 1 }
    store.patch('requests', (r) => ({ perform: { ...r.perform, pendingRequests: [request], notice: request } }))
    renderRoom(true)
    expect(screen.getByText('지호님이 보컬 연주를 요청했어요')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '알림 닫기' }))
    expect(spies.dismissRequestNotice).toHaveBeenCalledTimes(1)
    expect(scrollIntoView).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '요청 보기' }))
    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByRole('banner'))
    expect(spies.dismissRequestNotice).toHaveBeenCalledTimes(2)
    // 알림이 지워지면(스토어) 사라진다
    act(() => store.patch('requests', (r) => ({ perform: { ...r.perform, notice: null } })))
    expect(screen.queryByText('지호님이 보컬 연주를 요청했어요')).toBeNull()
  })

  it('녹음 목록 버튼이 녹음 목록 대화상자를 연다', async () => {
    store.patch('recording', { recordings: [{ id: 'r1' }, { id: 'r2' }] as never })
    renderRoom()
    fireEvent.click(screen.getByRole('button', { name: '녹음 목록 (2)' }))
    const list = await screen.findByRole('dialog', { name: '녹음 목록' })
    expect(within(list).getByText('2개')).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: '첫 녹음 삭제' }))
    expect(spies.deleteRecording).toHaveBeenCalledWith('r1')
    fireEvent.click(within(list).getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('방장이 아니면 방 설정·요청 버튼·내리기 거절 안내가 없다', async () => {
    store.patch('requests', (r) => ({ hostActionError: '관람자로 내리지 못했습니다', perform: { ...r.perform, pendingRequests: [{ oderId: 'v1', nickname: '지호', instrument: 'vocal', timestamp: 1 }] } }))
    // 요청 팝업 조각을 먼저 받아 둔다(방장 화면)
    renderRoom(true)
    await screen.findByRole('button', { name: '참여 요청 1' })
    cleanup()
    renderRoom(false)
    expect(screen.queryByRole('button', { name: '방 설정' })).toBeNull()
    expect(screen.queryByRole('button', { name: /참여 요청/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /메뉴/ })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('지호님이 보컬 연주를 요청했어요')).toBeNull()
  })

  it('방장: 방 설정이 설정 창을 열고, 참여 요청 버튼이 뜨며, 내리기 거절 안내를 닫을 수 있다', async () => {
    store.patch('requests', (r) => ({ hostActionError: '관람자로 내리지 못했습니다', perform: { ...r.perform, pendingRequests: [{ oderId: 'v1', nickname: '지호', instrument: 'vocal', timestamp: 1 }] } }))
    renderRoom(true)
    fireEvent.click(screen.getByRole('button', { name: '방 설정' }))
    expect(hooks.openRoomSettings).toHaveBeenCalledTimes(1)
    fireEvent.click(await screen.findByRole('button', { name: '참여 요청 1' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '참여 요청' })).getByRole('button', { name: '받기' }))
    expect(spies.approveRequest).toHaveBeenCalledWith('v1')
    expect(screen.getByRole('alert').textContent).toContain('관람자로 내리지 못했습니다')
    fireEvent.click(screen.getByRole('button', { name: '안내 닫기' }))
    expect(spies.dismissHostActionError).toHaveBeenCalledTimes(1)
  })

  it('방장: 요청 알림은 정해진 시간 뒤 스스로 닫히고, 새 요청이 오면 그때부터 다시 센다 (#272 재리뷰 R-1)', () => {
    vi.useFakeTimers()
    const request = (oderId: string) => ({ oderId, nickname: '지호', instrument: 'vocal', timestamp: 1 })
    const notify = (oderId: string) => store.patch('requests', (r) => ({ perform: { ...r.perform, notice: request(oderId) } }))
    notify('v1')
    renderRoom(true)
    act(() => void vi.advanceTimersByTime(REQUEST_NOTICE_MS - 1000))
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()
    // 그 사이 다른 요청이 오면 처음부터 다시 센다
    act(() => notify('v2'))
    act(() => void vi.advanceTimersByTime(REQUEST_NOTICE_MS - 1))
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()
    act(() => void vi.advanceTimersByTime(1))
    expect(spies.dismissRequestNotice).toHaveBeenCalledTimes(1)
    // 알림이 지워진 뒤에는 더 부르지 않는다
    act(() => store.patch('requests', (r) => ({ perform: { ...r.perform, notice: null } })))
    act(() => void vi.advanceTimersByTime(REQUEST_NOTICE_MS * 2))
    expect(spies.dismissRequestNotice).toHaveBeenCalledTimes(1)
  })

  it('방장: 마우스나 포커스가 알림에 있는 동안은 닫히지 않고, 떠나면 처음부터 다시 센다 (#273 리뷰 L-1)', () => {
    vi.useFakeTimers()
    store.patch('requests', (r) => ({ perform: { ...r.perform, notice: { oderId: 'v1', nickname: '지호', instrument: 'vocal', timestamp: 1 } } }))
    renderRoom(true)
    const notice = screen.getByTestId('request-notice')
    const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
    pass(REQUEST_NOTICE_MS - 1)
    fireEvent.mouseEnter(notice)
    pass(REQUEST_NOTICE_MS * 3)
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()
    fireEvent.mouseLeave(notice)
    pass(REQUEST_NOTICE_MS - 1)
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()

    // 키보드 포커스: 알림 안의 버튼 사이를 옮기는 동안에도 잡혀 있다
    const view = screen.getByRole('button', { name: '요청 보기' })
    const close = screen.getByRole('button', { name: '알림 닫기' })
    fireEvent.focus(view)
    pass(REQUEST_NOTICE_MS * 2)
    fireEvent.blur(view, { relatedTarget: close })
    fireEvent.focus(close)
    pass(REQUEST_NOTICE_MS * 2)
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()
    // 포커스가 알림 밖으로 나가면 그때부터 센다
    fireEvent.blur(close, { relatedTarget: screen.getByRole('button', { name: '나가기' }) })
    pass(REQUEST_NOTICE_MS - 1)
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()
    pass(1)
    expect(spies.dismissRequestNotice).toHaveBeenCalledTimes(1)
  })

  it('방장: 대화상자가 열려 알림이 가려져 있는 동안은 닫히지 않고, 대화상자를 닫으면 그때부터 센다 (#273 리뷰 L-1)', async () => {
    store.patch('requests', (r) => ({ perform: { ...r.perform, notice: { oderId: 'v1', nickname: '지호', instrument: 'vocal', timestamp: 1 } } }))
    renderRoom(true)
    fireEvent.click(screen.getByRole('button', { name: '방 정보' }))
    const info = await screen.findByRole('dialog', { name: '방 정보' })
    vi.useFakeTimers()
    const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
    pass(REQUEST_NOTICE_MS * 3)
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()
    fireEvent.click(within(info).getByRole('button', { name: '닫기' }))
    pass(REQUEST_NOTICE_MS - 1)
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()
    pass(1)
    expect(spies.dismissRequestNotice).toHaveBeenCalledTimes(1)
  })

  it('방장이 아니면 요청 알림을 그리지도, 스스로 닫지도 않는다', () => {
    vi.useFakeTimers()
    store.patch('requests', (r) => ({ perform: { ...r.perform, notice: { oderId: 'v1', nickname: '지호', instrument: 'vocal', timestamp: 1 } } }))
    renderRoom(false)
    expect(screen.queryByText('지호님이 보컬 연주를 요청했어요')).toBeNull()
    act(() => void vi.advanceTimersByTime(REQUEST_NOTICE_MS * 2))
    expect(spies.dismissRequestNotice).not.toHaveBeenCalled()
  })

  it('설정 창은 폼이 열림 상태일 때 그린다', async () => {
    hooks.showRoomSettings = true
    renderRoom(true)
    expect(await screen.findByRole('dialog', { name: '합주실 설정' })).toBeTruthy()
  })

  it('화면 어디든 누르면 막혀 있던 소리 재생을 푼다', () => {
    renderRoom()
    expect(spies.resumeAllAudioContexts).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('heading', { level: 1, name: '금요일 잼' }))
    expect(spies.resumeAllAudioContexts).toHaveBeenCalledTimes(1)
  })

  it('채팅: 보내면 명령이 나가고 입력칸이 비워진다', () => {
    renderRoom()
    const input = screen.getByRole('textbox', { name: '메시지' }) as HTMLInputElement
    expect(input.placeholder).toBe('수아(으)로 메시지 입력')
    fireEvent.change(input, { target: { value: '안녕하세요' } })
    fireEvent.click(screen.getByRole('button', { name: '전송' }))
    expect(spies.sendChatMessage).toHaveBeenCalledWith('안녕하세요')
    expect(input.value).toBe('')
  })

  describe('채팅 입력창 대신 로그인 안내를 보이는 조건 (P2-14c)', () => {
    const composer = () => screen.queryByRole('textbox', { name: '메시지' })
    const prompt = () => within(screen.getByRole('complementary', { name: '채팅' })).queryByRole('note')

    it('로그인하지 않았으면 안내와 로그인 링크', () => {
      hooks.auth = { user: null, loading: false }
      renderRoom()
      expect(composer()).toBeNull()
      expect(prompt()!.textContent).toContain('로그인하면 채팅할 수 있어요')
      expect(screen.getByRole('link', { name: '로그인' }).getAttribute('href')).toBe('/auth')
    })

    it('세션 복원 중에는 입력창을 그대로 둔다(안내가 깜박이지 않게)', () => {
      hooks.auth = { user: null, loading: true }
      renderRoom()
      expect(composer()).toBeTruthy()
      expect(prompt()).toBeNull()
    })

    it('로그인했어도 서버가 익명 채팅으로 거절했으면 안내', () => {
      renderRoom()
      expect(composer()).toBeTruthy()
      act(() => store.patch('local', { chatLoginRequired: true }))
      expect(composer()).toBeNull()
      expect(prompt()).toBeTruthy()
    })
  })
})
