import { Dialog, UiButton } from '../../../shared/ui/kit'
import styles from './DeletePostDialog.module.css'

interface DeletePostDialogProps {
  deleting: boolean
  onCancel: () => void
  onConfirm: () => void
}

/** 게시물 삭제 확인. 닫기·Esc·바깥 누르기는 취소와 같다 */
export function DeletePostDialog({ deleting, onCancel, onConfirm }: DeletePostDialogProps) {
  return (
    <Dialog
      title="게시물 삭제"
      size="sm"
      onClose={onCancel}
      footer={
        <>
          <UiButton touch onClick={onCancel}>
            취소
          </UiButton>
          <UiButton touch variant="danger" disabled={deleting} onClick={onConfirm}>
            {deleting ? '삭제 중...' : '삭제'}
          </UiButton>
        </>
      }
    >
      <p className={styles.text}>
        정말 이 게시물을 삭제하시겠습니까?
        <br />
        삭제된 게시물은 복구할 수 없습니다.
      </p>
    </Dialog>
  )
}
