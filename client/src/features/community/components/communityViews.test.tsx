// @vitest-environment jsdom
// 커뮤니티 화면의 모양 조각: 보는 사람(손님·회원·작성자)에 따라 보이는 것, 댓글 고치기·지우기·답글, 글쓰기의 태그·이미지 한도, 목록의 상태
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Comment, Post } from '../communityApi'
import type { CommunityFeedState } from '../useCommunityFeed'
import type { PostDetailState } from '../usePostDetail'
import { usePostForm } from '../usePostForm'
import { CommentItem } from './CommentItem'
import { CommunityView } from './CommunityView'
import { DeletePostDialog } from './DeletePostDialog'
import { PostDetailView } from './PostDetailView'
import { PostFormView } from './PostFormView'
import { noticeMessages, resetNotices } from '../../../shared/ui/notify/testing'

afterEach(cleanup)

const renderIn = (ui: ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>)

const POST: Post = {
  id: 'p1', author_id: 'u1', author_name: '도윤', author_role: '', title: '제목', content: '본문', category: 'general',
  tags: ['톤'], images: [], instrument: 'guitar', likes_count: 2, comments_count: 1, created_at: new Date().toISOString(), liked_by_user: false,
}
const COMMENT: Comment = { id: 'c1', post_id: 'p1', author_id: 'u1', author_name: '도윤', content: '첫 댓글', created_at: new Date().toISOString(), replies: [] }

function detail(over: Partial<PostDetailState> = {}): PostDetailState {
  const done = vi.fn(async () => {})
  return {
    post: POST, comments: [COMMENT], loading: false, loadError: false, retryPost: vi.fn(), commentsError: false, retryComments: vi.fn(),
    trendingTags: [{ tag: '톤', count: 3 }], trendingError: false, deleting: false, handleLike: done, addComment: vi.fn(async () => true),
    handleReply: done, handleEditComment: done, handleDeleteComment: done, deletePost: done, ...over,
  }
}
const detailView = (d: PostDetailState, user: { id: string } | null, onOpenDelete = vi.fn()) =>
  renderIn(<PostDetailView detail={d} user={user} deleteOpen={false} onOpenDelete={onOpenDelete} onCloseDelete={vi.fn()} onConfirmDelete={vi.fn()} />)

describe('PostDetailView', () => {
  it('손님: 수정·삭제·답글이 없고 댓글 대신 로그인 안내, 트렌딩 태그는 목록으로 가는 링크', () => {
    detailView(detail(), null)
    expect(screen.getByRole('heading', { level: 1, name: '제목' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: '수정' })).toBeNull()
    expect(screen.queryByRole('button', { name: '삭제' })).toBeNull()
    expect(screen.queryByRole('button', { name: '답글' })).toBeNull()
    expect(screen.getByText('댓글을 작성하려면 로그인이 필요합니다.')).toBeTruthy()
    expect(screen.getByRole('link', { name: '#톤 3' }).getAttribute('href')).toBe('/community')
  })

  it('작성자: 수정은 수정 화면 링크, 삭제는 확인을 연다', () => {
    const onOpenDelete = vi.fn()
    detailView(detail(), { id: 'u1' }, onOpenDelete)
    const article = screen.getByRole('article')
    expect(within(article).getByRole('link', { name: '수정' }).getAttribute('href')).toBe('/community/edit/p1')
    fireEvent.click(within(article).getByRole('button', { name: '삭제' }))
    expect(onOpenDelete).toHaveBeenCalledTimes(1)
  })

  it('불러오는 중·실패(다시 시도·목록으로)·없는 글', () => {
    const retryPost = vi.fn()
    const view = detailView(detail({ post: null, loading: true }), null)
    expect(screen.getByRole('status').textContent).toBe('게시물을 불러오는 중...')
    view.unmount()
    detailView(detail({ post: null, loadError: true, retryPost }), null)
    const alert = screen.getByRole('alert')
    fireEvent.click(within(alert).getByRole('button', { name: '다시 시도' }))
    expect(retryPost).toHaveBeenCalled()
    expect(within(alert).getByRole('link', { name: '목록으로' }).getAttribute('href')).toBe('/community')
    cleanup()
    detailView(detail({ post: null }), null)
    expect(screen.getByText('게시물을 찾을 수 없습니다.')).toBeTruthy()
  })

  it('댓글을 못 받으면 개수 대신 "댓글"과 오류·다시 시도', () => {
    const retryComments = vi.fn()
    detailView(detail({ comments: [], commentsError: true, retryComments }), null)
    expect(screen.getByRole('heading', { level: 2, name: '댓글' })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '다시 시도' }))
    expect(retryComments).toHaveBeenCalled()
  })
})

