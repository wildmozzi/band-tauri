import { useId, useRef } from 'react'
import { RoomFields, VisibilityField } from '../../rooms/form'
import { Dialog, FormGroup, Select, TextInput, UiButton, useFocusInvalid } from '../../../shared/ui/kit'
import type { DetailRoom } from '../roomDetailModel'
import type { PasswordMode, RoomSettingsForm } from '../hooks/useRoomSettingsForm'
import styles from './RoomSettingsModal.module.css'

/** 방 설정 대화상자 (방장용): 제목·설명·장르·인원·태그·악기 구성·참여 방식·공개 여부·비밀번호. 입력 상태와 저장은 useRoomSettingsForm */
export function RoomSettingsModal({ room, form }: { room: DetailRoom; form: RoomSettingsForm }) {
  const { editIsPrivate, editPasswordMode, settingsSaving, passwordError } = form
  const fieldsRef = useRef<HTMLDivElement>(null)
  useFocusInvalid(fieldsRef, form.invalidAttempts)
  const passwordErrorId = useId()
  const passwordModes: { value: PasswordMode; label: string }[] = [
    { value: 'keep', label: '그대로' },
    { value: 'set', label: room.has_password ? '변경' : '설정' },
    ...(room.has_password ? [{ value: 'clear' as const, label: '해제' }] : []),
  ]

  return (
    <Dialog
      title="합주실 설정"
      onClose={form.closeRoomSettings}
      size="lg"
      footer={
        <>
          <UiButton touch onClick={form.closeRoomSettings} disabled={settingsSaving}>
            취소
          </UiButton>
          <UiButton touch variant="primary" onClick={form.handleSaveRoomSettings} disabled={settingsSaving}>
            {settingsSaving ? '저장 중…' : '저장'}
          </UiButton>
        </>
      }
    >
      <RoomFields fields={form.fields} titleError={form.titleError} rootRef={fieldsRef}>
        {/* 공개 여부·비밀번호는 서버가 그 값을 내려 줄 때만(마이그레이션 008 이후) */}
        {room.is_private !== undefined && <VisibilityField isPrivate={editIsPrivate} onChange={form.setEditIsPrivate} />}

        {room.has_password !== undefined && (
          <FormGroup label={`비밀번호 ${room.has_password ? '(설정됨)' : '(없음)'}`} hint="이미 들어와 있는 참여자는 그대로 남습니다. 새로 들어오는 사람부터 적용됩니다.">
            <div className={styles.password}>
              <Select touch label="비밀번호 바꾸기" value={editPasswordMode} onChange={form.setEditPasswordMode} options={passwordModes} />
              {editPasswordMode === 'set' && (
                <TextInput
                  touch
                  type="password"
                  aria-label="새 비밀번호"
                  autoComplete="new-password"
                  placeholder="6~64자"
                  value={form.editPassword}
                  onChange={(e) => form.setEditPassword(e.target.value)}
                  maxLength={64}
                  aria-invalid={passwordError ? true : undefined}
                  aria-describedby={passwordError ? passwordErrorId : undefined}
                />
              )}
            </div>
            {editPasswordMode === 'set' && passwordError && (
              <p id={passwordErrorId} className={styles.error} role="alert">
                {passwordError}
              </p>
            )}
          </FormGroup>
        )}
      </RoomFields>
    </Dialog>
  )
}
