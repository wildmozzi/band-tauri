import { useNavigate } from 'react-router-dom'
import { uiButtonClass } from '../../../shared/ui/kit/core'
import { useRoomConnection, useRoomMixer, useRoomPerform } from '../state/roomHooks'
import styles from './SessionRescue.module.css'

/**
 * 앱 틀이 멈춰 창 전체가 오류 안내로 바뀐 동안의 세션 조작(app/AppErrorBoundary의 frame 안내 아래, #343 재리뷰 L-c).
 * 합주 세션(RoomProvider)은 살아 있어 소리가 계속 오간다 — 머리글처럼 늘 그리는 겹이 거듭 멈춰 "다시 시도"로 돌아오지 못해도
 * 앱을 닫지 않고 소리를 끄거나 방에서 나갈 수 있어야 한다. 방에 들어가 있을 때만 그린다. 미니 플레이어와 같은 명령을 쓴다.
 * 나가기는 합주실의 나가기 버튼처럼 목록으로 옮긴다 — 주소가 그 방에 남으면 "다시 시도"가 합주실 화면을 새로 붙여 방금 나간 방에
 * 자동으로 다시 들어간다(#356 리뷰 M-1).
 */
export function SessionRescue() {
  const { currentRoomId, leaveRoom } = useRoomConnection()
  const { masterMuted, toggleMasterMute } = useRoomMixer()
  const { isPerforming, inputMuted, toggleInputMuted } = useRoomPerform()
  const navigate = useNavigate()
  if (!currentRoomId) return null
  const leave = () => {
    leaveRoom()
    navigate('/rooms')
  }
  const button = uiButtonClass({ touch: true })
  return (
    <section className={styles.rescue} aria-label="합주실 연결">
      <p className={styles.text}>합주실에는 그대로 들어가 있습니다. 소리는 계속 이어집니다.</p>
      <div className={styles.actions}>
        <button type="button" className={button} aria-pressed={masterMuted} onClick={toggleMasterMute}>
          {masterMuted ? '음소거 해제' : '음소거'}
        </button>
        {isPerforming && (
          <button type="button" className={button} aria-pressed={inputMuted} onClick={toggleInputMuted}>
            {inputMuted ? '마이크 음소거 해제' : '마이크 음소거'}
          </button>
        )}
        <button type="button" className={button} onClick={leave}>
          합주실 나가기
        </button>
      </div>
    </section>
  )
}
