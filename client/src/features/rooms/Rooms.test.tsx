// @vitest-environment jsdom
// 합주실 목록 화면이 잇는 것: 공개 방만·장르 고르기, 다시 시도, 로그인이 필요한 버튼, 방 코드 입장, 내 합주실 대화상자 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import type { DbRoom } from './roomModel'
import { Rooms } from './Rooms'

const dbRoom = (fields: Partial<DbRoom> & Pick<DbRoom, 'id' | 'title'>): DbRoom => ({
  description: null,
  host_id: 'host-1',
  max_participants: 6,
  current_participants: 1,
  status: 'open',
  genre: '록',
  tags: [],
  created_at: '2026-11-01T00:00:00.000Z',
  ...fields,
})
const ROOMS = [
  dbRoom({ id: 'room-rock', title: '금요일 밤 록 잼' }),
  dbRoom({ id: 'room-jazz', title: '재즈 스탠다드 세션', genre: '재즈' }),
  dbRoom({ id: 'room-private', title: '비공개 팝 합주', genre: '팝', is_private: true }),
]
const LOCKED = dbRoom({ id: 'room-locked', title: '잠긴 정기 합주', status: 'locked' })
const TAGGED = dbRoom({ id: 'room-tagged', title: '태그 많은 방', tags: ['초보환영', '경력자', '세션구함', '정기모임', '녹음가능'] })
const MINE = { id: 'room-mine' }

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  rooms: { data: undefined as unknown, isLoading: false, isError: false, error: null as unknown, refetch: vi.fn(async () => {}) },
  fetchMyRooms: vi.fn(async () => {}),
  deleteMyRoom: vi.fn(),
  patchMyRoom: vi.fn(),
  openEditor: vi.fn(),
  editingRoom: null as { id: string } | null,
  editorArgs: [] as unknown[],
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: state.user }) }))
vi.mock('./queries', () => ({ useRoomsQuery: () => state.rooms }))
vi.mock('./useMyRooms', () => ({
  useMyRooms: () => ({ myRooms: [], myRoomsLoading: false, myRoomsError: false, fetchMyRooms: state.fetchMyRooms, deleteMyRoom: state.deleteMyRoom, patchMyRoom: state.patchMyRoom }),
}))
vi.mock('./useRoomEditor', () => ({
  useRoomEditor: (...args: unknown[]) => {
    state.editorArgs = args
    return { editingRoom: state.editingRoom, openEditor: state.openEditor }
  },
}))
vi.mock('./MyRoomsModal', () => ({
  MyRoomsModal: (props: { onClose: () => void; onCreateRoom: () => void; onEnter: (roomId: string) => void; onEdit: (room: unknown) => void; onDelete: (roomId: string) => void; onRetry: () => void }) => (
    <div role="dialog" aria-label="내가 만든 합주실">
      <button onClick={props.onClose}>닫기</button>
      <button onClick={props.onCreateRoom}>대화상자에서 만들기</button>
      <button onClick={() => props.onEnter('room-mine')}>내 방 입장</button>
      <button onClick={() => props.onEdit(MINE)}>내 방 설정</button>
      <button onClick={() => props.onDelete('room-mine')}>내 방 삭제</button>
      <button onClick={props.onRetry}>내 방 다시 읽기</button>
    </div>
  ),
}))
vi.mock('./RoomEditModal', () => ({ RoomEditModal: ({ editor }: { editor: { editingRoom: { id: string } } }) => <div role="dialog" aria-label="방 편집">{editor.editingRoom.id}</div> }))

function Where() {
  const { pathname, state: from } = useLocation()
  return <span data-testid="where">{JSON.stringify({ pathname, state: from })}</span>
}
const show = () =>
  render(
    <MemoryRouter initialEntries={['/rooms']}>
      <Rooms />
      <Where />
    </MemoryRouter>,
  )
const where = () => JSON.parse(screen.getByTestId('where').textContent!) as { pathname: string; state: unknown }
const button = (name: string) => screen.getByRole('button', { name })
const titles = () => screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent)
const genre = (name: string) => within(screen.getByRole('group', { name: '장르' })).getByRole('button', { name })

