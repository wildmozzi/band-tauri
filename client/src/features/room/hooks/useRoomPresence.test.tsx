// @vitest-environment jsdom
// 합주실 화면의 입장·이탈 수명주기와 미니 플레이어 켜고 끄기 (StrictMode 이중 실행 포함)
import { StrictMode, useLayoutEffect } from 'react'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DetailRoom } from '../roomDetailModel'

const auth = vi.hoisted(() => ({ value: { user: null as { id: string } | null, loading: false } }))
const navigate = vi.hoisted(() => vi.fn())
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }))
vi.mock('../../auth', () => ({ useAuth: () => auth.value }))
vi.mock('../../rooms', () => ({ recallRoomPassword: () => null }))

/** roomHooks 대신: 작은 상태 + RoomProvider와 같은 뜻의 명령 */
const s = vi.hoisted(() => ({ currentRoomId: null as string | null, roomJoined: false, mini: false, calls: [] as string[], serverHasRoom: false }))
vi.mock('../state/roomHooks', () => {
  const joinRoom = (id: string) => {
    s.calls.push(`join ${id}`)
    s.currentRoomId = id
    s.roomJoined = false
  }
  const leaveRoom = () => {
    if (s.currentRoomId === null) return
    s.calls.push(`leave ${s.currentRoomId}`)
    s.currentRoomId = null
    s.roomJoined = false
    s.mini = false
  }
  /** RoomProvider: join을 다시 보내 서버 답으로 정한다 — 여기서는 serverHasRoom이 그 답(room-state / room-not-found) */
  const confirmRoomGone = (id: string) => {
    if (s.currentRoomId !== id) return
    s.calls.push(`confirm ${id}`)
    if (!s.serverHasRoom) leaveRoom()
  }
  const ensureSignaling = () => {}
  const enterMiniPlayerMode = () => { if (s.currentRoomId) s.mini = true }
  const clearMiniPlayerMode = () => { s.mini = false }
  return {
    useRoomConnection: () => ({ signalStatus: 'connected', joinRoom, leaveRoom, confirmRoomGone, ensureSignaling, roomJoined: s.roomJoined, currentRoomId: s.currentRoomId }),
    useMiniPlayer: () => ({ enterMiniPlayerMode, clearMiniPlayerMode }),
  }
})

import { useRoomPresence } from './useRoomPresence'

const room = (id: string) => ({ id, host_id: 'h' }) as unknown as DetailRoom

function mount(strict: boolean, id = 'r1', notFound = false) {
  return renderHook(({ id: roomId, notFound: nf }) => useRoomPresence(roomId, room(roomId), nf), {
    initialProps: { id, notFound },
    wrapper: strict ? StrictMode : undefined,
  })
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  auth.value = { user: null, loading: false }
  Object.assign(s, { currentRoomId: 'r1', roomJoined: true, mini: true, calls: [], serverHasRoom: false }) // 미니 플레이어 상태에서 시작
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  navigate.mockClear()
})

describe.each([['일반', false], ['StrictMode', true]] as const)('useRoomPresence (%s)', (_name, strict) => {
  it('돌아올 때마다 끄고 나갈 때마다 켠다 — 다시 입장·퇴장하지 않는다', () => {
    for (let i = 0; i < 3; i++) {
      const { unmount } = mount(strict)
      expect(s.mini).toBe(false)
      unmount()
      expect(s.mini).toBe(true)
    }
    expect(s.calls).toEqual([])
  })

  it('인증 확인 중에 돌아와도 바로 끈다', () => {
    auth.value = { user: null, loading: true }
    mount(strict)
    expect(s.mini).toBe(false)
  })

  it('화면을 그리기 전에 끈다 (겹쳐 보이는 프레임이 없다)', () => {
    let atPaint: boolean | null = null
    function Screen() {
      useRoomPresence('r1', room('r1'))
      return null
    }
    /** 부모의 layout effect: 자식 layout effect 뒤, 그리기 전 */
    function Probe() {
      useLayoutEffect(() => { atPaint = s.mini })
      return <Screen />
    }
    render(strict ? <StrictMode><Probe /></StrictMode> : <Probe />)
    expect(atPaint).toBe(false)
    expect(s.mini).toBe(false)
  })

  it('인증 확인 중에 다른 방을 열어도 듣던 방을 바로 떠나고 끈다 (입장은 확인 뒤)', () => {
    auth.value = { user: null, loading: true }
    const { rerender } = mount(strict, 'r2')
    expect(s.mini).toBe(false)
    expect(s.calls).toEqual(['leave r1'])
    auth.value = { user: null, loading: false }
    act(() => rerender({ id: 'r2', notFound: false }))
    expect(s.calls[1]).toBe('join r2')
    expect(s.mini).toBe(false)
  })

  it('같은 화면에서 방 A→B→A로 바뀌어도 끝에 켜져 있지 않다', () => {
    const { rerender } = mount(strict)
    for (const id of ['r2', 'r1', 'r2', 'r1']) act(() => rerender({ id, notFound: false }))
    expect(s.currentRoomId).toBe('r1')
    expect(s.mini).toBe(false)
  })

  it('로그아웃·계정 전환이면 합주실 화면을 떠난다. 로그인(익명 → 사용자)은 그대로', () => {
    const { rerender } = mount(strict)
    auth.value = { user: { id: 'u1' }, loading: false }
    act(() => rerender({ id: 'r1', notFound: false }))
    expect(navigate).not.toHaveBeenCalled()
    auth.value = { user: null, loading: false }
    act(() => rerender({ id: 'r1', notFound: false }))
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(navigate).toHaveBeenCalledWith('/', { replace: true })
  })

  it('방이 없어졌다고 조회되면 서버에 묻고, 서버도 없다고 하면 한 번 떠나 미니 플레이어를 남기지 않는다', () => {
    const { rerender, unmount } = mount(strict)
    act(() => rerender({ id: 'r1', notFound: true }))
    rerender({ id: 'r1', notFound: true })
    unmount()
    expect(s.calls).toEqual(['confirm r1', 'leave r1'])
    expect(s.mini).toBe(false)
  })

  it('조회는 없다는데 서버가 방이 있다고 하면(P2-34 ①) 세션을 끝내지 않고 미니 플레이어로 남는다', () => {
    s.serverHasRoom = true
    const { rerender, unmount } = mount(strict)
    act(() => rerender({ id: 'r1', notFound: true }))
    unmount()
    expect(s.calls.filter((c) => c.startsWith('leave'))).toEqual([])
    expect(s.calls).toContain('confirm r1')
    expect(s.currentRoomId).toBe('r1')
    expect(s.mini).toBe(true)
  })

  it('열려던 다른 방이 없어진 방이어도 듣던 방은 한 번만 떠난다', () => {
    mount(strict, 'r2', true)
    expect(s.calls.filter((c) => c === 'leave r1')).toHaveLength(1)
  })
})

describe('useRoomPresence: 입장 전 이탈', () => {
  it('서버가 들여보내기 전에 나가면 미니 플레이어 대신 퇴장한다', () => {
    Object.assign(s, { currentRoomId: null, roomJoined: false, mini: false })
    const { unmount } = mount(false)
    expect(s.calls).toEqual(['join r1'])
    unmount()
    expect(s.calls).toEqual(['join r1', 'leave r1'])
    expect(s.mini).toBe(false)
  })

  it('미니 플레이어로 듣던 방과 다른 방에 들어가면 앞 방을 떠나고 새 방에 입장한다', () => {
    mount(false, 'r2')
    expect(s.calls).toEqual(['leave r1', 'join r2'])
    expect(s.mini).toBe(false)
  })
})
