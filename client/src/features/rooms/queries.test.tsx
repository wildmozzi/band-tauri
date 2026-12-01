// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { argsOf, createSupabaseMock } from '../../shared/test/supabaseMock'
import { createQueryWrapper } from '../../shared/test/queryWrapper'
import type { DbRoom, DetailRoom } from './roomModel'

const sb = vi.hoisted(() => ({ mock: null as ReturnType<typeof createSupabaseMock> | null }))
vi.mock('../../shared/lib/supabaseClient', async () => {
  const { createSupabaseMock } = await import('../../shared/test/supabaseMock')
  sb.mock = createSupabaseMock()
  return { supabase: sb.mock.client, isSupabaseConfigured: () => true }
})

import { useRoomEditor } from './useRoomEditor'
import { useMyRooms } from './useMyRooms'
import { roomKeys, roomsApi, useDeleteRoomMutation, useMyRoomsQuery, useRoomsQuery, useRoomTitle, useUpdateRoomMutation } from './queries'

const room = (id: string, over: Partial<DbRoom> = {}): DbRoom => ({
  id, title: id, description: null, host_id: 'u1', max_participants: 4, current_participants: 0,
  status: 'open', genre: null, tags: [], created_at: '', ...over,
})

afterEach(() => {
  sb.mock!.reset()
  vi.clearAllMocks()
})

describe('방 이름 (useRoomTitle — 미니 플레이어)', () => {
  const detail = (id: string, title: string): DetailRoom => ({ ...room(id, { title }), genre: null, tags: [], free_join: true, instrument_slots: [] } as DetailRoom)

  it('방 화면이 받아 둔 이름을 다시 조회하지 않고 쓴다. 방 id가 없으면 null이고 조회하지 않는다', async () => {
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.detail('r1'), detail('r1', '금요일 밤 잼'))
    const { result, rerender } = renderHook(({ id }: { id?: string }) => useRoomTitle(id), { wrapper, initialProps: { id: undefined as string | undefined } })
    expect(result.current).toBeNull()
    rerender({ id: 'r1' })
    expect(result.current).toBe('금요일 밤 잼')
    expect(client.isFetching()).toBe(0)
  })

  it('목록의 실시간 알림: 지금 방의 새 이름은 알림에 실린 값으로 따라가고, 어느 방이 바뀌어도 상세를 다시 읽지 않는다', async () => {
    sb.mock!.setResult('rooms', { data: [] })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.detail('r1'), detail('r1', '옛 이름'))
    const read = vi.spyOn(roomsApi, 'getRoomDetail').mockImplementation(async (id) => detail(id, '서버 이름'))
    try {
      const { result } = renderHook(() => { useRoomsQuery(); return useRoomTitle('r1') }, { wrapper })
      await waitFor(() => expect(client.isFetching()).toBe(0))

      const lists = () => sb.mock!.calls.filter(c => c.table === 'rooms').length
      const before = lists()
      for (let i = 0; i < 5; i++) await act(async () => sb.mock!.emitChange(room('other', { title: '다른 방', current_participants: i })))
      await waitFor(() => expect(lists()).toBeGreaterThan(before)) // 양성 대조: 목록은 다시 읽는다
      expect(result.current).toBe('옛 이름')

      await act(async () => sb.mock!.emitChange(room('r1', { title: '새 이름' })))
      await waitFor(() => expect(result.current).toBe('새 이름'))
      await act(async () => sb.mock!.emitChange()) // 삭제 알림(행 없음)
      expect(result.current).toBe('새 이름')
      await waitFor(() => expect(client.isFetching()).toBe(0))
      expect(read).not.toHaveBeenCalled()
      // 다음에 새로 볼 때 다시 읽게 stale 표시는 남는다
      expect(client.getQueryState(roomKeys.detail('r1'))?.isInvalidated).toBe(true)
    } finally {
      read.mockRestore()
    }
  })

  it('조회 수: 받아 둔 값이 새것이면 계속 보고 있어도 0건, 30초 넘었으면 보기 시작할 때 1건', async () => {
    vi.useFakeTimers()
    const read = vi.spyOn(roomsApi, 'getRoomDetail').mockImplementation(async (id) => detail(id, '서버 이름'))
    try {
      const { wrapper, client } = createQueryWrapper()
      client.setQueryData(roomKeys.detail('r1'), detail('r1', '옛 이름'))
      const first = renderHook(() => useRoomTitle('r1'), { wrapper })
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
      expect(read).toHaveBeenCalledTimes(0)
      expect(first.result.current).toBe('옛 이름')
      first.unmount()
      const second = renderHook(() => useRoomTitle('r1'), { wrapper })
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
      expect(read).toHaveBeenCalledTimes(1)
      expect(second.result.current).toBe('서버 이름')
    } finally {
      read.mockRestore()
      vi.useRealTimers()
    }
  })

  it('내 합주실 설정에서 이름을 바꾸면 저장 뒤 바로 따라간다', async () => {
    sb.mock!.setResult('rooms', { data: null })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.detail('r1'), detail('r1', '옛 이름'))
    const { result } = renderHook(() => ({ editor: useRoomEditor(room('r1', { title: '옛 이름' }), 'u1', () => {}), title: useRoomTitle('r1') }), { wrapper })
    act(() => result.current.editor.fields.set({ title: '새 이름' }))
    expect(result.current.title).toBe('옛 이름')
    await act(() => result.current.editor.save())
    await waitFor(() => expect(result.current.title).toBe('새 이름'))
  })
})

