import type { MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { Icon, Tag, UiButton } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import type { Post } from '../communityApi'
import { excerpt, instrumentName } from '../communityFeed'
import { formatRelativeTime } from '../postLogic'
import { LikeButton } from './LikeButton'
import styles from './PostRow.module.css'

export interface PostRowProps {
  post: Post
  /** 본문 요약 길이(글자) */
  excerptLength: number
  /** 지금 거른 태그 — 그 태그 버튼이 눌린 모양이 된다 */
  selectedTag: string | null
  onTagClick: (tag: string) => void
  onLike: (postId: string, e: MouseEvent) => void
  /** 좋아요 버튼의 data-testid(목록에만 — 인기 글과 겹치면 e2e가 하나를 고르지 못한다) */
  likeTestId?: string
}

/**
 * 게시물 목록의 한 줄. 줄 어디를 눌러도 글로 간다 — 제목(제목이 없으면 본문 요약) 링크 하나가 줄 전체를 덮고(키보드·화면 낭독기에는 줄마다 링크 하나),
 * 좋아요·태그 버튼은 그 위에 올라와 따로 눌린다.
 */
export function PostRow({ post, excerptLength, selectedTag, onTagClick, onLike, likeTestId }: PostRowProps) {
  const instrument = instrumentName(post.instrument)
  const summary = excerpt(post.content, excerptLength)

  return (
    <li className={styles.row}>
      <p className={styles.meta}>
        {instrument && <Tag>{instrument}</Tag>}
        <span className={styles.author}>{post.author_name}</span>
        <span aria-hidden="true">·</span>
        <span>{formatRelativeTime(post.created_at)}</span>
      </p>
      <h3 className={cx(styles.title, !post.title && styles.untitled)}>
        <Link to={`/community/${post.id}`} className={styles.link}>
          {post.title || summary}
        </Link>
      </h3>
      {post.title && <p className={styles.excerpt}>{summary}</p>}
      <div className={styles.actions}>
        <LikeButton liked={Boolean(post.liked_by_user)} count={post.likes_count} onClick={(e) => onLike(post.id, e)} data-testid={likeTestId} />
        {post.comments_count > 0 && (
          <span className={styles.comments}>
            <Icon name="chat" label="댓글" />
            {post.comments_count}
          </span>
        )}
        {/* 서버는 같은 태그가 두 번 든 글도 받는다 — 순서로 key */}
        {post.tags.map((tag, i) => (
          <UiButton
            key={`${i}:${tag}`}
            touch
            size="sm"
            variant="ghost"
            className={styles.tag}
            title={`#${tag}`}
            pressed={selectedTag === tag}
            onClick={() => onTagClick(tag)}
          >
            <span className={styles.tagText}>#{tag}</span>
          </UiButton>
        ))}
      </div>
    </li>
  )
}
