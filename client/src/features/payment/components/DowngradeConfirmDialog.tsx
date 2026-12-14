import { Dialog, Notice, UiButton } from '../../../shared/ui/kit'
import styles from './DowngradeConfirmDialog.module.css'

export interface DowngradeConfirmDialogProps {
  /** 서버에 보내는 중 — 버튼이 꺼지고 닫히지 않는다 */
  sending: boolean
  /** 앞 시도가 거절·실패한 이유 — 창 안에 보이고 다시 시도할 수 있다 */
  error: string | null
  onConfirm: () => void
  onCancel: () => void
}

/**
 * 무료 플랜으로 내리기 전 확인. 서버에 구독 해지를 요청하는 일이고 결제는 취소·환불되지 않는다 — 누르기 전에 하는 일만 그대로 알린다
 * (결과는 요청 뒤 서버에 다시 물어 본 요금제로 Pricing이 알린다). 그리기만 한다 — 보내기는 Pricing이 한다.
 */
export function DowngradeConfirmDialog({ sending, error, onConfirm, onCancel }: DowngradeConfirmDialogProps) {
  return (
    <Dialog
      size="sm"
      title="무료 플랜으로 변경할까요?"
      onClose={sending ? ignore : onCancel}
      className={styles.body}
      footer={
        <>
          <UiButton touch variant="ghost" onClick={onCancel} disabled={sending}>
            취소
          </UiButton>
          <UiButton touch variant="primary" onClick={onConfirm} disabled={sending}>
            {sending ? '요청하는 중...' : error ? '다시 시도' : '무료 플랜으로 변경'}
          </UiButton>
        </>
      }
    >
      <p className={styles.text}>
        유료 구독 해지를 요청합니다. 해지된 구독은 되돌릴 수 없고, 유료 플랜을 다시 쓰려면 새로 결제해야 합니다. 이 변경은 결제를 취소하거나 환불하지
        않습니다.
      </p>
      {error && (
        <Notice tone="bad" role="alert">
          {error}
        </Notice>
      )}
    </Dialog>
  )
}

const ignore = () => {}
