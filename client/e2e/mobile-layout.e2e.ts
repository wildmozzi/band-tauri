/**
 * 좁은 화면 레이아웃 (P3-24): 관람자는 휴대폰일 가능성이 높다. 익명 관람자가 거치는 화면을
 * 390×844(iPhone)·360×800(Android)·768×1024(태블릿 세로)·1024×768(태블릿 가로)에서 자동으로 본다.
 *
 * - 가로 넘침: 문서 scrollWidth ≤ clientWidth (가로 스크롤이 생기면 화면이 좌우로 흔들리고 오른쪽이 잘린다)
 * - 터치 대상: 관람 핵심 버튼·링크가 44×44px 이상(Apple HIG). 768px 이하에서만 — 데스크톱 폭 화면은 그대로 둔다
 * - 모달이 화면 안에 들어오는지, 1024px에서 채팅이 보이는지(예전에는 769~1024px에서 숨겨졌다)
 *
 * 같은 페이지에서 뷰포트만 바꿔 가며 본다(화면마다 새로 띄우지 않아 빠르다).
 */
import type { Locator, Page } from '@playwright/test'
import { ALICE, BOB, BOB_COMMENT, GUITAR_POST, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import { accountMenuButton, genreButton, mainNav, menuLinks, roomRow, roomRows, signInForm, siteHeader } from './screens'
import { expect, test } from './test'

/** 1×1 PNG (글 작성 이미지 미리보기) */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

const PHONES = [
  { width: 390, height: 844 },
  { width: 360, height: 800 },
]
const NARROW = [...PHONES, { width: 768, height: 1024 }]
const ALL = [...NARROW, { width: 1024, height: 768 }]

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
}

/** 보이는 요소 모두가 44×44 이상인지. 실패하면 어느 요소가 몇 px인지 보인다 */
async function expectTouchTargets(locator: Locator, what: string) {
  const sizes = await locator.evaluateAll(els =>
    els
      .map(el => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.height > 0)
      .map(({ el, r }) => `${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 12)} ${Math.round(r.width)}x${Math.round(r.height)}`),
  )
  expect(sizes.length, `${what}: 보이는 요소가 있어야 한다`).toBeGreaterThan(0)
  const small = sizes.filter(s => {
    const [w, h] = s.split(' ').at(-1)!.split('x').map(Number)
    return w < 44 || h < 44
  })
  expect(small, `${what}: 44px 미만 터치 대상`).toEqual([])
}

/** 방 머리글의 버튼(방 정보·방 설정·나가기) */
const headerButtons = (page: Page) => page.getByRole('button', { name: /^(방 정보|방 설정|나가기)$/ })

async function eachViewport(page: Page, viewports: { width: number; height: number }[], check: (vp: { width: number; height: number }) => Promise<void>) {
  for (const vp of viewports) {
    await test.step(`${vp.width}×${vp.height}`, async () => {
      await page.setViewportSize(vp)
      await check(vp)
    })
  }
}

test.describe('좁은 화면: 가로 넘침 없음', () => {
  const SCREENS: { name: string; path: string; login?: boolean; ready: (p: Page) => Locator }[] = [
    { name: '홈', path: '/', ready: p => p.getByRole('heading', { level: 1, name: '온라인 합주실' }) },
    { name: '합주실 목록', path: '/rooms', ready: p => roomRow(p, ROCK_ROOM.title) },
    { name: '커뮤니티', path: '/community', ready: p => p.getByRole('link', { name: GUITAR_POST.title }).first() },
    { name: '게시물', path: `/community/${GUITAR_POST.id}`, ready: p => p.getByRole('heading', { level: 1, name: GUITAR_POST.title }) },
    { name: '로그인', path: '/auth', ready: signInForm },
    { name: '요금제', path: '/pricing', ready: p => p.getByRole('heading', { level: 1, name: '합주의 새로운 경험을 시작하세요' }) },
    // 관람 경로 밖이지만 예전에 넘치던 화면(지연 로드 CSS가 ≤1024px 1칸 규칙을 덮음 / 1fr 격자가 가로 탭 폭만큼 늘어남)
    { name: '녹음', path: '/recording', ready: p => p.getByRole('heading', { level: 1, name: '개인 레코딩 스튜디오' }) },
    { name: '프로필', path: '/profile', login: true, ready: p => p.getByRole('heading', { name: '프로필 설정' }) },
  ]
  for (const s of SCREENS) {
    test(s.name, async ({ page, mock }) => {
      if (s.login) await mock.loginAs(ALICE)
      await page.setViewportSize(ALL[0])
      await page.goto(s.path)
      await expect(s.ready(page)).toBeVisible()
      await eachViewport(page, ALL, async () => {
        await expect.poll(() => horizontalOverflow(page), { message: '가로 넘침(px)' }).toBeLessThanOrEqual(0)
      })
    })
  }
})

