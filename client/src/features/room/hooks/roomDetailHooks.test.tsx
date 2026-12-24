// @vitest-environment jsdom
// 방 상세 query 훅(features/rooms)과 RoomDetail 페이지 훅(features/room/hooks) — 직접 Supabase 호출을 옮긴 부분
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { argsOf, createSupabaseMock } from '../../../shared/test/supabaseMock'
import { createQueryWrapper } from '../../../shared/test/queryWrapper'

type AuthSession = { user: { id: string } } | null
const sb = vi.hoisted(() => ({
  mock: null as ReturnType<typeof createSupabaseMock> | null,
  /** AuthProvider가 구독한 Supabase 인증 이벤트 (사용자 전환을 흉내낸다) */
  authCb: null as null | ((event: string, session: AuthSession) => void),
  user: null as null | { id: string },
}))
vi.mock('../../../shared/lib/supabaseClient', async () => {
  const { createSupabaseMock } = await import('../../../shared/test/supabaseMock')
  sb.mock = createSupabaseMock()
  Object.assign(sb.mock.client.auth, {
    getUser: vi.fn(async () => ({ data: { user: sb.user } })),
    onAuthStateChange: vi.fn((cb: (event: string, session: AuthSession) => void) => {
      sb.authCb = cb
      return { data: { subscription: { unsubscribe: vi.fn() } } }
    }),
  })
  return { supabase: sb.mock.client, isSupabaseConfigured: () => true }
})

const navigate = vi.hoisted(() => vi.fn())
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }))

const setRoomPassword = vi.hoisted(() => vi.fn(async (_roomId: string, pw: string | null) => pw !== null))
vi.mock('../../rooms/roomApi', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../rooms/roomApi')>()
  return { ...original, setRoomPassword }
})

import { forgetRoomDetail, roomKeys, useRoomDetailQuery, useSyncParticipantsMutation } from '../../rooms'
import type { DetailRoom } from '../roomDetailModel'
import { useRoomDetailData } from './useRoomDetailData'
import { useRoomHostActions } from './useRoomHostActions'
import { useRoomSettingsForm } from './useRoomSettingsForm'
import { AuthProvider } from '../../auth'
import { noticeMessages, resetNotices, stubConfirm } from '../../../shared/ui/notify/testing'

const dbRow = (over: Record<string, unknown> = {}) => ({
  id: 'r1', title: '방', description: null, host_id: 'h1', max_participants: 8, current_participants: 1,
  status: 'open', genre: '록', tags: ['초보환영'], free_join: null, instrument_slots: null, ...over,
})

const detail = (over: Partial<DetailRoom> = {}): DetailRoom => ({
  id: 'r1', title: '방', description: null, host_id: 'h1', max_participants: 8, current_participants: 1,
  status: 'open', genre: '록', tags: [], free_join: true, instrument_slots: [{ instrument: 'vocal', count: 1 }],
  is_private: false, has_password: false, ...over,
})

