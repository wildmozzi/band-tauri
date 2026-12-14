import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { IconButton, loadUiFonts, Notice, UiButton, uiText } from '../../../shared/ui/kit/core'
import { cx } from '../../../shared/ui/cx'
import { useSessionEndedNotice } from '../state/roomHooks'
import styles from './SessionEndedNotice.module.css'

const MESSAGE = {
  'signed-out': '로그인이 만료되었거나 다른 창에서 로그아웃되어 합주실에서 나왔습니다. 다시 로그인한 뒤 입장해 주세요.',
  switched: '다른 계정으로 로그인되어 합주실에서 나왔습니다. 이 계정으로 다시 입장해 주세요.',
} as const

/**
 * 로그인이 없어지거나 바뀌어 합주실에서 나왔을 때의 안내 (P2-34 ⑤). 앱 루트에 한 번 마운트한다 — 합주실 화면은 홈으로 옮겨 가고
 * 미니 플레이어도 사라지므로 어느 화면에서든 보이게 미니 플레이어 자리(오른쪽 아래)에 뜬다. 닫거나 다른 방에 들어가면 내려간다.
 * 이 탭에서 고른 로그아웃이면 켜지지 않는다(RoomProvider onIdentityLost). 앱은 지연 묶음으로 받는다(sessionEndedNoticeLoader)
 */
export function SessionEndedNotice() {
  const { cause, dismiss } = useSessionEndedNotice()
  const navigate = useNavigate()
  useEffect(() => {
    if (cause) void loadUiFonts()
  }, [cause])
  if (!cause) return null

  const signIn = () => {
    dismiss()
    navigate('/auth')
  }
  return (
    <div className={cx(uiText, styles.wrap)}>
      <Notice
        tone="warn"
        role="alert"
        className={styles.notice}
        actions={
          <>
            {cause === 'signed-out' && (
              <UiButton touch size="sm" variant="primary" onClick={signIn}>
                로그인
              </UiButton>
            )}
            <IconButton touch icon="close" aria-label="안내 닫기" onClick={dismiss} />
          </>
        }
      >
        {MESSAGE[cause]}
      </Notice>
    </div>
  )
}