test.describe('좁은 화면: 관람 화면', () => {
  test('익명 관람자: 넘침 없음, 머리글·방송 카드·앱 받기·채팅 로그인 안내가 터치 대상 44px 이상', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.setViewportSize(PHONES[0])
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    await eachViewport(page, NARROW, async () => {
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
      await expect(page.getByTestId('broadcast-status')).toBeInViewport()
      await expectTouchTargets(siteHeader(page).getByRole('button'), '머리글 버튼(오디오 설정)')
      await expectTouchTargets(siteHeader(page).getByRole('link'), '머리글 링크(서비스 이름·메뉴·로그인)')
      expect((await siteHeader(page).boundingBox())!.height, '머리글 높이').toBeLessThanOrEqual(56)
      await expectTouchTargets(headerButtons(page), '방 머리글')
      await expectTouchTargets(page.getByRole('region', { name: '합주 방송' }).getByRole('button'), '방송 카드(음소거·녹음)')
      const volume = (await page.getByRole('slider', { name: '음량' }).boundingBox())!
      expect(volume.height, '음량 슬라이더 높이').toBeGreaterThanOrEqual(44)
      await expectTouchTargets(page.getByRole('link', { name: '앱 받아서 연주하기' }), '앱 받기')
      await expectTouchTargets(page.getByRole('complementary', { name: '채팅' }).getByRole('link', { name: '로그인' }), '채팅 로그인')
    })
  })

  test('방장(로그인): 360px에서도 헤더 버튼 셋(정보·방 설정·나가기)이 화면 안, 채팅 입력·전송 44px', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.setViewportSize(PHONES[0])
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    await expect(headerButtons(page)).toHaveCount(3)
    await eachViewport(page, NARROW, async () => {
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
      for (const btn of await headerButtons(page).all()) await expect(btn).toBeInViewport({ ratio: 1 })
      await expectTouchTargets(headerButtons(page), '방 머리글')
      await expectTouchTargets(page.getByRole('complementary', { name: '채팅' }).getByRole('textbox', { name: '메시지' }), '채팅 입력')
      await expectTouchTargets(page.getByRole('complementary', { name: '채팅' }).getByRole('button', { name: '전송' }), '채팅 전송')
    })
  })

  test('긴 닉네임(띄어쓰기 없음)·긴 방 제목이어도 넘치지 않고 채팅 전송·헤더 버튼이 화면 안 (#244 리뷰 M-1)', async ({ page, mock }) => {
    const longTitle = '금요일밤에모여서하드록커버위주로놀다가새벽까지이어지는아주긴합주실제목입니다'
    const room = mock.supabase.db.table('rooms').find(r => r.id === ROCK_ROOM.id)!
    room.title = longTitle
    await mock.loginAs(ALICE) // 방장: 헤더 버튼 3개 + 채팅 입력
    mock.signaling.setRoom(ROCK_ROOM.id, {
      participants: [
        { ...REMOTE_PERFORMER, nickname: '띄어쓰기없이아주아주길게지은연주자닉네임입니다하하하' },
        { oderId: 'peer-long-2', nickname: 'Bassist_With_A_Very_Long_Name_NoSpaces', instrument: 'bass', isPerforming: true },
      ],
    })
    await page.setViewportSize(PHONES[0])
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('heading', { level: 1, name: longTitle })).toBeVisible()
    await expect(page.getByRole('region', { name: '연주자' })).toContainText('Bassist_With')
    await eachViewport(page, NARROW, async vp => {
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
      // 채팅은 세로로 아래에 있다 — 가로로 화면 안인지만 본다
      const send = (await page.getByRole('complementary', { name: '채팅' }).getByRole('button', { name: '전송' }).boundingBox())!
      expect(send.x + send.width, '전송 버튼 오른쪽').toBeLessThanOrEqual(vp.width)
      for (const btn of await headerButtons(page).all()) await expect(btn).toBeInViewport({ ratio: 1 })
    })
  })

  test('채팅이 많이 쌓여도(40개) 채팅 칸은 정해진 높이 안에서 스크롤되고, 새 글과 입력창이 함께 보인다 (#272 리뷰 H-2)', async ({ page, mock }) => {
    await mock.loginAs(BOB)
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.setViewportSize({ width: 390, height: 780 })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    for (let i = 1; i <= 40; i++) mock.signaling.pushChat(ROCK_ROOM.id, REMOTE_PERFORMER, `메시지 ${i}번`)
    const chat = page.getByRole('complementary', { name: '채팅' })
    const log = chat.getByRole('log')
    const newest = log.getByText('메시지 40번', { exact: true })
    await expect(newest).toBeAttached()
    await eachViewport(page, [{ width: 390, height: 780 }, { width: 360, height: 640 }, { width: 768, height: 1024 }], async vp => {
      // 칸은 글 수와 상관없이 화면보다 작다 — 글은 칸 안에서 스크롤되고 맨 아래(새 글)에 가 있다
      const box = (await chat.boundingBox())!
      expect(box.height, '채팅 칸 높이').toBeGreaterThanOrEqual(300)
      expect(box.height, '채팅 칸 높이').toBeLessThanOrEqual(vp.height * 0.75)
      const scroll = await log.evaluate(el => ({ content: el.scrollHeight, shown: el.clientHeight, top: el.scrollTop }))
      expect(scroll.content, '글 영역은 안쪽에서 스크롤된다').toBeGreaterThan(scroll.shown)
      // 입력창을 화면에 들이면 새 글도 같이 보인다
      await chat.getByRole('textbox', { name: '메시지' }).scrollIntoViewIfNeeded()
      await expect(chat.getByRole('textbox', { name: '메시지' })).toBeInViewport({ ratio: 1 })
      await expect(chat.getByRole('button', { name: '전송' })).toBeInViewport({ ratio: 1 })
      await expect(newest).toBeInViewport({ ratio: 1 })
    })
    // 새 글이 오면 맨 아래로 따라간다
    mock.signaling.pushChat(ROCK_ROOM.id, REMOTE_PERFORMER, '방금 온 글')
    await expect(log.getByText('방금 온 글', { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(chat.getByRole('textbox', { name: '메시지' })).toBeInViewport({ ratio: 1 })
  })

  test('방 정보 모달이 화면 안에 들어오고 닫기 버튼이 44px 이상', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.setViewportSize(PHONES[1])
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    await page.getByRole('button', { name: '방 정보' }).click()
    const dialog = page.getByRole('dialog', { name: '방 정보' })
    await expect(dialog).toBeVisible()
    await eachViewport(page, PHONES, async vp => {
      const box = (await dialog.boundingBox())!
      expect(box.x, '모달 왼쪽').toBeGreaterThanOrEqual(0)
      expect(box.x + box.width, '모달 오른쪽').toBeLessThanOrEqual(vp.width)
      expect(box.y, '모달 위').toBeGreaterThanOrEqual(0)
      expect(box.y + box.height, '모달 아래').toBeLessThanOrEqual(vp.height)
      await expectTouchTargets(dialog.getByRole('button', { name: '닫기' }), '모달 닫기')
    })
  })

  // 사이트 머리글이 한 줄(52px)이 된 뒤로 휴대폰에서도 채팅 칸의 아래 끝(입력창·로그인 안내)이 스크롤 없이 보인다 (#275 리뷰 L-2).
  // 방장은 머리글 버튼이 두 줄이 되고 방 소개가 길면 내용이 늘어나므로, 관람자와 한 줄짜리 방 소개(ROCK_ROOM)를 기준으로 본다
  for (const who of ['비로그인 관람자', '로그인한 관람자'] as const) {
    test(`휴대폰 첫 화면: ${who}의 채팅 칸 아래 끝이 스크롤 없이 화면 안에 있다`, async ({ page, mock }) => {
      if (who === '로그인한 관람자') await mock.loginAs(BOB)
      mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
      await page.setViewportSize({ width: 390, height: 780 })
      await page.goto(`/rooms/${ROCK_ROOM.id}`)
      await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
      const chat = page.getByRole('complementary', { name: '채팅' })
      const entry = who === '로그인한 관람자' ? chat.getByRole('textbox', { name: '메시지' }) : chat.getByRole('link', { name: '로그인' })
      await eachViewport(page, [{ width: 390, height: 780 }, { width: 360, height: 780 }, { width: 390, height: 844 }], async vp => {
        // 연결 중 안내 줄이 사라진 뒤의 배치를 본다. 아래로 4px 이상 남는다(소수점 아래로 걸치는 값이 아니다)
        await expect.poll(async () => (await entry.boundingBox())!.y + (await entry.boundingBox())!.height, { message: '입력 자리의 아래 끝' }).toBeLessThanOrEqual(vp.height - 4)
        expect(await page.evaluate(() => window.scrollY), '스크롤하지 않았다').toBe(0)
        await expect(entry).toBeInViewport({ ratio: 1 })
        const header = (await siteHeader(page).boundingBox())!
        expect(header.y, '머리글이 화면 맨 위에 있다').toBe(0)
      })
    })
  }

  test('태블릿 가로(1024px)에서도 채팅이 보인다', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    await expect(page.getByRole('complementary', { name: '채팅' })).toBeVisible()
    await expect(page.getByRole('complementary', { name: '채팅' }).getByRole('link', { name: '로그인' })).toBeInViewport()
    expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
  })
})

