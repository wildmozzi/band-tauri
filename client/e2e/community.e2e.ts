import type { Locator, Page } from '@playwright/test'
import { ALICE, BOB, BOB_COMMENT, DRUM_POST, GUITAR_POST } from './fixtures'
import { expect, test } from './test'

/** 좋아요 버튼: 보이는 글자는 수, 누른 상태는 aria-pressed(하트가 채워진다) */
async function expectLike(button: Locator, count: number, liked: boolean) {
  await expect(button).toHaveText(String(count))
  await expect(button).toHaveAttribute('aria-pressed', String(liked))
  await expect(button).toHaveAccessibleName(`좋아요 ${count}`)
}

/** 진짜 누르기: 마우스를 내리고 잠시 뒤 올린다 — 누르는 사이에 배치가 움직이면 누름이 사라지거나 다른 것에 닿는다 */
async function press(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(80)
  await page.mouse.up()
}

test.describe('커뮤니티', () => {
  test('글 목록·악기 필터·상세 이동 (비로그인)', async ({ page }) => {
    await page.goto('/community')
    await expect(page.getByRole('heading', { name: '커뮤니티' })).toBeVisible()
    await expect(page.getByText(GUITAR_POST.title)).toBeVisible()
    await expect(page.getByText(DRUM_POST.title)).toBeVisible()
    await expectLike(page.getByTestId(`post-like-${GUITAR_POST.id}`), GUITAR_POST.likes_count, false)
    const instruments = page.getByRole('group', { name: '악기' })
    await expect(instruments.getByRole('button', { name: '전체' })).toHaveAttribute('aria-pressed', 'true')

    // 악기로 거르기: 드럼 글만 남는다
    await press(page, instruments.getByRole('button', { name: '드럼' }))
    await expect(page.getByText(GUITAR_POST.title)).toHaveCount(0)
    await expect(instruments.getByRole('button', { name: '드럼' })).toHaveAttribute('aria-pressed', 'true')
    // 태그로 거르기 → 필터 해제로 푼다
    await press(page, instruments.getByRole('button', { name: '전체' }))
    await press(page, page.getByRole('region', { name: '세션별 게시판' }).getByRole('button', { name: '#톤' }))
    await expect(page.getByText(DRUM_POST.title)).toHaveCount(0)
    await press(page, page.getByRole('button', { name: '필터 해제' }))
    await expect(page.getByText(DRUM_POST.title)).toBeVisible()

    // 줄의 글 링크(줄 전체를 덮는다)를 진짜로 누른다
    await press(page, page.getByRole('link', { name: DRUM_POST.title }))
    await expect(page).toHaveURL(new RegExp(`/community/${DRUM_POST.id}$`))
    await expect(page.getByRole('heading', { level: 1, name: DRUM_POST.title })).toBeVisible()
    await expect(page.getByText('댓글을 작성하려면 로그인이 필요합니다.')).toBeVisible()
  })

  test('좋아요: 서버 응답 전에 낙관적으로 반영되고, 응답 후 목록을 다시 읽지 않는다 (목록·상세·취소)', async ({ page, mock }) => {
    const db = mock.supabase.db
    // DB 상태 (+ 실패 시 원인 추적용 post_likes 요청 순서)
    const state = () => ({
      aliceLiked: db.table('post_likes').some(l => l.post_id === DRUM_POST.id && l.user_id === ALICE.id),
      likesCount: db.table('posts').find(p => p.id === DRUM_POST.id)?.likes_count,
      requests: db.log.filter(l => l.table === 'post_likes').map(l => `${l.method} ${decodeURIComponent(l.url)}`),
    })

    await mock.loginAs(ALICE)
    await page.goto('/community')
    // 사용자별 목록(좋아요 여부 포함)을 다 읽은 뒤에 누른다 — 익명 목록이 먼저 보일 수 있다
    await expect.poll(() => db.log.some(l => l.table === 'post_likes' && l.url.includes('select=post_id'))).toBe(true)
    const listLike = page.getByTestId(`post-like-${DRUM_POST.id}`)
    await expectLike(listLike, DRUM_POST.likes_count, false)
    const listReads = db.count('GET', 'posts')

    // 좋아요: 서버(존재 확인 요청)를 붙잡은 채로 화면이 먼저 바뀌어야 한다
    let held = mock.supabase.hold('GET', 'post_likes')
    await press(page, listLike)
    await expectLike(listLike, DRUM_POST.likes_count + 1, true)
    await held.arrived() // 요청이 mock에 닿을 때까지 (동기 검사는 경합)
    expect(held.waiting()).toBe(1)
    expect(state()).toMatchObject({ aliceLiked: false, likesCount: DRUM_POST.likes_count })
    held.release()
    // 서버 반영(트리거 집계), 화면 유지, 목록 재조회 없음
    await expect.poll(state).toMatchObject({ aliceLiked: true, likesCount: DRUM_POST.likes_count + 1 })
    await expectLike(listLike, DRUM_POST.likes_count + 1, true)
    expect(db.count('GET', 'posts')).toBe(listReads)

    // 상세에서도 같은 상태 → 취소도 낙관적으로
    await page.getByText(DRUM_POST.title).click()
    const detailLike = page.getByTestId('post-like-button')
    await expectLike(detailLike, DRUM_POST.likes_count + 1, true)
    held = mock.supabase.hold('GET', 'post_likes')
    await press(page, detailLike)
    await expectLike(detailLike, DRUM_POST.likes_count, false)
    await held.arrived()
    expect(held.waiting()).toBe(1)
    held.release()
    await expect.poll(state).toMatchObject({ aliceLiked: false, likesCount: DRUM_POST.likes_count })
    await expectLike(detailLike, DRUM_POST.likes_count, false)

    // 목록으로 돌아가면 취소가 반영돼 있다
    await press(page, page.getByRole('link', { name: '목록으로' }))
    await expectLike(page.getByTestId(`post-like-${DRUM_POST.id}`), DRUM_POST.likes_count, false)
  })

  test('좋아요: 서버가 실패하면 낙관적 변경을 되돌린다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/status of 500.*\/rest\/v1\/post_likes/)
    consoleErrors.allow(/^Failed to toggle like:/)
    const db = mock.supabase.db

    await mock.loginAs(ALICE)
    // 좋아요 insert만 실패시킨다 (페이지 라우트가 mock보다 먼저 본다)
    await page.route(
      url => url.pathname === '/rest/v1/post_likes',
      route => (route.request().method() === 'POST'
        ? route.fulfill({ status: 500, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'XX000', message: 'e2e: insert 실패' }) })
        : route.fallback()),
    )
    await page.goto('/community')
    await expect.poll(() => db.log.some(l => l.table === 'post_likes' && l.url.includes('select=post_id'))).toBe(true)
    const listLike = page.getByTestId(`post-like-${DRUM_POST.id}`)
    await expectLike(listLike, DRUM_POST.likes_count, false)

    const held = mock.supabase.hold('GET', 'post_likes')
    await listLike.click()
    await expectLike(listLike, DRUM_POST.likes_count + 1, true)
    held.release()
    await expectLike(listLike, DRUM_POST.likes_count, false)
    expect(db.table('post_likes').some(l => l.post_id === DRUM_POST.id && l.user_id === ALICE.id)).toBe(false)
  })

  test('댓글 작성·수정', async ({ page, mock }) => {
    await mock.loginAs(BOB)
    await page.goto(`/community/${GUITAR_POST.id}`)
    await expect(page.getByRole('heading', { level: 1, name: GUITAR_POST.title })).toBeVisible()

    // 기존 댓글: 작성자 닉네임은 profiles 임베드에서
    const comments = page.getByTestId('comment')
    await expect(comments).toHaveCount(1)
    await expect(comments.first()).toContainText(BOB.nickname)
    await expect(comments.first()).toContainText(BOB_COMMENT.content)
    await expect(page.getByRole('heading', { name: '댓글 1개' })).toBeVisible()

    // 작성
    await page.getByPlaceholder('댓글을 입력하세요...').fill('저도 같은 문제였는데 픽업 높이도 확인해 보세요')
    await press(page, page.getByRole('button', { name: '댓글 작성' }))
    await expect(comments).toHaveCount(2)
    const mine = comments.filter({ hasText: '픽업 높이' })
    await expect(mine).toContainText(BOB.nickname)
    await expect(page.getByRole('heading', { name: '댓글 2개' })).toBeVisible()
    await expect(page.getByPlaceholder('댓글을 입력하세요...')).toHaveValue('')

    // 수정
    await press(page, mine.getByRole('button', { name: '수정' }))
    await mine.getByRole('textbox', { name: '댓글 수정' }).fill('픽업 높이와 줄 높이(액션)도 확인해 보세요')
    await press(page, mine.getByRole('button', { name: '저장' }))
    const edited = comments.filter({ hasText: '줄 높이(액션)' })
    await expect(edited).toBeVisible()
    await expect(edited).toContainText('(수정됨)')
    await expect(edited.locator('textarea')).toHaveCount(0)

    // DB에 반영됐다
    const rows = mock.supabase.db.table('comments').filter(c => c.post_id === GUITAR_POST.id)
    expect(rows.map(r => r.content)).toEqual([BOB_COMMENT.content, '픽업 높이와 줄 높이(액션)도 확인해 보세요'])
    expect(rows[1].author_id).toBe(BOB.id)
    // comments_count는 DB 트리거(migration 010)가 집계한다
    expect(mock.supabase.db.table('posts').find(p => p.id === GUITAR_POST.id)?.comments_count).toBe(2)

    // 답글도 개수에 든다 — 목록 카드·DB comments_count와 같은 기준(최상위만 세면 2로 남는다)
    const first = comments.filter({ hasText: BOB_COMMENT.content }).first()
    await first.getByRole('button', { name: '답글', exact: true }).click()
    await page.getByPlaceholder('답글을 입력하세요...').fill('감사합니다')
    await press(page, page.getByRole('button', { name: '답글 작성' }))
    await expect(comments).toHaveCount(3)
    await expect(page.getByRole('heading', { name: '댓글 3개' })).toBeVisible()
    expect(mock.supabase.db.table('posts').find(p => p.id === GUITAR_POST.id)?.comments_count).toBe(3)
  })

  test('글 삭제: 목록으로 돌아가고, 지운 글을 다시 조회하지 않는다(406 없음)', async ({ page, mock }) => {
    const db = mock.supabase.db
    const detailReads = () =>
      db.log.filter(l => l.method === 'GET' && l.table === 'posts' && decodeURIComponent(l.url).includes(`id=eq.${GUITAR_POST.id}`)).length

    await mock.loginAs(ALICE)
    await page.goto('/community')
    await page.getByText(GUITAR_POST.title).click()
    await expect(page.getByRole('heading', { level: 1, name: GUITAR_POST.title })).toBeVisible()
    const readsBefore = detailReads()

    await press(page, page.getByRole('button', { name: '삭제', exact: true }))
    const dialog = page.getByRole('dialog', { name: '게시물 삭제' })
    await expect(dialog).toBeVisible()
    // 취소(Esc)하면 그대로 남는다
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(db.table('posts').some(p => p.id === GUITAR_POST.id)).toBe(true)
    await press(page, page.getByRole('button', { name: '삭제', exact: true }))
    await press(page, dialog.getByRole('button', { name: '삭제', exact: true }))
    await expect(page).toHaveURL(/\/community$/)
    await expect(page.getByText(DRUM_POST.title)).toBeVisible()
    await expect(page.getByText(GUITAR_POST.title)).toHaveCount(0)
    expect(db.table('posts').some(p => p.id === GUITAR_POST.id)).toBe(false)
    // 목록이 다 그려진 뒤에도 지운 글 상세(posts?id=eq.…) 재조회가 없다 (운영에서 406 1회)
    await page.waitForTimeout(300)
    expect(detailReads()).toBe(readsBefore)
  })
})

