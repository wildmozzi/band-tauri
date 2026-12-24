// @vitest-environment jsdom
// 앱 틀 오류 안내 아래의 세션 조작(#343 재리뷰 L-c): 방에 있을 때만 음소거·(연주 중) 마이크·나가기
import { Component, useEffect, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom'
import { RoomRuntimeContext, type RoomActions } from '../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../state/roomSessionStore'
import { SessionRescue } from './SessionRescue'

const spies = { leaveRoom: vi.fn(), toggleMasterMute: vi.fn(), toggleInputMuted: vi.fn(), joinRoom: vi.fn() }
const actions = spies as unknown as RoomActions

const show = (store: RoomSessionStore) =>
  render(
    <MemoryRouter initialEntries={['/rooms/room-1']}>
      <RoomRuntimeContext.Provider value={{ store, actions }}>
        <SessionRescue />
      </RoomRuntimeContext.Provider>
    </MemoryRouter>,
  )

function inRoom(performing: boolean) {
  const s = new RoomSessionStore(initialRoomState())
  s.patch('connection', { clientId: 'me', currentRoomId: 'room-1' })
  if (performing) s.update({ perform: { ...initialRoomState().perform, phase: 'running', instrument: 'guitar', sessionId: 'me' } })
  return s
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('SessionRescue', () => {
  it('방에 없으면 아무것도 그리지 않는다', () => {
    const { container } = show(new RoomSessionStore(initialRoomState()))
    expect(container.innerHTML).toBe('')
  })

  it('관람 중: 음소거와 합주실 나가기 — 세션 명령을 그대로 부른다', () => {
    show(inRoom(false))
    expect(screen.getByRole('region', { name: '합주실 연결' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /마이크/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '음소거' }))
    expect(spies.toggleMasterMute).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '합주실 나가기' }))
    expect(spies.leaveRoom).toHaveBeenCalledTimes(1)
  })

  it('연주 중: 마이크 음소거도 있다. 음소거 상태는 버튼 이름으로 보인다', () => {
    const store = inRoom(true)
    store.patch('mixer', { masterMuted: true })
    show(store)
    expect(screen.getByRole('button', { name: '음소거 해제' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '마이크 음소거' }))
    expect(spies.toggleInputMuted).toHaveBeenCalledTimes(1)
  })
})

describe('나간 뒤 다시 시도 (#356 리뷰 M-1)', () => {
  const h = { throws: false }
  /** 합주실 화면 대역: 붙을 때 그 방에 입장한다(RoomDetail의 useRoomPresence처럼) */
  function RoomScreen() {
    const { id } = useParams()
    useEffect(() => {
      spies.joinRoom(id)
    }, [id])
    return <p>합주실 화면</p>
  }
  /** 라우트 밖 겹 대역(머리글 등) — 던지면 앱 틀 경계가 잡는다 */
  function Chrome() {
    if (h.throws) throw new Error('머리글 오류')
    return null
  }
  /** 앱 틀 경계 대역(app/AppErrorBoundary의 frame): 안내 + 다시 시도 + 세션 조작. 다시 시도는 하위 트리를 새로 붙인다 */
  class Frame extends Component<{ children: ReactNode }, { error: boolean }> {
    state = { error: false }
    static getDerivedStateFromError() {
      return { error: true }
    }
    render() {
      if (!this.state.error) return this.props.children
      return (
        <>
          <button onClick={() => this.setState({ error: false })}>다시 시도</button>
          <SessionRescue />
        </>
      )
    }
  }

  it('안내에서 합주실 나가기를 누르면 목록으로 옮긴다 — 다시 시도해도 합주실 화면이 붙지 않아 방에 다시 들어가지 않는다', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const store = inRoom(false)
    // 나가면 세션이 방을 비운다(JoinLifecycle.leave)
    spies.leaveRoom.mockImplementation(() => store.patch('connection', { currentRoomId: null }))
    const tree = () => (
      <MemoryRouter initialEntries={['/rooms/room-1']}>
        <RoomRuntimeContext.Provider value={{ store, actions }}>
          <Frame>
            <Chrome />
            <Routes>
              <Route path="/rooms" element={<p>합주실 목록</p>} />
              <Route path="/rooms/:id" element={<RoomScreen />} />
            </Routes>
          </Frame>
        </RoomRuntimeContext.Provider>
      </MemoryRouter>
    )
    const view = render(tree())
    expect(spies.joinRoom).toHaveBeenCalledTimes(1)

    h.throws = true
    view.rerender(tree())
    fireEvent.click(screen.getByRole('button', { name: '합주실 나가기' }))
    expect(spies.leaveRoom).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('region', { name: '합주실 연결' })).toBeNull()

    h.throws = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByText('합주실 목록')).toBeTruthy()
    expect(screen.queryByText('합주실 화면')).toBeNull()
    expect(spies.joinRoom).toHaveBeenCalledTimes(1)
    error.mockRestore()
    spies.leaveRoom.mockReset()
  })
})