test.describe('좁은 화면: 웹 방장의 참여 요청 (#272 리뷰 M-2·M-3·L-5)', () => {
  const request = (oderId: string, nickname: string, instrument: string, timestamp: number) => ({ type: 'perform-request-received' as const, request: { oderId, nickname, instrument, timestamp } })

  test('채팅을 보느라 머리글이 안 보여도 새 요청 알림이 화면에 뜨고, 팝업의 받기·거절·거절 사유가 44px 이상이다', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER, { oderId: 'viewer-1', nickname: '지호' }, { oderId: 'viewer-2', nickname: '수아' }] })
    await mock.loginAs(ALICE) // ROCK_ROOM의 방장
    // 넓은 화면(두 칸)은 머리글의 요청 버튼이 늘 보여 따로 알림을 띄우지 않는다
    await page.setViewportSize({ width: 1200, height: 700 })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    mock.signaling.pushToRoom(ROCK_ROOM.id, request('viewer-1', '지호', 'guitar', 1))
    const requests = page.getByRole('button', { name: /참여 요청/ })
    await expect(requests).toHaveText('참여 요청 1')
    const toast = page.getByText('지호님이 기타 연주를 요청했어요')
    await expect(toast).toBeHidden()

    // 방장 머리글의 버튼 넷(요청·방 정보·방 설정·나가기)은 좁은 폭에서 줄을 바꾼다 — 넘치지 않는다(글꼴에 따라 360px에서 1px 넘쳤다)
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 640 })
      expect(await horizontalOverflow(page), `가로 넘침(px) ${width}`).toBeLessThanOrEqual(0)
      await expect(page.getByRole('button', { name: '나가기' })).toBeInViewport({ ratio: 1 })
    }

    // 휴대폰: 채팅까지 내려가 머리글이 화면 밖이어도 알림이 보인다
    await page.setViewportSize({ width: 360, height: 640 })
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await expect(page.getByRole('complementary', { name: '채팅' }).getByRole('textbox', { name: '메시지' })).toBeInViewport()
    await expect(requests).not.toBeInViewport()
    await expect(toast).toBeInViewport({ ratio: 1 })
    await eachViewport(page, PHONES, async () => {
      await expectTouchTargets(page.getByRole('button', { name: /^(요청 보기|알림 닫기)$/ }), '요청 알림')
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
    })
    // "요청 보기"는 요청 버튼이 있는 머리글로 올라가고 알림을 닫는다
    await page.setViewportSize(PHONES[0])
    await page.getByRole('button', { name: '요청 보기' }).click()
    await expect(requests).toBeInViewport({ ratio: 1 })
    await expect(toast).toHaveCount(0)

    await requests.click()
    const popup = page.getByRole('dialog', { name: '참여 요청' })
    await expect(popup).toContainText('지호')
    await eachViewport(page, PHONES, async vp => {
      await expectTouchTargets(popup.getByRole('button'), '요청 팝업(받기·거절)')
      const box = (await popup.boundingBox())!
      expect(box.x, '팝업 왼쪽').toBeGreaterThanOrEqual(0)
      expect(box.x + box.width, '팝업 오른쪽').toBeLessThanOrEqual(vp.width)
    })
    // 거절은 사유를 고른 뒤에 보낸다 — 사유 버튼·입력칸도 손가락 크기
    await popup.getByRole('button', { name: '거절' }).click()
    await eachViewport(page, PHONES, async () => {
      await expectTouchTargets(popup.getByRole('button'), '거절 사유 버튼')
      await expectTouchTargets(popup.getByRole('textbox', { name: '거절 사유' }), '거절 사유 입력칸')
    })
    expect(mock.signaling.messages('reject-perform')).toHaveLength(0)
    await popup.getByRole('button', { name: '해당 악기 자리가 찼습니다' }).click()
    await expect.poll(() => mock.signaling.messages('reject-perform')).toEqual([{ type: 'reject-perform', targetId: 'viewer-1', reason: '해당 악기 자리가 찼습니다' }])

    // 팝업이 열려 있는 동안 온 요청은 받기로
    mock.signaling.pushToRoom(ROCK_ROOM.id, request('viewer-2', '수아', 'drums', 2))
    await expect(popup).toContainText('수아')
    await popup.getByRole('button', { name: '받기' }).click()
    await expect.poll(() => mock.signaling.messages('approve-perform')).toEqual([{ type: 'approve-perform', targetId: 'viewer-2' }])
  })

  test('알림 닫기는 알림만 지우고 요청은 남긴다', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER, { oderId: 'viewer-1', nickname: '지호' }] })
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    mock.signaling.pushToRoom(ROCK_ROOM.id, request('viewer-1', '지호', 'guitar', 1))
    await page.getByRole('button', { name: '알림 닫기' }).click()
    await expect(page.getByText('지호님이 기타 연주를 요청했어요')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /참여 요청/ })).toHaveText('참여 요청 1')
  })
})

