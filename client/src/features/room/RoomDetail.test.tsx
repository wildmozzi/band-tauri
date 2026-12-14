// @vitest-environment jsdom
// 합주실 입구의 "불러오지 못함" 화면: 다시 시도는 다시 불러오고, 목록으로는 목록으로 간다(#273 리뷰 L-5)
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { RoomRuntimeContext, type RoomActions } from './state/roomHooks'
import { RoomSessionStore, initialRoomState } from './state/roomSessionStore'

const h = vi.hoisted(() => ({ retry: vi.fn(), data: { room: null, loading: false, hostNickname: null, loadError: true, notFound: false } as Record<string, unknown> }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: null, loading: false }) }))
vi.mock('./hooks/useRoomDetailData', () => ({ useRoomDetailData: () => ({ ...h.data, retry: h.retry }) }))
vi.mock('./hooks/useRoomPresence', () => ({ useRoomPresence: () => {} }))
vi.mock('./components/desktop/desktopRoomLoader', () => ({ DesktopRoom: () => null }))
vi.mock('./components/spectator/SpectatorRoom', () => ({ SpectatorRoom: () => null }))

import { RoomDetail } from './RoomDetail'

const leaveRoom = vi.fn()
const nothing = () => {}
const actions = new Proxy({ leaveRoom } as Record<string, () => void>, { get: (target, key: string) => target[key] ?? nothing }) as unknown as RoomActions

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const renderDetail = () =>
  render(
    <MemoryRouter initialEntries={['/rooms/room-1']}>
      <RoomRuntimeContext.Provider value={{ store: new RoomSessionStore(initialRoomState()), actions }}>
        <Routes>
          <Route path="/rooms/:roomId" element={<RoomDetail />} />
          <Route path="/rooms" element={<p>합주실 목록</p>} />
        </Routes>
      </RoomRuntimeContext.Provider>
      <Where />
    </MemoryRouter>,
  )

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  h.data = { room: null, loading: false, hostNickname: null, loadError: true, notFound: false }
})

describe('RoomDetail — 방 정보를 불러오지 못했을 때', () => {
  it('경고로 알리고, "다시 시도"는 다시 불러온다(화면은 그대로)', () => {
    renderDetail()
    expect(screen.getByRole('alert').textContent).toContain('합주실 정보를 불러오지 못했습니다')
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(h.retry).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('where').textContent).toBe('/rooms/room-1')
    expect(screen.queryByText('합주실 목록')).toBeNull()
  })

  it('"목록으로"는 다시 불러오지 않고 목록으로 간다', () => {
    renderDetail()
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }))
    expect(h.retry).not.toHaveBeenCalled()
    expect(screen.getByTestId('where').textContent).toBe('/rooms')
    expect(screen.getByText('합주실 목록')).toBeTruthy()
  })

  it('불러오는 중에는 기다리는 안내만, 실패가 아니면(방 없음 처리 중) 아무것도 그리지 않는다', () => {
    h.data = { ...h.data, loading: true }
    renderDetail()
    expect(screen.getByRole('status').textContent).toBe('합주실 정보를 불러오는 중…')
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    h.data = { ...h.data, loading: false, loadError: false }
    renderDetail()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
