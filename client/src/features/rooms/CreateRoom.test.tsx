// @vitest-environment jsdom
// 방 만들기 화면: 칸마다 서버에 보내는 값, 입력 검사(칸에 붙는 이유·포커스), 제출·취소·실패, 로그인 가드 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import textInputStyles from '../../shared/ui/kit/TextInput.module.css'
import type { CreateRoomInput } from './roomApi'

const h = vi.hoisted(() => ({
  createRoom: vi.fn<(input: unknown) => Promise<{ id: string }>>(),
  auth: { user: { id: 'u1' } as { id: string } | null, loading: false },
}))
vi.mock('./roomApi', () => ({ createRoom: h.createRoom }))
vi.mock('../auth', async () => {
  const { useRequireAuth } = await vi.importActual<typeof import('../auth/useRequireAuth')>('../auth/useRequireAuth')
  return { useRequireAuth }
})
vi.mock('../auth/useAuth', () => ({ useAuth: () => h.auth }))

import { CreateRoom } from './CreateRoom'

function Where() {
  const { pathname, state } = useLocation()
  return <span data-testid="where">{JSON.stringify({ pathname, state })}</span>
}
const show = () =>
  render(
    <MemoryRouter initialEntries={['/rooms/create']}>
      <Routes>
        <Route path="/rooms/create" element={<CreateRoom />} />
        <Route path="*" element={null} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
const where = () => JSON.parse(screen.getByTestId('where').textContent!) as { pathname: string; state: unknown }
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const title = () => screen.getByRole('textbox', { name: '방 제목 (필수)' }) as HTMLInputElement
const password = () => screen.getByLabelText('합주실 비밀번호') as HTMLInputElement
const toggle = (name: string) => screen.getByRole('switch', { name }) as HTMLInputElement
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const submit = () => fireEvent.click(button('합주실 만들기'))
const sent = () => h.createRoom.mock.calls[0][0] as CreateRoomInput
const describedBy = (el: HTMLElement) => (el.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '')

beforeEach(() => {
  h.createRoom.mockReset().mockResolvedValue({ id: 'room-new' })
  h.auth = { user: { id: 'u1' }, loading: false }
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('칸마다 보내는 값', () => {
  it('제목만 쓰면 나머지는 기본값으로 보내고, 만든 방으로 간다', async () => {
    show()
    type(title(), '  주말 재즈  ')
    submit()
    await waitFor(() => expect(where().pathname).toBe('/rooms/room-new'))
    expect(h.createRoom).toHaveBeenCalledTimes(1)
    expect(sent()).toEqual({
      title: '주말 재즈',
      description: null,
      genre: '록',
      maxParticipants: 8,
      tags: [],
      freeJoin: true,
      isPrivate: false,
      instrumentSlots: ['vocal', 'guitar', 'bass', 'keyboard', 'drums'].map((instrument) => ({ instrument, count: 1 })),
      password: null,
    })
  })

  it('모든 칸을 바꾸면 바꾼 값이 간다', async () => {
    show()
    type(title(), '재즈 세션')
    type(screen.getByRole('textbox', { name: '설명' }), ' 즉흥 위주 ')
    type(screen.getByRole('combobox', { name: '장르' }), '재즈')
    type(screen.getByRole('combobox', { name: '최대 인원 (관람 포함)' }), '4')

    const tags = within(screen.getByRole('group', { name: '태그' }))
    fireEvent.click(tags.getByRole('button', { name: '초보환영' }))
    fireEvent.click(tags.getByRole('button', { name: '커버곡' }))
    type(tags.getByRole('textbox', { name: '직접 쓴 태그' }), '금요일')
    fireEvent.click(tags.getByRole('button', { name: '추가' }))
    fireEvent.click(tags.getByRole('button', { name: '초보환영 태그 빼기' }))

    fireEvent.click(button('기타 자리 늘리기'))
    fireEvent.click(button('보컬 자리 줄이기'))
    fireEvent.click(button('드럼 빼기'))
    type(screen.getByRole('combobox', { name: '악기 추가' }), 'other')
    expect(screen.getByText('악기마다 연주할 수 있는 인원을 정하세요 (모두 5자리)')).toBeTruthy()

    fireEvent.click(toggle('자유 참여'))
    fireEvent.click(toggle('합주실 목록에 공개'))
    fireEvent.click(toggle('비밀번호 사용'))
    type(password(), 'secret12')
    submit()
    await waitFor(() => expect(h.createRoom).toHaveBeenCalledTimes(1))
    expect(sent()).toEqual({
      title: '재즈 세션',
      description: '즉흥 위주',
      genre: '재즈',
      maxParticipants: 4,
      tags: ['커버곡', '금요일'],
      freeJoin: false,
      isPrivate: true,
      instrumentSlots: [
        { instrument: 'guitar', count: 2 },
        { instrument: 'bass', count: 1 },
        { instrument: 'keyboard', count: 1 },
        { instrument: 'other', count: 1 },
      ],
      password: 'secret12',
    })
  })

  it('스위치마다 설명이 켜짐·꺼짐을 따르고, 비밀번호 칸은 비밀번호를 쓸 때만 있다', () => {
    show()
    expect(toggle('자유 참여').checked).toBe(true)
    expect(describedBy(toggle('자유 참여'))).toEqual(['누구나 바로 연주자로 참여할 수 있습니다'])
    fireEvent.click(toggle('자유 참여'))
    expect(toggle('자유 참여').checked).toBe(false)
    expect(describedBy(toggle('자유 참여'))).toEqual(['방장이 승인해야 연주자로 참여할 수 있습니다'])

    expect(toggle('합주실 목록에 공개').checked).toBe(true)
    expect(describedBy(toggle('합주실 목록에 공개'))).toEqual(['합주실 목록에 표시됩니다'])
    fireEvent.click(toggle('합주실 목록에 공개'))
    expect(describedBy(toggle('합주실 목록에 공개'))).toEqual(['목록에 보이지 않습니다. 초대 링크나 방 코드로만 들어올 수 있습니다'])

    expect(toggle('비밀번호 사용').checked).toBe(false)
    expect(describedBy(toggle('비밀번호 사용'))).toEqual(['링크를 아는 누구나 입장할 수 있습니다'])
    expect(screen.queryByLabelText('합주실 비밀번호')).toBeNull()
    fireEvent.click(toggle('비밀번호 사용'))
    expect(describedBy(toggle('비밀번호 사용'))).toEqual(['입장할 때 비밀번호를 물어봅니다 (방장은 제외)'])
    expect(password().type).toBe('password')
    expect(password().autocomplete).toBe('new-password')
    fireEvent.click(toggle('비밀번호 사용'))
    expect(screen.queryByLabelText('합주실 비밀번호')).toBeNull()
  })

  it('비밀번호를 썼다가 끄면 보내지 않는다', async () => {
    show()
    type(title(), '잼')
    fireEvent.click(toggle('비밀번호 사용'))
    type(password(), '123')
    fireEvent.click(toggle('비밀번호 사용'))
    submit()
    await waitFor(() => expect(h.createRoom).toHaveBeenCalledTimes(1))
    expect(sent().password).toBeNull()
  })

  it('설명 칸은 내용만큼 자란다(세 줄부터)', () => {
    show()
    const area = screen.getByRole('textbox', { name: '설명' }) as HTMLTextAreaElement
    expect(area.classList.contains(textInputStyles.grow)).toBe(true)
    expect(area.rows).toBe(3)
  })

  it('글자 수 상한: 제목 100 · 설명 500 · 태그 20 · 비밀번호 64', () => {
    show()
    fireEvent.click(toggle('비밀번호 사용'))
    expect(title().maxLength).toBe(100)
    expect((screen.getByRole('textbox', { name: '설명' }) as HTMLTextAreaElement).maxLength).toBe(500)
    expect((screen.getByRole('textbox', { name: '직접 쓴 태그' }) as HTMLInputElement).maxLength).toBe(20)
    expect(password().maxLength).toBe(64)
  })

  it('직접 쓴 태그 칸의 Enter는 태그만 더하고 방을 만들지 않는다', () => {
    show()
    type(title(), '잼')
    const input = screen.getByRole('textbox', { name: '직접 쓴 태그' })
    type(input, '금요일')
    const enter = createEvent.keyDown(input, { key: 'Enter' })
    fireEvent(input, enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(within(screen.getByRole('list', { name: '고른 태그' })).getByText('금요일')).toBeTruthy()
    expect((input as HTMLInputElement).value).toBe('')
    expect(h.createRoom).not.toHaveBeenCalled()
  })
})

describe('입력 검사', () => {
  it('처음에는 잘못 표시가 없다 — 제목을 비운 채 제출하면 그 칸에 이유가 붙고 포커스가 가며, 보내지 않는다', () => {
    show()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(title().hasAttribute('aria-invalid')).toBe(false)
    expect(title().required).toBe(true)
    button('합주실 만들기').focus()
    submit()
    expect(screen.getByRole('alert').textContent).toBe('방 제목을 입력하세요.')
    expect(title().getAttribute('aria-invalid')).toBe('true')
    expect(describedBy(title())).toEqual(['방 제목을 입력하세요.'])
    expect(document.activeElement).toBe(title())
    expect(h.createRoom).not.toHaveBeenCalled()
  })

  it('공백뿐인 제목도 막는다. 다시 제출하면 다시 포커스가 가고, 쓰면 표시가 사라진다', () => {
    show()
    type(title(), '   ')
    submit()
    expect(describedBy(title())).toEqual(['방 제목을 입력하세요.'])
    button('합주실 만들기').focus()
    submit()
    expect(document.activeElement).toBe(title())
    type(title(), '잼')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(title().hasAttribute('aria-invalid')).toBe(false)
    expect(h.createRoom).not.toHaveBeenCalled()
  })

  it('비밀번호를 쓰는데 짧으면 비밀번호 칸에 이유가 붙고 포커스가 간다 — 고치면 보낸다', async () => {
    show()
    type(title(), '잼')
    fireEvent.click(toggle('비밀번호 사용'))
    type(password(), '12345')
    submit()
    expect(screen.getByRole('alert').textContent).toBe('비밀번호는 6자 이상이어야 합니다.')
    expect(describedBy(password())).toEqual(['비밀번호는 6자 이상이어야 합니다.'])
    expect(password().getAttribute('aria-invalid')).toBe('true')
    expect(title().hasAttribute('aria-invalid')).toBe(false)
    expect(document.activeElement).toBe(password())
    expect(h.createRoom).not.toHaveBeenCalled()
    type(password(), '123456')
    expect(screen.queryByRole('alert')).toBeNull()
    submit()
    await waitFor(() => expect(sent().password).toBe('123456'))
  })

  it('둘 다 잘못이면 제목부터 알린다', () => {
    show()
    fireEvent.click(toggle('비밀번호 사용'))
    submit()
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['방 제목을 입력하세요.'])
    expect(document.activeElement).toBe(title())
  })

  it('제출로 걸리지 않은 칸은 미리 알리지 않는다 — 제목에 걸린 뒤 제목을 고치고 비밀번호를 켜도 조용하고, 다시 제출하면 알린다', () => {
    show()
    submit()
    type(title(), '잼')
    fireEvent.click(toggle('비밀번호 사용'))
    type(password(), '12')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(password().hasAttribute('aria-invalid')).toBe(false)
    submit()
    expect(screen.getByRole('alert').textContent).toBe('비밀번호는 6자 이상이어야 합니다.')
    expect(document.activeElement).toBe(password())
  })

  it('브라우저의 검사 말풍선이 제출을 가로채지 않는다', () => {
    show()
    expect(title().form!.noValidate).toBe(true)
  })
})

describe('제출과 취소', () => {
  it('보내는 동안 두 버튼이 꺼지고 문구가 바뀐다. 실패하면 이유를 알리고 다시 보낼 수 있다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let reject!: (e: unknown) => void
    h.createRoom.mockReturnValueOnce(new Promise((_, r) => (reject = r)))
    show()
    type(title(), '잼')
    submit()
    expect(button('생성 중...').disabled).toBe(true)
    expect(button('취소').disabled).toBe(true)
    await act(async () => reject(new Error('서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.')))
    expect(screen.getByRole('alert').textContent).toBe('서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.')
    expect(button('취소').disabled).toBe(false)
    expect(where().pathname).toBe('/rooms/create')
    expect(title().value).toBe('잼')

    submit()
    expect(screen.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(where().pathname).toBe('/rooms/room-new'))
    error.mockRestore()
  })

  it('이유를 모르는 실패의 문구', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.createRoom.mockRejectedValueOnce('boom')
    show()
    type(title(), '잼')
    submit()
    expect((await screen.findByRole('alert')).textContent).toBe('방 생성에 실패했습니다.')
  })

  it('취소는 목록으로 가고 만들지 않는다', () => {
    show()
    type(title(), '잼')
    fireEvent.click(button('취소'))
    expect(where().pathname).toBe('/rooms')
    expect(h.createRoom).not.toHaveBeenCalled()
  })
})

describe('로그인 가드', () => {
  it('로그인 전이면 로그인 화면으로 보내고 돌아올 곳을 넘긴다', () => {
    h.auth = { user: null, loading: false }
    show()
    expect(where()).toEqual({ pathname: '/auth', state: { from: '/rooms/create' } })
    expect(screen.queryByRole('heading', { name: '새 합주실 만들기' })).toBeNull()
  })

  it('세션을 확인하는 동안은 폼을 그리지 않고 기다린다', () => {
    h.auth = { user: null, loading: true }
    show()
    expect(where().pathname).toBe('/rooms/create')
    expect(screen.queryByRole('heading', { name: '새 합주실 만들기' })).toBeNull()
  })
})