describe('rooms queries', () => {
  it('목록을 최신순으로 조회하고, 실시간 변경 시 다시 조회한다', async () => {
    let version = 1
    sb.mock!.setResult('rooms', () => ({ data: version === 1 ? [room('a')] : [room('a'), room('b')] }))
    const { wrapper } = createQueryWrapper()
    const { result, unmount } = renderHook(() => useRoomsQuery(), { wrapper })

    await waitFor(() => expect(result.current.data?.map(r => r.id)).toEqual(['a']))
    expect(argsOf(sb.mock!.calls[0], 'order')[0]).toEqual(['created_at', { ascending: false }])

    version = 2
    act(() => sb.mock!.emitChange())
    await waitFor(() => expect(result.current.data?.map(r => r.id)).toEqual(['a', 'b']))

    unmount()
    expect(sb.mock!.client.removeChannel).toHaveBeenCalledTimes(1)
  })

  it('실시간 변경은 비활성인 내 방 캐시도 stale로 만든다(재요청은 없음)', async () => {
    sb.mock!.setResult('rooms', { data: [room('a')] })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.mine('u1'), [room('m1')])
    const { result } = renderHook(() => useRoomsQuery(), { wrapper })
    await waitFor(() => expect(result.current.data).toHaveLength(1))
    const before = sb.mock!.calls.length

    act(() => sb.mock!.emitChange())

    expect(client.getQueryState(roomKeys.mine('u1'))?.isInvalidated).toBe(true)
    await waitFor(() => expect(sb.mock!.calls.length).toBe(before + 1)) // 목록만 다시 읽음
  })

  it('내 방은 볼 때마다 캐시가 fresh여도 서버에서 다시 읽고, 읽는 동안은 불러오는 중이다', async () => {
    sb.mock!.setResult('rooms', { data: [room('server')] })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.mine('u1'), [room('cached')])
    const { result } = renderHook(() => useMyRooms('u1'), { wrapper })
    expect(result.current.list).toEqual({ status: 'loading' })

    await waitFor(() => expect(result.current.list).toMatchObject({ status: 'ready', rooms: [{ id: 'server' }] }))
    expect(argsOf(sb.mock!.calls[0], 'eq')).toEqual([['host_id', 'u1']])
    expect(argsOf(sb.mock!.calls[0], 'order')[0]).toEqual(['created_at', { ascending: false }])
  })

  it('내 방은 사용자가 있어야 host_id로 조회한다', async () => {
    sb.mock!.setResult('rooms', { data: [room('m1')] })
    const { wrapper } = createQueryWrapper()
    const { result, rerender } = renderHook(({ userId }) => useMyRoomsQuery(userId), { wrapper, initialProps: { userId: undefined as string | undefined } })

    expect(sb.mock!.client.from).not.toHaveBeenCalled()
    rerender({ userId: 'u1' })
    await waitFor(() => expect(result.current.data?.map(r => r.id)).toEqual(['m1']))
    expect(argsOf(sb.mock!.calls[0], 'eq')).toContainEqual(['host_id', 'u1'])
  })

  it('삭제는 방장 조건으로 지우고 내 방 캐시에서 빼며 목록을 무효화한다', async () => {
    sb.mock!.setResult('rooms', { data: null })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.mine('u1'), [room('m1'), room('m2')])
    client.setQueryData(roomKeys.list(), [room('m1')])
    const { result } = renderHook(() => useDeleteRoomMutation(), { wrapper })

    await act(() => result.current.mutateAsync({ roomId: 'm1', userId: 'u1' }))

    const del = sb.mock!.calls.find(c => c.chain.some(([m]) => m === 'delete'))!
    expect(argsOf(del, 'eq')).toEqual([['id', 'm1'], ['host_id', 'u1']])
    expect((client.getQueryData(roomKeys.mine('u1')) as DbRoom[]).map(r => r.id)).toEqual(['m2'])
    expect(client.getQueryState(roomKeys.list())?.isInvalidated).toBe(true)
  })

  it('삭제 실패면 캐시를 건드리지 않고 오류를 던진다', async () => {
    sb.mock!.setResult('rooms', { error: { message: 'denied' } })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.mine('u1'), [room('m1')])
    const { result } = renderHook(() => useDeleteRoomMutation(), { wrapper })

    await expect(result.current.mutateAsync({ roomId: 'm1', userId: 'u1' })).rejects.toEqual({ message: 'denied' })
    expect((client.getQueryData(roomKeys.mine('u1')) as DbRoom[]).map(r => r.id)).toEqual(['m1'])
  })

  it('수정은 내 방 캐시에 패치를 적용한다', async () => {
    sb.mock!.setResult('rooms', { data: null })
    const { wrapper, client } = createQueryWrapper()
    client.setQueryData(roomKeys.mine('u1'), [room('m1')])
    const { result } = renderHook(() => useUpdateRoomMutation(), { wrapper })

    await act(() => result.current.mutateAsync({ roomId: 'm1', userId: 'u1', update: { title: '새 제목' } }))

    expect((client.getQueryData(roomKeys.mine('u1')) as DbRoom[])[0].title).toBe('새 제목')
  })
})
