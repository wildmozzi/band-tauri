// 방 하나 조회: "없음"(null → 화면이 세션을 끝냄)은 확실할 때만. 일시·알 수 없는 오류는 던진다 (#268 리뷰 H-1)
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { createSupabaseMock } from '../../shared/test/supabaseMock'

const sb = vi.hoisted(() => ({ mock: null as ReturnType<typeof createSupabaseMock> | null }))
vi.mock('../../shared/lib/supabaseClient', async () => {
  const { createSupabaseMock } = await import('../../shared/test/supabaseMock')
  sb.mock = createSupabaseMock()
  return { supabase: sb.mock.client, isSupabaseConfigured: () => true }
})

import { fetchRoomById } from './roomApi'

afterEach(() => {
  sb.mock!.reset()
  vi.clearAllMocks()
})

const selects = () => sb.mock!.calls.filter(c => c.table === 'rooms').length

describe('fetchRoomById', () => {
  it.each([
    ['네트워크 실패', { code: '', message: 'TypeError: Failed to fetch' }],
    ['401(토큰 만료)', { code: 'PGRST301', message: 'JWT expired' }],
    ['statement timeout', { code: '57014', message: 'canceling statement' }],
    ['503·코드 없음', { message: 'Service Unavailable' }],
  ])('%s: 던지고, RLS가 0행을 주는 폴백을 부르지 않는다', async (_name, error) => {
    sb.mock!.setResult('rpc:get_room', { error })
    sb.mock!.setResult('rooms', { data: null }) // 비공개 방: RLS가 숨긴 0행
    await expect(fetchRoomById('r1')).rejects.toMatchObject(error)
    expect(selects()).toBe(0)
  })

  it.each(['PGRST202', '42883'])('함수 없음(%s): 폴백하되 0행은 "없음"으로 보지 않는다', async (code) => {
    sb.mock!.setResult('rpc:get_room', { error: { code, message: 'no function' } })
    sb.mock!.setResult('rooms', { data: { id: 'r1' } })
    await expect(fetchRoomById('r1')).resolves.toEqual({ id: 'r1' })
    sb.mock!.setResult('rooms', { data: null })
    await expect(fetchRoomById('r1')).rejects.toMatchObject({ code })
  })

  it('진짜 없음: RPC가 성공해 0행이거나 id 형식이 틀렸으면 null', async () => {
    sb.mock!.setResult('rpc:get_room', { data: [] })
    await expect(fetchRoomById('r1')).resolves.toBeNull()
    sb.mock!.setResult('rpc:get_room', { error: { code: '22P02', message: 'uuid' } })
    await expect(fetchRoomById('x')).resolves.toBeNull()
    expect(selects()).toBe(0)
  })
})
