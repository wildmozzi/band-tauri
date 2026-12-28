/**
 * 커뮤니티 목록·글 상세·글쓰기·수정 (UI 개편 3단계 e).
 * - 모양: 미리보기(/dev/shell?screen=community|post|post-create|post-edit — 서버 없이)를 기준 이미지와 비교한다(다크·라이트 × PC·휴대폰)
 * - 배치: 휴대폰(390·360·320)에서 가로로 넘치지 않고 누르는 자리가 44px 이상
 * 서버와 주고받는 동작(좋아요·댓글·삭제·작성·수정)은 실제 화면에서 community·client-errors가, 손가락 누르기는 mobile-layout이 본다.
 */
import type { Locator, Page } from '@playwright/test'
import { siteHeader } from './screens'
import { expect, test } from './test'
import { expectTouchTargets } from './touchTargets'
import { relayout } from './relayout'

const PC = { width: 1200, height: 700 }
const PHONE = { width: 390, height: 780 }
const SIZES = { pc: PC, phone: PHONE }
const PHONES = [[390, 780], [360, 640], [320, 568]] as const
const THEMES = ['dark', 'light'] as const
const SHOT = { maxDiffPixelRatio: 0.001 } as const

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })
const board = (page: Page) => page.getByRole('region', { name: '세션별 게시판' })
const POST_TITLE = '셔플 리듬 합주하실 분 구해요'
/** 미리보기 글(p1)과 트렌딩 태그에 든 띄어쓰기 없는 긴 태그(dev/CommunityPreview의 LONG_TAG) */
const LONG_TAG = '오디오인터페이스버퍼크기와샘플레이트를한번에맞추는법_RME_Babyface_Pro_FS'

async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

async function openPreview(page: Page, query: string, ready: Locator) {
  await page.goto(`/dev/shell?${query}`)
  await expect(siteHeader(page)).toHaveCount(1)
  await expect(ready).toBeVisible()
  await settle(page)
  await relayout(page)
}
const openList = (page: Page, query = '') => openPreview(page, `screen=community&user=member${query}`, h1(page, '커뮤니티'))
const openPost = (page: Page, query = '', ready = h1(page, POST_TITLE)) => openPreview(page, `screen=post${query}`, ready)
const openForm = (page: Page, mode: 'create' | 'edit', query = '') =>
  openPreview(page, `screen=post-${mode}&user=member${query}`, h1(page, mode === 'create' ? '새 게시물 작성' : '게시물 수정'))

/** 본문(main) 안에서 보이는 누르는 것 전부 — 줄을 덮는 글 링크(h3 안 — 줄 높이로 따로 본다)와 숨긴 파일 입력은 뺀다 */
const pressables = (page: Page) => page.getByRole('main').locator('button, a:not(h3 > a), input:not([type="file"]), textarea')

