// 커뮤니티 화면 미리보기(/dev/shell — 개발 서버와 e2e 빌드에만 있다). 서버 없이 가짜 글·댓글로 그린다
import { useEffect, useMemo, useState } from 'react'
import type { Comment, Post } from '../communityApi'
import { popularPosts, toggleTagFilter } from '../communityFeed'
import { CommunityView } from '../components/CommunityView'
import { PostDetailView } from '../components/PostDetailView'
import { PostFormView } from '../components/PostFormView'
import type { CommunityUser } from '../queries'
import type { CommunityFeedState } from '../useCommunityFeed'
import type { PostDetailState } from '../usePostDetail'
import { usePostForm } from '../usePostForm'

/** 목록의 상태 */
export type PreviewList = 'ready' | 'empty' | 'loading' | 'error'
/** 글 상세의 상태: missing = 없는 글, comments-error = 댓글·트렌딩 태그만 못 받음 */
export type PreviewPost = 'ready' | 'loading' | 'error' | 'comments-error' | 'missing'
/** 보는 사람: author = 글과 첫 댓글의 작성자 */
export type PreviewUser = 'guest' | 'member' | 'author'
/** 글쓰기 처리 중: saving = 저장 중, uploading = 이미지 올리는 중 */
export type PreviewBusy = 'none' | 'saving' | 'uploading'

// 상대 시간이 늘 같게(n분 전) 지금을 기준으로 만든다
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const nothing = () => {}
const resolved = async () => {}