beforeEach(() => {
  state.user = null
  state.rooms = { data: ROOMS, isLoading: false, isError: false, error: null, refetch: vi.fn(async () => {}) }
  state.fetchMyRooms.mockClear()
  state.deleteMyRoom.mockClear()
  state.openEditor.mockClear()
  state.editingRoom = null
})
afterEach(cleanup)

describe('목록', () => {
  it('공개 방만 보이고, 장르를 고르면 그 장르만 남는다 — 비공개 방은 그 장르를 골라도 없다', () => {
    show()
    expect(titles()).toEqual(['금요일 밤 록 잼', '재즈 스탠다드 세션'])
    expect(genre('전체').getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(genre('재즈'))
    expect(titles()).toEqual(['재즈 스탠다드 세션'])
    expect(genre('재즈').getAttribute('aria-pressed')).toBe('true')
    expect(genre('전체').getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(genre('팝'))
    expect(titles()).toEqual([])
    expect(screen.getByText('해당 장르의 합주실이 없습니다.')).toBeTruthy()

    fireEvent.click(genre('전체'))
    expect(titles()).toEqual(['금요일 밤 록 잼', '재즈 스탠다드 세션'])
  })

  it('방이 하나도 없으면 만들어 보라고 알린다', () => {
    state.rooms.data = []
    show()
    expect(screen.getByText('아직 생성된 합주실이 없습니다. 첫 번째 방을 만들어보세요!')).toBeTruthy()
  })

  it('불러오는 중에는 목록 대신 진행 안내를 보인다', () => {
    state.rooms = { ...state.rooms, data: undefined, isLoading: true }
    show()
    expect(screen.getByRole('status').textContent).toBe('방 목록을 불러오는 중...')
    expect(titles()).toEqual([])
  })

  it('한 번도 못 받고 실패하면 오류와 다시 시도 — 다시 시도가 목록을 다시 읽는다', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.rooms = { ...state.rooms, data: undefined, isError: true, error: new Error('offline') }
    show()
    expect(screen.getByRole('alert').textContent).toContain('합주실 목록을 불러오지 못했습니다.')
    fireEvent.click(button('다시 시도'))
    expect(state.rooms.refetch).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  it('받아 둔 목록이 있으면 다시 읽기에 실패해도 목록을 그대로 보인다', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.rooms = { ...state.rooms, isError: true, error: new Error('offline') }
    show()
    expect(titles()).toEqual(['금요일 밤 록 잼', '재즈 스탠다드 세션'])
    expect(screen.queryByRole('alert')).toBeNull()
    error.mockRestore()
  })
})

describe('들어가기', () => {
  it('방 이름을 누르면 그 방으로 간다', () => {
    show()
    fireEvent.click(screen.getByRole('link', { name: '재즈 스탠다드 세션' }))
    expect(where().pathname).toBe('/rooms/room-jazz')
  })

  it('방 코드로 목록에 없는 방에 들어간다', () => {
    show()
    fireEvent.change(screen.getByRole('textbox', { name: '방 코드 또는 초대 링크' }), { target: { value: 'aaaaaaaa-0000-4000-8000-000000000004' } })
    fireEvent.click(button('입장'))
    expect(where().pathname).toBe('/rooms/aaaaaaaa-0000-4000-8000-000000000004')
  })
})

describe('로그인 상태가 목록에 닿는다', () => {
  beforeEach(() => {
    state.rooms.data = [...ROOMS, LOCKED]
  })

  it('로그인 전: 잠긴 방은 로그인 화면으로 가며 돌아올 방을 넘기고, 로그인 안내가 보인다', () => {
    show()
    expect(screen.getByRole('link', { name: '로그인' }).getAttribute('href')).toBe('/auth')
    fireEvent.click(screen.getByRole('link', { name: '잠긴 정기 합주' }))
    expect(where()).toEqual({ pathname: '/auth', state: { from: '/rooms/room-locked' } })
  })

  it('로그인 후: 잠긴 방도 그 방으로 가고, 로그인 안내가 없다', () => {
    state.user = { id: 'u1' }
    show()
    expect(screen.queryByRole('link', { name: '로그인' })).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: '잠긴 정기 합주' }))
    expect(where()).toEqual({ pathname: '/rooms/room-locked', state: null })
  })
})

