import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isSupabaseConfigured } from '../../../shared/lib/supabaseClient'
import { buildRoomUpdate, NEW_ROOM_FIELDS, patchRoomDetailCache, roomEditFieldsOf, setRoomPassword, useRoomFields, useUpdateRoomMutation, validateRoomPasswordInput, validateRoomTitle } from '../../rooms'
import type { DetailRoom } from '../roomDetailModel'
import { showNotice } from '../../../shared/ui/notify'

export type PasswordMode = 'keep' | 'set' | 'clear'

/** 저장 실패 알림 문구 */
export function settingsSaveErrorMessage(err: unknown): string {
  return err instanceof Error && err.message ? `설정 저장에 실패했습니다: ${err.message}` : '설정 저장에 실패했습니다.'
}

/**
 * 방장의 "합주실 설정" 모달 입력 상태와 저장 (rooms 수정 + 서버 비밀번호 API).
 * 입력 검사에 걸린 이유(제목·새 비밀번호)는 그 칸 아래에 보인다 — 저장 실패는 알림 줄.
 */
export function useRoomSettingsForm(room: DetailRoom | null, roomId: string | undefined, userId: string | undefined, isHost: boolean) {
  const qc = useQueryClient()
  const updateRoom = useUpdateRoomMutation()
  const [showRoomSettings, setShowRoomSettings] = useState(false)
  const fields = useRoomFields(NEW_ROOM_FIELDS)
  const [editIsPrivate, setEditIsPrivate] = useState(false)
  /** 비밀번호: 그대로 / 새로 설정 / 해제 */
  const [editPasswordMode, setEditPasswordMode] = useState<PasswordMode>('keep')
  const [editPassword, setEditPassword] = useState('')
  const [settingsSaving, setSettingsSaving] = useState(false)
  /** 입력 검사에 걸린 저장 횟수(열 때마다 0으로) — 걸린 뒤에는 고칠 때까지 그 칸에 이유가 보인다 */
  const [invalidAttempts, setInvalidAttempts] = useState(0)
  /** 연 횟수 — 저장하는 동안 닫고 다시 열었으면 끝난 저장이 새로 연 대화상자를 닫지 않는다 */
  const openings = useRef(0)

  // 방 설정 모달 열기
  const openRoomSettings = () => {
    if (!room) return
    openings.current += 1
    setInvalidAttempts(0)
    // 저장하는 동안 다시 열면 저장하고 있는 값 그대로 이어서 연다 — 저장 전 값으로 채우면 다음 저장이 방금 저장을 되돌린다
    if (!settingsSaving) {
      fields.reset(roomEditFieldsOf(room))
      setEditIsPrivate(room.is_private === true)
      setEditPasswordMode('keep')
      setEditPassword('')
    }
    setShowRoomSettings(true)
  }

  const closeRoomSettings = () => setShowRoomSettings(false)

  const titleProblem = validateRoomTitle(fields.values.title)
  const passwordProblem = editPasswordMode === 'set' ? validateRoomPasswordInput(editPassword) : null

  // 방 설정 저장
  const handleSaveRoomSettings = async () => {
    if (!isHost || !roomId || !isSupabaseConfigured()) return

    if (titleProblem || passwordProblem) {
      setInvalidAttempts((n) => n + 1)
      return
    }

    setSettingsSaving(true)
    const opening = openings.current

    try {
      const update = buildRoomUpdate(fields.values)
      // 마이그레이션 008 전(컬럼 없음)에는 보내지 않는다
      const privacy = room?.is_private !== undefined ? { is_private: editIsPrivate } : {}

      await updateRoom.mutateAsync({ roomId, userId: userId!, update: { ...update, ...privacy } })

      // 비밀번호는 서버가 해시해 저장한다
      let hasPassword = room?.has_password
      if (editPasswordMode !== 'keep') {
        hasPassword = await setRoomPassword(roomId, editPasswordMode === 'set' ? editPassword : null)
      }

      // 화면(상세 캐시) 갱신
      patchRoomDetailCache(qc, roomId, { ...update, ...privacy, has_password: hasPassword })

      if (openings.current === opening) setShowRoomSettings(false)
    } catch (err) {
      console.error('Failed to update room settings:', err)
      showNotice(settingsSaveErrorMessage(err), 'bad')
    } finally {
      setSettingsSaving(false)
    }
  }

  return {
    showRoomSettings,
    openRoomSettings,
    closeRoomSettings,
    fields,
    editIsPrivate, setEditIsPrivate,
    editPasswordMode, setEditPasswordMode,
    editPassword, setEditPassword,
    settingsSaving,
    invalidAttempts,
    /** 저장하려 했는데 걸린 칸의 문구(고치면 사라진다). 저장하기 전에는 없다 */
    titleError: invalidAttempts > 0 ? titleProblem : null,
    passwordError: invalidAttempts > 0 ? passwordProblem : null,
    handleSaveRoomSettings,
  }
}

export type RoomSettingsForm = ReturnType<typeof useRoomSettingsForm>
