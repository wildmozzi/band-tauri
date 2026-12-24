// @vitest-environment jsdom
// 앱 틀 오류 안내 아래의 세션 조작(#343 재리뷰 L-c): 방에 있을 때만 음소거·(연주 중) 마이크·나가기
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RoomRuntimeContext, type RoomActions } from '../state/roomHooks'
import { RoomSessionStore, initialRoomState } from '../state/roomSessionStore'
import { SessionRescue } from './SessionRescue'

const spies = { leaveRoom: vi.fn(), toggleMasterMute: vi.fn(), toggleInputMuted: vi.fn() }
const actions = spies as unknown as RoomActions

const show = (store: RoomSessionStore) =>
  render(
    <RoomRuntimeContext.Provider value={{ store, actions }}>
      <SessionRescue />
    </RoomRuntimeContext.Provider>,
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
