import { Icon, Notice, UiButton } from '../../../../shared/ui/kit'
import { MAX_PERFORMERS } from '../../../../native/engineApi'
import { useRoomMixer, useRoomPerform, useRoomRequests } from '../../state/roomHooks'
import { instrumentInfo } from '../../roomDetailModel'
import styles from './Participation.module.css'

/**
 * 믹서 머리줄 오른쪽의 연주 참여 조작: 연주 참여하기 → (승인 방이면) 대기·승인·거절 → 연주 중에는 악기 변경 요청·관람자로 전환.
 * 흐름은 hooks/usePerformControls가 갖고 여기는 지금 단계의 글과 버튼만 그린다. 긴 안내는 아래 ParticipationNotices.
 */
export function ParticipationControl({
  isPerformer,
  isHost,
  roomFull,
  performBusy,
  onBecomePerformer,
  onBecomeViewer,
  onStartAfterApproval,
  onOpenInstrumentChange,
}: {
  isPerformer: boolean
  isHost: boolean
  roomFull: boolean
  /** 연주 시작 처리 중 */
  performBusy: boolean
  onBecomePerformer: () => void
  onBecomeViewer: () => void
  onStartAfterApproval: () => void
  onOpenInstrumentChange: () => void
}) {
  const { performStarting } = useRoomPerform()
  const { myRequestStatus, myRequestInstrument, cancelRequest, dismissRejection, myInstrumentChangeStatus, myNewInstrument, cancelInstrumentChangeRequest } =
    useRoomRequests()

  if (isPerformer) {
    return (
      <div className={styles.control}>
        {/* 방장이 아닌 연주자: 악기 변경은 방장 승인을 받는다 */}
        {!isHost && myInstrumentChangeStatus === 'none' && (
          <UiButton size="sm" variant="ghost" icon={<Icon name="swap" />} onClick={onOpenInstrumentChange}>
            악기 변경
          </UiButton>
        )}
        {!isHost && myInstrumentChangeStatus === 'pending' && (
          <>
            <span className={styles.status} role="status">
              악기 변경 요청 중: {instrumentInfo(myNewInstrument ?? '').name}
            </span>
            <UiButton size="sm" onClick={cancelInstrumentChangeRequest}>
              취소
            </UiButton>
          </>
        )}
        {!isHost && myInstrumentChangeStatus === 'approved' && (
          <span className={styles.status} role="status">
            악기 변경 승인됨
          </span>
        )}
        {!isHost && myInstrumentChangeStatus === 'rejected' && (
          <span className={styles.status} role="status">
            악기 변경 거절됨
          </span>
        )}
        <UiButton size="sm" onClick={onBecomeViewer}>
          관람자로 전환
        </UiButton>
      </div>
    )
  }

  if (performBusy || performStarting) {
    return (
      <div className={styles.control}>
        <span className={styles.status} role="status">
          오디오 엔진 시작 중…
        </span>
      </div>
    )
  }

  if (myRequestStatus === 'pending') {
    return (
      <div className={styles.control}>
        <span className={styles.status} role="status">
          방장 승인 대기 중 · {instrumentInfo(myRequestInstrument ?? '').name}
        </span>
        <UiButton size="sm" onClick={cancelRequest}>
          요청 취소
        </UiButton>
      </div>
    )
  }

  if (myRequestStatus === 'approved') {
    return (
      <div className={styles.control}>
        <span className={styles.status} role="status">
          승인되었습니다
        </span>
        <UiButton size="sm" variant="primary" onClick={onStartAfterApproval}>
          연주 시작하기
        </UiButton>
      </div>
    )
  }

  if (myRequestStatus === 'rejected') {
    return (
      <div className={styles.control}>
        <span className={styles.status} role="status">
          요청이 거절되었습니다
        </span>
        <UiButton size="sm" variant="primary" onClick={dismissRejection}>
          다시 요청하기
        </UiButton>
      </div>
    )
  }

  return (
    <div className={styles.control}>
      <UiButton
        size="sm"
        variant="primary"
        disabled={roomFull}
        title={roomFull ? `연주자는 최대 ${MAX_PERFORMERS}명입니다` : undefined}
        onClick={onBecomePerformer}
      >
        {roomFull ? `연주자 가득 참 (${MAX_PERFORMERS}명)` : '연주 참여하기'}
      </UiButton>
    </div>
  )
}

/**
 * 믹서 머리줄 아래에 끼우는 안내 줄들: 연주를 시작하지 못한 이유, 승인 대기·거절 사유, 승인이 필요한 방 안내,
 * (방장) 관람자로 내리기가 거절된 안내. 해당하는 것이 없으면 아무것도 그리지 않는다.
 */
export function ParticipationNotices({ isPerformer, isHost, freeJoin }: { isPerformer: boolean; isHost: boolean; freeJoin: boolean }) {
  const { rtcError } = useRoomMixer()
  const { myRequestStatus, myRejectReason, hostOnline, hostActionError, dismissHostActionError } = useRoomRequests()

  return (
    <>
      {isHost && hostActionError && (
        <Notice
          tone="bad"
          role="alert"
          actions={
            <UiButton size="sm" onClick={dismissHostActionError}>
              안내 닫기
            </UiButton>
          }
        >
          {hostActionError}
        </Notice>
      )}
      {!isPerformer && rtcError && (
        <Notice tone="bad" role="alert">
          {rtcError}
          {myRequestStatus === 'approved' && ' 엔진을 자동으로 시작하지 못했습니다. 설정을 확인한 뒤 다시 시도하세요.'}
        </Notice>
      )}
      {!isPerformer && myRequestStatus === 'pending' && (
        <Notice>
          {hostOnline === false ? '방장이 지금 접속해 있지 않습니다. 방장이 들어오면 요청이 전달됩니다.' : '승인되면 오디오 엔진이 자동으로 시작됩니다.'}
        </Notice>
      )}
      {!isPerformer && myRequestStatus === 'rejected' && myRejectReason && <Notice tone="warn">사유: {myRejectReason}</Notice>}
      {!isPerformer && !freeJoin && !isHost && myRequestStatus === 'none' && <Notice>이 방은 방장 승인이 필요합니다</Notice>}
    </>
  )
}
