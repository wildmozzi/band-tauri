// @vitest-environment jsdom
// 지연 조각을 받지 못해도 방 화면은 그대로 돌고, 그 자리에 다시 시도할 수 있는 안내만 보인다(#272 리뷰 H-1)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { RoomRuntimeContext, type RoomActions } from '../../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../../state/roomSessionStore'
import type { DetailRoom } from '../../roomDetailModel'

const h = vi.hoisted(() => ({ fail: true, loads: { info: 0, menu: 0, requests: 0, settings: 0, recordings: 0 } }))
const chunkError = () => new Error('Failed to fetch dynamically imported module')
vi.mock('../../../auth', () => ({ useAuth: () => ({ user: { id: 'user-1' }, loading: false }) }))
vi.mock('../../hooks/useRoomSettingsForm', () => ({ useRoomSettingsForm: () => ({ showRoomSettings: false, openRoomSettings: vi.fn() }) }))
vi.mock('../../hooks/useRoomHostActions', () => ({ useRoomHostActions: () => ({ handleSyncParticipants: vi.fn(), handleDeleteRoom: vi.fn() }) }))
vi.mock('../ReconnectBanner', () => ({ ReconnectBanner: () => null }))
vi.mock('./lazyImports', () => ({
  importRoomInfoModal: async () => {
    h.loads.info++
    if (h.fail) throw chunkError()
    return { RoomInfoModal: () => <div role="dialog" aria-label="방 정보" /> }
  },
  importRequestsPopover: async () => {
    h.loads.requests++
    if (h.fail) throw chunkError()
    return { RequestsPopover: () => <button type="button">참여 요청 1</button> }
  },
  // 레벨 막대 조각(P2-32)은 레벨이 올 때만 받는다 — 이 시험들에서는 오지 않는다
  importPerformerLevelMeter: async () => ({ PerformerLevelMeter: () => null }),
  // VU 바늘(장식)은 이 시험들이 보지 않는다
  importVuMeter: async () => ({ VuMeter: () => null }),
  importPerformerMenu: async () => {
    h.loads.menu++
    if (h.fail) throw chunkError()
    return { PerformerMenu: ({ name }: { name: string }) => <button type="button">{name} 메뉴</button> }
  },
  importRoomSettingsModal: async () => {
    h.loads.settings++
    if (h.fail) throw chunkError()
    return { RoomSettingsModal: () => null }
  },
  importRecordingsModal: async () => {
    h.loads.recordings++
    if (h.fail) throw chunkError()
    return { RecordingsModal: () => null }
  },
}))

import { SpectatorRoom } from './SpectatorRoom'

const ROOM: DetailRoom = {
  id: 'room-1', title: '금요일 잼', description: null, host_id: 'host-1', max_participants: 8, current_participants: 2,
  status: 'open', genre: '블루스', tags: [], free_join: true, instrument_slots: [],
}
const nothing = () => {}
const actions = new Proxy({} as Record<string, () => void>, { get: () => nothing }) as unknown as RoomActions
let store: RoomSessionStore
const renderRoom = (isHost: boolean) =>
  render(
    <MemoryRouter>
      <RoomRuntimeContext.Provider value={{ store, actions }}>
        <SpectatorRoom room={ROOM} hostNickname="도윤" isHost={isHost} onLeave={nothing} />
      </RoomRuntimeContext.Provider>
    </MemoryRouter>,
  )
const roomIsAlive = () => {
  expect(screen.getByRole('heading', { level: 1, name: '금요일 잼' })).toBeTruthy()
  expect(screen.getByRole('region', { name: '합주 방송' })).toBeTruthy()
  expect((screen.getByRole('textbox', { name: '메시지' }) as HTMLInputElement).value).toBe('쓰던 글')
}

beforeEach(() => {
  h.fail = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
  store = new RoomSessionStore(initialRoomState())
  store.patch('connection', { clientId: 'me', nickname: '수아', peers: ['doyun', 'seoyeon'] })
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
  vi.restoreAllMocks()
})

describe('지연 조각 받기 실패 (#272 리뷰 H-1)', () => {
  it('방 정보 조각을 못 받으면 방 화면은 그대로이고 안내가 뜬다 — 닫을 수 있고, 다시 시도하면 대화상자가 열린다', async () => {
    renderRoom(false)
    fireEvent.change(screen.getByRole('textbox', { name: '메시지' }), { target: { value: '쓰던 글' } })
    fireEvent.click(screen.getByRole('button', { name: '방 정보' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('방 정보를 불러오지 못했습니다')
    roomIsAlive()

    // 닫으면 안내가 사라지고, 다시 누르면 다시 받는다(실패를 기억하지 않는다)
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(screen.queryByRole('alert')).toBeNull()
    const before = h.loads.info
    fireEvent.click(screen.getByRole('button', { name: '방 정보' }))
    await screen.findByRole('alert')
    expect(h.loads.info).toBeGreaterThan(before)

    h.fail = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('dialog', { name: '방 정보' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    roomIsAlive()
  })

  it('방장 도구(참여 요청 팝업·연주자 메뉴)를 못 받아도 방장 화면이 뜨고, 그 자리의 다시 시도로 회복한다', async () => {
    renderRoom(true)
    fireEvent.change(screen.getByRole('textbox', { name: '메시지' }), { target: { value: '쓰던 글' } })
    const retryRequests = await screen.findByRole('button', { name: '참여 요청을 불러오지 못했습니다. 다시 시도' })
    const retryMenu = await screen.findByRole('button', { name: '서연 메뉴를 불러오지 못했습니다. 다시 시도' })
    roomIsAlive()
    expect(screen.getByRole('button', { name: '방 설정' })).toBeTruthy()

    h.fail = false
    fireEvent.click(retryRequests)
    expect(await screen.findByRole('button', { name: '참여 요청 1' })).toBeTruthy()
    fireEvent.click(retryMenu)
    expect(await screen.findByRole('button', { name: '서연 메뉴' })).toBeTruthy()
    roomIsAlive()
  })
})