beforeEach(() => {
  resetNotices()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  resetNotices()
  cleanup()
  sb.mock!.reset()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

describe('방 상세 query', () => {
  it('get_room RPC로 읽고 기본값(자유참여, 기본 5슬롯)을 채운다', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [dbRow()] })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomDetailQuery('r1'), { wrapper })

    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(sb.mock!.client.rpc).toHaveBeenCalledWith('get_room', { p_room_id: 'r1' })
    expect(result.current.data?.free_join).toBe(true)
    expect(result.current.data?.instrument_slots.map(s => s.instrument)).toEqual(['vocal', 'guitar', 'bass', 'keyboard', 'drums'])
  })

  it('없는 방이면 재시도 없이 오류', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [] })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomDetailQuery('nope'), { wrapper })

    await waitFor(() => expect(result.current.isError).toBe(true))
    expect((result.current.error as Error).message).toBe('room not found')
    expect(sb.mock!.client.rpc).toHaveBeenCalledTimes(1)
  })

  it('roomId가 없으면 조회하지 않는다', () => {
    const { wrapper } = createQueryWrapper()
    renderHook(() => useRoomDetailQuery(undefined), { wrapper })
    expect(sb.mock!.client.rpc).not.toHaveBeenCalled()
  })

  it('참여자 수 동기화: 서버가 기록한 값을 다시 읽어(쓰지 않음) 상세 캐시를 고치며 목록을 무효화한다', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [dbRow({ current_participants: 3 })] })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.detail('r1'), detail())
    client.setQueryData(roomKeys.list(), [])
    const { result } = renderHook(() => useSyncParticipantsMutation(), { wrapper })

    await act(() => result.current.mutateAsync({ roomId: 'r1' }))

    expect(sb.mock!.client.rpc).toHaveBeenCalledWith('get_room', { p_room_id: 'r1' })
    expect(sb.mock!.client.from).not.toHaveBeenCalled()
    expect(client.getQueryData<DetailRoom>(roomKeys.detail('r1'))?.current_participants).toBe(3)
    expect(client.getQueryState(roomKeys.list())?.isInvalidated).toBe(true)
  })

  it('forgetRoomDetail은 그 방 상세 캐시만 지운다', () => {
    const { client } = createQueryWrapper()
    client.setQueryData(roomKeys.detail('r1'), detail())
    client.setQueryData(roomKeys.detail('r2'), detail({ id: 'r2' }))
    forgetRoomDetail(client, 'r1')
    expect(client.getQueryData(roomKeys.detail('r1'))).toBeUndefined()
    expect(client.getQueryData(roomKeys.detail('r2'))).toBeDefined()
  })
})

describe('useRoomDetailData', () => {
  it('방과 방장 닉네임(없으면 알 수 없음)을 준다', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [dbRow()] })
    sb.mock!.setResult('profiles', { data: null })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomDetailData('r1'), { wrapper })

    expect(result.current.loading).toBe(true)
    expect(result.current.hostNickname).toBeNull()
    await waitFor(() => expect(result.current.hostNickname).toBe('알 수 없음'))
    expect(result.current.room?.id).toBe('r1')
    expect(result.current.loading).toBe(false)
    const profileCall = sb.mock!.calls.find(c => c.table === 'profiles')!
    expect(argsOf(profileCall, 'eq')).toEqual([['id', 'h1']])
  })

  it('방장 닉네임이 있으면 그대로', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [dbRow()] })
    sb.mock!.setResult('profiles', { data: { nickname: '방장님' } })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomDetailData('r1'), { wrapper })
    await waitFor(() => expect(result.current.hostNickname).toBe('방장님'))
  })

  it('방을 못 찾으면 목록으로 이동한다', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [] })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomDetailData('nope'), { wrapper })

    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/rooms'))
    expect(result.current.room).toBeNull()
    expect(result.current.loading).toBe(false)
  })
})

describe('합주실에 있는 동안 사용자가 바뀔 때 (리뷰 M1)', () => {
  it('다른 탭 로그아웃·세션 만료·계정 전환에도 방 화면이 로딩으로 바뀌거나 목록으로 이동하지 않는다', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [dbRow()] })
    sb.mock!.setResult('profiles', { data: { nickname: '방장님' } })
    // 실제 AuthProvider(사용자 전환 시 Query 캐시 초기화)로 감싼다
    sb.user = { id: 'u1' }
    const { wrapper: QueryWrapper } = createQueryWrapper()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryWrapper><AuthProvider>{children}</AuthProvider></QueryWrapper>
    const seen: { loading: boolean; room: boolean }[] = []
    const { result } = renderHook(() => {
      const data = useRoomDetailData('r1')
      seen.push({ loading: data.loading, room: data.room !== null })
      return data
    }, { wrapper })
    await waitFor(() => expect(result.current.hostNickname).toBe('방장님'))
    await waitFor(() => expect(sb.authCb).not.toBeNull())
    const rpcBefore = sb.mock!.client.rpc.mock.calls.length
    seen.length = 0

    await act(async () => sb.authCb!('SIGNED_OUT', null)) // 다른 탭에서 로그아웃 / refresh token 만료
    await act(async () => sb.authCb!('SIGNED_IN', { user: { id: 'u2' } })) // 다른 계정으로 로그인
    await act(async () => {})

    expect(seen.every(s => s.room && !s.loading)).toBe(true)
    expect(result.current.room?.id).toBe('r1')
    expect(result.current.hostNickname).toBe('방장님')
    expect(navigate).not.toHaveBeenCalled()
    expect(sb.mock!.client.rpc.mock.calls.length).toBe(rpcBefore) // 방 상세는 다시 읽지도 않는다
  })
})