describe('태그 펼치기', () => {
  it('"+N"을 누르면 그 방의 숨은 태그가 보이고 방으로 들어가지 않는다, 다른 곳을 누르면 접힌다', () => {
    state.rooms.data = [...ROOMS, TAGGED]
    show()
    expect(screen.queryByText('녹음가능')).toBeNull()
    fireEvent.click(button('태그 2개 더 보기'))
    expect(screen.getByText('정기모임')).toBeTruthy()
    expect(screen.getByText('녹음가능')).toBeTruthy()
    expect(button('태그 접기').getAttribute('aria-expanded')).toBe('true')
    expect(where().pathname).toBe('/rooms')
    fireEvent.click(document.body)
    expect(screen.queryByText('녹음가능')).toBeNull()
    expect(button('태그 2개 더 보기').getAttribute('aria-expanded')).toBe('false')
  })
})

describe('내 합주실 대화상자의 동작', () => {
  beforeEach(() => {
    state.user = { id: 'u1' }
  })

  it('설정은 그 방의 편집을 열고, 삭제는 그 방을 지우고, 다시 읽기는 내 방 목록을 다시 읽는다', () => {
    show()
    fireEvent.click(button('내 합주실'))
    state.fetchMyRooms.mockClear()
    fireEvent.click(button('내 방 설정'))
    expect(state.openEditor).toHaveBeenCalledWith(MINE)
    fireEvent.click(button('내 방 삭제'))
    expect(state.deleteMyRoom).toHaveBeenCalledWith('room-mine')
    fireEvent.click(button('내 방 다시 읽기'))
    expect(state.fetchMyRooms).toHaveBeenCalledTimes(1)
  })

  it('편집 중인 방이 있을 때만 편집 대화상자를 그린다 — 편집 훅은 내 사용자와 내 방 목록 고치기에 이어져 있다', () => {
    const { unmount } = show()
    expect(screen.queryByRole('dialog', { name: '방 편집' })).toBeNull()
    expect(state.editorArgs).toEqual(['u1', state.patchMyRoom])
    unmount()
    state.editingRoom = MINE
    show()
    expect(screen.getByRole('dialog', { name: '방 편집' }).textContent).toBe('room-mine')
  })
})

describe('로그인이 필요한 버튼', () => {
  it('로그인 전: 새 합주실 만들기는 로그인 화면으로 가고, 로그인 뒤 만들기 화면으로 돌아오게 한다', () => {
    show()
    fireEvent.click(button('새 합주실 만들기'))
    expect(where()).toEqual({ pathname: '/auth', state: { from: '/rooms/create' } })
  })

  it('로그인 전: 내 합주실은 로그인 화면으로 가고, 대화상자를 열거나 목록을 읽지 않는다', () => {
    show()
    fireEvent.click(button('내 합주실'))
    expect(where()).toEqual({ pathname: '/auth', state: { from: '/rooms' } })
    expect(state.fetchMyRooms).not.toHaveBeenCalled()
  })

  it('로그인 후: 새 합주실 만들기는 만들기 화면으로 간다', () => {
    state.user = { id: 'u1' }
    show()
    fireEvent.click(button('새 합주실 만들기'))
    expect(where()).toEqual({ pathname: '/rooms/create', state: null })
  })

  it('로그인 후: 내 합주실은 목록을 읽고 대화상자를 연다 — 닫기, 대화상자에서 만들기·입장도 이어진다', () => {
    state.user = { id: 'u1' }
    show()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(button('내 합주실'))
    expect(state.fetchMyRooms).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: '내가 만든 합주실' })).toBeTruthy()
    expect(where().pathname).toBe('/rooms')

    fireEvent.click(button('닫기'))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(button('내 합주실'))
    fireEvent.click(button('내 방 입장'))
    expect(where().pathname).toBe('/rooms/room-mine')
    fireEvent.click(button('대화상자에서 만들기'))
    expect(where().pathname).toBe('/rooms/create')
  })
})
