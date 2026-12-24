import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isSupabaseConfigured } from '../../shared/lib/supabaseClient'
import { patchRoomDetailCache, useUpdateRoomMutation } from './queries'
import { buildRoomUpdate, roomEditFieldsOf, validateRoomTitle, type MyRoom } from './roomModel'
import { useRoomFields } from './useRoomFields'
import { showNotice } from '../../shared/ui/notify'

const SAVE_FAILED = '방 설정 저장에 실패했습니다.'

/** 내 합주실의 설정 대화상자: 입력 상태와 저장. 저장하면 내 방·목록 캐시(mutation)와 방 상세 캐시를 고치고 닫는다 */
export function useRoomEditor(room: MyRoom, userId: string | undefined, onClose: () => void) {
  const fields = useRoomFields(roomEditFieldsOf(room))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  /** 입력 검사에 걸린 저장 횟수 */
  const [invalidAttempts, setInvalidAttempts] = useState(0)
  const qc = useQueryClient()
  const updateRoom = useUpdateRoomMutation()
  // 저장하는 동안에도 대화상자를 닫을 수 있다 — 닫힌 뒤 끝난 저장이 새로 연 대화상자를 닫거나 실패를 감추지 않게 한다
  const open = useRef(false)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])

  const titleProblem = validateRoomTitle(fields.values.title)

  const save = async () => {
    setSaveError(null)
    if (titleProblem) {
      setInvalidAttempts((n) => n + 1)
      return
    }
    if (!isSupabaseConfigured() || !userId) return

    setSaving(true)
    try {
      const update = buildRoomUpdate(fields.values)
      await updateRoom.mutateAsync({ roomId: room.id, userId, update })
      // 그 방에 들어가 있는 채(미니 플레이어)로 고쳤으면 방 이름이 바로 바뀐다
      patchRoomDetailCache(qc, room.id, update)
      if (open.current) onClose()
    } catch (err) {
      console.error('Failed to update room:', err)
      if (open.current) setSaveError(SAVE_FAILED)
      else showNotice(SAVE_FAILED, 'bad')
    } finally {
      setSaving(false)
    }
  }

  return {
    fields,
    saving,
    saveError,
    invalidAttempts,
    /** 저장하려 했는데 제목이 비었을 때의 문구(고치면 사라진다). 저장하기 전에는 없다 */
    titleError: invalidAttempts > 0 ? titleProblem : null,
    save,
  }
}