test.describe('좁은 화면: 합주실 목록', () => {
  test('카드의 참여 방식(자유·승인)이 한 줄로 보이고, 방 코드 입장·필터·입장 버튼이 44px 이상', async ({ page }) => {
    await page.setViewportSize(PHONES[1])
    await page.goto('/rooms')
    const card = roomRow(page, ROCK_ROOM.title)
    await expect(card).toBeVisible()
    await eachViewport(page, NARROW, async () => {
      // 글자 범위의 줄 상자 수 — 한 글자씩 세로로 줄바꿈되면 2
      const value = card.getByText('자유', { exact: true })
      const lines = await value.evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return new Set(Array.from(range.getClientRects()).map(r => Math.round(r.top))).size
      })
      expect(lines, '참여 방식 줄 수').toBeLessThanOrEqual(1)
      await expectTouchTargets(page.getByRole('textbox', { name: '방 코드 또는 초대 링크' }), '방 코드 입력칸')
      await expectTouchTargets(page.getByRole('button', { name: '입장', exact: true }), '방 코드 입장')
      await expectTouchTargets(page.getByRole('button', { name: /^(내 합주실|새 합주실 만들기)$/ }), '내 합주실·새 합주실')
      await expectTouchTargets(page.getByRole('group', { name: '장르' }).getByRole('button'), '장르 필터')
      // 줄 전체가 방으로 들어가는 자리다(방 이름 링크가 줄을 덮는다) — 줄과 끝의 입장 표시 크기를 본다
      await expectTouchTargets(roomRows(page), '목록의 줄')
      await expectTouchTargets(card.getByText('입장', { exact: true }), '입장 표시')
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
    })
    // 장르 버튼은 한 줄에 두고 옆으로 민다 — 끝의 장르도 밀어서 누를 수 있다
    await page.setViewportSize(PHONES[1])
    const genres = await page.getByRole('group', { name: '장르' }).getByRole('button').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)))
    expect(new Set(genres).size, '장르 버튼 줄 수').toBe(1)
    await genreButton(page, '기타').click()
    await expect(genreButton(page, '기타')).toHaveAttribute('aria-pressed', 'true')
    await expect(genreButton(page, '기타')).toBeInViewport({ ratio: 1 })
  })

  test('휴대폰 머리글: 한 줄(56px 이하)이고 메뉴는 그 자리에서 옆으로 민다, 계정 항목은 계정 메뉴에, 폰에서는 상단에 고정하지 않는다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[1])
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const header = siteHeader(page)
    const links = menuLinks(page)
    const headerHeight = async () => (await header.boundingBox())!.height
    // 예전 머리글은 휴대폰에서 두세 줄(158~227px)이라 합주실 채팅을 화면 밖으로 밀었다
    await eachViewport(page, [...PHONES, { width: 320, height: 640 }], async () => {
      expect(await headerHeight(), '머리글 높이').toBeLessThanOrEqual(56)
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
      await expect(accountMenuButton(page)).toBeInViewport({ ratio: 1 })
      await expect(header.getByRole('button', { name: '오디오 설정' })).toBeInViewport({ ratio: 1 })
      // 메뉴 글자가 겹치지 않는다(가로 스크롤)
      const boxes = await links.evaluateAll(els => els.map(el => el.getBoundingClientRect()).map(r => ({ l: r.left, r: r.right })))
      expect(boxes).toHaveLength(6)
      for (let i = 1; i < boxes.length; i++) expect(boxes[i].l, `메뉴 ${i}번 겹침`).toBeGreaterThanOrEqual(boxes[i - 1].r)
      await expectTouchTargets(links, '메뉴 링크')
      await expectTouchTargets(header.getByRole('button'), '머리글 버튼(오디오 설정·계정 메뉴)')
      await expectTouchTargets(header.getByRole('link', { name: /^IndigoMuse/ }), '서비스 이름')
    })
    // 지금 화면(합주실)의 메뉴는 보이는 곳에 있고, 잘려 있던 끝의 메뉴도 밀어서 누를 수 있다
    await page.setViewportSize(PHONES[1])
    await expect(links.filter({ hasText: '합주실' })).toBeInViewport({ ratio: 1 })
    for (const hidden of ['커뮤니티', '노래방(데모)']) await expect(links.filter({ hasText: hidden })).not.toBeInViewport({ ratio: 1 })
    await links.filter({ hasText: '커뮤니티' }).click()
    await expect(page).toHaveURL(/\/community$/)
    await expect(links.filter({ hasText: '커뮤니티' })).toBeInViewport({ ratio: 1 })
    await expect(links.filter({ hasText: '커뮤니티' })).toHaveAttribute('aria-current', 'page')
    // 화면을 새로 열어도 지금 화면의 메뉴가 보이는 곳으로 밀려 있다(받던 요청이 끝난 뒤에 새로 연다 — WebKit은 끊긴 요청을 오류로 남긴다)
    await expect(page.getByRole('link', { name: GUITAR_POST.title }).first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    await page.reload()
    await expect(links.filter({ hasText: '커뮤니티' })).toBeInViewport({ ratio: 1 })

    // 계정 항목은 계정 메뉴 안에 있다
    await expect(header.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
    await accountMenuButton(page).click()
    await expect(accountMenuButton(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(header.getByText(ALICE.email, { exact: true })).toBeVisible()
    await eachViewport(page, PHONES, async vp => {
      for (const item of [header.getByRole('link', { name: '프로필' }), header.getByRole('link', { name: '무료 플랜' }), header.getByRole('button', { name: '로그아웃' })]) {
        await expectTouchTargets(item, '계정 메뉴 항목')
        const box = (await item.boundingBox())!
        expect(box.x, '계정 메뉴 왼쪽').toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, '계정 메뉴 오른쪽').toBeLessThanOrEqual(vp.width)
      }
      // 계정 메뉴는 머리글 아래에 뜬다 — 머리글 높이(합주실 화면이 쓰는 --ui-nav-height)는 그대로다
      expect(await headerHeight(), '계정 메뉴를 편 머리글 높이').toBeLessThanOrEqual(56)
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
    })
    await header.getByRole('link', { name: '프로필' }).click()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(accountMenuButton(page)).toHaveAttribute('aria-expanded', 'false')

    await page.setViewportSize(PHONES[1])
    await expect(header).toHaveCSS('position', 'relative')
    // 태블릿부터는 상단 고정 유지
    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(header).toHaveCSS('position', 'sticky')
    // 넓은 화면에서는 계정 항목이 머리글 한 줄에 놓이고 계정 메뉴 버튼이 없다
    await page.setViewportSize({ width: 1024, height: 768 })
    await expect(accountMenuButton(page)).toHaveCount(0)
    await expect(header.getByRole('button', { name: '로그아웃' })).toBeVisible()
    expect(await headerHeight(), '넓은 머리글 높이').toBeLessThanOrEqual(56)
    expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
  })
})

