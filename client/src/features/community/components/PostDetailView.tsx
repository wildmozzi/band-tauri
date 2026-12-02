import { Link } from 'react-router-dom'
import { Icon, UiButton, uiButtonClass, uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import type { CommunityUser } from '../queries'
import type { PostDetailState } from '../usePostDetail'
import { CommentSection } from './CommentSection'
import { DeletePostDialog } from './DeletePostDialog'
import { PageState } from './PageState'
import { PostArticle } from './PostArticle'
import { TrendingTags } from './TrendingTags'
import styles from './PostDetailView.module.css'

export interface PostDetailViewProps {
  detail: PostDetailState
  user: CommunityUser | null
  /** 삭제 확인 대화상자가 열려 있다 */
  deleteOpen: boolean
  onOpenDelete: () => void
  onCloseDelete: () => void
  onConfirmDelete: () => void
}

/**
 * 게시물 상세 화면의 모양: 목록으로, 본문(PostArticle)과 댓글, 옆 칸의 트렌딩 태그, 삭제 확인.
 * 그리기만 한다 — 글·댓글·좋아요·삭제는 usePostDetail이 준다.
 */
export function PostDetailView({ detail, user, deleteOpen, onOpenDelete, onCloseDelete, onConfirmDelete }: PostDetailViewProps) {
  const { post } = detail

  if (detail.loading) return <PageState role="status">게시물을 불러오는 중...</PageState>

  if (!post && detail.loadError) {
    return (
      <PageState
        role="alert"
        actions={
          <>
            <UiButton touch onClick={detail.retryPost}>
              다시 시도
            </UiButton>
            <Link to="/community" className={uiButtonClass({ touch: true })}>
              목록으로
            </Link>
          </>
        }
      >
        게시물을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.
      </PageState>
    )
  }

  if (!post) return <PageState>게시물을 찾을 수 없습니다.</PageState>

  return (
    <div className={cx(uiText, styles.page)}>
      <Link to="/community" className={uiButtonClass({ variant: 'ghost', touch: true }, styles.back)}>
        <Icon name="back" />
        목록으로
      </Link>

      <div className={styles.layout}>
        <div className={styles.main}>
          <PostArticle post={post} isAuthor={user?.id === post.author_id} onDelete={onOpenDelete} onLike={detail.handleLike} />
          <CommentSection
            comments={detail.comments}
            loadError={detail.commentsError}
            onRetry={detail.retryComments}
            user={user}
            onAdd={detail.addComment}
            onReply={detail.handleReply}
            onEdit={detail.handleEditComment}
            onDelete={detail.handleDeleteComment}
          />
        </div>
        <div className={styles.side}>
          <TrendingTags tags={detail.trendingTags} loadError={detail.trendingError} emptyText="태그가 없습니다." />
        </div>
      </div>

      {deleteOpen && <DeletePostDialog deleting={detail.deleting} onCancel={onCloseDelete} onConfirm={onConfirmDelete} />}
    </div>
  )
}