describe('CommentItem', () => {
  const actions = () => ({ onReply: vi.fn(async () => {}), onEdit: vi.fn(async () => {}), onDelete: vi.fn(async () => {}) })
  const item = (comment: Comment, user: { id: string } | null, a = actions(), depth = 0) => {
    render(<ul><CommentItem comment={comment} user={user} depth={depth} {...a} /></ul>)
    return a
  }

  it('작성자: 고치다 취소하면 원래 글로, 저장하면 고친 글을 보낸다', async () => {
    const a = item(COMMENT, { id: 'u1' })
    fireEvent.click(screen.getByRole('button', { name: '수정' }))
    const box = screen.getByRole('textbox', { name: '댓글 수정' })
    fireEvent.change(box, { target: { value: '버릴 글' } })
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    fireEvent.click(screen.getByRole('button', { name: '수정' }))
    expect((screen.getByRole('textbox', { name: '댓글 수정' }) as HTMLTextAreaElement).value).toBe('첫 댓글')
    fireEvent.change(screen.getByRole('textbox', { name: '댓글 수정' }), { target: { value: '  고친 글 ' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '저장' })))
    expect(a.onEdit).toHaveBeenCalledWith('c1', '고친 글')
  })

  it('삭제는 한 번 더 묻고, 취소하면 지우지 않는다', async () => {
    const a = item(COMMENT, { id: 'u1' })
    fireEvent.click(screen.getByRole('button', { name: '삭제' }))
    const confirm = screen.getByRole('alertdialog', { name: '댓글 삭제 확인' })
    fireEvent.click(within(confirm).getByRole('button', { name: '취소' }))
    expect(a.onDelete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '삭제' }))
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '삭제' })))
    expect(a.onDelete).toHaveBeenCalledWith('c1')
  })

  it('다른 사람의 댓글: 수정·삭제가 없고 답글을 단다. 두 단계 아래 답글에는 답글 버튼이 없다', async () => {
    const a = item(COMMENT, { id: 'u2' })
    expect(screen.queryByRole('button', { name: '수정' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '답글' }))
    fireEvent.change(screen.getByRole('textbox', { name: '답글' }), { target: { value: '답글이에요' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: '답글 작성' })))
    expect(a.onReply).toHaveBeenCalledWith('c1', '답글이에요')
    cleanup()
    item(COMMENT, { id: 'u2' }, actions(), 2)
    expect(screen.queryByRole('button', { name: '답글' })).toBeNull()
  })
})