describe('방 상세 재입장 (리뷰 L1)', () => {
  it('캐시가 있어도 마운트하면 다시 확인하고, 그 사이 삭제됐으면 목록으로 이동한다', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [] })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.detail('r1'), detail())
    const { result } = renderHook(() => useRoomDetailData('r1'), { wrapper })

    expect(result.current.room?.id).toBe('r1') // 캐시를 바로 보여주고
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/rooms'))
    expect(sb.mock!.client.rpc).toHaveBeenCalledTimes(1)
  })

  it('일시적 조회 오류면 보던 방을 유지한다', async () => {
    sb.mock!.setResult('rpc:get_room', { error: { message: 'no fn' } })
    sb.mock!.setResult('rooms', { error: { message: 'network' } })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.detail('r1'), detail())
    const { result } = renderHook(() => useRoomDetailData('r1'), { wrapper })

    await waitFor(() => expect(sb.mock!.calls.some(c => c.table === 'rpc:get_room')).toBe(true))
    await act(async () => {})
    expect(navigate).not.toHaveBeenCalled()
    expect(result.current.room?.id).toBe('r1')
  })

  it.each([
    ['네트워크 실패', { code: '', message: 'TypeError: Failed to fetch' }],
    ['401', { code: 'PGRST301', message: 'JWT expired' }],
    ['5xx', { message: 'Service Unavailable' }],
  ])('네트워크 복구 때의 재조회가 %s로 실패해도 "없음"이 아니다 (비공개 방: 일반 조회는 0행, #268 H-1)', async (_name, error) => {
    sb.mock!.setResult('rpc:get_room', { data: [dbRow({ is_private: true })] })
    sb.mock!.setResult('rooms', { data: null })
    const { wrapper, client } = createQueryWrapper()
    const { result } = renderHook(() => useRoomDetailData('r1'), { wrapper })
    await waitFor(() => expect(result.current.room?.id).toBe('r1'))

    sb.mock!.setResult('rpc:get_room', { error })
    const before = sb.mock!.client.rpc.mock.calls.length
    const reconnect = () => act(() => {
      // 복구 때는 오래된(staleTime 30초가 지난) 조회만 다시 돈다
      client.setQueryData(roomKeys.detail('r1'), (d: DetailRoom | undefined) => d, { updatedAt: Date.now() - 60_000 })
      onlineManager.setOnline(false)
      onlineManager.setOnline(true)
    })
    reconnect()
    await waitFor(() => expect(sb.mock!.client.rpc.mock.calls.length).toBe(before + 1))
    await waitFor(() => expect(console.error).toHaveBeenCalled()) // 조회 실패를 처리했다
    expect(result.current.notFound).toBe(false)
    expect(result.current.room?.id).toBe('r1')
    expect(navigate).not.toHaveBeenCalled()

    // 다음 복구 때 RPC가 성공해 0행이면 진짜 없음
    sb.mock!.setResult('rpc:get_room', { data: [] })
    reconnect()
    await waitFor(() => expect(result.current.notFound).toBe(true))
    expect(navigate).toHaveBeenCalledWith('/rooms')
  })

  it('uuid 형식이 아닌 id(잘린 초대 링크·오타 — PostgREST 22P02)는 일시 오류가 아니라 없는 방: 목록으로 (#197 리뷰 L-1)', async () => {
    sb.mock!.setResult('rpc:get_room', { error: { code: '22P02', message: 'invalid input syntax for type uuid' } })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomDetailData('not-a-uuid'), { wrapper })
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/rooms'))
    expect(result.current.loadError).toBe(false)
    expect(sb.mock!.calls.some(c => c.table === 'rooms')).toBe(false) // 폴백 select까지 가지 않는다
  })

  it('캐시 없이 처음 여는데 일시적 조회 오류면 목록으로 가지 않고 오류 + 다시 시도', async () => {
    sb.mock!.setResult('rpc:get_room', { error: { message: 'no fn' } })
    sb.mock!.setResult('rooms', { error: { message: 'network' } })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomDetailData('r1'), { wrapper })

    await waitFor(() => expect(result.current.loadError).toBe(true))
    expect(navigate).not.toHaveBeenCalled()
    expect(result.current.room).toBeNull()

    // 복구 뒤 다시 시도하면 방을 받는다
    sb.mock!.setResult('rpc:get_room', { data: [dbRow()] })
    act(() => result.current.retry())
    await waitFor(() => expect(result.current.room?.id).toBe('r1'))
    expect(result.current.loadError).toBe(false)
  })

  it('방장 닉네임 조회가 실패하면 재시도 없이 바로 알 수 없음 (리뷰 L3)', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [dbRow()] })
    sb.mock!.setResult('profiles', { error: { message: 'rls' } })
    const { wrapper, client } = createQueryWrapper()
    client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: 1, retryDelay: 1000 } })
    const { result } = renderHook(() => useRoomDetailData('r1'), { wrapper })

    await waitFor(() => expect(result.current.hostNickname).toBe('알 수 없음'), { timeout: 500 })
    expect(sb.mock!.calls.filter(c => c.table === 'profiles')).toHaveLength(1)
  })
})

