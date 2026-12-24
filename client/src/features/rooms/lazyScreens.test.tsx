// @vitest-environment jsdom
// 지연 조각(내 합주실·방 만들기): 로그인한 목록 화면에서 미리 받고, 받지 못해도 화면은 그대로 돌며 다시 시도할 수 있다.
// 받기에 성공한 조각은 기억되므로 시험마다 모듈을 새로 불러온다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import styles from './lazyScreens.module.css'

const h = vi.hoisted(() => ({ fail: true, user: { id: 'u1' } as { id: string } | null, loads: { myRooms: 0, createRoom: 0 } }))
const chunkError = () => new Error('Failed to fetch dynamically imported module')
const reloadApp = vi.hoisted(() => vi.fn())
vi.mock('../../native/reloadApp', () => ({ reloadApp }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('./queries', () => ({ useRoomsQuery: () => ({ data: [], isLoading: false, isError: false, error: null, refetch: async () => {} }), useRoomOccupancyQuery: () => ({ data: undefined, isError: false }) }))
vi.mock('./lazyImports', () => ({
  importMyRooms: async () => {
    h.loads.myRooms++
    if (h.fail) throw chunkError()
    return { MyRooms: () => <div role="dialog" aria-label="내가 만든 합주실" /> }
  },
  importCreateRoom: async () => {
    h.loads.createRoom++
    if (h.fail) throw chunkError()
    return { CreateRoom: () => <h1>새 합주실 만들기</h1> }
  },
}))

let Rooms: typeof import('./Rooms').Rooms
let CreateRoom: typeof import('./lazyScreens').CreateRoom
let DELAY: number

const showRooms = () =>
  render(
    <MemoryRouter>
      <Rooms />
    </MemoryRouter>,
  )
const button = (name: string) => screen.getByRole('button', { name })

beforeEach(async () => {
  vi.resetModules()
  ;({ Rooms, SCREEN_PRELOAD_DELAY_MS: DELAY } = await import('./Rooms'))
  ;({ CreateRoom } = await import('./lazyScreens'))
  h.fail = true
  h.user = { id: 'u1' }
  h.loads = { myRooms: 0, createRoom: 0 }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  reloadApp.mockClear()
})

describe('미리 받기', () => {
  it('로그인한 목록 화면이 뜨고 정해진 시간이 지나면 두 조각을 받는다. 실패해도 조용하다', async () => {
    vi.useFakeTimers()
    showRooms()
    await act(() => vi.advanceTimersByTimeAsync(DELAY - 1))
    expect(h.loads).toEqual({ myRooms: 0, createRoom: 0 })
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(h.loads).toEqual({ myRooms: 1, createRoom: 1 })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: '합주실 찾기' })).toBeTruthy()
  })

  it('로그인 전이거나 그 전에 화면을 떠나면 받지 않는다', async () => {
    vi.useFakeTimers()
    h.user = null
    showRooms()
    await act(() => vi.advanceTimersByTimeAsync(DELAY * 2))
    h.user = { id: 'u1' }
    cleanup()
    showRooms().unmount()
    await act(() => vi.advanceTimersByTimeAsync(DELAY * 2))
    expect(h.loads).toEqual({ myRooms: 0, createRoom: 0 })
  })
})

describe('받기 실패', () => {
  it('내 합주실: 목록은 그대로이고 안내가 뜬다 — 닫을 수 있고, 다시 시도하면 열린다', async () => {
    showRooms()
    fireEvent.click(button('내 합주실'))
    expect((await screen.findByRole('alert')).textContent).toContain('내 합주실을 불러오지 못했습니다.')
    expect(screen.getByRole('heading', { level: 1, name: '합주실 찾기' })).toBeTruthy()
    fireEvent.click(button('닫기'))
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.click(button('내 합주실'))
    await screen.findByRole('alert')
    h.fail = false
    fireEvent.click(button('다시 시도'))
    expect(await screen.findByRole('dialog', { name: '내가 만든 합주실' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('방 만들기: 그 자리에 안내가 뜨고(닫기는 없다), 다시 시도하면 화면이 열린다', async () => {
    render(<CreateRoom />)
    expect((await screen.findByRole('alert')).textContent).toContain('방 만들기 화면을 불러오지 못했습니다.')
    expect(screen.queryByRole('button', { name: '닫기' })).toBeNull()
    h.fail = false
    fireEvent.click(button('다시 시도'))
    expect(await screen.findByRole('heading', { name: '새 합주실 만들기' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('거듭 실패', () => {
  it.each([
    ['내 합주실', () => { showRooms(); fireEvent.click(button('내 합주실')) }],
    ['방 만들기', () => { render(<CreateRoom />) }],
  ])('%s: 처음에는 다시 시도만, 또 실패하면 새로고침도 준다', async (_name, open) => {
    open()
    await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: '새로고침' })).toBeNull()
    fireEvent.click(button('다시 시도'))
    fireEvent.click(await screen.findByRole('button', { name: '새로고침' }))
    expect(reloadApp).toHaveBeenCalledTimes(1)
    expect(button('다시 시도')).toBeTruthy()
  })
})

describe('받는 동안', () => {
  it('내 합주실은 목록 위에, 방 만들기는 화면 자리에 받는 중임을 알리고, 다 받으면 사라진다', async () => {
    h.fail = false
    showRooms()
    fireEvent.click(button('내 합주실'))
    expect(screen.getByText('내 합주실을 불러오는 중...').closest('[role="status"]')!.classList.contains(styles.delayed)).toBe(true)
    expect(await screen.findByRole('dialog', { name: '내가 만든 합주실' })).toBeTruthy()
    expect(screen.queryByText('내 합주실을 불러오는 중...')).toBeNull()
    cleanup()

    render(<CreateRoom />)
    expect(screen.getByRole('status').textContent).toBe('불러오는 중...')
    expect(screen.getByRole('status').classList.contains(styles.delayed)).toBe(true)
    expect(await screen.findByRole('heading', { name: '새 합주실 만들기' })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })
})
