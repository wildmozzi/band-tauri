// @vitest-environment jsdom
// 합주실 목록 화면의 모양: 버튼·장르·방 코드 입장이 부르는 것, 목록 상태, 줄의 내용과 들어가는 곳 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { ROOM_FILTERS } from '../roomFilters'
import type { Room } from '../roomModel'
import type { RoomListState } from '../useRoomList'
import { RoomListView, type RoomListViewProps } from './RoomListView'

const room = (fields: Partial<Room> & Pick<Room, 'id' | 'title'>): Room => ({
  vibe: '함께 음악을 만들어요',
  genre: '록',
  musicians: 2,
  capacity: 6,
  status: 'open',
  tags: [],
  instrumentSlots: [],
  freeJoin: true,
  hasPassword: false,
  ...fields,
})
const ROCK = room({ id: 'room-rock', title: '금요일 밤 록 잼', vibe: '하드록 커버 위주로 놀아요', tags: ['초보환영', '커버곡'], instrumentSlots: [{ instrument: 'guitar', count: 2 }, { instrument: 'drums', count: 0 }] })
const JAZZ = room({ id: 'room-jazz', title: '재즈 스탠다드 세션', genre: '재즈', musicians: 1, capacity: 4, status: 'recording', freeJoin: false, hasPassword: true, tags: ['경력자', '정기모임', '녹음가능', '세션구함', '즉흥연주'] })
const LOCKED = room({ id: 'room-locked', title: '정기 합주', status: 'locked', freeJoin: false })
const ready = (...rooms: Room[]): RoomListState => ({ status: 'ready', rooms, total: rooms.length })

const spies = {
  onFilterChange: vi.fn(),
  onRetry: vi.fn(),
  onOpenMyRooms: vi.fn(),
  onCreateRoom: vi.fn(),
  onJoinByCode: vi.fn(),
  onToggleTags: vi.fn(),
}

function Where() {
  const { pathname, state } = useLocation()
  return <span data-testid="where">{JSON.stringify({ pathname, state })}</span>
}
function show(props: Partial<RoomListViewProps> = {}) {
  return render(
    <MemoryRouter initialEntries={['/rooms']}>
      <RoomListView list={ready(ROCK, JAZZ, LOCKED)} filter="all" signedIn={false} expandedTags={new Set()} {...spies} {...props} />
      <Where />
    </MemoryRouter>,
  )
}
const where = () => JSON.parse(screen.getByTestId('where').textContent!) as { pathname: string; state: unknown }
const button = (name: string) => screen.getByRole('button', { name })
const list = () => within(screen.getByRole('region', { name: '공개 합주실' }))
const row = (title: string) => within(list().getByRole('heading', { level: 3, name: new RegExp(title) }).closest('li')!)

beforeEach(() => Object.values(spies).forEach((spy) => spy.mockClear()))
afterEach(cleanup)

describe('제목 줄', () => {
  it('내 합주실·새 합주실 만들기 버튼이 제 일을 부른다', () => {
    show()
    expect(screen.getByRole('heading', { level: 1, name: '합주실 찾기' })).toBeTruthy()
    fireEvent.click(button('내 합주실'))
    expect(spies.onOpenMyRooms).toHaveBeenCalledTimes(1)
    expect(spies.onCreateRoom).not.toHaveBeenCalled()
    fireEvent.click(button('새 합주실 만들기'))
    expect(spies.onCreateRoom).toHaveBeenCalledTimes(1)
    expect(spies.onOpenMyRooms).toHaveBeenCalledTimes(1)
  })
})