describe('PostFormView', () => {
  function Form({ onSubmit }: { onSubmit: () => void }) {
    const form = usePostForm()
    return (
      <PostFormView form={form} heading="새 게시물 작성" back={{ to: '/community', label: '목록으로' }} onCancel={vi.fn()} onSubmit={(e) => { e.preventDefault(); onSubmit() }} submitLabel="게시하기" submittingLabel="게시 중..." />
    )
  }

  it('태그 칸의 Enter는 태그만 더하고(한글 조합 중이면 더하지 않는다) 폼을 제출하지 않는다, 빼기로 뺀다', () => {
    const onSubmit = vi.fn()
    renderIn(<Form onSubmit={onSubmit} />)
    const input = screen.getByRole('textbox', { name: '태그' })
    fireEvent.change(input, { target: { value: '재즈' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(screen.queryByRole('list', { name: '넣은 태그' })).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(within(screen.getByRole('list', { name: '넣은 태그' })).getAllByRole('listitem')).toHaveLength(1)
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '태그 재즈 빼기' }))
    expect(screen.queryByRole('list', { name: '넣은 태그' })).toBeNull()
  })

  /** 제출하면 CreatePost·EditPost처럼 먼저 입력을 검사한다 */
  function CheckedForm({ onSave }: { onSave: () => void }) {
    const form = usePostForm()
    const submit = (e: React.FormEvent) => {
      e.preventDefault()
      if (form.validate()) onSave()
    }
    return <PostFormView form={form} heading="새 게시물 작성" back={{ to: '/community', label: '목록으로' }} onCancel={vi.fn()} onSubmit={submit} submitLabel="게시하기" submittingLabel="게시 중..." />
  }

  it('제목·내용이 공백뿐이면 저장하지 않고 그 칸 아래에 이유를 보인다(알림 줄이 아니다) — 첫 잘못된 칸으로 포커스, 채우면 사라진다', () => {
    resetNotices()
    Element.prototype.scrollIntoView = vi.fn()
    const onSave = vi.fn()
    renderIn(<CheckedForm onSave={onSave} />)
    const title = screen.getByRole('textbox', { name: '제목 (필수)' })
    const content = screen.getByRole('textbox', { name: '내용 (필수)' })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.change(title, { target: { value: '   ' } })
    fireEvent.change(content, { target: { value: '본문' } })
    fireEvent.submit(title.closest('form')!)
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['제목을 입력해주세요.'])
    expect(title.getAttribute('aria-invalid')).toBe('true')
    expect(title.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
    expect(content.getAttribute('aria-invalid')).toBeNull()
    expect(document.activeElement).toBe(title)
    expect(noticeMessages()).toEqual([])

    fireEvent.change(content, { target: { value: ' ' } })
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['제목을 입력해주세요.', '내용을 입력해주세요.'])
    fireEvent.change(title, { target: { value: '제목' } })
    fireEvent.change(content, { target: { value: '본문' } })
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.submit(title.closest('form')!)
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('받아들이지 않은 이미지의 이유는 이미지 추가 버튼 아래에 보인다 — 맞는 파일을 고르거나 이미지를 빼면 사라진다', () => {
    resetNotices()
    URL.createObjectURL = vi.fn((f: Blob) => `blob:${(f as File).name}`)
    URL.revokeObjectURL = vi.fn()
    renderIn(<Form onSubmit={vi.fn()} />)
    const input = screen.getByLabelText('이미지 파일')
    const png = (name: string) => new File(['x'], name, { type: 'image/png' })

    // 형식이 맞지 않는 파일 하나 + 맞는 파일 하나: 맞는 것은 들어가고 이유가 보인다
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' }), png('ok.png')] } })
    expect(screen.getAllByRole('button', { name: '이미지 빼기' })).toHaveLength(1)
    expect(screen.getByRole('alert').textContent).toContain('a.txt')
    // 이유는 이미지 추가 버튼의 설명으로 이어진다
    expect(screen.getByRole('button', { name: '이미지 추가' }).getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
    // 같은 이유로 또 거절되면 오류 글을 새로 붙인다(다시 읽힌다)
    const firstAlert = screen.getByRole('alert')
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.txt', { type: 'text/plain' })] } })
    expect(screen.getByRole('alert').textContent).toBe(firstAlert.textContent)
    expect(screen.getByRole('alert')).not.toBe(firstAlert)
    // 맞는 파일만 고르면 지운다
    fireEvent.change(input, { target: { files: [png('b.png')] } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: '이미지 추가' }).getAttribute('aria-describedby')).toBeNull()

    // 5개를 넘기면 하나도 넣지 않고 이유를 보인다
    fireEvent.change(input, { target: { files: [png('1.png'), png('2.png'), png('3.png'), png('4.png')] } })
    expect(screen.getAllByRole('button', { name: '이미지 빼기' })).toHaveLength(2)
    expect(screen.getByRole('alert').textContent).toBe('이미지는 최대 5개까지 첨부할 수 있습니다.')
    fireEvent.click(screen.getAllByRole('button', { name: '이미지 빼기' })[0])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(noticeMessages()).toEqual([])
  })

  it('이미지가 5개면 이미지 추가가 꺼진다', () => {
    resetNotices()
    URL.createObjectURL = vi.fn((f: Blob) => `blob:${(f as File).name}`)
    renderIn(<Form onSubmit={vi.fn()} />)
    const add = screen.getByRole('button', { name: '이미지 추가' }) as HTMLButtonElement
    const files = Array.from({ length: 5 }, (_, i) => new File(['x'], `${i}.png`, { type: 'image/png' }))
    fireEvent.change(screen.getByLabelText('이미지 파일'), { target: { files } })
    expect(screen.getAllByRole('button', { name: '이미지 빼기' })).toHaveLength(5)
    expect(add.disabled).toBe(true)
    expect(screen.getByText('5/5')).toBeTruthy()
    expect(noticeMessages()).toEqual([])
  })
})

function feed(over: Partial<CommunityFeedState> = {}): CommunityFeedState {
  return {
    selectedInstrument: 'all', setSelectedInstrument: vi.fn(), selectedTag: null, setSelectedTag: vi.fn(), posts: [POST], popularPosts: [],
    loading: false, loadError: false, retry: vi.fn(), trendingTags: [], trendingError: false, handleLike: vi.fn(async () => {}), handleTagClick: vi.fn(), ...over,
  }
}

describe('CommunityView', () => {
  it('글 줄: 제목 링크, 좋아요(수·눌림), 태그를 누르면 거른다, 악기를 고른다', () => {
    const f = feed()
    renderIn(<CommunityView feed={f} />)
    expect(screen.getByRole('link', { name: '제목' }).getAttribute('href')).toBe('/community/p1')
    const like = screen.getByTestId('post-like-p1')
    expect(like.getAttribute('aria-pressed')).toBe('false')
    expect(like.textContent).toBe('2')
    fireEvent.click(like)
    expect(f.handleLike).toHaveBeenCalledWith('p1', expect.anything())
    fireEvent.click(screen.getByRole('button', { name: '#톤' }))
    expect(f.handleTagClick).toHaveBeenCalledWith('톤')
    fireEvent.click(within(screen.getByRole('group', { name: '악기' })).getByRole('button', { name: '베이스' }))
    expect(f.setSelectedInstrument).toHaveBeenCalledWith('bass')
    expect(screen.getByRole('link', { name: '글 작성' }).getAttribute('href')).toBe('/community/create')
  })

  it('실패면 오류와 다시 시도, 태그로 거른 빈 목록은 그 태그를 말하고 필터 해제로 푼다', () => {
    const retry = vi.fn()
    const view = renderIn(<CommunityView feed={feed({ posts: [], loadError: true, retry })} />)
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '다시 시도' }))
    expect(retry).toHaveBeenCalled()
    view.unmount()
    const f = feed({ posts: [], selectedTag: '재즈' })
    renderIn(<CommunityView feed={f} />)
    expect(screen.getByText('#재즈 태그가 포함된 게시물이 없습니다.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '필터 해제' }))
    expect(f.setSelectedTag).toHaveBeenCalledWith(null)
  })
})