describe('useRoomSettingsForm', () => {
  it('저장: 방장 조건으로 rooms를 고치고, 비밀번호를 서버로 보낸 뒤 상세 캐시를 갱신한다', async () => {
    sb.mock!.setResult('rooms', { data: null })
    const { wrapper, client } = createQueryWrapper()
    const room = detail({ instrument_slots: [{ instrument: 'vocal', count: 1 }, { instrument: 'drums', count: 1 }] })
    client.setQueryData(roomKeys.detail('r1'), room)
    const { result } = renderHook(() => useRoomSettingsForm(room, 'r1', 'h1', true), { wrapper })

    act(() => result.current.openRoomSettings())
    act(() => {
      result.current.fields.set({ title: '  새 제목 ' })
      result.current.fields.setSlotCount('drums', 0)
      result.current.setEditIsPrivate(true)
      result.current.setEditPasswordMode('set')
      result.current.setEditPassword('secret12')
    })
    await act(() => result.current.handleSaveRoomSettings())

    const update = sb.mock!.calls.find(c => c.chain.some(([m]) => m === 'update'))!
    expect(argsOf(update, 'eq')).toEqual([['id', 'r1'], ['host_id', 'h1']])
    const payload = argsOf(update, 'update')[0][0] as Record<string, unknown>
    expect(payload.title).toBe('새 제목')
    expect(payload.instrument_slots).toEqual([{ instrument: 'vocal', count: 1 }])
    expect(payload.is_private).toBe(true)
    expect(setRoomPassword).toHaveBeenCalledWith('r1', 'secret12')

    const cached = client.getQueryData<DetailRoom>(roomKeys.detail('r1'))!
    expect(cached.title).toBe('새 제목')
    expect(cached.is_private).toBe(true)
    expect(cached.has_password).toBe(true)
    expect(result.current.showRoomSettings).toBe(false)
  })

  it('마이그레이션 008 전 방(is_private 없음)에는 is_private를 보내지 않는다', async () => {
    sb.mock!.setResult('rooms', { data: null })
    const { wrapper } = createQueryWrapper()
    const room = detail({ is_private: undefined, has_password: undefined })
    const { result } = renderHook(() => useRoomSettingsForm(room, 'r1', 'h1', true), { wrapper })

    act(() => result.current.openRoomSettings())
    await act(() => result.current.handleSaveRoomSettings())

    const update = sb.mock!.calls.find(c => c.chain.some(([m]) => m === 'update'))!
    expect(argsOf(update, 'update')[0][0]).not.toHaveProperty('is_private')
    expect(setRoomPassword).not.toHaveBeenCalled()
  })

  it('제목이 비면 저장하지 않고 제목 칸에 이유를 보인다(알림 줄이 아니다) — 고치면 사라지고, 다시 열면 없다', async () => {
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomSettingsForm(detail(), 'r1', 'h1', true), { wrapper })

    act(() => result.current.openRoomSettings())
    act(() => result.current.fields.set({ title: '   ' }))
    await act(() => result.current.handleSaveRoomSettings())

    expect(result.current.titleError).toBe('방 제목을 입력하세요.')
    expect(result.current.invalidAttempts).toBe(1)
    expect(noticeMessages()).toEqual([])
    expect(sb.mock!.client.from).not.toHaveBeenCalled()
    expect(result.current.showRoomSettings).toBe(true)

    act(() => result.current.fields.set({ title: '새 제목' }))
    expect(result.current.titleError).toBeNull()
    act(() => result.current.fields.set({ title: '' }))
    expect(result.current.titleError).toBe('방 제목을 입력하세요.')
    act(() => result.current.closeRoomSettings())
    act(() => result.current.openRoomSettings())
    expect(result.current.titleError).toBeNull()
  })

  it('저장하는 동안 닫고 다시 열면, 끝난 저장이 새로 연 대화상자를 닫지 않는다', async () => {
    sb.mock!.setResult('rooms', { data: null })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomSettingsForm(detail(), 'r1', 'h1', true), { wrapper })
    let finish!: () => void
    vi.mocked(setRoomPassword).mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(true))))

    act(() => result.current.openRoomSettings())
    act(() => {
      result.current.fields.set({ title: '새 제목' })
      result.current.setEditIsPrivate(true)
      result.current.setEditPasswordMode('set')
      result.current.setEditPassword('secret12')
    })
    let saving!: Promise<void>
    await act(async () => { saving = result.current.handleSaveRoomSettings() })
    act(() => result.current.closeRoomSettings())
    act(() => result.current.openRoomSettings())
    const reopened = () => ({ title: result.current.fields.values.title, isPrivate: result.current.editIsPrivate, mode: result.current.editPasswordMode, password: result.current.editPassword })
    const savedValues = { title: '새 제목', isPrivate: true, mode: 'set', password: 'secret12' }
    // 저장 전 값으로 되돌아가지 않는다(다음 저장이 방금 저장을 되돌리지 않게)
    expect(reopened()).toEqual(savedValues)
    await act(async () => {
      finish()
      await saving
    })
    expect(result.current.showRoomSettings).toBe(true)
    expect(result.current.settingsSaving).toBe(false)
    expect(reopened()).toEqual(savedValues)
  })

  it('잘못된 비밀번호면 저장하지 않고 알린다', async () => {
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomSettingsForm(detail(), 'r1', 'h1', true), { wrapper })

    act(() => result.current.openRoomSettings())
    act(() => {
      result.current.setEditPasswordMode('set')
      result.current.setEditPassword('1')
    })
    await act(() => result.current.handleSaveRoomSettings())

    expect(result.current.passwordError).toBeTruthy()
    expect(result.current.titleError).toBeNull()
    expect(noticeMessages()).toEqual([])
    expect(sb.mock!.client.from).not.toHaveBeenCalled()
    expect(result.current.showRoomSettings).toBe(true)
  })

  it('DB 저장이 실패하면 캐시를 바꾸지 않고 모달을 연 채 알린다', async () => {
    sb.mock!.setResult('rooms', { error: new Error('denied') })
    const { wrapper, client } = createQueryWrapper()
    const room = detail()
    client.setQueryData(roomKeys.detail('r1'), room)
    const { result } = renderHook(() => useRoomSettingsForm(room, 'r1', 'h1', true), { wrapper })

    act(() => result.current.openRoomSettings())
    act(() => result.current.fields.set({ title: '바뀐 제목' }))
    await act(() => result.current.handleSaveRoomSettings())

    expect(noticeMessages()).toContainEqual('설정 저장에 실패했습니다: denied')
    expect(client.getQueryData<DetailRoom>(roomKeys.detail('r1'))?.title).toBe('방')
    expect(result.current.showRoomSettings).toBe(true)
  })

  it('방장이 아니면 아무것도 하지 않는다', async () => {
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useRoomSettingsForm(detail(), 'r1', 'u2', false), { wrapper })
    act(() => result.current.openRoomSettings())
    await act(() => result.current.handleSaveRoomSettings())
    expect(sb.mock!.client.from).not.toHaveBeenCalled()
  })
})

