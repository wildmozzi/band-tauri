import { useId, useState } from 'react'
import { Notice, Panel, TextArea, UiButton } from '../../../shared/ui/kit'
import type { Comment } from '../communityApi'
import { countComments } from '../postLogic'
import type { CommunityUser } from '../queries'
import { CommentItem, type CommentActions } from './CommentItem'
import styles from './CommentSection.module.css'

interface CommentSectionProps extends CommentActions {
  comments: Comment[]
  /** 댓글 조회 실패(받은 목록 없음) — 개수 대신 오류 + 다시 시도 */
  loadError: boolean
  onRetry: () => void
  user: CommunityUser | null
  /** 최상위 댓글 작성. 성공 시 true */
  onAdd: (content: string) => Promise<boolean>
}

/** 댓글: 제목(개수) · 입력(로그인해야) · 댓글 나무 */
export function CommentSection({ comments, loadError, onRetry, user, onAdd, ...actions }: CommentSectionProps) {
  const titleId = useId()
  const [newComment, setNewComment] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleAddComment = async () => {
    if (!newComment.trim() || !user) return
    setSubmitting(true)
    try {
      if (await onAdd(newComment.trim())) setNewComment('')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Panel as="section" className={styles.section} aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.title}>
        {loadError ? '댓글' : `댓글 ${countComments(comments)}개`}
      </h2>
      {loadError && (
        <Notice
          tone="bad"
          role="alert"
          className={styles.notice}
          actions={
            <UiButton touch size="sm" onClick={onRetry}>
              다시 시도
            </UiButton>
          }
        >
          댓글을 불러오지 못했습니다.
        </Notice>
      )}
      {user ? (
        <div className={styles.compose}>
          <TextArea touch rows={4} aria-label="댓글" placeholder="댓글을 입력하세요..." value={newComment} onChange={(e) => setNewComment(e.target.value)} />
          <UiButton touch variant="primary" className={styles.submit} disabled={!newComment.trim() || submitting} onClick={handleAddComment}>
            {submitting ? '작성 중...' : '댓글 작성'}
          </UiButton>
        </div>
      ) : (
        <p className={styles.signIn}>댓글을 작성하려면 로그인이 필요합니다.</p>
      )}
      {comments.length > 0 && (
        <ul className={styles.comments}>
          {comments.map((comment) => (
            <CommentItem key={comment.id} comment={comment} user={user} {...actions} />
          ))}
        </ul>
      )}
    </Panel>
  )
}