describe('DeletePostDialog', () => {
  it('평소에는 Esc·닫기·취소가 취소다', () => {
    const onCancel = vi.fn()
    render(<DeletePostDialog deleting={false} onCancel={onCancel} onConfirm={vi.fn()} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(onCancel).toHaveBeenCalledTimes(3)
  })

  it('삭제 요청이 가는 동안에는 Esc·닫기·취소로 닫히지 않는다', () => {
    const onCancel = vi.fn()
    render(<DeletePostDialog deleting onCancel={onCancel} onConfirm={vi.fn()} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(onCancel).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: '취소' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '삭제 중...' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('같은 태그가 두 번 든 글(서버는 거르지 않는다)', () => {
  it('목록·상세에서 React key 경고 없이 둘 다 그린다', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const twice = { ...POST, tags: ['톤', '톤'] }
    renderIn(<CommunityView feed={feed({ posts: [twice] })} />)
    expect(screen.getByRole('region', { name: '세션별 게시판' }).querySelectorAll('button[title="#톤"]')).toHaveLength(2)
    cleanup()
    detailView(detail({ post: twice }), null)
    expect(within(screen.getByRole('list', { name: '태그' })).getAllByRole('listitem')).toHaveLength(2)
    expect(error.mock.calls.filter((c) => String(c[0]).includes('same key'))).toEqual([])
    error.mockRestore()
  })
})
