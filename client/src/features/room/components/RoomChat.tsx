import { useEffect, useRef, type FormEvent, type Ref } from 'react'
import { Link } from 'react-router-dom'
import { IconButton, TextInput, uiFocusRing } from '../../../shared/ui/kit/core'
import { cx } from '../../../shared/ui/cx'
import { useAuth } from '../../auth'
import { useRoomConnection, useRoomChat } from '../state/roomHooks'
import styles from './RoomChat.module.css'

/**
 * 채팅. 입력 중인 글은 화면이 갖는다(재연결 띠가 떴다 사라져도 유지).
 * 로그인하지 않은 관람자는 읽기만 한다(P2-14c — 서버가 익명 채팅을 chat-login-required로 거절): 입력창 대신 로그인 안내.
 * 세션 복원 중(loading)에는 입력창을 그대로 둔다(로그인 사용자가 새로고침할 때 안내가 깜박이지 않게 — 서버가 최종 판정)
 */
export function RoomChat({
  draft,
  onDraftChange,
  touch,
  className,
  rootRef,
}: {
  draft: string
  onDraftChange: (text: string) => void
  /** 좁은 화면에서 입력칸·보내기·로그인 링크를 44px로 키운다(웹) */
  touch?: boolean
  className?: string
  /** 바깥 칸(aside) — 데스크톱 합주실이 알림 줄 자리로 준다 */
  rootRef?: Ref<HTMLElement>
}) {
  const { clientId, nickname } = useRoomConnection()
  const { chatMessages, chatLoginRequired, sendChatMessage } = useRoomChat()
  const { user, loading } = useAuth()
  const loginRequired = (!loading && !user) || chatLoginRequired
  const logRef = useRef<HTMLDivElement | null>(null)

  // 새 글이 오면 맨 아래로
  useEffect(() => {
    const log = logRef.current
    if (log) log.scrollTop = log.scrollHeight
  }, [chatMessages])

  const send = (e: FormEvent) => {
    e.preventDefault()
    if (!draft.trim()) return
    sendChatMessage(draft)
    onDraftChange('')
  }

  return (
    <aside ref={rootRef} className={cx(styles.chat, className)} aria-label="채팅">
      <div ref={logRef} className={cx(uiFocusRing, styles.log)} role="log" aria-label="채팅 내용" tabIndex={0}>
        {chatMessages.length === 0 ? (
          <p className={styles.empty}>{loginRequired ? '아직 채팅이 없어요' : '채팅을 시작해보세요!'}</p>
        ) : (
          chatMessages.map((msg) => (
            <p key={msg.id} className={styles.message} data-own={msg.peerId === clientId || msg.peerId === 'me' || undefined}>
              <span className={styles.who}>{msg.nickname}</span>
              <span className={styles.text}>{msg.message}</span>
            </p>
          ))
        )}
      </div>

      {loginRequired ? (
        <p className={styles.compose} role="note">
          <span className={styles.loginHint}>로그인하면 채팅할 수 있어요</span>
          <Link to="/auth" className={cx(uiFocusRing, styles.loginLink, touch && styles.touchLink)}>
            로그인
          </Link>
        </p>
      ) : (
        <form className={styles.compose} onSubmit={send}>
          <TextInput
            aria-label="메시지"
            placeholder={nickname ? `${nickname}(으)로 메시지 입력` : '메시지 입력'}
            title={nickname ? `${nickname}(으)로 보냅니다` : undefined}
            value={draft}
            onChange={(e) => onDraftChange(e.target.value)}
            autoComplete="off"
            touch={touch}
          />
          <IconButton type="submit" icon="send" aria-label="전송" variant="secondary" disabled={!draft.trim()} touch={touch} />
        </form>
      )}
    </aside>
  )
}