test.describe('모양 (미리보기)', () => {
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만'))

  for (const theme of THEMES) {
    for (const [size, viewport] of Object.entries(SIZES)) {
      test(`목록: 인기 게시물·게시판·트렌딩 태그, 태그로 거름 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openList(page, `&theme=${theme}`)
        await expect(page).toHaveScreenshot(`community-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await board(page).getByRole('button', { name: '#장비' }).click()
        await expect(board(page).getByRole('button', { name: '필터 해제' })).toBeVisible()
        await settle(page)
        await expect(board(page)).toHaveScreenshot(`community-tag-${theme}-${size}.png`, SHOT)
      })

      test(`글 상세: 작성자, 삭제 확인 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openPost(page, `&user=author&theme=${theme}`)
        await expect(page).toHaveScreenshot(`post-author-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await page.getByRole('button', { name: '삭제', exact: true }).first().click()
        await expect(page.getByRole('dialog', { name: '게시물 삭제' })).toBeVisible()
        await settle(page)
        await expect(page).toHaveScreenshot(`post-delete-${theme}-${size}.png`, SHOT)
      })

      test(`글쓰기·수정 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await openForm(page, 'create', `&theme=${theme}`)
        await expect(page).toHaveScreenshot(`post-create-${theme}-${size}.png`, { ...SHOT, fullPage: true })
        await openForm(page, 'edit', `&theme=${theme}`)
        await expect(page).toHaveScreenshot(`post-edit-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })
    }
  }

  test('목록의 상태: 불러오는 중·실패·빈 목록 (dark, pc)', async ({ page }) => {
    await page.setViewportSize(PC)
    for (const list of ['loading', 'error', 'empty']) {
      await openList(page, `&list=${list}`)
      await expect(page.getByRole('main')).toHaveScreenshot(`community-${list}-dark-pc.png`, SHOT)
    }
  })

  test('글 상세의 상태: 손님·불러오는 중·실패·없는 글·댓글 실패, 댓글 고치기·답글·삭제 확인 (dark, pc)', async ({ page }) => {
    await page.setViewportSize({ width: PC.width, height: 1100 })
    await openPost(page)
    await expect(page.getByRole('main')).toHaveScreenshot('post-guest-dark-pc.png', SHOT)
    await openPost(page, '&post=comments-error', page.getByRole('alert').filter({ hasText: '댓글을 불러오지 못했습니다.' }))
    await expect(page.getByRole('main')).toHaveScreenshot('post-comments-error-dark-pc.png', SHOT)
    await openPost(page, '&post=loading', page.getByRole('status').filter({ hasText: '게시물을 불러오는 중...' }))
    await expect(page.getByRole('main')).toHaveScreenshot('post-loading-dark-pc.png', SHOT)
    await openPost(page, '&post=error', page.getByRole('alert').filter({ hasText: '게시물을 불러오지 못했습니다.' }))
    await expect(page.getByRole('main')).toHaveScreenshot('post-error-dark-pc.png', SHOT)
    await openPost(page, '&post=missing', page.getByText('게시물을 찾을 수 없습니다.'))
    await expect(page.getByRole('main')).toHaveScreenshot('post-missing-dark-pc.png', SHOT)

    // 작성자의 댓글: 고치기 · 답글 쓰기 · 삭제 확인
    await openPost(page, '&user=author')
    const comments = page.getByRole('region', { name: /^댓글/ })
    const mine = page.getByTestId('comment').first()
    await mine.getByRole('button', { name: '수정', exact: true }).click()
    await page.getByTestId('comment').nth(1).getByRole('button', { name: '답글', exact: true }).click()
    await page.getByTestId('comment').nth(2).getByRole('button', { name: '답글', exact: true }).click()
    await settle(page)
    await expect(comments).toHaveScreenshot('post-comment-forms-dark-pc.png', SHOT)
    await mine.getByRole('button', { name: '취소', exact: true }).click()
    await mine.getByRole('button', { name: '삭제', exact: true }).click()
    await expect(mine.getByRole('alertdialog', { name: '댓글 삭제 확인' })).toBeVisible()
    await settle(page)
    await expect(mine).toHaveScreenshot('post-comment-delete-dark-pc.png', SHOT)
  })

  test('글쓰기: 저장 중·이미지 올리는 중 (dark, pc)', async ({ page }) => {
    await page.setViewportSize({ width: PC.width, height: 1100 })
    for (const busy of ['saving', 'uploading']) {
      await openForm(page, 'edit', `&busy=${busy}`)
      await expect(page.getByRole('main')).toHaveScreenshot(`post-edit-${busy}-dark-pc.png`, SHOT)
    }
  })
})

