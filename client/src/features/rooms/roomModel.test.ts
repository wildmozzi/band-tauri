import { describe, expect, it } from 'vitest'
import {
  buildRoomUpdate,
  customTagToAdd,
  DEFAULT_EDIT_SLOTS,
  effectiveRoomCapacity,
  MAX_PARTICIPANT_OPTIONS,
  maxParticipantOptionsFor,
  ROOM_CAPACITY_MAX,
  ROOM_CAPACITY_MIN,
  instrumentsNotInSlots,
  MAX_PARTICIPANTS_HINT,
  maxParticipantsOptionLabel,
  myRoomStatusLabel,
  normalizeDetailRoom,
  publicRooms,
  roomEditFieldsOf,
  roomStatusLabel,
  setSlotCount,
  toRoom,
  toggleTag,
  totalSlotCount,
  validateRoomTitle,
  type DbRoom,
} from './roomModel'
import { toggleSingleExpanded } from './useExpandedTags'

const dbRoom = (over: Partial<DbRoom> = {}): DbRoom => ({
  id: 'r1',
  title: '세션',
  description: null,
  host_id: 'h',
  max_participants: 8,
  current_participants: 2,
  status: 'open',
  genre: null,
  tags: [],
  created_at: '2026-01-01T00:00:00Z',
  ...over,
})

describe('toRoom', () => {
  it('누락 필드에 기본값을 채운다', () => {
    expect(toRoom(dbRoom({ tags: undefined as unknown as string[] }))).toEqual({
      id: 'r1',
      title: '세션',
      vibe: '함께 음악을 만들어요',
      genre: '기타',
      musicians: 2,
      capacity: 8,
      status: 'open',
      tags: [],
      instrumentSlots: [],
      freeJoin: true,
      hasPassword: false,
    })
  })

  it('비밀번호 방 표시 (P2-6)', () => {
    expect(toRoom(dbRoom({ has_password: true })).hasPassword).toBe(true)
  })

  it('값이 있으면 그대로 옮긴다', () => {
    const room = toRoom(dbRoom({
      description: '재즈',
      genre: '재즈',
      free_join: false,
      tags: ['a'],
      instrument_slots: [{ instrument: 'bass', count: 2 }],
      status: 'locked',
    }))
    expect(room).toMatchObject({
      vibe: '재즈', genre: '재즈', freeJoin: false, tags: ['a'], status: 'locked',
      instrumentSlots: [{ instrument: 'bass', count: 2 }],
    })
  })
})

describe('태그/슬롯 순수 함수', () => {
  it('toggleTag', () => {
    expect(toggleTag(['a', 'b'], 'a')).toEqual(['b'])
    expect(toggleTag(['a'], 'b')).toEqual(['a', 'b'])
  })

  it('setSlotCount는 0..10으로 자른다', () => {
    const slots = [{ instrument: 'vocal', count: 1 }, { instrument: 'bass', count: 3 }]
    expect(setSlotCount(slots, 'vocal', -1)[0].count).toBe(0)
    expect(setSlotCount(slots, 'vocal', 11)[0].count).toBe(10)
    expect(setSlotCount(slots, 'vocal', 4)).toEqual([{ instrument: 'vocal', count: 4 }, { instrument: 'bass', count: 3 }])
  })

  it('instrumentsNotInSlots / totalSlotCount', () => {
    const slots = [{ instrument: 'vocal', count: 1 }, { instrument: 'drums', count: 2 }]
    expect(instrumentsNotInSlots(slots).map(i => i.id)).toEqual(['guitar', 'bass', 'keyboard', 'other'])
    expect(totalSlotCount(slots)).toBe(3)
  })
})

describe('buildRoomUpdate', () => {
  it('공백 정리, 빈 설명은 null, 0개 슬롯 제외', () => {
    expect(buildRoomUpdate({
      title: '  제목 ',
      description: '   ',
      genre: '록',
      maxParticipants: 4,
      freeJoin: false,
      tags: ['t'],
      instrumentSlots: [{ instrument: 'vocal', count: 0 }, { instrument: 'bass', count: 1 }],
    })).toEqual({
      title: '제목',
      description: null,
      genre: '록',
      max_participants: 4,
      free_join: false,
      tags: ['t'],
      instrument_slots: [{ instrument: 'bass', count: 1 }],
    })
  })
})

describe('상태 라벨', () => {
  it.each([
    ['open', '입장 가능', '열림'],
    ['recording', '녹음 중', '녹음중'],
    ['locked', '잠김', '잠김'],
  ])('%s', (status, card, mine) => {
    expect(roomStatusLabel(status)).toBe(card)
    expect(myRoomStatusLabel(status)).toBe(mine)
  })
})

describe('toggleSingleExpanded', () => {
  it('다른 id를 열면 기존 것은 닫히고, 같은 id면 닫힌다', () => {
    const a = toggleSingleExpanded(new Set(), 'a')
    expect([...a]).toEqual(['a'])
    const b = toggleSingleExpanded(a, 'b')
    expect([...b]).toEqual(['b'])
    expect([...a]).toEqual(['a']) // 원본 불변
    expect(toggleSingleExpanded(b, 'b').size).toBe(0)
  })
})

describe('publicRooms (P2-6)', () => {
  it('비공개 방은 공개 목록에서 뺀다 (마이그레이션 전 행은 공개로 본다)', () => {
    const rooms = [dbRoom({ id: 'a' }), dbRoom({ id: 'b', is_private: true }), dbRoom({ id: 'c', is_private: false })]
    expect(publicRooms(rooms).map(r => r.id)).toEqual(['a', 'c'])
  })
})

