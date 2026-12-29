// @vitest-environment jsdom
// 대화상자 조각을 입장 뒤에 미리 받는지. 받기는 늘 실패하게 둔다 — 실패는 기억하지 않으므로 받으려 할 때마다 센다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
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

import { DIALOG_PRELOAD_DELAY_MS, SpectatorRoom } from './SpectatorRoom'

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

describe('대화상자 조각 미리 받기 (#272 리뷰 L-2, 재리뷰 R-3)', () => {
  const dialogLoads = () => ({ info: h.loads.info, recordings: h.loads.recordings, settings: h.loads.settings })

  it('입장하고 정해진 시간이 지나면 방 정보·녹음 목록 조각을 받는다(방 설정은 방장만). 그 전에는 받지 않는다', async () => {
    vi.useFakeTimers()
    const before = dialogLoads()
    renderRoom(false)
    await vi.advanceTimersByTimeAsync(DIALOG_PRELOAD_DELAY_MS - 1)
    expect(dialogLoads()).toEqual(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(dialogLoads()).toEqual({ info: before.info + 1, recordings: before.recordings + 1, settings: before.settings })
    // 받기에 실패해도(h.fail) 조용하다 — 화면은 그대로
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: '금요일 잼' })).toBeTruthy()
  })

  it('방장은 방 설정 조각도 미리 받는다. 그 전에 화면을 떠나면 받지 않는다', async () => {
    vi.useFakeTimers()
    const before = dialogLoads()
    const { unmount } = renderRoom(true)
    await vi.advanceTimersByTimeAsync(DIALOG_PRELOAD_DELAY_MS)
    expect(dialogLoads()).toEqual({ info: before.info + 1, recordings: before.recordings + 1, settings: before.settings + 1 })
    unmount()

    const again = dialogLoads()
    renderRoom(true).unmount()
    await vi.advanceTimersByTimeAsync(DIALOG_PRELOAD_DELAY_MS * 2)
    expect(dialogLoads()).toEqual(again)
  })
})
