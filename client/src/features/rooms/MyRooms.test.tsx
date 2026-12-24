// @vitest-environment jsdom
// 내 합주실 대화상자와 방 설정: 목록·상태, 입장·만들기·삭제, 설정의 칸마다 저장하는 값과 캐시 — 서버(Supabase)만 흉내 낸다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { createSupabaseMock, type Call } from '../../shared/test/supabaseMock'
import { createQueryWrapper } from '../../shared/test/queryWrapper'
import type { DbRoom, DetailRoom } from './roomModel'

const sb = vi.hoisted(() => ({ mock: null as ReturnType<typeof import('../../shared/test/supabaseMock').createSupabaseMock> | null }))
vi.mock('../../shared/lib/supabaseClient', () => ({
  get supabase() {
    return sb.mock?.client ?? null
  },
  isSupabaseConfigured: () => true,
}))

import { MyRooms } from './MyRooms'
import { roomKeys, roomsApi } from './queries'
import { noticeMessages, resetNotices, stubConfirm } from '../../shared/ui/notify/testing'

const room = (fields: Partial<DbRoom> & Pick<DbRoom, 'id' | 'title'>): DbRoom => ({
  description: null, host_id: 'u1', max_participants: 8, current_participants: 2, status: 'open', genre: '록', tags: [],
  created_at: '2026-11-01T00:00:00.000Z', free_join: true, instrument_slots: [], is_private: false, has_password: false, ...fields,
})
const JAM = room({
  id: 'r1', title: '금요일 잼', description: '셔플 위주', genre: '블루스', max_participants: 6, free_join: false,
  tags: ['초보환영', '정기모임', '커버곡', '금요일', '녹음가능'], instrument_slots: [{ instrument: 'guitar', count: 2 }, { instrument: 'bass', count: 0 }],
})
const SECRET = room({ id: 'r2', title: '비밀 연습실', status: 'locked', genre: null, is_private: true, has_password: true })

const spies = { onClose: vi.fn(), onCreateRoom: vi.fn() }
let query: ReturnType<typeof createQueryWrapper>
/** 서버가 돌려줄 내 방 목록 */
let rows: DbRoom[]
/** 저장·삭제 결과를 바꾼다(기본은 성공) */
let write: (call: Call) => { data?: unknown; error?: unknown }

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
const show = (userId: string | undefined = 'u1') =>
  render(
    <MemoryRouter initialEntries={['/rooms']}>
      <MyRooms userId={userId} {...spies} />
      <Where />
    </MemoryRouter>,
    { wrapper: query.wrapper },
  )
const mine = () => screen.getByRole('dialog', { name: '내가 만든 합주실' })
const editor = () => screen.getByRole('dialog', { name: '합주실 설정' })
const row = (title: string) => within(mine()).getByRole('heading', { level: 3, name: title }).closest('li')!
const rowButton = (title: string, name: string) => within(within(row(title)).getByRole('group', { name: title })).getByRole('button', { name })
const titles = () => within(mine()).queryAllByRole('heading', { level: 3 }).map((t) => t.textContent)
const callsOf = (method: string) => sb.mock!.calls.filter((c) => c.chain.some(([m]) => m === method))
const argsOf = (call: Call, method: string) => call.chain.filter(([m]) => m === method).map(([, args]) => args)
const openEditor = async (title: string) => {
  await screen.findByRole('heading', { level: 3, name: title })
  fireEvent.click(rowButton(title, '설정'))
  return within(editor())
}