test.describe('커뮤니티 글쓰기 (P3-10d: 서버 API)', () => {
  test('글 작성·수정은 서버 API로 하고 posts를 직접 쓰지 않는다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    // 글쓰기·수정 화면 직접 진입은 세션 복원 전 user=null이면 /auth로 보낸다(P3-12 ⑩과 같은 종류) → 화면 이동으로 들어간다
    await page.goto('/community')
    await press(page, page.getByRole('link', { name: '글 작성' }))
    await page.getByRole('textbox', { name: '제목 (필수)' }).fill('  새 합주 멤버 모집  ')
    await page.getByRole('textbox', { name: '내용 (필수)' }).fill('토요일 저녁 합주')
    // 악기·태그(Enter와 추가 버튼으로 넣고, 같은 태그는 한 번만, 빼기)
    await press(page, page.getByRole('group', { name: '악기' }).getByRole('button', { name: '드럼' }))
    const tagInput = page.getByRole('textbox', { name: '태그' })
    await tagInput.fill('세션구함')
    await tagInput.press('Enter')
    await expect(page).toHaveURL(/\/community\/create$/)
    for (let i = 0; i < 2; i++) {
      await tagInput.fill('주말')
      await press(page, page.getByRole('button', { name: '추가', exact: true }))
    }
    await press(page, page.getByRole('button', { name: '태그 세션구함 빼기' }))
    await expect(page.getByRole('list', { name: '넣은 태그' }).getByRole('listitem')).toHaveCount(1)
    await press(page, page.getByRole('button', { name: '게시하기' }))
    await expect(page).toHaveURL(/\/community$/)
    await expect(page.getByText('새 합주 멤버 모집')).toBeVisible()

    const created = mock.api.callsTo('POST', '/api/posts')
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ userId: ALICE.id, body: { title: '새 합주 멤버 모집', content: '토요일 저녁 합주', images: [], tags: ['주말'], instrument: 'drums' } })
    expect((created[0].body as Record<string, unknown>).author_id).toBeUndefined()
    expect(mock.supabase.db.table('posts')[0]).toMatchObject({ author_id: ALICE.id, author_name: ALICE.nickname })

    await page.getByText(GUITAR_POST.title).click()
    await press(page, page.getByRole('link', { name: '수정', exact: true }))
    await expect(page).toHaveURL(new RegExp(`/community/edit/${GUITAR_POST.id}$`))
    const title = page.getByRole('textbox', { name: '제목 (필수)' })
    await expect(title).toHaveValue(GUITAR_POST.title)
    await expect(page.getByRole('group', { name: '악기' }).getByRole('button', { name: '기타', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await title.fill('기타 톤 질문 (해결)')
    await press(page, page.getByRole('button', { name: '수정 완료' }))
    await expect(page).toHaveURL(new RegExp(`/community/${GUITAR_POST.id}$`))
    await expect(page.getByRole('heading', { level: 1, name: '기타 톤 질문 (해결)' })).toBeVisible()
    expect(mock.api.callsTo('PUT', `/api/posts/${GUITAR_POST.id}`)).toHaveLength(1)

    // 클라이언트가 posts에 직접 INSERT/UPDATE하지 않았다 (마이그레이션 012 후에는 거부된다)
    expect(mock.supabase.db.count('POST', 'posts') + mock.supabase.db.count('PATCH', 'posts')).toBe(0)
  })
})
