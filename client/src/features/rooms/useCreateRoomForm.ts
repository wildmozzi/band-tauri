import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { createRoom as requestCreateRoom } from './roomApi'
import { buildCreateRoomInput, validateCreateRoom } from './createRoomForm'
import { NEW_ROOM_FIELDS } from './roomModel'
import { useRoomFields } from './useRoomFields'

/** 방 만들기 화면의 입력 상태와 제출. 성공하면 만든 방으로 이동한다. createRoom은 미리보기만 바꿔 넣는다 */
export function useCreateRoomForm(createRoom: typeof requestCreateRoom = requestCreateRoom) {
  const navigate = useNavigate()
  const fields = useRoomFields(NEW_ROOM_FIELDS)
  const [isPrivate, setIsPrivate] = useState(false)
  const [usePassword, setUsePassword] = useState(false)
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 입력 검사에 걸린 제출 횟수 */
  const [invalidAttempts, setInvalidAttempts] = useState(0)

  const input = { ...fields.values, isPrivate, usePassword, password }
  const problem = validateCreateRoom(input)

  const submit = async () => {
    setError(null)
    if (problem) {
      setInvalidAttempts((n) => n + 1)
      return
    }
    setLoading(true)
    try {
      // 비밀번호는 서버가 해시해 저장한다 (방장 = 로그인 토큰의 사용자)
      const room = await createRoom(buildCreateRoomInput(input))
      // 방 생성 성공 -> 방 상세 페이지로 이동
      navigate(`/rooms/${room.id}`)
    } catch (err) {
      console.error('Room creation error:', err)
      setError(err instanceof Error ? err.message : '방 생성에 실패했습니다.')
    } finally {
      setLoading(false)
    }
  }

  return {
    fields,
    isPrivate, setIsPrivate,
    usePassword, setUsePassword,
    password, setPassword,
    loading,
    /** 서버가 거부했거나 연결에 실패한 이유 */
    error,
    invalidAttempts,
    /** 제출했는데 검사에 걸린 입력(고치면 사라진다). 제출 전에는 없다 */
    problem: invalidAttempts > 0 ? problem : null,
    submit,
    cancel: () => navigate('/rooms'),
  }
}

export type CreateRoomForm = ReturnType<typeof useCreateRoomForm>
