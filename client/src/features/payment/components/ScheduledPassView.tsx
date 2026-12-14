import { Dialog, Notice, Panel, UiButton } from '../../../shared/ui/kit'
import { formatDate, scheduledSummary, type ScheduledPass } from '../planChange'
import { formatWon } from '../planPrices'
import { PLAN_NAMES, PLAN_TERM_DAYS } from '../plans'
import styles from './ScheduledPassView.module.css'

/** 예약 취소 확인 창: 닫힘, 또는 열림(서버에 보내는 중인지, 앞 시도가 거절된 이유) */
export type ScheduledCancel = { sending: boolean; error: string | null } | null

export interface ScheduledPassViewProps {
  /** 예약된 이용권. 없으면(취소한 직후 등) 구역을 그리지 않는다 */
  pass: ScheduledPass | null
  cancel: ScheduledCancel
  /** 방금 예약을 취소했다 — 환불 안내를 보인다 */
  cancelled: boolean
  onAskCancel: () => void
  onConfirmCancel: () => void
  onCloseCancel: () => void
}

/**
 * 예약된(결제는 됐고 아직 시작하지 않은) 이용권과 예약 취소. 그리기만 한다 — 취소 요청은 ScheduledPass가 한다.
 * 취소는 전액 환불이다(서버가 토스 결제를 취소한다). 지금 이용 중인 요금제는 바뀌지 않는다.
 */
export function ScheduledPassView({ pass, cancel, cancelled, onAskCancel, onConfirmCancel, onCloseCancel }: ScheduledPassViewProps) {
  if (!pass) {
    return cancelled ? (
      <Notice role="status" data-testid="scheduled-cancelled">
        예약을 취소했습니다. 결제 금액은 전액 환불됩니다. 지금 이용 중인 요금제는 그대로입니다.
      </Notice>
    ) : null
  }
  const sending = cancel?.sending ?? false
  return (
    <Panel as="section" className={styles.section} aria-labelledby="profile-scheduled">
      <h2 id="profile-scheduled" className={styles.title}>
        예약된 이용권
      </h2>
      <p className={styles.text}>
        {scheduledSummary(pass)} · 결제 금액 {formatWon(pass.amount)}
      </p>
      <p className={styles.text}>지금 이용 기간이 끝나면 자동으로 시작합니다. 시작 전에 취소하면 전액 환불됩니다.</p>
      <UiButton touch className={styles.action} onClick={onAskCancel}>
        예약 취소 (전액 환불)
      </UiButton>

      {cancel && (
        <Dialog
          size="sm"
          title="예약을 취소할까요?"
          onClose={sending ? ignore : onCloseCancel}
          className={styles.body}
          footer={
            <>
              <UiButton touch variant="ghost" onClick={onCloseCancel} disabled={sending}>
                예약 유지
              </UiButton>
              <UiButton touch variant="primary" onClick={onConfirmCancel} disabled={sending}>
                {sending ? '취소하는 중...' : cancel.error ? '다시 시도' : '예약 취소'}
              </UiButton>
            </>
          }
        >
          <p className={styles.dialogText}>
            {formatDate(pass.startDate)}부터 시작하는 {PLAN_NAMES[pass.planType]} {PLAN_TERM_DAYS}일 이용권 예약을 취소하고, 결제 금액 {formatWon(pass.amount)}을 전액
            환불합니다. 지금 이용 중인 요금제는 바뀌지 않습니다.
          </p>
          {cancel.error && (
            <Notice tone="bad" role="alert">
              {cancel.error}
            </Notice>
          )}
        </Dialog>
      )}
    </Panel>
  )
}

const ignore = () => {}