describe('최대 인원 문구 (P3-12 ⑧)', () => {
  it('관람 포함 정원과 연주자 최대 6명을 함께 보여 준다', () => {
    expect(maxParticipantsOptionLabel(2)).toBe('2명 (모두 연주 가능)')
    expect(maxParticipantsOptionLabel(6)).toBe('6명 (모두 연주 가능)')
    expect(maxParticipantsOptionLabel(8)).toBe('8명 (연주 6 + 관람 2)')
    expect(maxParticipantsOptionLabel(20)).toBe('20명 (연주 6 + 관람 14)')
    expect(MAX_PARTICIPANTS_HINT).toContain('연주자는 최대 6명')
  })
})

describe('room capacity range (P3-10g)', () => {
  it('options stay within the server/DB range 2~20', () => {
    expect(ROOM_CAPACITY_MIN).toBe(2)
    expect(ROOM_CAPACITY_MAX).toBe(20)
    expect(MAX_PARTICIPANT_OPTIONS.every(n => n >= 2 && n <= 20)).toBe(true)
    expect(MAX_PARTICIPANT_OPTIONS[0]).toBe(2)
    expect(MAX_PARTICIPANT_OPTIONS[MAX_PARTICIPANT_OPTIONS.length - 1]).toBe(20)
  })

  it('effectiveRoomCapacity maps out-of-range/missing DB values to the server cap', () => {
    expect(effectiveRoomCapacity(8)).toBe(8)
    expect(effectiveRoomCapacity(2)).toBe(2)
    expect(effectiveRoomCapacity(1)).toBe(2)
    for (const v of [0, -3, 21, 50, 7.5, null, undefined]) expect(effectiveRoomCapacity(v)).toBe(20)
  })

  it('maxParticipantOptionsFor keeps a valid non-default current value selectable', () => {
    expect(maxParticipantOptionsFor(8)).toBe(MAX_PARTICIPANT_OPTIONS)
    expect(maxParticipantOptionsFor(3)).toEqual([2, 3, 4, 6, 8, 10, 12, 16, 20])
  })

  it('buildRoomUpdate never writes an out-of-range capacity', () => {
    const base = { title: 't', description: '', genre: '록', freeJoin: true, tags: [], instrumentSlots: [] }
    expect(buildRoomUpdate({ ...base, maxParticipants: 50 }).max_participants).toBe(20)
    expect(buildRoomUpdate({ ...base, maxParticipants: 6 }).max_participants).toBe(6)
  })

  it('toRoom shows the effective capacity', () => {
    const row = { id: 'r', title: 't', description: null, genre: null, current_participants: 3, max_participants: 50, status: 'open', tags: null, instrument_slots: null } as unknown as Parameters<typeof toRoom>[0]
    expect(toRoom(row).capacity).toBe(20)
  })
})

describe('normalizeDetailRoom', () => {
  it('normalizeDetailRoom: 자유참여 기본 true, 악기 구성 없으면 기본 5슬롯, 있으면 유지', () => {
    const base = { id: 'r', title: 't', host_id: 'h' }
    const a = normalizeDetailRoom({ ...base, free_join: null, instrument_slots: null })
    expect(a.free_join).toBe(true)
    expect(a.instrument_slots).toHaveLength(5)
    const b = normalizeDetailRoom({ ...base, free_join: false, instrument_slots: [{ instrument: 'bass', count: 2 }] })
    expect(b.free_join).toBe(false)
    expect(b.instrument_slots).toEqual([{ instrument: 'bass', count: 2 }])
    // 기본 슬롯은 방마다 새 배열(공유 상수를 고치지 않게)
    expect(normalizeDetailRoom(base).instrument_slots).not.toBe(a.instrument_slots)
  })
})

describe('customTagToAdd', () => {
  it('공백 정리, 빈 값·중복은 null', () => {
    expect(customTagToAdd([], '  재즈  ')).toBe('재즈')
    expect(customTagToAdd(['재즈'], '재즈')).toBeNull()
    expect(customTagToAdd([], '   ')).toBeNull()
  })
})

describe('roomEditFieldsOf', () => {
  it('저장된 값을 입력의 처음 값으로 옮긴다', () => {
    expect(roomEditFieldsOf(dbRoom({
      title: '재즈 세션', description: '소개', genre: '재즈', max_participants: 12, free_join: false, tags: ['a'], instrument_slots: [{ instrument: 'bass', count: 2 }],
    }))).toEqual({
      title: '재즈 세션', description: '소개', genre: '재즈', maxParticipants: 12, freeJoin: false, tags: ['a'], instrumentSlots: [{ instrument: 'bass', count: 2 }],
    })
  })

  it('빠진 값은 기본값(장르 기타, 자유 참여, 태그 없음, 기본 다섯 자리), 범위 밖 정원은 서버 정원. 빈 악기 구성은 그대로 둔다', () => {
    const missing = dbRoom({ max_participants: 50, tags: undefined as unknown as string[] })
    expect(roomEditFieldsOf(missing)).toEqual({
      title: '세션', description: '', genre: '기타', maxParticipants: 20, freeJoin: true, tags: [], instrumentSlots: DEFAULT_EDIT_SLOTS,
    })
    expect(roomEditFieldsOf(dbRoom({ instrument_slots: [] })).instrumentSlots).toEqual([])
  })
})

describe('validateRoomTitle', () => {
  it('비었거나 공백뿐이면 문구, 아니면 null', () => {
    expect(validateRoomTitle('')).toBe('방 제목을 입력하세요.')
    expect(validateRoomTitle('   ')).toBe('방 제목을 입력하세요.')
    expect(validateRoomTitle(' 잼 ')).toBeNull()
  })
})