describe('useRoomHostActions', () => {
  it('삭제: 확인 후 방장 조건으로 지우고, 퇴장·이동한 뒤 상세 캐시를 지운다', async () => {
    const confirm = stubConfirm(true)
    sb.mock!.setResult('rooms', { data: null })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.detail('r1'), detail())
    const leaveRoom = vi.fn()
    const { result } = renderHook(
      () => useRoomHostActions({ roomId: 'r1', userId: 'h1', isHost: true, peerCount: 2, leaveRoom }),
      { wrapper },
    )

    await act(() => result.current.handleDeleteRoom())

    const del = sb.mock!.calls.find(c => c.chain.some(([m]) => m === 'delete'))!
    expect(argsOf(del, 'eq')).toEqual([['id', 'r1'], ['host_id', 'h1']])
    expect(leaveRoom).toHaveBeenCalled()
    expect(navigate).toHaveBeenCalledWith('/rooms')
    expect(client.getQueryData(roomKeys.detail('r1'))).toBeUndefined()
    expect(confirm.requests).toMatchObject([{ title: '이 합주실을 삭제할까요?', message: '삭제하면 되돌릴 수 없습니다.', danger: true }])
  })

  it('삭제 취소면 아무것도 하지 않는다', async () => {
    stubConfirm(false)
    const { wrapper } = createQueryWrapper()
    const leaveRoom = vi.fn()
    const { result } = renderHook(
      () => useRoomHostActions({ roomId: 'r1', userId: 'h1', isHost: true, peerCount: 0, leaveRoom }),
      { wrapper },
    )
    await act(() => result.current.handleDeleteRoom())
    expect(sb.mock!.client.from).not.toHaveBeenCalled()
    expect(leaveRoom).not.toHaveBeenCalled()
  })

  it('동기화: 서버가 기록한 참여자 수를 보여준다 (클라이언트는 쓰지 않는다)', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [dbRow({ current_participants: 4 })] })
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(
      () => useRoomHostActions({ roomId: 'r1', userId: 'h1', isHost: true, peerCount: 2, leaveRoom: vi.fn() }),
      { wrapper },
    )
    await act(() => result.current.handleSyncParticipants())
    expect(sb.mock!.client.from).not.toHaveBeenCalled()
    expect(noticeMessages()).toContainEqual('서버 기준 참여자 수: 4명')
  })
})