/** 미리보기 그림(그라데이션 SVG) — 바깥 요청 없이 */
const picture = (a: string, b: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/></svg>`,
  )}`
const PICTURES = [picture('#3a4a6b', '#c9a45c'), picture('#5b6e5a', '#d8d2c4')]

const AUTHOR: CommunityUser = { id: 'preview-author' }
const MEMBER: CommunityUser = { id: 'preview-member' }

const post = (p: Partial<Post> & Pick<Post, 'id' | 'title' | 'content'>): Post => ({
  author_id: 'preview-other',
  author_name: '그루브하나',
  author_role: 'Session Member',
  category: 'general',
  tags: [],
  images: [],
  instrument: 'other',
  likes_count: 0,
  comments_count: 0,
  created_at: ago(30),
  liked_by_user: false,
  ...p,
})

/** 띄어쓰기 없는 46자 태그 */
export const LONG_TAG = '오디오인터페이스버퍼크기와샘플레이트를한번에맞추는법_RME_Babyface_Pro_FS'

const POSTS: Post[] = [
  post({
    id: 'p1',
    title: '셔플 리듬 합주하실 분 구해요',
    content: '금요일 밤 10시쯤 블루스 셔플 위주로 가볍게 맞춰 보실 분 계신가요? 템포는 90~110 정도 생각하고 있어요.',
    author_id: AUTHOR.id,
    author_name: '블루스도윤',
    instrument: 'guitar',
    // 띄어쓰기 없는 긴 태그(서버는 50자까지 받는다) — 좁은 화면에서 넘치지 않고 줄임표로 끝나는지 기준 이미지·배치 시험이 본다
    tags: ['블루스', '세션구함', LONG_TAG],
    likes_count: 24,
    comments_count: 3,
    liked_by_user: true,
    created_at: ago(12),
  }),
  post({
    id: 'p2',
    title: '드럼 지연이 들쭉날쭉할 때 확인할 것',
    content: '버퍼를 128로 낮췄더니 끊김이 생겨서 256으로 올렸습니다. 유선 연결이 생각보다 차이가 컸어요.',
    author_name: '포켓비트',
    instrument: 'drums',
    tags: ['장비', '지연'],
    likes_count: 15,
    comments_count: 8,
    created_at: ago(5 * 60),
  }),
  post({
    id: 'p3',
    title: '',
    content: '오늘 처음 원격 합주 해 봤는데 생각보다 박자가 잘 맞아서 놀랐어요! 다들 어떤 인터페이스 쓰세요?',
    author_name: '새벽건반',
    instrument: 'keyboard',
    likes_count: 4,
    comments_count: 0,
    created_at: ago(26 * 60),
  }),
  post({
    id: 'p4',
    title: '보컬 모니터링에 리버브 거는 법',
    content: '헤드폰으로 들을 때 너무 건조하게 들려서 음정 잡기가 힘들어요. 모니터에만 살짝 리버브를 거는 방법이 있을까요?',
    author_name: '하모니',
    instrument: 'vocal',
    tags: ['보컬', '톤'],
    likes_count: 7,
    comments_count: 2,
    created_at: ago(3 * 24 * 60),
  }),
]

const TRENDING = [
  { tag: '세션구함', count: 12 },
  { tag: '장비', count: 9 },
  { tag: '블루스', count: 6 },
  { tag: '톤', count: 4 },
  { tag: '지연', count: 3 },
  { tag: LONG_TAG, count: 2 },
]

const COMMENTS: Comment[] = [
  {
    id: 'c1',
    post_id: 'p1',
    author_id: AUTHOR.id,
    author_name: '블루스도윤',
    content: '시간 맞으시면 디엠 주세요. 키는 E로 생각하고 있어요.',
    parent_id: null,
    created_at: ago(9),
    updated_at: ago(4),
    replies: [
      {
        id: 'c2',
        post_id: 'p1',
        author_id: MEMBER.id,
        author_name: '포켓비트',
        content: '드럼으로 참여하고 싶어요!',
        parent_id: 'c1',
        created_at: ago(6),
        replies: [],
      },
    ],
  },
  {
    id: 'c3',
    post_id: 'p1',
    author_id: 'preview-other',
    author_name: '그루브하나',
    content: '베이스 자리도 남았나요?',
    parent_id: null,
    created_at: ago(3),
    replies: [],
  },
]

/** 목록: 거르기·좋아요는 화면 안에서만 움직인다(서버로 가지 않는다) */
export function CommunityListPreview({ list }: { list: PreviewList }) {
  const [selectedInstrument, setSelectedInstrument] = useState('all')
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [liked, setLiked] = useState(() => new Set(POSTS.filter((p) => p.liked_by_user).map((p) => p.id)))

  const posts = useMemo(
    () =>
      (list === 'ready' ? POSTS : [])
        .filter((p) => selectedInstrument === 'all' || p.instrument === selectedInstrument)
        .filter((p) => !selectedTag || p.tags.includes(selectedTag))
        .map((p) => ({ ...p, liked_by_user: liked.has(p.id), likes_count: p.likes_count - (p.liked_by_user ? 1 : 0) + (liked.has(p.id) ? 1 : 0) })),
    [list, selectedInstrument, selectedTag, liked],
  )

  const feed: CommunityFeedState = {
    selectedInstrument,
    setSelectedInstrument,
    selectedTag,
    setSelectedTag,
    posts,
    popularPosts: popularPosts(posts),
    loading: list === 'loading',
    loadError: list === 'error',
    retry: nothing,
    trendingTags: list === 'ready' ? TRENDING : [],
    trendingError: list === 'error',
    handleLike: async (postId) =>
      setLiked((prev) => {
        const next = new Set(prev)
        if (!next.delete(postId)) next.add(postId)
        return next
      }),
    handleTagClick: (tag) => setSelectedTag(toggleTagFilter(selectedTag, tag)),
  }
  return <CommunityView feed={feed} />
}

/** 글 상세: 댓글 쓰기·고치기·지우기와 글 지우기는 아무 일도 하지 않는다 */
export function PostDetailPreview({ state, user, deleteOpen }: { state: PreviewPost; user: PreviewUser; deleteOpen: boolean }) {
  const [open, setOpen] = useState(deleteOpen)
  const viewer = user === 'author' ? AUTHOR : user === 'member' ? MEMBER : null
  const commentsFailed = state === 'comments-error'
  const detail: PostDetailState = {
    post: state === 'ready' || commentsFailed ? { ...POSTS[0], images: [PICTURES[0]] } : null,
    comments: commentsFailed ? [] : COMMENTS,
    loading: state === 'loading',
    loadError: state === 'error',
    retryPost: nothing,
    commentsError: commentsFailed,
    retryComments: nothing,
    trendingTags: commentsFailed ? [] : TRENDING,
    trendingError: commentsFailed,
    deleting: false,
    handleLike: resolved,
    addComment: async () => false,
    handleReply: resolved,
    handleEditComment: resolved,
    handleDeleteComment: resolved,
    deletePost: resolved,
  }
  return <PostDetailView detail={detail} user={viewer} deleteOpen={open} onOpenDelete={() => setOpen(true)} onCloseDelete={() => setOpen(false)} onConfirmDelete={nothing} />
}

/** 글쓰기·수정: 입력과 입력 검사(칸 아래의 이유)는 실제처럼 움직이고, 제출은 서버로 가지 않는다(busy면 처리 중 모습) */
export function PostFormPreview({ mode, busy }: { mode: 'create' | 'edit'; busy: PreviewBusy }) {
  const form = usePostForm()
  const { loadPost } = form
  useEffect(() => {
    if (mode === 'edit') loadPost({ ...POSTS[0], images: PICTURES })
  }, [mode, loadPost])

  const edit = mode === 'edit'
  return (
    <PostFormView
      form={{
        ...form,
        submitting: busy !== 'none',
        uploadProgress: busy === 'uploading' ? '이미지 업로드 중... (1/2)' : busy === 'saving' ? (edit ? '게시물 수정 중...' : '게시물 작성 중...') : '',
      }}
      heading={edit ? '게시물 수정' : '새 게시물 작성'}
      back={edit ? { to: '/community/p1', label: '게시물로' } : { to: '/community', label: '목록으로' }}
      onCancel={nothing}
      onSubmit={(e) => {
        e.preventDefault()
        form.validate()
      }}
      submitLabel={edit ? '수정 완료' : '게시하기'}
      submittingLabel={edit ? '수정 중...' : '게시 중...'}
      splitImageSections={edit}
    />
  )
}