test.describe('배치 (미리보기)', () => {
  test('목록: 휴대폰에서 가로로 넘치지 않고, 누르는 것·글의 줄이 44px 이상, 악기 줄은 한 줄로 민다', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openList(page)
    for (const [width, height] of PHONES) {
      await page.setViewportSize({ width, height })
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      await expectTouchTargets(pressables(page), '누르는 것')
      await expectTouchTargets(board(page).getByRole('listitem'), '글의 줄')
      // 배치의 자리(offsetTop)로 본다 — 고른 단추는 눌린 모양으로 1px 내려가 그려진다(transform)
      const tops = await page.getByRole('group', { name: '악기' }).getByRole('button').evaluateAll((els) => els.map((el) => (el as HTMLElement).offsetTop))
      expect(new Set(tops).size, '악기 버튼 줄 수').toBe(1)
    }
    await board(page).getByRole('button', { name: '#장비' }).click()
    await expect(board(page).getByRole('button', { name: '필터 해제' })).toBeVisible()
    await expectTouchTargets(board(page).getByRole('button', { name: '필터 해제' }), '필터 해제')
  })

  test('글 상세(작성자): 휴대폰에서 넘치지 않고, 수정·삭제·좋아요·댓글 폼·답글 폼·삭제 확인이 44px 이상', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openPost(page, '&user=author')
    const mine = page.getByTestId('comment').first()
    await mine.getByRole('button', { name: '수정', exact: true }).click()
    await page.getByTestId('comment').nth(1).getByRole('button', { name: '답글', exact: true }).click()
    for (const [width, height] of PHONES) {
      await page.setViewportSize({ width, height })
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      await expectTouchTargets(pressables(page), '누르는 것')
    }
    await mine.getByRole('button', { name: '취소', exact: true }).click()
    await mine.getByRole('button', { name: '삭제', exact: true }).click()
    await expectTouchTargets(mine.getByRole('alertdialog').getByRole('button'), '댓글 삭제 확인')
    await page.getByRole('button', { name: '삭제', exact: true }).first().click()
    const dialog = page.getByRole('dialog', { name: '게시물 삭제' })
    for (const [width, height] of PHONES) {
      await page.setViewportSize({ width, height })
      await expectTouchTargets(dialog.getByRole('button'), '게시물 삭제 확인')
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
    }
  })

  test('글 수정: 휴대폰에서 넘치지 않고, 입력·악기·태그·이미지 빼기·제출이 44px 이상', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await openForm(page, 'edit')
    await expect(page.getByRole('button', { name: '이미지 빼기' })).toHaveCount(2)
    await expect(page.getByRole('button', { name: '태그 블루스 빼기' })).toBeVisible()
    for (const [width, height] of PHONES) {
      await page.setViewportSize({ width, height })
      expect(await overflowX(page), `가로 넘침 ${width}`).toBeLessThanOrEqual(0)
      await expectTouchTargets(pressables(page), '누르는 것')
    }
  })

  test('띄어쓰기 없는 긴 태그(서버는 50자까지): 320에서 넘치지 않고, 목록·트렌딩은 줄임표, 글·폼은 줄을 바꿔 전부 보인다', async ({ page }) => {
    const tag = `#${LONG_TAG}`
    /** 요소가 화면 안에 있고, 글자가 잘렸는지(줄임표) */
    const box = (target: Locator) =>
      target.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const text = el.querySelector('span') ?? el
        return { left: r.left, right: r.right, viewport: document.documentElement.clientWidth, clipped: text.scrollWidth > text.clientWidth + 1 }
      })
    const expectInside = async (target: Locator, clipped: boolean, what: string) => {
      const b = await box(target)
      expect(b.left, `${what} 왼쪽`).toBeGreaterThanOrEqual(0)
      expect(b.right, `${what} 오른쪽`).toBeLessThanOrEqual(b.viewport)
      expect(b.clipped, `${what} 줄임표`).toBe(clipped)
    }
    await page.setViewportSize({ width: 320, height: 568 })

    await openList(page)
    expect(await overflowX(page), '목록 가로 넘침').toBeLessThanOrEqual(0)
    await expectInside(board(page).getByTitle(tag), true, '게시판 줄의 태그')
    await expectInside(page.getByRole('region', { name: '트렌딩 태그' }).getByTitle(tag), true, '트렌딩 태그')
    await expect(board(page).getByRole('button', { name: tag })).toHaveCount(1) // 버튼 이름은 전체 태그

    await openPost(page, '&user=author')
    expect(await overflowX(page), '글 상세 가로 넘침').toBeLessThanOrEqual(0)
    await expectInside(page.getByRole('list', { name: '태그' }).getByRole('listitem').filter({ hasText: LONG_TAG }), false, '글의 태그')
    await expectInside(page.getByRole('region', { name: '트렌딩 태그' }).getByTitle(tag), true, '상세의 트렌딩 태그')

    await openForm(page, 'edit')
    expect(await overflowX(page), '글 수정 가로 넘침').toBeLessThanOrEqual(0)
    await expect(page.getByRole('button', { name: `태그 ${LONG_TAG} 빼기` })).toBeVisible()
    const added = page.getByRole('list', { name: '넣은 태그' }).getByRole('listitem').filter({ hasText: LONG_TAG })
    const b = await box(added)
    expect(b.right, '넣은 태그 오른쪽').toBeLessThanOrEqual(b.viewport)
  })

  test('글 링크는 줄 전체를 덮고, 키보드로 가면 줄에 포커스 선이 보인다', async ({ page }) => {
    await page.setViewportSize(PC)
    await openList(page)
    const row = board(page).getByRole('listitem').filter({ has: page.getByRole('link', { name: POST_TITLE }) })
    const link = row.getByRole('link', { name: POST_TITLE })
    await expect(link).toHaveAttribute('href', '/community/p1')
    // 줄의 빈 곳(오른쪽 위)을 누를 자리에 있는 것이 글 링크다
    const box = (await row.boundingBox())!
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('a')?.getAttribute('href'), [box.x + box.width - 8, box.y + 8])
    expect(hit).toBe('/community/p1')
    // 좋아요·태그는 링크 위에서 따로 눌린다
    const like = row.getByRole('button', { name: /^좋아요 / })
    const likeBox = (await like.boundingBox())!
    const onLike = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'), [likeBox.x + likeBox.width / 2, likeBox.y + likeBox.height / 2])
    expect(onLike).toMatch(/^좋아요 /)
  })
})
