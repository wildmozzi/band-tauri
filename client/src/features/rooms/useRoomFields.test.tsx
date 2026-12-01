// @vitest-environment jsdom
// 방 만들기·설정이 같이 쓰는 입력 상태: 값 고치기, 태그, 악기 구성
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { NEW_ROOM_FIELDS } from './roomModel'
import { useRoomFields } from './useRoomFields'

const setup = () => renderHook(() => useRoomFields(NEW_ROOM_FIELDS)).result

describe('useRoomFields', () => {
  it('새 방의 처음 값', () => {
    expect(setup().current.values).toEqual({
      title: '',
      description: '',
      genre: '록',
      maxParticipants: 8,
      freeJoin: true,
      tags: [],
      instrumentSlots: ['vocal', 'guitar', 'bass', 'keyboard', 'drums'].map((instrument) => ({ instrument, count: 1 })),
    })
  })

  it('set은 고친 값만 바꾸고, 한 번에 여러 번 불러도 앞의 값이 남는다', () => {
    const form = setup()
    act(() => {
      form.current.set({ title: '잼' })
      form.current.set({ genre: '재즈', freeJoin: false })
    })
    expect(form.current.values).toEqual({ ...NEW_ROOM_FIELDS, title: '잼', genre: '재즈', freeJoin: false })
  })

  it('악기: 없는 악기를 한 자리로 더하고, 있는 악기는 다시 더하지 않고, 자리 수는 0~10, 뺄 수 있다', () => {
    const form = setup()
    expect(form.current.totalSlots).toBe(5)
    expect(form.current.availableToAdd.map((i) => i.id)).toEqual(['other'])
    act(() => form.current.addInstrument('other'))
    expect(form.current.values.instrumentSlots[5]).toEqual({ instrument: 'other', count: 1 })
    expect(form.current.availableToAdd).toEqual([])
    act(() => form.current.setSlotCount('other', 99))
    expect(form.current.totalSlots).toBe(15)
    act(() => form.current.addInstrument('other'))
    expect(form.current.totalSlots).toBe(15)
    act(() => form.current.removeInstrument('vocal'))
    expect(form.current.values.instrumentSlots.map((s) => s.instrument)).toEqual(['guitar', 'bass', 'keyboard', 'drums', 'other'])
    expect(form.current.availableToAdd.map((i) => i.id)).toEqual(['vocal'])
    // 처음 값(공유 상수)은 그대로다
    expect(NEW_ROOM_FIELDS.instrumentSlots).toHaveLength(5)
  })

  it('직접 쓴 태그는 더하면 입력을 비우고, 중복이거나 비었으면 그대로 둔다', () => {
    const form = setup()
    act(() => form.current.setCustomTag(' 재즈 '))
    act(() => form.current.addCustomTag())
    expect(form.current.values.tags).toEqual(['재즈'])
    expect(form.current.customTag).toBe('')
    act(() => form.current.setCustomTag('재즈'))
    act(() => form.current.addCustomTag())
    expect(form.current.values.tags).toEqual(['재즈'])
    expect(form.current.customTag).toBe('재즈')
    act(() => form.current.setCustomTag('  '))
    act(() => form.current.addCustomTag())
    expect(form.current.values.tags).toEqual(['재즈'])
  })

  it('toggleTag는 없으면 더하고 있으면 뺀다', () => {
    const form = setup()
    act(() => form.current.toggleTag('커버곡'))
    act(() => form.current.toggleTag('초보환영'))
    expect(form.current.values.tags).toEqual(['커버곡', '초보환영'])
    act(() => form.current.toggleTag('커버곡'))
    expect(form.current.values.tags).toEqual(['초보환영'])
  })

  it('reset은 값을 통째로 바꾸고 쓰던 태그를 비운다', () => {
    const form = setup()
    act(() => {
      form.current.set({ title: '고친 제목' })
      form.current.setCustomTag('쓰던 태그')
    })
    const next = { ...NEW_ROOM_FIELDS, title: '다른 방', tags: ['커버곡'] }
    act(() => form.current.reset(next))
    expect(form.current.values).toEqual(next)
    expect(form.current.customTag).toBe('')
  })
})
