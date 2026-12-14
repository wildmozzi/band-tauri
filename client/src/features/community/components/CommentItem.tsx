import { useState } from 'react'
import { Notice, TextArea, UiButton } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import type { Comment } from '../communityApi'
import { formatRelativeTime } from '../postLogic'
import type { CommunityUser } from '../queries'
import styles from './CommentItem.module.css'

/** 답글은 두 단계까지(댓글 → 답글 → 답글의 답글) */
const MAX_DEPTH = 2

export interface CommentActions {
  onReply: (parentId: string, content: string) => Promise<void>
  onEdit: (commentId: string, content: string) => Promise<void>
  onDelete: (commentId: string) => Promise<void>
}

interface CommentItemProps extends CommentActions {
  comment: Comment
  user: CommunityUser | null
  depth?: number
}

/**
 * 댓글 하나와 그 답글들. 작성자는 수정·삭제(삭제는 한 번 더 묻는다), 로그인한 사람은 답글을 단다.
 * 고치는 중·답글 쓰는 중·삭제를 묻는 중은 이 댓글만의 상태다.
 */
export function CommentItem({ comment, user, depth = 0, ...actions }: CommentItemProps) {
  const { onReply, onEdit, onDelete } = actions
  const [isReplying, setIsReplying] = useState(false)
  const [replyContent, setReplyContent] = useState('')
  const [isEditing, setIsEditing] = useState(false)
  const [editContent, setEditContent] = useState(comment.content)
  const [submitting, setSubmitting] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const isAuthor = user?.id === comment.author_id
  const edited = comment.updated_at && comment.updated_at !== comment.created_at

  const handleSubmitReply = async () => {
    if (!replyContent.trim()) return
    setSubmitting(true)
    try {
      await onReply(comment.id, replyContent.trim())
      setReplyContent('')
      setIsReplying(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleSubmitEdit = async () => {
    if (!editContent.trim()) return
    setSubmitting(true)
    try {
      await onEdit(comment.id, editContent.trim())
      setIsEditing(false)
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async () => {
    setSubmitting(true)
    try {
      await onDelete(comment.id)
    } finally {
      setSubmitting(false)
      setConfirmingDelete(false)
    }
  }

  const cancelEdit = () => {
    setIsEditing(false)
    setEditContent(comment.content)
  }

  return (
    <li className={cx(styles.item, depth > 0 && styles.reply)}>
      <div className={styles.comment} data-testid="comment">
        <div className={styles.head}>
          <p className={styles.meta}>
            <span className={styles.author}>{comment.author_name}</span>
            <span>{formatRelativeTime(comment.created_at)}</span>
            {edited && <span>(수정됨)</span>}
          </p>
          {isAuthor && !isEditing && (
            <div className={styles.actions}>
              <UiButton touch size="sm" variant="ghost" onClick={() => setIsEditing(true)}>
                수정
              </UiButton>
              <UiButton touch size="sm" variant="ghost" onClick={() => setConfirmingDelete(true)}>
                삭제
              </UiButton>
            </div>
          )}
        </div>

        {isEditing ? (
          <div className={styles.form}>
            <TextArea touch rows={3} aria-label="댓글 수정" value={editContent} onChange={(e) => setEditContent(e.target.value)} />
            <div className={styles.formActions}>
              <UiButton touch size="sm" onClick={cancelEdit}>
                취소
              </UiButton>
              <UiButton touch size="sm" variant="primary" disabled={!editContent.trim() || submitting} onClick={handleSubmitEdit}>
                {submitting ? '저장 중...' : '저장'}
              </UiButton>
            </div>
          </div>
        ) : (
          <p className={styles.content}>{comment.content}</p>
        )}

        {!isEditing && user && depth < MAX_DEPTH && (
          <UiButton touch size="sm" variant="ghost" className={styles.replyToggle} onClick={() => setIsReplying(!isReplying)}>
            {isReplying ? '취소' : '답글'}
          </UiButton>
        )}

        {isReplying && (
          <div className={styles.form}>
            <TextArea touch rows={3} aria-label="답글" placeholder="답글을 입력하세요..." value={replyContent} onChange={(e) => setReplyContent(e.target.value)} />
            <div className={styles.formActions}>
              <UiButton touch size="sm" variant="primary" disabled={!replyContent.trim() || submitting} onClick={handleSubmitReply}>
                {submitting ? '작성 중...' : '답글 작성'}
              </UiButton>
            </div>
          </div>
        )}

        {confirmingDelete && (
          <Notice
            tone="bad"
            role="alertdialog"
            aria-label="댓글 삭제 확인"
            className={styles.confirm}
            actions={
              <>
                <UiButton touch size="sm" variant="danger" disabled={submitting} onClick={handleDelete}>
                  {submitting ? '삭제 중...' : '삭제'}
                </UiButton>
                <UiButton touch size="sm" onClick={() => setConfirmingDelete(false)}>
                  취소
                </UiButton>
              </>
            }
          >
            정말 이 댓글을 삭제하시겠습니까?
          </Notice>
        )}
      </div>

      {comment.replies && comment.replies.length > 0 && (
        <ul className={styles.replies}>
          {comment.replies.map((reply) => (
            <CommentItem key={reply.id} comment={reply} user={user} depth={depth + 1} {...actions} />
          ))}
        </ul>
      )}
    </li>
  )
}