beforeEach(() => {
  query = createQueryWrapper()
  rows = [JAM, SECRET]
  write = () => ({ data: null })
  sb.mock = createSupabaseMock()
  sb.mock.setResult('rooms', (call) => (call.chain.some(([m]) => m === 'select') ? { data: rows } : write(call)))
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  resetNotices()
  cleanup()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

describe('목록', () => {
  it('불러오는 동안 알리고, 받으면 방마다 값을 보인다', async () => {
    show()
    expect(within(mine()).getByRole('status').textContent).toBe('불러오는 중...')
    await waitFor(() => expect(titles()).toEqual(['금요일 잼', '비밀 연습실']))
    expect(within(mine()).queryByRole('status')).toBeNull()

    const facts = (title: string) => within(within(row(title)).getByRole('list', { name: '방 정보' })).getAllByRole('listitem').map((li) => li.textContent)
    expect(facts('금요일 잼')).toEqual(['열림', '블루스', '2/6명', '승인 필요', '2026년 11월 1일'])
    expect(within(row('금요일 잼')).getByText('셔플 위주')).toBeTruthy()
    expect(within(row('금요일 잼')).getByRole('list', { name: '악기 자리' }).textContent).toBe('기타 2자리')
    expect(within(row('금요일 잼')).queryByText('비공개')).toBeNull()
    expect(within(row('금요일 잼')).queryByRole('img', { name: '비밀번호' })).toBeNull()

    expect(facts('비밀 연습실')).toEqual(['잠김', '기타', '2/8명', '자유 참여', '2026년 11월 1일'])
    expect(within(row('비밀 연습실')).getByText('비공개')).toBeTruthy()
    expect(within(row('비밀 연습실')).getByRole('img', { name: '비밀번호' })).toBeTruthy()
    expect(within(row('비밀 연습실')).queryByRole('list', { name: '악기 자리' })).toBeNull()
  })

  it('태그는 셋까지 보이고 "+N"을 누르면 그 방의 나머지도 보인다 — 다시 누르거나 다른 곳을 누르면 접힌다', async () => {
    show()
    await screen.findByText('커버곡')
    expect(screen.queryByText('녹음가능')).toBeNull()
    const more = () => within(row('금요일 잼')).getByRole('button', { name: /태그/ })
    expect(more().textContent).toBe('+2')
    fireEvent.click(more())
    expect(screen.getByText('녹음가능')).toBeTruthy()
    expect(more().getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(more())
    expect(screen.queryByText('녹음가능')).toBeNull()
    fireEvent.click(more())
    fireEvent.click(document.body)
    expect(screen.queryByText('녹음가능')).toBeNull()
  })

  it('한 번도 못 받고 실패하면 빈 목록이 아니라 오류 — 다시 시도하면 다시 읽는다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    sb.mock!.setResult('rooms', { error: { message: 'offline' } })
    show()
    expect((await within(mine()).findByRole('alert')).textContent).toContain('내 합주실 목록을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.')
    sb.mock!.setResult('rooms', { data: rows })
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(titles()).toEqual(['금요일 잼', '비밀 연습실']))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('받아 둔 목록이 있으면 다시 읽기에 실패해도 그 목록을 보인다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    query.client.setQueryData(roomKeys.mine('u1'), [JAM])
    sb.mock!.setResult('rooms', { error: { message: 'offline' } })
    show()
    await waitFor(() => expect(titles()).toEqual(['금요일 잼']))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('만든 방이 없으면 만들기를 권한다 — 누르면 닫고 만들기로 간다', async () => {
    rows = []
    show()
    expect(await screen.findByText('아직 만든 합주실이 없습니다.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '새 합주실 만들기' }))
    expect(spies.onClose).toHaveBeenCalledTimes(1)
    expect(spies.onCreateRoom).toHaveBeenCalledTimes(1)
    expect(spies.onClose.mock.invocationCallOrder[0]).toBeLessThan(spies.onCreateRoom.mock.invocationCallOrder[0])
  })

  it('입장은 닫고 그 방으로 가고, 닫기는 닫기만 한다', async () => {
    show()
    await screen.findByText('비밀 연습실')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(spies.onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('where').textContent).toBe('/rooms')
    fireEvent.click(within(row('비밀 연습실')).getByRole('link', { name: '입장' }))
    expect(spies.onClose).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('where').textContent).toBe('/rooms/r2')
  })
})

describe('삭제', () => {
  it('확인하면 그 방만 방장 조건으로 지우고 목록에서 빼며, 공개 목록을 무효화한다', async () => {
    const confirm = stubConfirm(true)
    query.client.setQueryData(roomKeys.list(), [JAM])
    show()
    await screen.findByText('비밀 연습실')
    fireEvent.click(rowButton('비밀 연습실', '삭제'))
    await waitFor(() => expect(titles()).toEqual(['금요일 잼']))
    expect(confirm.requests).toMatchObject([{ title: '이 합주실을 삭제할까요?', confirmLabel: '삭제', danger: true }])
    expect(callsOf('delete')).toHaveLength(1)
    expect(argsOf(callsOf('delete')[0], 'eq')).toEqual([['id', 'r2'], ['host_id', 'u1']])
    expect(query.client.getQueryState(roomKeys.list())?.isInvalidated).toBe(true)
    expect(spies.onClose).not.toHaveBeenCalled()
  })

  it('확인하지 않으면 지우지 않는다', async () => {
    const confirm = stubConfirm(false)
    show()
    await screen.findByText('비밀 연습실')
    fireEvent.click(rowButton('비밀 연습실', '삭제'))
    await waitFor(() => expect(confirm.requests).toHaveLength(1))
    await act(async () => {})
    expect(callsOf('delete')).toHaveLength(0)
    expect(titles()).toEqual(['금요일 잼', '비밀 연습실'])
  })

  it('실패하면 알리고 목록을 그대로 둔다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    resetNotices()
    stubConfirm(true)
    write = () => ({ error: { message: 'denied' } })
    show()
    await screen.findByText('비밀 연습실')
    fireEvent.click(rowButton('비밀 연습실', '삭제'))
    await waitFor(() => expect(noticeMessages()).toContainEqual('삭제에 실패했습니다.'))
    expect(titles()).toEqual(['금요일 잼', '비밀 연습실'])
  })
})

describe('방 설정', () => {
  it('그 방의 값으로 열리고, 바꾸지 않고 저장하면 같은 값을 저장한다(0자리 악기는 뺀다)', async () => {
    show()
    const form = await openEditor('금요일 잼')
    expect((form.getByRole('textbox', { name: '방 제목 (필수)' }) as HTMLInputElement).value).toBe('금요일 잼')
    expect((form.getByRole('textbox', { name: '설명' }) as HTMLTextAreaElement).value).toBe('셔플 위주')
    expect((form.getByRole('combobox', { name: '장르' }) as HTMLSelectElement).value).toBe('블루스')
    expect((form.getByRole('combobox', { name: '최대 인원 (관람 포함)' }) as HTMLSelectElement).value).toBe('6')
    expect((form.getByRole('switch', { name: '자유 참여' }) as HTMLInputElement).checked).toBe(false)
    // 공개 여부·비밀번호는 여기서 바꾸지 않는다
    expect(form.queryByRole('switch', { name: '합주실 목록에 공개' })).toBeNull()
    expect(form.queryByText(/비밀번호/)).toBeNull()

    fireEvent.click(form.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '합주실 설정' })).toBeNull())
    expect(argsOf(callsOf('update')[0], 'eq')).toEqual([['id', 'r1'], ['host_id', 'u1']])
    expect(argsOf(callsOf('update')[0], 'update')[0][0]).toEqual({
      title: '금요일 잼', description: '셔플 위주', genre: '블루스', max_participants: 6, free_join: false,
      tags: JAM.tags, instrument_slots: [{ instrument: 'guitar', count: 2 }],
    })
  })

  it('모든 칸을 바꿔 저장하면 바꾼 값이 가고, 내 방·방 상세 캐시가 따라 바뀌고 공개 목록을 무효화한다', async () => {
    const detail = { id: 'r1', title: '금요일 잼', is_private: true } as DetailRoom
    query.client.setQueryData(roomKeys.detail('r1'), detail)
    query.client.setQueryData(roomKeys.list(), [JAM])
    show()
    const form = await openEditor('금요일 잼')
    const type = (name: string, value: string) => fireEvent.change(form.getByRole('textbox', { name }), { target: { value } })
    type('방 제목 (필수)', ' 토요일 잼 ')
    type('설명', '  ')
    fireEvent.change(form.getByRole('combobox', { name: '장르' }), { target: { value: '재즈' } })
    fireEvent.change(form.getByRole('combobox', { name: '최대 인원 (관람 포함)' }), { target: { value: '12' } })
    fireEvent.click(form.getByRole('button', { name: '금요일 태그 빼기' }))
    type('직접 쓴 태그', '토요일')
    fireEvent.keyDown(form.getByRole('textbox', { name: '직접 쓴 태그' }), { key: 'Enter' })
    fireEvent.click(form.getByRole('button', { name: '베이스 자리 늘리기' }))
    fireEvent.change(form.getByRole('combobox', { name: '악기 추가' }), { target: { value: 'drums' } })
    fireEvent.click(form.getByRole('switch', { name: '자유 참여' }))
    fireEvent.click(form.getByRole('button', { name: '저장' }))

    const update = {
      title: '토요일 잼', description: null, genre: '재즈', max_participants: 12, free_join: true,
      tags: ['초보환영', '정기모임', '커버곡', '녹음가능', '토요일'],
      instrument_slots: [{ instrument: 'guitar', count: 2 }, { instrument: 'bass', count: 1 }, { instrument: 'drums', count: 1 }],
    }
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '합주실 설정' })).toBeNull())
    expect(argsOf(callsOf('update')[0], 'update')[0][0]).toEqual(update)
    expect(query.client.getQueryData(roomKeys.mine('u1'))).toEqual([{ ...JAM, ...update }, SECRET])
    expect(query.client.getQueryData(roomKeys.detail('r1'))).toEqual({ ...detail, ...update })
    expect(query.client.getQueryState(roomKeys.list())?.isInvalidated).toBe(true)
    // 내 합주실은 열린 채 새 이름을 보인다
    expect(titles()).toEqual(['토요일 잼', '비밀 연습실'])
    expect(spies.onClose).not.toHaveBeenCalled()
  })

  it('제목이 비면 저장하지 않고 그 칸에 이유를 붙이고 포커스를 옮긴다 — 쓰면 사라진다', async () => {
    show()
    const form = await openEditor('금요일 잼')
    const title = form.getByRole('textbox', { name: '방 제목 (필수)' })
    fireEvent.change(title, { target: { value: '  ' } })
    expect(form.queryByRole('alert')).toBeNull()
    fireEvent.click(form.getByRole('button', { name: '저장' }))
    expect(form.getByRole('alert').textContent).toBe('방 제목을 입력하세요.')
    expect(title.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(title.getAttribute('aria-describedby')!)!.textContent).toBe('방 제목을 입력하세요.')
    expect(document.activeElement).toBe(title)
    expect(callsOf('update')).toHaveLength(0)
    fireEvent.change(title, { target: { value: '잼' } })
    expect(form.queryByRole('alert')).toBeNull()
  })

  it('저장에 실패하면 대화상자를 연 채 알리고 캐시를 바꾸지 않는다 — 다시 저장할 수 있다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    resetNotices()
    const detail = { id: 'r1', title: '금요일 잼' } as DetailRoom
    query.client.setQueryData(roomKeys.detail('r1'), detail)
    write = () => ({ error: { message: 'denied' } })
    show()
    const form = await openEditor('금요일 잼')
    fireEvent.change(form.getByRole('textbox', { name: '방 제목 (필수)' }), { target: { value: '새 이름' } })
    fireEvent.click(form.getByRole('button', { name: '저장' }))
    expect((await form.findByRole('alert')).textContent).toBe('방 설정 저장에 실패했습니다.')
    expect(noticeMessages()).toEqual([])
    expect((form.getByRole('textbox', { name: '방 제목 (필수)' }) as HTMLInputElement).value).toBe('새 이름')
    expect(query.client.getQueryData(roomKeys.detail('r1'))).toEqual(detail)
    expect(query.client.getQueryData(roomKeys.mine('u1'))).toEqual([JAM, SECRET])

    write = () => ({ data: null })
    fireEvent.click(form.getByRole('button', { name: '저장' }))
    expect(form.queryByRole('alert')).toBeNull()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '합주실 설정' })).toBeNull())
  })

  it('저장하는 동안 취소·저장이 꺼지고 문구가 바뀐다', async () => {
    show()
    const form = await openEditor('금요일 잼')
    fireEvent.click(form.getByRole('button', { name: '저장' }))
    expect((form.getByRole('button', { name: '저장 중...' }) as HTMLButtonElement).disabled).toBe(true)
    expect((form.getByRole('button', { name: '취소' }) as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '합주실 설정' })).toBeNull())
  })

  it('저장하는 동안 닫고 다른 방의 설정을 열어도, 끝난 저장이 새 대화상자를 닫지 않는다. 실패는 알림창으로 알린다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    resetNotices()
    const save = vi.spyOn(roomsApi, 'updateRoom')
    show()
    for (const fails of [false, true]) {
      let finish!: () => void
      save.mockReturnValueOnce(new Promise((resolve, reject) => (finish = () => (fails ? reject(new Error('denied')) : resolve()))))
      const form = await openEditor('금요일 잼')
      fireEvent.click(form.getByRole('button', { name: '저장' }))
      await waitFor(() => expect(save).toHaveBeenCalledTimes(fails ? 2 : 1))
      fireEvent.click(form.getByRole('button', { name: '닫기' }))
      await openEditor('비밀 연습실')
      // 새 대화상자가 열린 뒤에 앞의 저장이 끝난다
      await act(async () => finish())
      await waitFor(() => expect(query.client.isMutating()).toBe(0))
      const other = within(editor())
      expect((other.getByRole('textbox', { name: '방 제목 (필수)' }) as HTMLInputElement).value).toBe('비밀 연습실')
      expect(other.queryByRole('alert')).toBeNull()
      fireEvent.click(other.getByRole('button', { name: '취소' }))
    }
    expect(noticeMessages()).toEqual(['방 설정 저장에 실패했습니다.'])
  })

  it('저장하는 동안에는 그 방의 설정을 다시 열 수 없고(다른 방은 열린다), 끝나면 저장한 값으로 열린다', async () => {
    let finish!: () => void
    vi.spyOn(roomsApi, 'updateRoom').mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    show()
    const form = await openEditor('금요일 잼')
    fireEvent.change(form.getByRole('textbox', { name: '방 제목 (필수)' }), { target: { value: '토요일 잼' } })
    fireEvent.click(form.getByRole('button', { name: '저장' }))
    fireEvent.click(form.getByRole('button', { name: '닫기' }))
    expect((rowButton('금요일 잼', '저장 중...') as HTMLButtonElement).disabled).toBe(true)
    expect((rowButton('비밀 연습실', '설정') as HTMLButtonElement).disabled).toBe(false)
    await act(async () => finish())
    await waitFor(() => expect(titles()).toContain('토요일 잼'))
    await waitFor(() => expect((rowButton('토요일 잼', '설정') as HTMLButtonElement).disabled).toBe(false))
    const again = await openEditor('토요일 잼')
    expect((again.getByRole('textbox', { name: '방 제목 (필수)' }) as HTMLInputElement).value).toBe('토요일 잼')
  })

  it('저장하는 동안 내 합주실을 닫았다 다시 열어도 저장 전 목록으로 덮이지 않는다', async () => {
    let finish!: () => void
    vi.spyOn(roomsApi, 'updateRoom').mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    const first = show()
    const form = await openEditor('금요일 잼')
    fireEvent.change(form.getByRole('textbox', { name: '방 제목 (필수)' }), { target: { value: '토요일 잼' } })
    fireEvent.click(form.getByRole('button', { name: '저장' }))
    first.unmount()

    // 다시 열어 시작한 조회는 저장 전 목록을 들고 늦게 온다
    let late!: (rooms: DbRoom[]) => void
    const list = vi.spyOn(roomsApi, 'listMyRooms').mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
    show()
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1))
    list.mockResolvedValue([{ ...JAM, title: '토요일 잼' }, SECRET])
    await act(async () => finish())
    await act(async () => late([JAM, SECRET]))
    await waitFor(() => expect(titles()).toEqual(['토요일 잼', '비밀 연습실']))
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('기본 선택지에 없는 정원(3명)도 그 값으로 보이고 저장된다', async () => {
    rows = [{ ...JAM, max_participants: 3 }]
    show()
    const form = await openEditor('금요일 잼')
    const capacity = form.getByRole('combobox', { name: '최대 인원 (관람 포함)' }) as HTMLSelectElement
    expect(capacity.value).toBe('3')
    expect(within(capacity).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)).toEqual(['2', '3', '4', '6', '8', '10', '12', '16', '20'])
    fireEvent.click(form.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(callsOf('update')).toHaveLength(1))
    expect(argsOf(callsOf('update')[0], 'update')[0][0]).toMatchObject({ max_participants: 3 })
  })

  it('취소·닫기는 저장하지 않고 닫으며, 다시 열면 저장된 값으로 시작한다', async () => {
    show()
    for (const name of ['취소', '닫기']) {
      const form = await openEditor('금요일 잼')
      fireEvent.change(form.getByRole('textbox', { name: '방 제목 (필수)' }), { target: { value: '버릴 이름' } })
      fireEvent.click(form.getByRole('button', { name }))
      expect(screen.queryByRole('dialog', { name: '합주실 설정' })).toBeNull()
      expect(mine()).toBeTruthy()
    }
    const form = await openEditor('금요일 잼')
    expect((form.getByRole('textbox', { name: '방 제목 (필수)' }) as HTMLInputElement).value).toBe('금요일 잼')
    expect(callsOf('update')).toHaveLength(0)
    expect(spies.onClose).not.toHaveBeenCalled()
  })

  it('Esc는 위에 뜬 설정만 닫는다', async () => {
    show()
    await openEditor('금요일 잼')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '합주실 설정' })).toBeNull()
    expect(spies.onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(spies.onClose).toHaveBeenCalledTimes(1)
  })
})