/**
 * 본문(main) 안에서 지금 보이는 눌리는 요소 전부가 44px 이상인지 (P3-24 후속). 화면을 통째로 보므로 새 버튼이 작게 들어와도 걸린다.
 * 눌리는 요소: button·a·select·textarea·input·[role=button]·컨트롤을 감싼 label, 그리고 커서가 손가락(cursor: pointer)인 요소(클릭 가능한 span 칩 등, #253 리뷰 L-2).
 * 입력 칸 위 제목 label(컨트롤을 감싸지 않음)은 누를 대상이 아니라 뺀다 — 칸 자체를 본다.
 * 눌리는 요소 안의 요소(버튼 안 아이콘 span 등)는 바깥 요소 하나로 센다.
 * 제외: 음량 슬라이더(MixerPanel이 의도해 32px 높이), 숨긴 파일 입력, 카드 전체를 덮는 제목 링크와 그 안(stretched link — 카드 높이로 따로 본다).
 * "지금 보이는 것"만 보므로 상태에 따라 나오는 요소(태그·이미지 × 버튼, 확인 줄)는 그 상태를 만든 뒤 따로 부른다.
 */
async function mainTargets(page: Page): Promise<Locator> {
  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll('[data-e2e-touch]'))) el.removeAttribute('data-e2e-touch')
    const main = document.querySelector('main')
    if (!main) return
    // 카드 컨테이너는 대상도 덮개도 아니다(카드 높이는 따로 보고, 카드 위 칩은 각자 센다)
    const transparent = (el: Element) => el.matches('.community-post-card')
    const isTarget = (el: Element) =>
      !transparent(el) &&
      (el.matches('button, a, select, textarea, input, [role="button"]') ||
        // label은 컨트롤을 감쌀 때만(누르면 토글되는 것). 입력 칸 위 제목 label은 칸 자체를 본다
        (el.matches('label') && el.querySelector('input, select, textarea') != null) ||
        pointerHere(el))
    // 손가락 커서를 이 요소가 직접 정했는지(부모에게서 물려받은 것은 아님 — 카드 안 글자 등)
    function pointerHere(el: Element) {
      if (getComputedStyle(el).cursor !== 'pointer') return false
      if ((el as HTMLElement).style?.cursor === 'pointer') return true
      return !el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer'
    }
    const excluded = (el: Element) => el.matches('input[type="range"], input[type="file"], .community-post-link')
    for (const el of Array.from(main.querySelectorAll('*'))) {
      if (!isTarget(el) || excluded(el)) continue
      let covered = false
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
        if (isTarget(p)) {
          covered = true
          break
        }
      }
      if (!covered) el.setAttribute('data-e2e-touch', '')
    }
  })
  return page.locator('main [data-e2e-touch]')
}

test.describe('좁은 화면: 커뮤니티 터치 대상 44px (P3-24 후속)', () => {
  test('목록: 글 작성·악기 탭·필터 해제, 게시물 카드(제목 링크가 덮는 영역)', async ({ page }) => {
    await page.setViewportSize(PHONES[0])
    await page.goto('/community')
    await expect(page.getByRole('link', { name: GUITAR_POST.title }).first()).toBeVisible()
    await eachViewport(page, NARROW, async () => {
      await expectTouchTargets(await mainTargets(page), '커뮤니티 목록')
      await expectTouchTargets(page.locator('.community-post-card'), '게시물 카드')
    })
    // 태그 칩(클릭 가능한 span)을 누르면 나오는 '필터 해제'
    await page.locator('.community-post-actions').getByText('#톤').first().click()
    await expect(page.getByRole('button', { name: /필터 해제/ })).toBeVisible()
    await eachViewport(page, NARROW, async () => expectTouchTargets(await mainTargets(page), '태그 필터 중'))
  })

  test('게시물(작성자): 목록으로·수정·삭제·댓글 작성·답글 폼, 삭제 확인 모달', async ({ page, mock }) => {
    await mock.loginAs(ALICE) // GUITAR_POST 작성자
    await page.setViewportSize(PHONES[0])
    await page.goto(`/community/${GUITAR_POST.id}`)
    await expect(page.getByRole('heading', { level: 1, name: GUITAR_POST.title })).toBeVisible()
    await expect(page.getByText(BOB_COMMENT.content)).toBeVisible()
    await page.getByRole('button', { name: '답글', exact: true }).click()
    await expect(page.getByRole('button', { name: '답글 작성' })).toBeVisible()
    await eachViewport(page, NARROW, async () => expectTouchTargets(await mainTargets(page), '게시물·답글 폼'))
    await page.getByRole('button', { name: '삭제', exact: true }).first().click()
    await expect(page.getByText(/삭제하시겠습니까|삭제할까요/).first()).toBeVisible()
    await eachViewport(page, NARROW, async () => expectTouchTargets(await mainTargets(page), '게시물 삭제 확인'))
  })

  test('댓글(작성자): 수정·삭제, 수정 폼의 저장·취소, 삭제 확인', async ({ page, mock }) => {
    await mock.loginAs(BOB) // BOB_COMMENT 작성자
    await page.setViewportSize(PHONES[0])
    await page.goto(`/community/${GUITAR_POST.id}`)
    const comment = page.getByText(BOB_COMMENT.content)
    await expect(comment).toBeVisible()
    await eachViewport(page, NARROW, async () => expectTouchTargets(await mainTargets(page), '댓글'))
    await page.getByRole('button', { name: '수정', exact: true }).click()
    await expect(page.getByRole('main').locator('textarea').filter({ hasText: BOB_COMMENT.content })).toBeVisible()
    await eachViewport(page, NARROW, async () => expectTouchTargets(await mainTargets(page), '댓글 수정 폼'))
    await page.getByRole('button', { name: '취소', exact: true }).click()
    await page.getByRole('button', { name: '삭제', exact: true }).click()
    await expect(page.getByRole('button', { name: '취소', exact: true })).toBeVisible()
    await eachViewport(page, NARROW, async () => expectTouchTargets(await mainTargets(page), '댓글 삭제 확인'))
  })

  test('글 작성: 취소·악기·태그 입력·추가·이미지 추가·게시하기, 요금제 배지', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto('/community/create')
    await expect(page.getByRole('heading', { level: 1, name: '새 게시물 작성' })).toBeVisible()
    await eachViewport(page, NARROW, async () => expectTouchTargets(await mainTargets(page), '글 작성'))
    // 요금제 이름표는 좁은 머리글에서 계정 메뉴 안에 있다
    await accountMenuButton(page).click()
    await eachViewport(page, NARROW, async () => expectTouchTargets(siteHeader(page).getByRole('link', { name: '무료 플랜' }), '요금제 이름표'))
    await accountMenuButton(page).click()
    await expect(siteHeader(page).getByRole('link', { name: '무료 플랜' })).toHaveCount(0)
    // 태그·이미지를 넣은 뒤에만 나오는 × 버튼(원래 24px, #253 리뷰 L-2)
    await page.getByPlaceholder('태그 입력 후 추가 버튼 클릭').fill('톤')
    await page.getByRole('button', { name: '추가', exact: true }).click()
    await page.locator('input[type="file"]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG_1X1 })
    await expect(page.getByRole('button', { name: '태그 톤 빼기' })).toBeVisible()
    await expect(page.getByRole('button', { name: '이미지 빼기' })).toBeVisible()
    await eachViewport(page, NARROW, async () => expectTouchTargets(await mainTargets(page), '글 작성(태그·이미지 넣은 뒤)'))
  })
})

