import { Link } from 'react-router-dom'
import { Panel, Tag, UiButton, uiButtonClass } from '../../../shared/ui/kit'
import type { Post } from '../communityApi'
import { instrumentName } from '../communityFeed'
import { formatRelativeTime } from '../postLogic'
import { LikeButton } from './LikeButton'
import styles from './PostArticle.module.css'

interface PostArticleProps {
  post: Post
  /** 작성자만 수정·삭제를 본다 */
  isAuthor: boolean
  onDelete: () => void
  onLike: () => void
}

/** 게시물 본문: 악기·작성자·시간, 제목, 태그, (작성자) 수정·삭제, 본문·이미지, 좋아요 */
export function PostArticle({ post, isAuthor, onDelete, onLike }: PostArticleProps) {
  const instrument = instrumentName(post.instrument)
  return (
    <Panel as="article" padding="none" className={styles.article}>
      <header className={styles.head}>
        <p className={styles.meta}>
          {instrument && <Tag>{instrument}</Tag>}
          <span className={styles.author}>{post.author_name}</span>
          <span aria-hidden="true">·</span>
          <span>{formatRelativeTime(post.created_at)}</span>
        </p>
        {/* 제목 없는 글은 본문이 제목 자리에 온다 */}
        <h1 className={styles.title}>{post.title || post.content}</h1>
        {(post.tags.length > 0 || isAuthor) && (
          <div className={styles.headFoot}>
            {post.tags.length > 0 && (
              <ul className={styles.tags} aria-label="태그">
                {/* 서버는 같은 태그가 두 번 든 글도 받는다 — 순서로 key */}
                {post.tags.map((tag, i) => (
                  <li key={`${i}:${tag}`} className={styles.tagItem}>
                    <Tag>
                      <span className={styles.tagText}>{`#\u2060${tag}`}</span>
                    </Tag>
                  </li>
                ))}
              </ul>
            )}
            {isAuthor && (
              <div className={styles.authorActions}>
                <Link to={`/community/edit/${post.id}`} className={uiButtonClass({ variant: 'ghost', size: 'sm', touch: true })}>
                  수정
                </Link>
                <UiButton touch size="sm" variant="ghost" onClick={onDelete}>
                  삭제
                </UiButton>
              </div>
            )}
          </div>
        )}
      </header>

      {(post.title || post.images.length > 0) && (
        <div className={styles.body}>
          {post.title && <p className={styles.content}>{post.content}</p>}
          {post.images.length > 0 && (
            <ul className={styles.images} aria-label="첨부 이미지">
              {post.images.map((url, i) => (
                <li key={`${i}:${url}`}>
                  <img className={styles.image} src={url} alt={`첨부 이미지 ${i + 1}`} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className={styles.likeBar}>
        <LikeButton size="md" liked={Boolean(post.liked_by_user)} count={post.likes_count} onClick={onLike} data-testid="post-like-button" />
      </div>
    </Panel>
  )
}
