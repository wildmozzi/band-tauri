import { useState } from 'react'
import { customTagToAdd, instrumentsNotInSlots, setSlotCount, toggleTag, totalSlotCount, type RoomEditFields } from './roomModel'

/** 방 만들기·내 합주실 설정·합주실 안의 방 설정이 같이 쓰는 입력 상태(제목·설명·장르·인원·태그·악기 구성·참여 방식). 모양은 form/RoomFields */
export function useRoomFields(initial: RoomEditFields) {
  const [values, setValues] = useState(initial)
  const [customTag, setCustomTag] = useState('')

  return {
    values,
    /** 고친 값만 바꾼다 */
    set: (patch: Partial<RoomEditFields>) => setValues((v) => ({ ...v, ...patch })),
    /** 값을 통째로 바꾸고 쓰던 태그를 비운다(설정을 다시 열 때) */
    reset: (next: RoomEditFields) => {
      setValues(next)
      setCustomTag('')
    },
    /** 쓰고 있는(아직 더하지 않은) 태그 */
    customTag,
    setCustomTag,
    /** 쓴 태그를 더하고 입력을 비운다. 비었거나 이미 있으면 그대로 둔다 */
    addCustomTag: () => {
      const tag = customTagToAdd(values.tags, customTag)
      if (!tag) return
      setValues((v) => ({ ...v, tags: [...v.tags, tag] }))
      setCustomTag('')
    },
    toggleTag: (tag: string) => setValues((v) => ({ ...v, tags: toggleTag(v.tags, tag) })),
    setSlotCount: (instrument: string, count: number) => setValues((v) => ({ ...v, instrumentSlots: setSlotCount(v.instrumentSlots, instrument, count) })),
    /** 이미 있는 악기는 다시 넣지 않는다 */
    addInstrument: (instrument: string) =>
      setValues((v) =>
        v.instrumentSlots.some((s) => s.instrument === instrument) ? v : { ...v, instrumentSlots: [...v.instrumentSlots, { instrument, count: 1 }] },
      ),
    removeInstrument: (instrument: string) => setValues((v) => ({ ...v, instrumentSlots: v.instrumentSlots.filter((s) => s.instrument !== instrument) })),
    /** 아직 넣지 않은 악기 */
    availableToAdd: instrumentsNotInSlots(values.instrumentSlots),
    totalSlots: totalSlotCount(values.instrumentSlots),
  }
}

export type RoomFieldsState = ReturnType<typeof useRoomFields>