test.describe('좁은 화면: 방장 관람자로 내리기 44px (P3-24 후속)', () => {
  test('내리기 버튼과 확인 줄(내리기·취소)', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [{ ...REMOTE_PERFORMER, isHost: false }] })
    await mock.loginAs(ALICE) // ROCK_ROOM의 방장
    await page.setViewportSize(PHONES[0])
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    const card = page.getByRole('region', { name: '연주자' }).getByRole('listitem').filter({ hasText: REMOTE_PERFORMER.nickname })
    const menu = card.getByRole('button', { name: `${REMOTE_PERFORMER.nickname} 메뉴` })
    await expect(menu).toBeVisible()
    await eachViewport(page, NARROW, () => expectTouchTargets(menu, '연주자 메뉴'))
    await menu.click()
    await eachViewport(page, NARROW, () => expectTouchTargets(card.getByRole('button', { name: '관람자로 내리기' }), '관람자로 내리기'))
    await card.getByRole('button', { name: '관람자로 내리기' }).click()
    await eachViewport(page, NARROW, async () => {
      await expectTouchTargets(card.getByRole('alertdialog').getByRole('button'), '내리기 확인')
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
    })
  })
})

test.describe('좁은 화면: 옆으로 미는 줄과 계정 메뉴 (#275 리뷰 M-1·M-2)', () => {
  /** 줄의 [왼쪽, 오른쪽]에 가려진 것이 있다는 표시 */
  const edges = (row: Locator) => row.evaluate(el => [el.hasAttribute('data-more-start'), el.hasAttribute('data-more-end')])
  /** 항목이 줄의 보이는 폭 안에 온전히 들어와 있는가 */
  async function expectInside(item: Locator, row: Locator, what: string) {
    const [i, r] = [(await item.boundingBox())!, (await row.boundingBox())!]
    expect(i.x, `${what} 왼쪽`).toBeGreaterThanOrEqual(r.x - 0.5)
    expect(i.x + i.width, `${what} 오른쪽`).toBeLessThanOrEqual(r.x + r.width + 0.5)
  }

  test('주 메뉴: 가려진 쪽 가장자리를 흐려 더 있음을 알리고, 포커스가 간 항목과 화면을 돌린 뒤의 지금 항목을 들여온다', async ({ page }) => {
    await page.setViewportSize(PHONES[1])
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const row = mainNav(page).getByRole('list')
    const link = (name: string) => menuLinks(page).filter({ hasText: name })
    // 글자 폭에 따라 우연히 잘려 보이는 것에 기대지 않는다 — 가려진 항목이 있으면 그쪽 끝이 흐려진다
    for (const width of [360, 390, 412, 480, 600, 320]) {
      await page.setViewportSize({ width, height: 800 })
      // 320px은 지금 화면(합주실) 항목을 들이느라 조금 밀려 왼쪽에도 가려진 것이 생긴다 — 그때는 왼쪽도 흐려진다
      await expect.poll(() => edges(row), { message: `${width}px 가장자리 표시` }).toEqual([width === 320, true])
      await expectInside(link('합주실'), row, `${width}px 지금 화면 항목`)
      const mask = await row.evaluate(el => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage)
      expect(mask, `${width}px 흐림`).toContain('linear-gradient')
    }

    // 일부만 보이던 항목에 포커스가 가면 줄 안으로 들어온다(글자와 포커스 선이 잘리지 않는다)
    // 키보드로 옮겨 온 포커스만 들여온다(마우스·터치로 누를 때는 밀지 않는다 — 아래 "일부만 보이는 항목 누르기"). 이 시험은 여기까지
    // 마우스·터치 입력이 없어 포커스가 키보드로 옮겨 온 것으로 본다(WebKit은 Tab이 링크에 가지 않는 것이 기본이라 포커스를 직접 옮긴다)
    await page.setViewportSize(PHONES[1])
    await link('Mix Lab').focus()
    await expectInside(link('Mix Lab'), row, 'Mix Lab')
    await expect.poll(() => edges(row)).toEqual([true, true])
    await link('노래방(데모)').focus()
    await expectInside(link('노래방(데모)'), row, '노래방(데모)')
    await expect.poll(() => edges(row)).toEqual([true, false])
    await link('홈').focus()
    await expectInside(link('홈'), row, '홈')
    await expect.poll(() => edges(row)).toEqual([false, true])

    // 가로로 들었다가 세로로 돌려도(둘 다 좁은 머리글) 지금 화면의 항목이 보이는 곳에 있다
    await page.setViewportSize({ width: 844, height: 390 })
    await link('커뮤니티').click()
    await expect(page).toHaveURL(/\/community$/)
    await expect(page.getByRole('link', { name: GUITAR_POST.title }).first()).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(async () => {
      const [i, r] = [(await link('커뮤니티').boundingBox())!, (await row.boundingBox())!]
      return i.x >= r.x - 0.5 && i.x + i.width <= r.x + r.width + 0.5
    }, { message: '돌린 뒤 지금 화면 항목이 줄 안에 있다' }).toBe(true)
    expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
  })

  test('장르 고르기: 가려진 쪽 가장자리를 흐리고, 고른 장르는 보이는 곳에 있다', async ({ page }) => {
    await page.setViewportSize(PHONES[1])
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const row = page.getByRole('group', { name: '장르' })
    await expect.poll(() => edges(row)).toEqual([false, true])
    await genreButton(page, '기타').click()
    await expectInside(genreButton(page, '기타'), row, '기타')
    await expect.poll(() => edges(row)).toEqual([true, false])
    await page.keyboard.press('Shift')
    await genreButton(page, '클래식').focus()
    await expectInside(genreButton(page, '클래식'), row, '클래식')
    await expect.poll(() => edges(row)).toEqual([true, true])
    // 넓은 화면은 여러 줄로 감싸므로 가려진 것이 없다
    await page.setViewportSize({ width: 1024, height: 768 })
    await expect.poll(() => edges(row)).toEqual([false, false])
  })

  test('계정 메뉴: 메뉴의 링크로 다른 화면에 갔다가 뒤로 돌아와도 닫혀 있다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const header = siteHeader(page)
    await accountMenuButton(page).click()
    await header.getByRole('link', { name: '무료 플랜' }).click()
    await expect(page).toHaveURL(/\/pricing$/)
    await expect(page.getByRole('heading', { level: 1, name: '합주의 새로운 경험을 시작하세요' })).toBeVisible()
    await expect(header.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(roomRows(page).first()).toBeVisible()
    await expect(accountMenuButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(header.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
    // 목록을 가리지 않는다 — 첫 줄을 바로 누를 수 있다
    await expect(roomRows(page).first().getByRole('link')).toBeInViewport()
  })
})

test.describe('좁은 화면: 일부만 보이는 항목 누르기 (#275 재리뷰 H-1)', () => {
  /** 줄의 오른쪽 끝에 걸쳐 일부만 보이는 항목과, 그 보이는 부분 안의 한 점 */
  async function partlyVisible(row: Locator, items: Locator) {
    const r = (await row.boundingBox())!
    for (const item of await items.all()) {
      const b = (await item.boundingBox())!
      const shown = r.x + r.width - b.x
      if (shown >= 12 && b.x + b.width > r.x + r.width + 4) return { item, name: (await item.textContent())!.trim(), x: b.x + Math.min(10, shown / 2), y: b.y + b.height / 2 }
    }
    throw new Error('일부만 보이는 항목이 없다 — 폭을 다시 고른다')
  }
  /** locator.click은 누르기 전에 항목을 화면에 들여오므로 쓰지 않는다 — 지금 자리에서 그대로 누른다 */
  async function press(page: Page, at: { x: number; y: number }, touch: boolean) {
    if (touch) return page.touchscreen.tap(at.x, at.y)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await page.mouse.up()
  }
  const inputs = (hasTouch: boolean | undefined) => (hasTouch ? [false, true] : [false])

  test('주 메뉴: 일부만 보이는 항목을 그 자리에서 누르면 그 화면으로 간다(누르는 사이에 줄이 밀려 누름이 사라지지 않는다)', async ({ page, hasTouch }) => {
    for (const touch of inputs(hasTouch)) {
      // 이 폭(로그인 전)에서는 커뮤니티가 줄 끝에 걸친다
      await page.setViewportSize({ width: 460, height: 800 })
      await page.goto('/rooms')
      await expect(roomRows(page).first()).toBeVisible()
      const target = await partlyVisible(mainNav(page).getByRole('list'), menuLinks(page))
      expect(target.name).toBe('커뮤니티')
      await press(page, target, touch)
      await expect(page, touch ? '터치' : '마우스').toHaveURL(/\/community$/)
      await expect(page.getByRole('link', { name: GUITAR_POST.title }).first()).toBeVisible()
      // 옮겨 간 뒤에는 지금 화면의 항목이 줄 안에 온전히 들어와 있다
      await expect(target.item).toHaveAttribute('aria-current', 'page')
      await expect(target.item).toBeInViewport({ ratio: 1 })
    }
  })

  test('장르: 일부만 보이는 장르를 그 자리에서 누르면 그 장르가 골라진다', async ({ page, hasTouch, browserName }) => {
    for (const touch of inputs(hasTouch)) {
      await page.setViewportSize(PHONES[0])
      await page.goto('/rooms')
      await expect(roomRows(page)).toHaveCount(3)
      const row = page.getByRole('group', { name: '장르' })
      const target = await partlyVisible(row, row.getByRole('button'))
      await press(page, target, touch)
      await expect(target.item, `${touch ? '터치' : '마우스'}: ${target.name}`).toHaveAttribute('aria-pressed', 'true')
      await expect(genreButton(page, '전체')).toHaveAttribute('aria-pressed', 'false')
      await expect(target.item).toBeInViewport({ ratio: 1 })
    }
    // 마우스로 누른 뒤에도 키보드로 옮기는 포커스는 들여온다: Tab으로 다음 장르(가려져 있다)로 간다.
    // 누른 버튼이 포커스를 받는 chromium에서만 본다(WebKit은 누른 버튼에 포커스를 주지 않는다)
    if (browserName === 'chromium') {
      const row = page.getByRole('group', { name: '장르' })
      const pressed = row.getByRole('button', { pressed: true })
      await expect(pressed).toBeFocused()
      await page.keyboard.press('Tab')
      const next = row.locator('button:focus')
      await expect(next).not.toHaveAttribute('aria-pressed', 'true')
      const [b, r] = [(await next.boundingBox())!, (await row.boundingBox())!]
      expect(b.x, '다음 장르 왼쪽').toBeGreaterThanOrEqual(r.x - 0.5)
      expect(b.x + b.width, '다음 장르 오른쪽').toBeLessThanOrEqual(r.x + r.width + 0.5)
    }
  })
})

test.describe('좁은 화면: 글꼴이 늦게 올 때의 옆으로 미는 줄 (#277 리뷰 M-1)', () => {
  const NARROW_MENU = { width: 340, height: 780 }
  const menuRow = (page: Page) => mainNav(page).getByRole('list')
  const scrollLeft = (row: Locator) => row.evaluate((el) => el.scrollLeft)
  const atEnd = (row: Locator) => row.evaluate((el) => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)
  const center = async (item: Locator) => {
    const b = (await item.boundingBox())!
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  }

  /** 글꼴 파일을 붙잡아 두고 화면을 연다. arrive()는 글꼴을 보내고 줄이 다시 놓일 때까지 기다린다 */
  async function openWithoutFonts(page: Page, path: string, ready: Locator) {
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    const requested = page.waitForRequest(/[.]woff2$/)
    await page.route(/[.]woff2$/, async (route) => {
      await released
      await route.continue()
    })
    await page.goto(path)
    await expect(ready).toBeVisible()
    await requested
    const widths = () => menuRow(page).evaluate((el) => Array.from(el.children).map((c) => c.getBoundingClientRect().width).join())
    return {
      arrive: async () => {
        const before = await widths()
        release()
        await expect.poll(widths, { message: '글꼴이 와서 항목 폭이 바뀌어야 한다' }).not.toBe(before)
        await page.evaluate(() => document.fonts.ready)
        await page.waitForTimeout(200)
      },
    }
  }
  /** 사용자가 줄을 끝까지 민다. 휴대폰 흉내(webkit-iphone)에는 휠이 없어 스크롤만 일으킨다 */
  async function swipeToEnd(page: Page, hasTouch: boolean | undefined) {
    const row = menuRow(page)
    if (hasTouch) await row.evaluate((el) => (el.scrollLeft = el.scrollWidth))
    else {
      const at = await center(row)
      await page.mouse.move(at.x, at.y)
      await page.mouse.wheel(600, 0)
    }
    await expect.poll(() => atEnd(row)).toBe(true)
    await page.waitForTimeout(100)
  }

  test('사용자가 민 줄은 글꼴이 와도 고른 항목으로 되돌아가지 않는다', async ({ page, hasTouch }) => {
    await page.setViewportSize(NARROW_MENU)
    const fonts = await openWithoutFonts(page, '/rooms', roomRows(page).first())
    await swipeToEnd(page, hasTouch)
    await fonts.arrive()
    expect(await scrollLeft(menuRow(page))).toBeGreaterThan(100)
    await expect(menuLinks(page).last()).toBeInViewport({ ratio: 1 })
  })

  test('누르고 있는 사이 글꼴이 와도 줄이 움직이지 않아 그 항목이 눌린다', async ({ page, hasTouch }) => {
    await page.setViewportSize(NARROW_MENU)
    const fonts = await openWithoutFonts(page, '/rooms', roomRows(page).first())
    await swipeToEnd(page, hasTouch)
    const at = await center(menuLinks(page).last())
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await fonts.arrive()
    await page.mouse.up()
    await expect(page).toHaveURL(/[/]karaoke$/)
  })

  test('밀지 않고 누르고 있는 사이 글꼴이 와도 줄이 움직이지 않는다', async ({ page }) => {
    // 고른 항목(커뮤니티)이 줄 끝쪽이라 글꼴이 오면 다시 들여올 거리가 생기는 화면
    await page.setViewportSize(NARROW_MENU)
    const fonts = await openWithoutFonts(page, '/community', page.getByRole('link', { name: GUITAR_POST.title }).first())
    const before = await scrollLeft(menuRow(page))
    expect(before).toBeGreaterThan(0)
    const current = menuRow(page).locator('[aria-current="page"]')
    const at = await center(current)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await fonts.arrive()
    // 내용이 좁아져 브라우저가 끝에 맞춘 만큼은 움직인다(우리가 민 것이 아니다)
    const max = await menuRow(page).evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(Math.abs((await scrollLeft(menuRow(page))) - Math.min(before, max))).toBeLessThanOrEqual(1)
    await page.mouse.up()
  })

  test('건드리지 않은 줄은 글꼴이 온 뒤에도 고른 항목이 온전히 보인다', async ({ page }) => {
    await page.setViewportSize(NARROW_MENU)
    const fonts = await openWithoutFonts(page, '/community', page.getByRole('link', { name: GUITAR_POST.title }).first())
    await fonts.arrive()
    await expect(menuRow(page).locator('[aria-current="page"]')).toBeInViewport({ ratio: 1 })
  })

  test.describe('손가락 (chromium — 진짜 터치 이벤트)', () => {
    test.use({ hasTouch: true })
    test('손가락으로 밀고 떼지 않은 채 글꼴이 와도, 뗀 뒤에도 줄은 민 자리에 있다', async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', '터치를 누른 채 두는 것은 chromium만(CDP)')
      await page.setViewportSize(NARROW_MENU)
      const fonts = await openWithoutFonts(page, '/rooms', roomRows(page).first())
      const row = menuRow(page)
      const box = (await row.boundingBox())!
      const cdp = await page.context().newCDPSession(page)
      const y = box.y + box.height / 2
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }] })
      const from = box.x + box.width - 10
      await touch('touchStart', from)
      for (let dx = 10; dx <= 80; dx += 10) await touch('touchMove', from - dx)
      await expect.poll(() => scrollLeft(row)).toBeGreaterThan(30)
      const swiped = await scrollLeft(row)
      await fonts.arrive()
      expect(Math.abs((await scrollLeft(row)) - swiped)).toBeLessThanOrEqual(1)
      await touch('touchEnd')
      await page.waitForTimeout(300)
      expect(await scrollLeft(row)).toBeGreaterThanOrEqual(swiped - 1)
      await cdp.detach()
    })
  })
})

