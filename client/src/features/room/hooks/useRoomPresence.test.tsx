// @vitest-environment jsdom
// 합주실 화면의 입장·이탈 수명주기와 미니 플레이어 켜고 끄기 (StrictMode 이중 실행 포함)
import { StrictMode } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DetailRoom } from '../roomDetailModel'

const auth = vi.hoisted(() => ({ value: { user: null as { id: string } | null, loading: false } }))
vi.mock('../../auth', () => ({ useAuth: () => auth.value }))
vi.mock('../../rooms', () => ({ recallRoomPassword: () => null }))

/** roomHooks 대신: 작은 상태 + RoomProvider와 같은 뜻의 명령 */
const s = vi.hoisted(() => ({ currentRoomId: null as string | null, roomJoined: false, mini: false, calls: [] as string[] }))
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
  const ensureSignaling = () => {}
  const enterMiniPlayerMode = () => { if (s.currentRoomId) s.mini = true }
  const clearMiniPlayerMode = () => { s.mini = false }
  return {
    useRoomConnection: () => ({ signalStatus: 'connected', joinRoom, leaveRoom, ensureSignaling, roomJoined: s.roomJoined, currentRoomId: s.currentRoomId }),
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
  Object.assign(s, { currentRoomId: 'r1', roomJoined: true, mini: true, calls: [] }) // 미니 플레이어 상태에서 시작
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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

  it('방이 없어졌으면 한 번 떠나고 미니 플레이어를 남기지 않는다', () => {
    const { rerender, unmount } = mount(strict)
    act(() => rerender({ id: 'r1', notFound: true }))
    rerender({ id: 'r1', notFound: true })
    unmount()
    expect(s.calls).toEqual(['leave r1'])
    expect(s.mini).toBe(false)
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
