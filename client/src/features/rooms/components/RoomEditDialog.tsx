import { useRef } from 'react'
import { Dialog, Notice, UiButton, useFocusInvalid } from '../../../shared/ui/kit'
import { RoomFields } from '../form'
import type { MyRoom } from '../roomModel'
import { useRoomEditor } from '../useRoomEditor'
import styles from './RoomEditDialog.module.css'

/** 내 합주실에서 여는 방 설정 대화상자. 공개 여부·비밀번호는 합주실 안의 방 설정(features/room)에서만 바꾼다 */
export function RoomEditDialog({ room, userId, onClose }: { room: MyRoom; userId: string | undefined; onClose: () => void }) {
  const { fields, titleError, invalidAttempts, saving, saveError, save } = useRoomEditor(room, userId, onClose)
  const fieldsRef = useRef<HTMLDivElement>(null)
  useFocusInvalid(fieldsRef, invalidAttempts)

  return (
    <Dialog
      title="합주실 설정"
      onClose={onClose}
      size="lg"
      footer={
        <>
          {saveError && (
            <Notice tone="bad" role="alert" className={styles.error}>
              {saveError}
            </Notice>
          )}
          <UiButton touch onClick={onClose} disabled={saving}>
            취소
          </UiButton>
          <UiButton touch variant="primary" onClick={save} disabled={saving}>
            {saving ? '저장 중...' : '저장'}
          </UiButton>
        </>
      }
    >
      <RoomFields fields={fields} titleError={titleError} rootRef={fieldsRef} />
    </Dialog>
  )
}
