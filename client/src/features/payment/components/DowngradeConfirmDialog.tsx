import { Dialog, UiButton } from '../../../shared/ui/kit'

export interface DowngradeConfirmDialogProps {
  /** 서버에 보내는 중 — 버튼이 꺼지고 닫히지 않는다 */
  sending: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * 무료 플랜으로 내리기 전 확인. 서버는 구독을 바로 해지하고 환불하지 않는다(SubscriptionService.downgradeToFree) —
 * 되돌릴 수 없는 일이라 누르기 전에 그대로 알린다. 그리기만 한다 — 보내기는 Pricing이 한다.
 */
export function DowngradeConfirmDialog({ sending, onConfirm, onCancel }: DowngradeConfirmDialogProps) {
  return (
    <Dialog
      size="sm"
      title="무료 플랜으로 변경할까요?"
      onClose={sending ? ignore : onCancel}
      footer={
        <>
          <UiButton touch variant="ghost" onClick={onCancel} disabled={sending}>
            취소
          </UiButton>
          <UiButton touch variant="primary" onClick={onConfirm} disabled={sending}>
            {sending ? '변경하는 중...' : '무료 플랜으로 변경'}
          </UiButton>
        </>
      }
    >
      지금 구독이 바로 해지됩니다. 남은 기간의 요금은 자동으로 환불되지 않고, 다시 유료 플랜을 쓰려면 새로 결제해야 합니다.
    </Dialog>
  )
}

const ignore = () => {}