describe('장르 고르기', () => {
  it('장르마다 버튼이 있고 고른 것만 눌려 있다, 누르면 그 장르 id를 넘긴다', () => {
    show({ filter: 'jazz' })
    const genres = within(screen.getByRole('group', { name: '장르' }))
    expect(genres.getAllByRole('button').map((b) => b.textContent)).toEqual(ROOM_FILTERS.map((f) => f.label))
    expect(genres.getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(['재즈'])
    fireEvent.click(genres.getByRole('button', { name: '메탈' }))
    expect(spies.onFilterChange).toHaveBeenCalledWith('metal')
    fireEvent.click(genres.getByRole('button', { name: '전체' }))
    expect(spies.onFilterChange).toHaveBeenLastCalledWith('all')
  })
})

describe('방 코드 입장', () => {
  const input = () => screen.getByRole('textbox', { name: '방 코드 또는 초대 링크' }) as HTMLInputElement
  const submit = () => button('입장') as HTMLButtonElement

  it('빈칸이면 입장 버튼이 꺼져 있다', () => {
    show()
    expect(submit().disabled).toBe(true)
    fireEvent.change(input(), { target: { value: '   ' } })
    expect(submit().disabled).toBe(true)
  })

  it('알아볼 수 없는 값이면 들어가지 않고 이유를 알린다, 고쳐 쓰면 알림이 사라진다', () => {
    show()
    fireEvent.change(input(), { target: { value: 'not-a-room-code' } })
    fireEvent.click(submit())
    expect(spies.onJoinByCode).not.toHaveBeenCalled()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe('방 코드나 초대 링크를 확인해주세요.')
    expect(input().getAttribute('aria-invalid')).toBe('true')
    expect(input().getAttribute('aria-describedby')).toBe(alert.id)
    fireEvent.change(input(), { target: { value: 'not-a-room-code2' } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(input().hasAttribute('aria-invalid')).toBe(false)
  })

  it('초대 링크에서 방 id를 꺼내 넘기고 칸을 비운다', () => {
    show()
    fireEvent.change(input(), { target: { value: 'https://band.example/rooms/AAAAAAAA-0000-4000-8000-000000000004' } })
    fireEvent.submit(input().closest('form')!)
    expect(spies.onJoinByCode).toHaveBeenCalledWith('aaaaaaaa-0000-4000-8000-000000000004')
    expect(input().value).toBe('')
  })
})

describe('목록 상태', () => {
  it('불러오는 중', () => {
    show({ list: { status: 'loading' } })
    expect(list().getByRole('status').textContent).toBe('방 목록을 불러오는 중...')
    expect(list().queryByRole('listitem')).toBeNull()
  })

  it('실패: 이유를 알리고 다시 시도 버튼이 다시 불러온다', () => {
    show({ list: { status: 'error' } })
    expect(list().getByRole('alert').textContent).toContain('합주실 목록을 불러오지 못했습니다.')
    fireEvent.click(list().getByRole('button', { name: '다시 시도' }))
    expect(spies.onRetry).toHaveBeenCalledTimes(1)
  })

  it('방이 하나도 없을 때와 고른 장르에만 없을 때를 다르게 알린다', () => {
    const { unmount } = show({ list: { status: 'ready', rooms: [], total: 0 } })
    expect(list().getByText('아직 생성된 합주실이 없습니다. 첫 번째 방을 만들어보세요!')).toBeTruthy()
    unmount()
    show({ list: { status: 'ready', rooms: [], total: 3 }, filter: 'metal' })
    expect(list().getByText('해당 장르의 합주실이 없습니다.')).toBeTruthy()
  })
})

describe('목록의 줄', () => {
  it('받은 순서대로 방 이름·소개·장르·상태·인원·참여 방식을 적는다', () => {
    show()
    expect(list().getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['금요일 밤 록 잼', '재즈 스탠다드 세션', '정기 합주'])
    const values = (title: string) => ['장르', '상태', '인원', '참여'].map((label) => row(title).getAllByText(label, { exact: true })[0].nextElementSibling?.textContent)
    expect(row('금요일 밤 록 잼').getByText('하드록 커버 위주로 놀아요')).toBeTruthy()
    expect(values('금요일 밤 록 잼')).toEqual(['록', '입장 가능', '2/6명', '자유 참여'])
    expect(values('재즈 스탠다드 세션')).toEqual(['재즈', '녹음 중', '1/4명', '승인 참여'])
    expect(values('정기 합주')).toEqual(['록', '잠김', '2/6명', '승인 참여'])
  })

  it('참여 방식은 화면 낭독기에 "참여 승인"으로 한 번만 읽힌다 — 눈에만 보이는 단위는 숨긴다', () => {
    show()
    const value = row('재즈 스탠다드 세션').getAllByText('참여', { exact: true })[0].nextElementSibling!
    const read = Array.from(value.querySelectorAll('span')).filter((span) => span.closest('[aria-hidden="true"]') === null)
    expect(read.map((span) => span.textContent)).toEqual(['승인'])
  })

  it('상태는 색만이 아니라 모양으로도 가른다: 입장 가능은 초록 점, 녹음 중은 빨간 점, 잠김은 점 대신 자물쇠', () => {
    show()
    const status = (title: string) => row(title).getByText('상태', { exact: true }).nextElementSibling!
    expect(status('금요일 밤 록 잼').querySelector('[data-status]')?.getAttribute('data-status')).toBe('ok')
    expect(status('재즈 스탠다드 세션').querySelector('[data-status]')?.getAttribute('data-status')).toBe('bad')
    expect(status('정기 합주').querySelector('[data-status]')).toBeNull()
    expect(status('정기 합주').querySelector('svg')).toBeTruthy()
  })

  it('끝의 입장 표시는 장식이다(화면 낭독기에 읽히지 않는다) — 잠긴 방은 "초대 필요"', () => {
    show()
    const marker = (title: string) => row(title).getByText(/^(입장|초대 필요)$/)
    expect(marker('금요일 밤 록 잼').textContent).toBe('입장')
    expect(marker('재즈 스탠다드 세션').textContent).toBe('입장')
    expect(marker('정기 합주').textContent).toBe('초대 필요')
    for (const title of ['금요일 밤 록 잼', '정기 합주']) expect(marker(title).getAttribute('aria-hidden')).toBe('true')
  })

  it('비밀번호 방만 자물쇠 표시가 방 이름 링크에 붙는다', () => {
    show()
    expect(row('재즈 스탠다드 세션').getByRole('link').contains(row('재즈 스탠다드 세션').getByRole('img', { name: '비밀번호 필요' }))).toBe(true)
    expect(row('금요일 밤 록 잼').queryByRole('img', { name: '비밀번호 필요' })).toBeNull()
  })

  it('자리가 있는 악기만 이름과 자리 수로 적는다 — 연주 중인 수를 모르면 정원만', () => {
    show()
    expect(within(row('금요일 밤 록 잼').getByRole('list', { name: '악기 자리' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['기타 2자리'])
    expect(row('정기 합주').queryByRole('list', { name: '악기 자리' })).toBeNull()
  })

  it('연주 중인 수를 알면 악기마다 찬 자리/정원으로 적는다(P2-36 ⑦ — 늘 0이던 표시)', () => {
    const rock = { ...ROCK, instrumentSlots: [{ instrument: 'guitar', count: 2 }, { instrument: 'vocal', count: 1 }], instrumentFilled: { guitar: 1, bass: 1 } }
    show({ list: { status: 'ready', rooms: [rock], total: 1 } })
    expect(within(row('금요일 밤 록 잼').getByRole('list', { name: '악기 자리' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['기타 1/2', '보컬 0/1'])
  })

  it('줄마다 링크는 방 이름 하나이고 그 방으로 간다', () => {
    show()
    expect(row('금요일 밤 록 잼').getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/rooms/room-rock'])
    fireEvent.click(row('재즈 스탠다드 세션').getByRole('link'))
    expect(where()).toEqual({ pathname: '/rooms/room-jazz', state: null })
  })

  it('잠긴 방: 로그인 전에는 로그인 화면으로 가며 돌아올 방을 넘기고, 로그인했으면 방으로 간다', () => {
    const { unmount } = show()
    fireEvent.click(row('정기 합주').getByRole('link'))
    expect(where()).toEqual({ pathname: '/auth', state: { from: '/rooms/room-locked' } })
    // 새 탭으로 열어도(state 없음) 돌아올 곳이 주소에 있다(P2-36 ⑤)
    expect(row('정기 합주').getByRole('link').getAttribute('href')).toBe('/auth?from=%2Frooms%2Froom-locked')
    unmount()
    show({ signedIn: true })
    fireEvent.click(row('정기 합주').getByRole('link'))
    expect(where()).toEqual({ pathname: '/rooms/room-locked', state: null })
  })

  it('태그는 셋까지 보이고 나머지는 "+N"을 눌러 펼친다', () => {
    const { unmount } = show()
    expect(row('재즈 스탠다드 세션').queryByText('세션구함')).toBeNull()
    const more = row('재즈 스탠다드 세션').getByRole('button', { name: '태그 2개 더 보기' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(more.textContent).toBe('+2')
    fireEvent.click(more)
    expect(spies.onToggleTags).toHaveBeenCalledWith(expect.anything(), 'room-jazz')
    expect(row('금요일 밤 록 잼').queryByRole('button')).toBeNull()
    unmount()

    show({ expandedTags: new Set(['room-jazz']) })
    for (const tag of JAZZ.tags) expect(row('재즈 스탠다드 세션').getByText(tag)).toBeTruthy()
    expect(row('재즈 스탠다드 세션').getByRole('button', { name: '태그 접기' }).getAttribute('aria-expanded')).toBe('true')
  })
})

describe('로그인 안내', () => {
  it('로그인 전에만 보이고 로그인 화면으로 간다', () => {
    const { unmount } = show({ signedIn: true })
    expect(screen.queryByRole('link', { name: '로그인' })).toBeNull()
    unmount()
    show()
    fireEvent.click(screen.getByRole('link', { name: '로그인' }))
    expect(where().pathname).toBe('/auth')
  })
})
