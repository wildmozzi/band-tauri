import { useId, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Icon, Panel, ScrollRow, Tag, UiButton, uiButtonClass, uiText } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import { FEED_INSTRUMENTS, POPULAR_MIN_LIKES } from '../communityFeed'
import type { CommunityFeedState } from '../useCommunityFeed'
import { PostRow } from './PostRow'
import { TrendingTags } from './TrendingTags'
import styles from './CommunityView.module.css'

/**
 * 커뮤니티 목록 화면의 모양: 제목과 글 작성, 인기 게시물, 악기·태그로 거르는 게시판, 옆 칸의 트렌딩 태그.
 * 그리기만 한다 — 글 목록·거르기·좋아요는 useCommunityFeed가 준다.
 */
export function CommunityView({ feed }: { feed: CommunityFeedState }) {
  const { selectedTag, loading } = feed
  return (
    <div className={cx(uiText, styles.page)}>
      <header className={styles.head}>
        <div>
          <h1 className={styles.title}>커뮤니티</h1>
          <p className={styles.sub}>세션 파트너와 아이디어 공유</p>
        </div>
        <Link to="/community/create" className={uiButtonClass({ variant: 'primary', touch: true })}>
          <Icon name="plus" />글 작성
        </Link>
      </header>

      <div className={styles.layout}>
        <div className={styles.main}>
          <Section title="인기 게시물">
            {loading ? (
              <State role="status">불러오는 중...</State>
            ) : feed.popularPosts.length === 0 ? (
              <State>아직 인기 게시물이 없습니다. (좋아요 {POPULAR_MIN_LIKES}개 이상)</State>
            ) : (
              <ul className={styles.rows}>
                {feed.popularPosts.map((post) => (
                  <PostRow key={post.id} post={post} excerptLength={60} selectedTag={selectedTag} onTagClick={feed.handleTagClick} onLike={feed.handleLike} />
                ))}
              </ul>
            )}
          </Section>

          <Section
            title="세션별 게시판"
            filters={
              <>
                <ScrollRow className={styles.instruments} current={feed.selectedInstrument} role="group" aria-label="악기">
                  {FEED_INSTRUMENTS.map((instrument) => (
                    <UiButton
                      key={instrument.id}
                      touch
                      size="sm"
                      variant="ghost"
                      className={styles.instrument}
                      pressed={feed.selectedInstrument === instrument.id}
                      onClick={() => feed.setSelectedInstrument(instrument.id)}
                    >
                      {instrument.name}
                    </UiButton>
                  ))}
                </ScrollRow>
                {selectedTag && (
                  <div className={styles.tagFilter}>
                    <span className={styles.filterLabel}>태그</span>
                    <Tag tone="accent">#{selectedTag}</Tag>
                    <UiButton touch size="sm" variant="ghost" icon={<Icon name="close" />} onClick={() => feed.setSelectedTag(null)}>
                      필터 해제
                    </UiButton>
                  </div>
                )}
              </>
            }
          >
            {loading ? (
              <State role="status">게시물을 불러오는 중...</State>
            ) : feed.loadError ? (
              <State
                role="alert"
                action={
                  <UiButton touch onClick={feed.retry}>
                    다시 시도
                  </UiButton>
                }
              >
                게시물을 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.
              </State>
            ) : feed.posts.length === 0 ? (
              <State>{selectedTag ? `#${selectedTag} 태그가 포함된 게시물이 없습니다.` : '아직 게시물이 없습니다. 첫 게시물을 작성해보세요!'}</State>
            ) : (
              <ul className={styles.rows}>
                {feed.posts.map((post) => (
                  <PostRow
                    key={post.id}
                    post={post}
                    excerptLength={100}
                    selectedTag={selectedTag}
                    onTagClick={feed.handleTagClick}
                    onLike={feed.handleLike}
                    likeTestId={`post-like-${post.id}`}
                  />
                ))}
              </ul>
            )}
          </Section>
        </div>

        <div className={styles.side}>
          <TrendingTags
            tags={feed.trendingTags}
            loadError={feed.trendingError}
            emptyText="첫 게시물을 남겨주세요."
            selectedTag={selectedTag}
            onTagClick={feed.handleTagClick}
          />
        </div>
      </div>
    </div>
  )
}

/** 제목(h2) · 거르기 줄 · 목록 면 */
function Section({ title, filters, children }: { title: string; filters?: ReactNode; children: ReactNode }) {
  const titleId = useId()
  return (
    <section className={styles.section} aria-labelledby={titleId}>
      <h2 id={titleId} className={styles.sectionTitle}>
        {title}
      </h2>
      {filters}
      <Panel padding="none" className={styles.list}>
        {children}
      </Panel>
    </section>
  )
}

/** 목록 대신 놓는 안내(불러오는 중·실패·빈 목록) */
function State({ role, action, children }: { role?: 'status' | 'alert'; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.state} role={role}>
      <p className={styles.stateText}>{children}</p>
      {action}
    </div>
  )
}
