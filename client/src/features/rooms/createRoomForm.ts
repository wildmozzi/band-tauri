/**
 * 방 만들기 화면(CreateRoom)의 입력 검사·요청 만들기 — UI와 분리한 순수 함수 (P3-2 ③-4, vitest로 검증).
 * 방 설정과 같이 쓰는 값(제목·태그·악기 구성 등)의 조작은 useRoomFields에 있다.
 */
import type { CreateRoomInput } from './roomApi'
import { validateRoomPasswordInput } from './roomAccess'
import { validateRoomTitle, type RoomEditFields } from './roomModel'

export interface CreateRoomFields extends RoomEditFields {
  isPrivate: boolean
  usePassword: boolean
  password: string
}

/** 제출 전 검사에 걸린 입력과 문구 */
export interface CreateRoomProblem {
  field: 'title' | 'password'
  message: string
}

/** 제출 전 검사: 첫 문제, 없으면 null (제목 → 비밀번호 순) */
export function validateCreateRoom(fields: Pick<CreateRoomFields, 'title' | 'usePassword' | 'password'>): CreateRoomProblem | null {
  const title = validateRoomTitle(fields.title)
  if (title) return { field: 'title', message: title }
  const password = fields.usePassword ? validateRoomPasswordInput(fields.password) : null
  return password ? { field: 'password', message: password } : null
}

/** 입력 → 방 생성 요청(공백 정리, 빈 설명은 null, 0개 슬롯 제외, 비밀번호는 사용할 때만) */
export function buildCreateRoomInput(fields: CreateRoomFields): CreateRoomInput {
  return {
    title: fields.title.trim(),
    description: fields.description.trim() || null,
    genre: fields.genre,
    maxParticipants: fields.maxParticipants,
    tags: fields.tags,
    freeJoin: fields.freeJoin,
    isPrivate: fields.isPrivate,
    instrumentSlots: fields.instrumentSlots.filter(s => s.count > 0),
    password: fields.usePassword ? fields.password : null,
  }
}
