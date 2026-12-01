import { useState, type FocusEvent, type FormEvent } from 'react'
import { Icon, Popover, TextInput, UiButton } from '../../../shared/ui/kit'
import { useRejectPicker } from '../hooks/useRejectPicker'
import { REJECT_REASON_PRESETS } from '../state/performRequestState'
import { useRoomRequests, type InstrumentChangeRequest, type PerformRequest } from '../state/roomHooks'
import { instrumentInfo, requestsLabel } from '../roomDetailModel'
import styles from './RequestsPopover.module.css'

/**
 * 방장(데스크톱 앱·웹 공용): 머리글의 "참여 요청 n" 버튼과 팝업. 연주 참여 요청과 악기 변경 요청을 받거나 거절한다(참여 요청 거절은 사유를 고른다).
 * 요청이 없으면 버튼도 없다. 새 요청이 오면 버튼이 나타나고 화면 낭독기에 알린다(팝업을 열면 알림을 지운다).
 */
export function RequestsPopover({ touch }: { /** 좁은 화면에서 누르는 자리를 키운다(웹) */ touch?: boolean }) {
  const { pendingRequests, requestNotice, dismissRequestNotice, approveRequest, rejectRequest, pendingInstrumentChanges, approveInstrumentChange, rejectInstrumentChange } =
    useRoomRequests()
  const picker = useRejectPicker(rejectRequest)
  const [open, setOpen] = useState(false)
  // 팝업을 닫으면 포커스가 여는 버튼으로 돌아온다. 요청이 다 처리돼도 포커스가 버튼을 떠날 때까지는 버튼을 남긴다(사라지면 포커스를 잃는다)
  const [held, setHeld] = useState(false)
  const total = pendingRequests.length + pendingInstrumentChanges.length

  const change = (next: boolean) => {
    setOpen(next)
    if (next) {
      setHeld(true)
      dismissRequestNotice()
    }
  }
  const release = (e: FocusEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setHeld(false)
  }

  return (
    <>
      {/* 버튼이 없을 때도 알림 영역은 남겨 둔다 — 새로 생긴 영역의 글은 읽어 주지 않는다 */}
      <span className={styles.announce} role="status">
        {requestNotice && `${requestNotice.nickname}님이 ${instrumentInfo(requestNotice.instrument).name} 연주를 요청했습니다`}
      </span>
      {(total > 0 || open || held) && (
        <span onBlur={release}>
          <Popover
            open={open}
            onOpenChange={change}
            label="참여 요청"
            align="end"
            className={styles.panel}
            trigger={(p) => (
              <UiButton touch={touch} {...p} size="sm" variant="accent" icon={<Icon name="userPlus" />}>
                {requestsLabel(pendingRequests.length, pendingInstrumentChanges.length)}
              </UiButton>
            )}
          >
            {total === 0 && <p className={styles.sub}>대기 중인 요청이 없습니다</p>}
            {pendingRequests.map((request) => (
              <PerformRequestItem
                key={request.oderId}
                request={request}
                touch={touch}
                rejecting={picker.rejectingId === request.oderId}
                reason={picker.rejectReason}
                onReasonChange={picker.setRejectReason}
                onApprove={() => approveRequest(request.oderId)}
                onStartReject={() => picker.startReject(request.oderId)}
                onCancelReject={picker.cancelReject}
                onReject={(reason) => picker.confirmReject(request.oderId, reason)}
              />
            ))}
            {pendingInstrumentChanges.map((request) => (
              <InstrumentChangeItem
                key={request.oderId}
                request={request}
                touch={touch}
                onApprove={() => approveInstrumentChange(request.oderId)}
                onReject={() => rejectInstrumentChange(request.oderId)}
              />
            ))}
          </Popover>
        </span>
      )}
    </>
  )
}

function PerformRequestItem({
  request,
  touch,
  rejecting,
  reason,
  onReasonChange,
  onApprove,
  onStartReject,
  onCancelReject,
  onReject,
}: {
  request: PerformRequest
  touch?: boolean
  /** 거절 사유를 고르는 중 */
  rejecting: boolean
  reason: string
  onReasonChange: (reason: string) => void
  onApprove: () => void
  onStartReject: () => void
  onCancelReject: () => void
  onReject: (reason: string) => void
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault()
    onReject(reason)
  }
  return (
    <div className={styles.item}>
      <div>
        <strong>{request.nickname}</strong> <span className={styles.sub}>{instrumentInfo(request.instrument).name}</span>
      </div>
      <div className={styles.sub}>연주에 참여하고 싶어 해요</div>
      {rejecting ? (
        <>
          <div className={styles.actions}>
            {REJECT_REASON_PRESETS.map((preset) => (
              <UiButton touch={touch} key={preset} size="sm" onClick={() => onReject(preset)}>
                {preset}
              </UiButton>
            ))}
          </div>
          <form className={styles.actions} onSubmit={submit}>
            <TextInput
              touch={touch}
              aria-label="거절 사유"
              placeholder="직접 입력 (선택)"
              value={reason}
              onChange={(e) => onReasonChange(e.target.value)}
              maxLength={200}
              className={styles.reason}
            />
            <UiButton touch={touch} type="submit" size="sm" variant="danger">
              거절
            </UiButton>
            <UiButton touch={touch} size="sm" onClick={onCancelReject}>
              취소
            </UiButton>
          </form>
        </>
      ) : (
        <div className={styles.actions}>
          <UiButton touch={touch} variant="primary" onClick={onApprove}>
            받기
          </UiButton>
          <UiButton touch={touch} onClick={onStartReject}>거절</UiButton>
        </div>
      )}
    </div>
  )
}

function InstrumentChangeItem({
  request,
  touch,
  onApprove,
  onReject,
}: {
  request: InstrumentChangeRequest
  touch?: boolean
  onApprove: () => void
  onReject: () => void
}) {
  return (
    <div className={styles.item}>
      <div>
        <strong>{request.nickname}</strong>{' '}
        <span className={styles.sub}>
          {instrumentInfo(request.currentInstrument).name} → {instrumentInfo(request.newInstrument).name}
        </span>
      </div>
      <div className={styles.sub}>악기를 바꾸고 싶어 해요</div>
      <div className={styles.actions}>
        <UiButton touch={touch} variant="primary" onClick={onApprove}>
          받기
        </UiButton>
        <UiButton touch={touch} onClick={onReject}>거절</UiButton>
      </div>
    </div>
  )
}