test.describe('좁은 화면: 계정 메뉴의 포커스 (#275 재리뷰 M-5·L-9)', () => {
  test('Tab으로 계정 메뉴를 지나가면 메뉴가 닫히고 포커스는 다음 자리로 간다 — 계정 메뉴 버튼으로 되돌아오지 않는다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const header = siteHeader(page)
    await accountMenuButton(page).click()
    const signOut = header.getByRole('button', { name: '로그아웃' })
    await signOut.focus()
    await page.keyboard.press('Tab')
    await expect(signOut).toHaveCount(0)
    await expect(accountMenuButton(page)).toHaveAttribute('aria-expanded', 'false')
    // 머리글 다음의 첫 조작 요소(목록 화면의 '내 합주실')에 가 있다
    await expect(page.getByRole('button', { name: '내 합주실' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: '새 합주실 만들기' })).toBeFocused()
  })

  test('Esc로 닫으면 계정 메뉴 버튼으로 돌아오고, 프로필 화면에서 프로필을 골라도 닫힌다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: '프로필 설정' })).toBeVisible()
    const header = siteHeader(page)
    await accountMenuButton(page).click()
    await header.getByRole('button', { name: '로그아웃' }).focus()
    await page.keyboard.press('Escape')
    await expect(accountMenuButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(accountMenuButton(page)).toBeFocused()

    await accountMenuButton(page).click()
    await header.getByRole('link', { name: '프로필' }).click()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(accountMenuButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(header.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
  })
})
