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
import { ALICE, BOB, BOB_COMMENT, DRUM_POST, GUITAR_POST, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import { chosenTheme, genreButton, headerPartsReady, menuButton, menuLinks, openSiteMenu, roomRow, roomRows, signInForm, siteHeader, siteMenu, themeChoice } from './screens'
import type { MockBackend } from './mocks'
import { installFakeRecorder } from './fakeRecorder'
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
/** 가로로 든 휴대폰(폭이 768px보다 넓다 — kit의 손가락 크기는 높이 540px 이하로도 켜진다, P2-36 ⑥) */
const LANDSCAPE = [
  { width: 844, height: 390 },
  { width: 568, height: 320 },
]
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
    await headerPartsReady(page)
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

  // 방장은 머리글 버튼이 두 줄이 되고, 방 소개가 길면 내용이 더 늘어난다 — 그래도 첫 화면에 채팅 입력란이 있다(P2-36 ⑧).
  // 휴대폰에서는 앱 안내와 방 소개를 채팅 아래에 둔다(읽을거리라 스크롤해서 본다)
  test('휴대폰 첫 화면: 방장 + 긴 방 소개여도 채팅 입력란이 스크롤 없이 화면 안에 있고, 소개는 채팅 아래에서 다 읽힌다', async ({ page, mock }) => {
    const longIntro = '매주 금요일 밤에 모여 하드록 커버를 합니다. 처음 오신 분도 환영해요. '.repeat(8).trim()
    mock.supabase.db.table('rooms').find(r => r.id === ROCK_ROOM.id)!.description = longIntro
    await mock.loginAs(ALICE) // ROCK_ROOM의 방장
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.setViewportSize({ width: 390, height: 780 })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    await expect(headerButtons(page)).toHaveCount(3)
    const chat = page.getByRole('complementary', { name: '채팅' })
    const entry = chat.getByRole('textbox', { name: '메시지' })
    const intro = page.getByText(longIntro)
    await eachViewport(page, [{ width: 390, height: 780 }, { width: 360, height: 780 }, { width: 390, height: 844 }], async vp => {
      await expect.poll(async () => (await entry.boundingBox())!.y + (await entry.boundingBox())!.height, { message: '입력란의 아래 끝' }).toBeLessThanOrEqual(vp.height - 4)
      expect(await page.evaluate(() => window.scrollY), '스크롤하지 않았다').toBe(0)
      await expectTouchTargets(entry, '채팅 입력')
      expect((await intro.boundingBox())!.y, '소개는 채팅 아래').toBeGreaterThan((await chat.boundingBox())!.y + (await chat.boundingBox())!.height)
    })
    await intro.scrollIntoViewIfNeeded()
    await expect(intro).toBeInViewport()
    await expect(page.getByRole('link', { name: '앱 받아서 연주하기' })).toBeInViewport()
    expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
    // 두 칸 배치(PC)는 그대로 왼쪽 칸에 있다
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect.poll(async () => (await intro.boundingBox())!.x + (await intro.boundingBox())!.width, { message: '소개 오른쪽 끝' }).toBeLessThan((await chat.boundingBox())!.x)
  })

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

test.describe('가로로 든 휴대폰: 터치 대상 44px (P2-36 ⑥)', () => {
  test('합주실 목록: 방 코드 입장·내 합주실·새 합주실·장르 필터', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(LANDSCAPE[0])
    await page.goto('/rooms')
    await expect(roomRow(page, ROCK_ROOM.title)).toBeVisible()
    await eachViewport(page, LANDSCAPE, async () => {
      await expectTouchTargets(page.getByRole('textbox', { name: '방 코드 또는 초대 링크' }), '방 코드 입력칸')
      await expectTouchTargets(page.getByRole('button', { name: '입장', exact: true }), '방 코드 입장')
      await expectTouchTargets(page.getByRole('button', { name: /^(내 합주실|새 합주실 만들기)$/ }), '내 합주실·새 합주실')
      await expectTouchTargets(page.getByRole('group', { name: '장르' }).getByRole('button'), '장르 필터')
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
    })
  })

  test('관람 화면(방장): 방 머리글·채팅 입력·전송·방송 카드·음량, 방 정보 창의 닫기', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.setViewportSize(LANDSCAPE[0])
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('region', { name: '연주자' })).toContainText(REMOTE_PERFORMER.nickname)
    const chat = page.getByRole('complementary', { name: '채팅' })
    await eachViewport(page, LANDSCAPE, async () => {
      await expectTouchTargets(headerButtons(page), '방 머리글')
      await expectTouchTargets(chat.getByRole('textbox', { name: '메시지' }), '채팅 입력')
      await expectTouchTargets(chat.getByRole('button', { name: '전송' }), '채팅 전송')
      await expectTouchTargets(page.getByRole('region', { name: '합주 방송' }).getByRole('button'), '방송 카드(음소거·녹음)')
      expect((await page.getByRole('slider', { name: '음량' }).boundingBox())!.height, '음량 슬라이더 높이').toBeGreaterThanOrEqual(44)
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
    })
    await page.getByRole('button', { name: '방 정보' }).click()
    const dialog = page.getByRole('dialog', { name: '방 정보' })
    await expect(dialog).toBeVisible()
    await eachViewport(page, LANDSCAPE, async () => {
      await expectTouchTargets(dialog.getByRole('button', { name: '닫기' }), '방 정보 닫기')
    })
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
    // 배치의 자리(offsetTop)로 본다 — 고른 단추는 눌린 모양으로 1px 내려가 그려진다(transform)
    const genres = await page.getByRole('group', { name: '장르' }).getByRole('button').evaluateAll(els => els.map(el => (el as HTMLElement).offsetTop))
    expect(new Set(genres).size, '장르 버튼 줄 수').toBe(1)
    await genreButton(page, '기타').click()
    await expect(genreButton(page, '기타')).toHaveAttribute('aria-pressed', 'true')
    await expect(genreButton(page, '기타')).toBeInViewport({ ratio: 1 })
  })

  test('휴대폰 머리글: 한 줄(56px 이하)에 서비스 이름과 메뉴 버튼, 메뉴·계정 항목은 메뉴 패널에, 폰에서는 상단에 고정하지 않는다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[1])
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const header = siteHeader(page)
    const panel = siteMenu(page)
    const headerHeight = async () => (await header.boundingBox())!.height
    await headerPartsReady(page)
    // 예전 머리글은 휴대폰에서 두세 줄(158~227px)이라 합주실 채팅을 화면 밖으로 밀었다
    await eachViewport(page, [...PHONES, { width: 320, height: 640 }], async () => {
      expect(await headerHeight(), '머리글 높이').toBeLessThanOrEqual(56)
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
      await expect(menuButton(page)).toBeInViewport({ ratio: 1 })
      await expect(header.getByRole('link', { name: /^IndigoMuse/ })).toBeInViewport({ ratio: 1 })
      // 닫힌 줄에는 서비스 이름과 메뉴 버튼뿐이다(메뉴 링크·오디오 설정·계정 항목은 패널에)
      await expect(header.getByRole('button')).toHaveCount(1)
      await expect(menuLinks(page)).toHaveCount(0)
      await expectTouchTargets(header.getByRole('button'), '머리글 버튼(메뉴)')
      await expectTouchTargets(header.getByRole('link', { name: /^IndigoMuse/ }), '서비스 이름')
    })

    // 패널: 메뉴 여섯 곳 · 오디오 설정 · 계정 항목. 모두 44px이고 화면 안이며, 머리글 높이와 페이지는 그대로다(본문 위에 뜬다)
    await page.setViewportSize(PHONES[1])
    const firstRow = (await roomRows(page).first().boundingBox())!
    await openSiteMenu(page)
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(panel.getByText(ALICE.email, { exact: true })).toBeVisible()
    await expect(menuLinks(page)).toHaveText(['홈', '합주실', '녹음', 'Mix Lab', '커뮤니티', '노래방(데모)'])
    await expect(menuLinks(page).and(page.locator('[aria-current="page"]'))).toHaveText(['합주실'])
    await eachViewport(page, [...PHONES, { width: 320, height: 568 }], async (vp) => {
      const items = [...(await menuLinks(page).all()), panel.getByRole('button', { name: '오디오 설정' }), panel.getByRole('link', { name: '프로필' }), panel.getByRole('link', { name: '무료 플랜' }), panel.getByRole('button', { name: '로그아웃' })]
      for (const item of items) {
        await expectTouchTargets(item, '메뉴 패널 항목')
        await item.scrollIntoViewIfNeeded()
        const box = (await item.boundingBox())!
        expect(box.x, '패널 왼쪽').toBeGreaterThanOrEqual(0)
        expect(box.x + box.width, '패널 오른쪽').toBeLessThanOrEqual(vp.width)
      }
      const p = (await panel.boundingBox())!
      expect(p.y + p.height, '패널 아래 끝이 화면 안').toBeLessThanOrEqual(vp.height)
      expect(await headerHeight(), '메뉴를 편 머리글 높이').toBeLessThanOrEqual(56)
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
    })
    await page.setViewportSize(PHONES[1])
    expect((await roomRows(page).first().boundingBox())!.y, '패널을 열어도 본문이 밀리지 않는다').toBe(firstRow.y)
    // 메뉴로 다른 화면에 가면 닫히고, 다시 열면 그 화면이 표시돼 있다
    await menuLinks(page).filter({ hasText: '커뮤니티' }).click()
    await expect(page).toHaveURL(/\/community$/)
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(panel).toHaveCount(0)
    // 커뮤니티는 지연 화면이라 주소보다 늦게 그려진다 — 그려지면 그사이 연 메뉴는 닫히므로 그린 뒤에 연다
    await expect(page.getByRole('link', { name: GUITAR_POST.title }).first()).toBeVisible()
    await openSiteMenu(page)
    await expect(menuLinks(page).filter({ hasText: '커뮤니티' })).toHaveAttribute('aria-current', 'page')
    await panel.getByRole('link', { name: '프로필' }).click()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')

    await page.setViewportSize(PHONES[1])
    await expect(header).toHaveCSS('position', 'relative')
    // 태블릿부터는 상단 고정 유지
    await page.setViewportSize({ width: 768, height: 1024 })
    await expect(header).toHaveCSS('position', 'sticky')
    // 넓은 화면에서는 메뉴와 계정 항목이 머리글 한 줄에 놓이고 메뉴 버튼이 없다
    await page.setViewportSize({ width: 1024, height: 768 })
    await expect(menuButton(page)).toHaveCount(0)
    await expect(header.getByRole('button', { name: '로그아웃' })).toBeVisible()
    await expect(menuLinks(page)).toHaveCount(6)
    expect(await headerHeight(), '넓은 머리글 높이').toBeLessThanOrEqual(56)
    expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
  })

  // 창이 좁아진 직후 JS(useCompactHeader)가 좁은 머리글로 바꾸기 전 한 프레임은 넓은 머리글이 그려진다. 그 사이 가로로
  // 넘치지 않게 하는 것은 CSS(900px 이하에서 .links·.wideActions 숨김)다. 한 프레임은 시험에서 우연히만 잡히므로,
  // matchMedia가 늘 "넓다"고 답하게 해 넓은 머리글을 좁은 창에 계속 그려 두고 CSS만 따로 본다 (#280 리뷰 M-1)
  test('좁은 창에 넓은 머리글이 그려져도(JS가 바꾸기 전) CSS가 메뉴·계정 항목을 숨겨 가로로 넘치지 않는다', async ({ page, mock }) => {
    await page.addInitScript((query) => {
      const real = window.matchMedia.bind(window)
      window.matchMedia = (q: string) => {
        if (q !== query) return real(q)
        const list = real(q)
        return Object.defineProperty(list, 'matches', { get: () => false })
      }
    }, '(max-width: 900px)')
    await mock.loginAs(ALICE)
    await page.setViewportSize({ width: 360, height: 800 })
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    // 넓은 머리글이 그려졌다(메뉴 버튼 대신 메뉴 링크·로그아웃 버튼이 문서에 있다) — 그리고 CSS가 숨겼다
    const header = siteHeader(page)
    const wideLinks = header.locator('nav ul a')
    const logout = header.getByRole('button', { name: '로그아웃', includeHidden: true })
    await expect(menuButton(page)).toHaveCount(0)
    await expect(wideLinks).toHaveCount(6)
    await expect(logout).toHaveCount(1)
    for (const item of [...(await wideLinks.all()), logout]) await expect(item).toBeHidden()
    expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
  })
})

/**
 * 본문(main) 안에서 지금 보이는 눌리는 요소 전부가 44px 이상인지 (P3-24 후속). 화면을 통째로 보므로 새 버튼이 작게 들어와도 걸린다.
 * 눌리는 요소: button·a·select·textarea·input·[role=button]·컨트롤을 감싼 label, 그리고 커서가 손가락(cursor: pointer)인 요소(클릭 가능한 span 칩 등, #253 리뷰 L-2).
 * 입력 칸 위 제목 label(컨트롤을 감싸지 않음)은 누를 대상이 아니라 뺀다 — 칸 자체를 본다.
 * 눌리는 요소 안의 요소(버튼 안 아이콘 span 등)는 바깥 요소 하나로 센다.
 * 제외: 음량 슬라이더(MixerPanel이 의도해 32px 높이), 숨긴 파일 입력, 글의 줄 전체를 덮는 제목 링크(h3 안 — 줄 높이로 따로 본다).
 * "지금 보이는 것"만 보므로 상태에 따라 나오는 요소(태그·이미지 × 버튼, 확인 줄)는 그 상태를 만든 뒤 따로 부른다.
 */
async function mainTargets(page: Page): Promise<Locator> {
  await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll('[data-e2e-touch]'))) el.removeAttribute('data-e2e-touch')
    const main = document.querySelector('main')
    if (!main) return
    const isTarget = (el: Element) =>
      el.matches('button, a, select, textarea, input, [role="button"]') ||
      // label은 컨트롤을 감쌀 때만(누르면 토글되는 것). 입력 칸 위 제목 label은 칸 자체를 본다
      (el.matches('label') && el.querySelector('input, select, textarea') != null) ||
      pointerHere(el)
    // 손가락 커서를 이 요소가 직접 정했는지(부모에게서 물려받은 것은 아님 — 카드 안 글자 등)
    function pointerHere(el: Element) {
      if (getComputedStyle(el).cursor !== 'pointer') return false
      if ((el as HTMLElement).style?.cursor === 'pointer') return true
      return !el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer'
    }
    const excluded = (el: Element) => el.matches('input[type="range"], input[type="file"], h3 > a')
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
  test('목록: 글 작성·악기 탭·필터 해제, 글의 줄(제목 링크가 덮는 영역)', async ({ page }) => {
    await page.setViewportSize(PHONES[0])
    await page.goto('/community')
    await expect(page.getByRole('link', { name: GUITAR_POST.title }).first()).toBeVisible()
    const board = page.getByRole('region', { name: '세션별 게시판' })
    await eachViewport(page, NARROW, async () => {
      await expectTouchTargets(await mainTargets(page), '커뮤니티 목록')
      await expectTouchTargets(board.getByRole('listitem'), '글의 줄')
    })
    // 태그 버튼을 누르면 나오는 '필터 해제'
    await board.getByRole('button', { name: '#톤' }).click()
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
    await expect(page.getByRole('dialog', { name: '게시물 삭제' })).toBeVisible()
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
    // 요금제 이름표는 좁은 머리글에서 메뉴 패널 안에 있다
    await openSiteMenu(page)
    await eachViewport(page, NARROW, async () => expectTouchTargets(siteHeader(page).getByRole('link', { name: '무료 플랜' }), '요금제 이름표'))
    await menuButton(page).click()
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

test.describe('좁은 화면: 커뮤니티 주요 버튼을 진짜로 누른다 (UI 개편 3단계 e)', () => {
  /** 그 자리를 손가락으로 두드리거나(터치) 마우스를 내렸다 올린다 */
  async function tapOrPress(page: Page, target: Locator, touch: boolean) {
    await target.scrollIntoViewIfNeeded()
    const b = (await target.boundingBox())!
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
    if (touch) return page.touchscreen.tap(x, y)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.up()
  }

  test('목록의 악기·태그·필터 해제·좋아요·글 링크, 상세의 좋아요·댓글 작성·목록으로, 글 작성', async ({ page, mock, hasTouch }) => {
    test.setTimeout(60_000)
    await mock.loginAs(BOB)
    await page.setViewportSize(PHONES[0])
    for (const touch of hasTouch ? [false, true] : [false]) {
      const how = touch ? '터치' : '마우스'
      await page.goto('/community')
      const board = page.getByRole('region', { name: '세션별 게시판' })
      const instruments = page.getByRole('group', { name: '악기' })
      await expect(board.getByRole('link', { name: GUITAR_POST.title })).toBeVisible()

      await tapOrPress(page, instruments.getByRole('button', { name: '드럼' }), touch)
      await expect(board.getByRole('link', { name: GUITAR_POST.title }), `${how}: 악기`).toHaveCount(0)
      await tapOrPress(page, instruments.getByRole('button', { name: '전체' }), touch)
      await tapOrPress(page, board.getByRole('button', { name: '#톤' }), touch)
      await expect(board.getByRole('link', { name: DRUM_POST.title }), `${how}: 태그`).toHaveCount(0)
      await tapOrPress(page, board.getByRole('button', { name: '필터 해제' }), touch)
      await expect(board.getByRole('link', { name: DRUM_POST.title })).toBeVisible()

      const listLike = page.getByTestId(`post-like-${DRUM_POST.id}`)
      const wasLiked = await listLike.getAttribute('aria-pressed')
      await tapOrPress(page, listLike, touch)
      await expect(listLike, `${how}: 목록 좋아요`).toHaveAttribute('aria-pressed', wasLiked === 'true' ? 'false' : 'true')

      await tapOrPress(page, board.getByRole('link', { name: GUITAR_POST.title }), touch)
      await expect(page.getByRole('heading', { level: 1, name: GUITAR_POST.title }), `${how}: 글 링크`).toBeVisible()
      const detailLike = page.getByTestId('post-like-button')
      const detailLiked = await detailLike.getAttribute('aria-pressed')
      await tapOrPress(page, detailLike, touch)
      await expect(detailLike, `${how}: 상세 좋아요`).toHaveAttribute('aria-pressed', detailLiked === 'true' ? 'false' : 'true')

      const comments = page.getByTestId('comment')
      const before = await comments.count()
      await page.getByRole('textbox', { name: '댓글' }).fill(`${how}로 남긴 댓글`)
      await tapOrPress(page, page.getByRole('button', { name: '댓글 작성' }), touch)
      await expect(comments, `${how}: 댓글 작성`).toHaveCount(before + 1)

      await tapOrPress(page, page.getByRole('link', { name: '목록으로' }), touch)
      await expect(page).toHaveURL(/\/community$/)
      await tapOrPress(page, page.getByRole('link', { name: '글 작성' }), touch)
      await expect(page.getByRole('heading', { level: 1, name: '새 게시물 작성' }), `${how}: 글 작성`).toBeVisible()
    }
  })
})

test.describe('좁은 화면: 녹음·Mix Lab 주요 버튼을 진짜로 누른다 (UI 개편 4단계 c)', () => {
  async function tapOrPress(page: Page, target: Locator, touch: boolean) {
    await target.scrollIntoViewIfNeeded()
    const b = (await target.boundingBox())!
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
    if (touch) return page.touchscreen.tap(x, y)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.up()
  }

  test('녹음 시작·정지·다시 녹음, Mix Lab 프리셋', async ({ page, hasTouch }) => {
    await installFakeRecorder(page)
    await page.setViewportSize(PHONES[0])
    for (const touch of hasTouch ? [false, true] : [false]) {
      const how = touch ? '터치' : '마우스'
      await page.goto('/recording')
      const board = page.getByRole('region', { name: '테이크 보관함' })
      await tapOrPress(page, page.getByRole('button', { name: '녹음 시작' }), touch)
      await expect(page.getByRole('heading', { name: 'REC 진행 중' }), `${how}: 녹음 시작`).toBeVisible()
      await tapOrPress(page, page.getByRole('button', { name: '정지' }), touch)
      await expect(page.getByRole('region', { name: '녹음 미리듣기' }), `${how}: 정지`).toBeVisible()
      await expect(board.getByRole('listitem')).toHaveCount(1)
      await tapOrPress(page, page.getByRole('button', { name: '다시 녹음' }), touch)
      await expect(page.getByRole('heading', { name: '대기 중' }), `${how}: 다시 녹음`).toBeVisible()

      await page.goto('/mix')
      const tight = page.getByRole('button', { name: /^Tight Pocket/ })
      await tapOrPress(page, tight, touch)
      await expect(tight, `${how}: 프리셋`).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('slider', { name: 'Pocket Drums 볼륨' })).toHaveValue('76')
    }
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

test.describe('좁은 화면: 옆으로 미는 장르 줄과 메뉴 패널 (#275 리뷰 M-1·M-2)', () => {
  /** 줄의 [왼쪽, 오른쪽]에 가려진 것이 있다는 표시 */
  const edges = (row: Locator) => row.evaluate(el => [el.hasAttribute('data-more-start'), el.hasAttribute('data-more-end')])
  /** 항목이 줄의 보이는 폭 안에 온전히 들어와 있는가 */
  async function expectInside(item: Locator, row: Locator, what: string) {
    const [i, r] = [(await item.boundingBox())!, (await row.boundingBox())!]
    expect(i.x, `${what} 왼쪽`).toBeGreaterThanOrEqual(r.x - 0.5)
    expect(i.x + i.width, `${what} 오른쪽`).toBeLessThanOrEqual(r.x + r.width + 0.5)
  }

  test('메뉴 패널: 가로로 든 휴대폰·좁은 태블릿에서도 화면 안에 열리고, 넘치는 항목은 패널 안에서 밀어 누른다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize({ width: 844, height: 390 })
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const panel = siteMenu(page)
    for (const vp of [{ width: 844, height: 390 }, { width: 568, height: 320 }, { width: 900, height: 700 }, { width: 320, height: 568 }]) {
      await page.setViewportSize(vp)
      await openSiteMenu(page)
      const p = (await panel.boundingBox())!
      expect(p.x, `${vp.width}×${vp.height} 패널 왼쪽`).toBeGreaterThanOrEqual(0)
      expect(p.x + p.width, `${vp.width}×${vp.height} 패널 오른쪽`).toBeLessThanOrEqual(vp.width)
      expect(p.y + p.height, `${vp.width}×${vp.height} 패널 아래`).toBeLessThanOrEqual(vp.height)
      expect(await horizontalOverflow(page), '가로 넘침(px)').toBeLessThanOrEqual(0)
      await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
    }
    // 가장 낮은 화면(568×320)에서 패널 끝의 로그아웃까지 패널 안에서 밀어 누른다 — 페이지는 움직이지 않는다
    await page.setViewportSize({ width: 568, height: 320 })
    await openSiteMenu(page)
    // 패널 안쪽(첫 자식)이 스크롤된다 — 아래 끝의 "더 있음" 표시가 패널 바닥에 붙어 있게(#287 리뷰 M-2)
    expect(await panel.evaluate(el => { const s = el.firstElementChild!; return s.scrollHeight > s.clientHeight }), '낮은 화면에서는 패널이 스크롤된다').toBe(true)
    await expect(panel.getByTestId('menu-more'), '아래에 더 있음 표시').toBeVisible()
    const scrollY = await page.evaluate(() => window.scrollY)
    const signOut = panel.getByRole('button', { name: '로그아웃' })
    await signOut.scrollIntoViewIfNeeded()
    expect(await panel.evaluate(el => el.firstElementChild!.scrollTop), '패널 안에서 밀었다').toBeGreaterThan(0)
    expect(await page.evaluate(() => window.scrollY), '페이지는 그대로').toBe(scrollY)
    await expect(signOut).toBeInViewport({ ratio: 1 })
    await signOut.click()
    await expect(page).toHaveURL(/\/$/)
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
  })

  test('메뉴 패널: 미니 플레이어를 가리지 않는다 — 패널을 연 채 미니 플레이어를 누르면 패널이 닫히고 그 누름이 간다', async ({ page, mock }) => {
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [REMOTE_PERFORMER] })
    await page.setViewportSize({ width: 390, height: 568 })
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
    await openSiteMenu(page)
    await menuLinks(page).filter({ hasText: '홈' }).click()
    const mini = page.getByRole('region', { name: '미니 플레이어' })
    await expect(mini).toBeVisible()
    await openSiteMenu(page)
    // 패널의 아래 끝은 미니 플레이어 위에서 끝난다(미니 플레이어가 패널 항목을 덮지 않는다)
    const [p, m] = [(await siteMenu(page).boundingBox())!, (await mini.boundingBox())!]
    expect(p.y + p.height, '패널 아래 끝').toBeLessThanOrEqual(m.y)
    await mini.click({ position: { x: 6, y: 6 } }) // 본체(빈 곳)를 눌러 돌아간다
    await expect(siteMenu(page)).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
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

  test('장르 고르기: 화면을 돌려도(세로 → 가로 → 세로) 고른 장르가 줄의 보이는 곳에 다시 온다 (P2-40 ④)', async ({ page }) => {
    const portrait = { width: 390, height: 844 }
    const landscape = { width: 844, height: 390 }
    await page.setViewportSize(portrait)
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const row = page.getByRole('group', { name: '장르' })
    // 줄 끝의 장르와 가운데쯤의 장르 — 가로에서는 줄이 넓어지거나 감싸여 스크롤 자리가 달라진다
    for (const name of ['기타', '힙합']) {
      await genreButton(page, name).click()
      await expect(genreButton(page, name)).toHaveAttribute('aria-pressed', 'true')
      await expectInside(genreButton(page, name), row, `${name} 세로`)
      for (const [vp, what] of [[landscape, '가로'], [portrait, '다시 세로']] as const) {
        await page.setViewportSize(vp)
        // 줄 다시 맞추기는 크기가 바뀐 다음 프레임에 한다(useRowScroll) — 자리가 잡힐 때까지 기다린다
        await expect.poll(async () => {
          const [i, r] = [(await genreButton(page, name).boundingBox())!, (await row.boundingBox())!]
          return i.x >= r.x - 0.5 && i.x + i.width <= r.x + r.width + 0.5
        }, { message: `${name}: ${what}로 돌린 뒤 고른 장르가 줄 안에 있다` }).toBe(true)
        expect(await horizontalOverflow(page), `${what} 가로 넘침(px)`).toBeLessThanOrEqual(0)
      }
    }
  })

  test('메뉴 패널: 계정 항목의 링크로 다른 화면에 갔다가 뒤로 돌아와도 닫혀 있다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const header = siteHeader(page)
    await openSiteMenu(page)
    await header.getByRole('link', { name: '무료 플랜' }).click()
    await expect(page).toHaveURL(/\/pricing$/)
    await expect(page.getByRole('heading', { level: 1, name: '합주의 새로운 경험을 시작하세요' })).toBeVisible()
    await expect(header.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(roomRows(page).first()).toBeVisible()
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(header.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
    // 목록을 가리지 않는다 — 첫 줄을 바로 누를 수 있다
    await expect(roomRows(page).first().getByRole('link')).toBeInViewport()
  })
})

test.describe('좁은 화면: 실제 누름 (#275 재리뷰 H-1)', () => {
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
  /** 항목 가운데. 메뉴 버튼은 메뉴 조각이 오면 대신 선 버튼에서 진짜 버튼으로 바뀌므로(자리는 같다) 붙어 있는 것을 잴 때까지 다시 잰다 */
  const centerOf = async (item: Locator) => {
    let b: Awaited<ReturnType<Locator["boundingBox"]>> = null
    await expect.poll(async () => (b = await item.boundingBox())).not.toBeNull()
    return { x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 }
  }
  const inputs = (hasTouch: boolean | undefined) => (hasTouch ? [false, true] : [false])

  test('메뉴 패널: 연 바로 그 자리의 항목을 누르면 그 화면으로 간다 — 처음 받는 메뉴도, 다시 연 메뉴도', async ({ page, hasTouch }) => {
    for (const touch of inputs(hasTouch)) {
      await page.setViewportSize({ width: 390, height: 780 })
      await page.goto('/rooms')
      await expect(roomRows(page).first()).toBeVisible()
      const how = touch ? '터치' : '마우스'
      // 메뉴 버튼을 누르고, 패널이 보이자마자(기다림 없이) 지금 자리의 항목을 누른다
      // 옮겨 간 화면이 그려질 때까지 기다린다(지연 화면은 주소보다 늦게 바뀌고, 바뀌면 그사이 다시 연 메뉴는 닫힌다)
      const destinations = [
        ['커뮤니티', /\/community$/, page.getByRole('heading', { level: 1, name: '커뮤니티' })],
        ['녹음', /\/recording$/, page.getByRole('heading', { level: 1, name: '개인 레코딩 스튜디오' })],
        ['합주실', /\/rooms$/, roomRows(page).first()],
      ] as const
      for (const [name, url, ready] of destinations) {
        await press(page, await centerOf(menuButton(page)), touch)
        const link = menuLinks(page).filter({ hasText: new RegExp(`^${name}$`) })
        await link.waitFor()
        await press(page, await centerOf(link), touch)
        await expect(page, `${how}: ${name}`).toHaveURL(url)
        await expect(ready).toBeVisible()
        await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
      }
      // 패널의 다른 항목(오디오 설정·로그인)도 실제 누름으로 동작한다
      await press(page, await centerOf(menuButton(page)), touch)
      const settings = siteMenu(page).getByRole('button', { name: '오디오 설정' })
      await settings.waitFor()
      await press(page, await centerOf(settings), touch)
      await expect(page.getByRole('dialog', { name: '오디오 설정' }), how).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name: '오디오 설정' })).toHaveCount(0)
      await press(page, await centerOf(menuButton(page)), touch)
      const signIn = siteMenu(page).getByRole('link', { name: '로그인' })
      await signIn.waitFor()
      await press(page, await centerOf(signIn), touch)
      await expect(signInForm(page), how).toBeVisible()
    }
  })

  test('메뉴 패널의 테마 한 줄: 누른 그 자리의 테마가 바로 적용되고 메뉴는 열린 채다, 새로고침해도 남는다 (로그인 전)', async ({ page, hasTouch }) => {
    // 로그인 전이면 첫 화면 2초 뒤 로그인 화면을 미리 받는다(useAuthScreenPreload). 받는 도중 새로고침하면 WebKit은 끊긴 모듈 받기를
    // page error로 낸다(#287 리뷰 L-1) — 오류를 무시하지 않고, 그 받기가 끝나고 조용해진 뒤에 새로고침한다
    const authChunk = /\/assets\/Auth-[^/]+\.js$/
    let seen = 0
    let pending = 0
    let lastChange = Date.now()
    page.on('request', (r) => {
      if (!authChunk.test(r.url())) return
      seen++
      pending++
      lastChange = Date.now()
    })
    const finished = (r: { url(): string }) => {
      if (!authChunk.test(r.url())) return
      pending--
      lastChange = Date.now()
    }
    page.on('requestfinished', finished)
    page.on('requestfailed', finished)
    /** 이 문서의 미리 받기가 끝나고 0.5초 조용할 때까지 기다린 뒤, 다음 문서를 위해 센 것을 비운다 */
    const authPreloadSettled = async () => {
      await expect.poll(() => seen > 0 && pending === 0 && Date.now() - lastChange > 500, { timeout: 15_000, message: '로그인 화면 미리 받기가 끝났다' }).toBe(true)
      seen = 0
    }
    for (const touch of inputs(hasTouch)) {
      const how = touch ? '터치' : '마우스'
      await page.setViewportSize({ width: 390, height: 780 })
      await page.goto('/rooms')
      await expect(roomRows(page).first()).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await press(page, await centerOf(menuButton(page)), touch)
      const row = siteMenu(page).getByRole('radiogroup', { name: '테마' })
      await row.waitFor()
      await expect(chosenTheme(row)).toHaveText(['시스템 설정'])
      await expectTouchTargets(row.getByRole('radio'), '메뉴의 테마 고르기')
      await row.scrollIntoViewIfNeeded()
      await press(page, await centerOf(themeChoice(row, '라이트')), touch)
      await expect(page.locator('html'), how).toHaveAttribute('data-theme', 'light')
      await expect(chosenTheme(row)).toHaveText(['라이트'])
      await expect(siteMenu(page), `${how}: 골라도 메뉴는 열린 채`).toBeVisible()
      await press(page, await centerOf(themeChoice(row, '다크')), touch)
      await expect(page.locator('html'), how).toHaveAttribute('data-theme', 'dark')
      await press(page, await centerOf(themeChoice(row, '라이트')), touch)
      await authPreloadSettled()
      await page.reload()
      await expect(roomRows(page).first()).toBeVisible()
      await expect(page.locator('html'), `${how}: 새로고침 뒤`).toHaveAttribute('data-theme', 'light')
      await press(page, await centerOf(menuButton(page)), touch)
      const again = siteMenu(page).getByRole('radiogroup', { name: '테마' })
      await expect(chosenTheme(again)).toHaveText(['라이트'])
      // 다음 입력 방식을 위해 시스템 설정(다크)으로 되돌린다
      await again.scrollIntoViewIfNeeded()
      await press(page, await centerOf(themeChoice(again, '시스템 설정')), touch)
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      // 다음 입력 방식의 이동(goto)도 미리 받기를 끊지 않게
      await authPreloadSettled()
    }
  })

  test('장르: 일부만 보이는 장르를 그 자리에서 누르면 그 장르가 골라진다', async ({ page, hasTouch, browserName }) => {
    for (const touch of inputs(hasTouch)) {
      // 버튼은 줄지 않아(P2-40 ①) 어느 폭에서 끝에 걸치는지는 글꼴·엔진마다 다르다 — 걸치는 항목이 있는 휴대폰 폭을 고른다
      const row = page.getByRole('group', { name: '장르' })
      let target: Awaited<ReturnType<typeof partlyVisible>> | null = null
      for (const viewport of [...PHONES, { width: 375, height: 812 }, { width: 414, height: 896 }]) {
        await page.setViewportSize(viewport)
        await page.goto('/rooms')
        await expect(roomRows(page)).toHaveCount(3)
        await page.evaluate(() => document.fonts.ready)
        target = await partlyVisible(row, row.getByRole('button')).catch(() => null)
        if (target) break
      }
      if (!target) throw new Error('어느 휴대폰 폭에서도 일부만 보이는 장르가 없다')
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

/**
 * 글꼴이 늦게 올 때의 옆으로 미는 줄. 예전에는 머리글의 주 메뉴로 봤다 — 주 메뉴가 메뉴 패널로 간 뒤(2026-12-02)에는
 * 같은 kit ScrollRow(useRowScroll)를 쓰는 프로필 탭 줄로 본다(장르 줄로 봐도 되지만 기존 시험을 그대로 둔다)
 */
test.describe('좁은 화면: 글꼴이 늦게 올 때의 옆으로 미는 줄 (#277 리뷰 M-1)', () => {
  const NARROW_ROW = { width: 340, height: 780 }
  /** 옆으로 미는 줄(ScrollRow)은 프로필 탭 목록을 감싼 요소다 */
  const tabRow = (page: Page) => page.getByRole('tablist', { name: '프로필 설정' }).locator('xpath=..')
  const tabs = (page: Page) => page.getByRole('tablist', { name: '프로필 설정' }).getByRole('tab')
  const scrollLeft = (row: Locator) => row.evaluate((el) => el.scrollLeft)
  const atEnd = (row: Locator) => row.evaluate((el) => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)
  const center = async (item: Locator) => {
    const b = (await item.boundingBox())!
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  }

  /** 글꼴 파일을 붙잡아 두고 프로필 화면을 연다. arrive()는 글꼴을 보내고 줄이 다시 놓일 때까지 기다린다 */
  async function openWithoutFonts(page: Page, mock: MockBackend) {
    await mock.loginAs(ALICE)
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    const requested = page.waitForRequest(/[.]woff2$/)
    await page.route(/[.]woff2$/, async (route) => {
      await released
      await route.continue()
    })
    // load를 기다리지 않는다: 글꼴 요청이 load보다 먼저 나가면 load가 붙잡아 둔 글꼴을 기다려 goto가 끝나지 않는다(#280 리뷰 L-1).
    // 준비는 다음 줄의 탭 보임 대기가 맡는다
    await page.goto('/profile', { waitUntil: 'domcontentloaded' })
    await expect(tabs(page).first()).toBeVisible()
    await requested
    const widths = () => tabs(page).evaluateAll((els) => els.map((c) => c.getBoundingClientRect().width).join())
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
    const row = tabRow(page)
    if (hasTouch) await row.evaluate((el) => (el.scrollLeft = el.scrollWidth))
    else {
      const at = await center(row)
      await page.mouse.move(at.x, at.y)
      await page.mouse.wheel(600, 0)
    }
    await expect.poll(() => atEnd(row)).toBe(true)
    await page.waitForTimeout(100)
  }
  /** 키보드로 줄 끝의 탭을 고른다(누르거나 밀지 않았다 — 줄은 "건드리지 않은" 채다) */
  async function pickLastByKeyboard(page: Page) {
    await tabs(page).first().focus()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true')
  }

  test('사용자가 민 줄은 글꼴이 와도 고른 항목으로 되돌아가지 않는다', async ({ page, mock, hasTouch }) => {
    await page.setViewportSize(NARROW_ROW)
    const fonts = await openWithoutFonts(page, mock)
    await swipeToEnd(page, hasTouch)
    await fonts.arrive()
    expect(await scrollLeft(tabRow(page))).toBeGreaterThan(100)
    await expect(tabs(page).last()).toBeInViewport({ ratio: 1 })
  })

  test('누르고 있는 사이 글꼴이 와도 줄이 움직이지 않아 그 항목이 눌린다', async ({ page, mock, hasTouch }) => {
    await page.setViewportSize(NARROW_ROW)
    const fonts = await openWithoutFonts(page, mock)
    await swipeToEnd(page, hasTouch)
    const at = await center(tabs(page).last())
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await fonts.arrive()
    await page.mouse.up()
    await expect(tabs(page).last()).toHaveAttribute('aria-selected', 'true')
  })

  test('밀지 않고 누르고 있는 사이 글꼴이 와도 줄이 움직이지 않는다', async ({ page, mock }) => {
    // 고른 항목(줄 끝쪽)을 들여오느라 밀려 있어 글꼴이 오면 다시 들여올 거리가 생기는 줄
    await page.setViewportSize(NARROW_ROW)
    const fonts = await openWithoutFonts(page, mock)
    await pickLastByKeyboard(page)
    const before = await scrollLeft(tabRow(page))
    expect(before).toBeGreaterThan(0)
    const current = tabRow(page).locator('[aria-selected="true"]')
    const at = await center(current)
    await page.mouse.move(at.x, at.y)
    await page.mouse.down()
    await fonts.arrive()
    // 내용이 좁아져 브라우저가 끝에 맞춘 만큼은 움직인다(우리가 민 것이 아니다)
    const max = await tabRow(page).evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(Math.abs((await scrollLeft(tabRow(page))) - Math.min(before, max))).toBeLessThanOrEqual(1)
    await page.mouse.up()
  })

  test('건드리지 않은 줄은 글꼴이 온 뒤에도 고른 항목이 온전히 보인다', async ({ page, mock }) => {
    await page.setViewportSize(NARROW_ROW)
    const fonts = await openWithoutFonts(page, mock)
    await pickLastByKeyboard(page)
    await fonts.arrive()
    await expect(tabRow(page).locator('[aria-selected="true"]')).toBeInViewport({ ratio: 1 })
  })

  // 전체 화면 캡처(captureBeyondViewport)·회전했다 되돌리기처럼 잠깐 좁아졌다 돌아오면 줄도 원래 자리로 — 예전에는 좁을 때 민 만큼
  // 끝 쪽에 남아 auth-profile 휴대폰 시각 비교가 CI에서 가끔 탭 줄이 끝까지 밀린 채 찍혔다
  test('건드리지 않은 줄은 잠깐 좁아졌다 돌아오면 원래 자리로 돌아온다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize({ width: 390, height: 780 })
    await page.goto('/profile')
    const row = tabRow(page)
    await expect(tabs(page).first()).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    await tabs(page).nth(2).click()
    await expect(tabs(page).nth(2)).toHaveAttribute('aria-selected', 'true')
    await page.mouse.move(0, 0)
    await expect.poll(() => scrollLeft(row)).toBe(0)
    // 좁아지면 고른 항목을 들여온다
    await page.setViewportSize({ width: 300, height: 780 })
    await expect.poll(() => scrollLeft(row)).toBeGreaterThan(20)
    await expect(tabs(page).nth(2)).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 390, height: 780 })
    await expect.poll(() => scrollLeft(row)).toBe(0)
  })

  test.describe('손가락 (chromium — 진짜 터치 이벤트)', () => {
    test.use({ hasTouch: true })
    test('손가락으로 밀고 떼지 않은 채 글꼴이 와도, 뗀 뒤에도 줄은 민 자리에 있다', async ({ page, mock, browserName }) => {
      test.skip(browserName !== 'chromium', '터치를 누른 채 두는 것은 chromium만(CDP)')
      await page.setViewportSize(NARROW_ROW)
      const fonts = await openWithoutFonts(page, mock)
      const row = tabRow(page)
      const box = (await row.boundingBox())!
      const cdp = await page.context().newCDPSession(page)
      const y = box.y + box.height / 2
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }] })
      const from = box.x + box.width - 10
      await touch('touchStart', from)
      for (let dx = 10; dx <= 80; dx += 10) await touch('touchMove', from - dx)
      await expect.poll(() => scrollLeft(row)).toBeGreaterThan(30)
      // 터치로 민 줄이 아직 움직이는 중일 수 있다 — 멈춘 뒤의 자리를 기준으로 삼는다
      await expect.poll(async () => { const at = await scrollLeft(row); await page.waitForTimeout(50); return (await scrollLeft(row)) - at }).toBe(0)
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

test.describe('좁은 화면: 메뉴 패널의 포커스 (#275 재리뷰 M-5·L-9)', () => {
  test('Tab으로 메뉴 패널을 지나가면 패널이 닫히고 포커스는 다음 자리로 간다 — 메뉴 버튼으로 되돌아오지 않는다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto('/rooms')
    await expect(roomRows(page).first()).toBeVisible()
    const header = siteHeader(page)
    await openSiteMenu(page)
    // 패널의 마지막 Tab 자리는 맨 아래 테마 줄의 고른 항목이다(#287 리뷰 M-2 — 테마 줄이 계정 항목 뒤로): 로그아웃 → 테마 → 패널 밖
    const signOut = header.getByRole('button', { name: '로그아웃' })
    await signOut.focus()
    await page.keyboard.press('Tab')
    await expect(siteMenu(page).getByRole('radio', { name: '시스템 설정' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(signOut).toHaveCount(0)
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
    // 머리글 다음의 첫 조작 요소(목록 화면의 '내 합주실')에 가 있다
    await expect(page.getByRole('button', { name: '내 합주실' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: '새 합주실 만들기' })).toBeFocused()
  })

  test('열면 포커스가 패널로 가고, Esc로 닫으면 메뉴 버튼으로 돌아오며, 프로필 화면에서 프로필을 골라도 닫힌다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto('/profile')
    await expect(page.getByRole('heading', { name: '프로필 설정' })).toBeVisible()
    const header = siteHeader(page)
    await menuButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(siteMenu(page)).toBeFocused()
    await header.getByRole('button', { name: '로그아웃' }).focus()
    await page.keyboard.press('Escape')
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(menuButton(page)).toBeFocused()

    await openSiteMenu(page)
    await header.getByRole('link', { name: '프로필' }).click()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
    await expect(header.getByRole('button', { name: '로그아웃' })).toHaveCount(0)
  })
})

test.describe('좁은 화면: 노래방 주요 조작을 진짜로 누른다 (UI 개편 4단계 b)', () => {
  /** 그 자리를 손가락으로 두드리거나(터치) 마우스를 내렸다 올린다. at은 가로 위치(0~1) */
  async function tapOrPress(page: Page, target: Locator, touch: boolean, at = 0.5) {
    await target.scrollIntoViewIfNeeded()
    const b = (await target.boundingBox())!
    const [x, y] = [b.x + b.width * at, b.y + b.height / 2]
    if (touch) return page.touchscreen.tap(x, y)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.up()
  }

  /** 미리보기(가짜 상태)의 주요 조작을 차례로 누른다 — touches의 방식마다 한 번씩 */
  async function pressThrough(page: Page, touches: boolean[]) {
    await page.setViewportSize(PHONES[0])
    for (const touch of touches) {
      const how = touch ? '터치' : '마우스'
      await page.goto('/dev/shell?screen=karaoke&user=member')
      await tapOrPress(page, page.getByRole('button', { name: '이전 분리 결과 보기' }), touch)
      const history = page.getByRole('region', { name: '분리 히스토리' })
      await tapOrPress(page, history.getByRole('listitem').first().getByRole('button', { name: '불러오기' }), touch)
      await expect(history, `${how}: 불러오기`).toHaveCount(0)
      const mixer = page.getByRole('region', { name: '세션 선택' })
      await expect(mixer.getByRole('switch').first()).toBeVisible()

      const stem = mixer.getByRole('listitem').first()
      const wasOn = await stem.getByRole('switch').isChecked()
      await tapOrPress(page, stem.locator('label'), touch)
      await expect(stem.getByRole('switch'), `${how}: 세션 끄기`).toBeChecked({ checked: !wasOn })
      await expect(stem.getByRole('slider'), `${how}: 끈 세션의 볼륨`).toBeEnabled({ enabled: !wasOn })

      const player = page.getByRole('region', { name: '플레이어' })
      const play = player.getByRole('button', { name: '재생', exact: true })
      const pause = player.getByRole('button', { name: '일시정지' })
      const stop = player.getByRole('button', { name: '정지', exact: true })
      await tapOrPress(page, play, touch)
      await expect(pause, `${how}: 재생`).toBeEnabled()
      await tapOrPress(page, pause, touch)
      await expect(play, `${how}: 일시정지`).toBeEnabled()
      const seek = player.getByRole('progressbar', { name: '재생 위치' })
      await tapOrPress(page, seek, touch, 0.75)
      await expect(seek, `${how}: 재생 위치`).toHaveAttribute('aria-valuenow', /^7[4-6]$/)
      await tapOrPress(page, stop, touch)
      await expect(stop, `${how}: 정지`).toBeDisabled()

      await tapOrPress(page, page.getByRole('tab', { name: '가상음악' }), touch)
      const instruments = page.getByRole('group', { name: '악기 선택 (복수 선택 가능)' })
      await tapOrPress(page, instruments.locator('label').filter({ hasText: '드럼' }), touch)
      await expect(instruments.getByRole('checkbox', { name: '드럼' }), `${how}: 악기`).toBeChecked()
    }
  }

  test('기록 열기·불러오기, 세션 끄기, 재생·일시정지·정지, 재생 위치, 탭 옮기기, 악기 고르기', async ({ page, hasTouch }) => {
    // Linux(CI)의 Playwright WebKit에서 이 미리보기를 열면 페이지가 가끔 닫혀 한동안 건너뛰었다(#285, CI 실행 46902836944: 기록 버튼이
    // 나타나기 전에 닫혔고 마지막 콘솔 줄은 Tone.js의 버전 안내). 그때는 노래방 묶음에 Tone.js가 같이 있어, 소리를 쓰지 않는 이 미리보기도
    // 받자마자 AudioContext와 Worker를 만들었다. 지금은 소리가 필요할 때만 받는다(P2-41 ①② — karaoke-audio가 지킨다).
    // Linux WebKit이 Tone.js를 받은 직후 멈추는 것은 CI 실행 51652680150에서 다시 봤다(karaoke-audio의 재생 시험 주석) — 이 미리보기는 받지 않는다.
    test.setTimeout(60_000)
    await pressThrough(page, hasTouch ? [false, true] : [false])
  })

  test.describe('손가락 (chromium — 터치 흉내)', () => {
    test.use({ hasTouch: true })
    test('같은 조작을 손가락으로 두드린다', async ({ page, browserName }) => {
      test.skip(browserName !== 'chromium', 'WebKit의 터치는 위 테스트가 본다(webkit-iphone)')
      test.setTimeout(60_000)
      await pressThrough(page, [true])
    })
  })
})

test.describe('좁은 화면: 결제 주요 버튼을 진짜로 누른다 (UI 개편 4단계 a)', () => {
  /** 그 자리를 손가락으로 두드리거나(터치) 마우스를 내렸다 올린다 */
  async function tapOrPress(page: Page, target: Locator, touch: boolean) {
    await target.scrollIntoViewIfNeeded()
    const b = (await target.boundingBox())!
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
    if (touch) return page.touchscreen.tap(x, y)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.up()
  }

  test('요금제 시작하기 → 약관 동의 → 결제 버튼: 주문 한 번, 결제창(스텁)이 서버 주문 값으로 돌아온다', async ({ page, mock, hasTouch }) => {
    test.setTimeout(60_000)
    // 결제 완료 화면이 보내는 승인 — 성공으로 답한다
    mock.api.on('POST /api/payment/confirm', (_call, route) =>
      route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify({ success: true }) }),
    )
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    const ways = hasTouch ? [false, true] : [false]
    for (const touch of ways) {
      const how = touch ? '터치' : '마우스'
      await page.goto('/pricing')
      await expect(page.getByRole('heading', { level: 1, name: '합주의 새로운 경험을 시작하세요' })).toBeVisible()
      await tapOrPress(page, page.getByRole('button', { name: 'Standard 시작하기' }), touch)
      await expect(page, `${how}: 요금제 버튼`).toHaveURL(/\/payment\?plan=standard$/)

      const pay = page.getByRole('button', { name: '₩2,900 결제하기' })
      await expect(pay).toBeDisabled()
      await tapOrPress(page, page.getByText('이용약관 및 개인정보처리방침에 동의합니다.'), touch)
      await expect(page.getByRole('checkbox', { name: '이용약관 및 개인정보처리방침에 동의합니다.' }), `${how}: 약관`).toBeChecked()
      await tapOrPress(page, pay, touch)
      await expect(page, `${how}: 결제 버튼`).toHaveURL(/\/payment\/success\?planType=standard&paymentKey=pk_e2e_test&orderId=order_e2e_standard_1&amount=2900$/)
      // 결제 완료 화면(지연 묶음)이 다 뜬 뒤에 다음 차례로 — 받는 도중에 떠나면 WebKit이 받기 실패를 콘솔에 남긴다
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      await page.waitForLoadState('networkidle')
    }
    expect(mock.api.callsTo('POST', '/api/payment/orders').map((c) => c.body)).toEqual(ways.map(() => ({ planType: 'standard' })))
  })

  // 무료로 내리기 확인 창과 결과 안내(#288 리뷰 M-4): 누른 버튼은 카드 맨 아래에 있다 — 거절 이유도 결과 안내도 그 자리에서 보여야 한다
  test('무료로 내리기: 확인 창이 화면 안에 들어오고, 거절 이유는 창 안에, 결과 안내는 보이는 곳에 뜨며 포커스가 안내로 간다', async ({ page, mock, hasTouch, consoleErrors }) => {
    consoleErrors.allow(/status of 503.*\/api\/payment\/change-plan/)
    mock.api.setSubscriptions(ALICE.id, 'pro')
    const succeed = mock.api.handler('POST /api/payment/change-plan')
    let fail = true
    mock.api.on('POST /api/payment/change-plan', (call, route) =>
      fail
        ? route.fulfill({
            status: 503,
            headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
            body: JSON.stringify({ success: false, error: '결제 시스템을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.' }),
          })
        : succeed(call, route),
    )
    await mock.loginAs(ALICE)
    await page.setViewportSize(PHONES[0])
    await page.goto('/pricing')
    const proCard = page.getByRole('article', { name: 'Pro 플랜' })
    await expect(proCard.getByRole('button', { name: '30일 연장' })).toBeEnabled()

    await tapOrPress(page, page.getByRole('button', { name: '무료로 시작하기' }), hasTouch)
    const dialog = page.getByRole('dialog', { name: '무료 플랜으로 변경할까요?' })
    await expect(dialog).toBeVisible()
    // 창이 화면 폭 안에 있고, 누르는 것이 44px 이상이다
    const box = (await dialog.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(PHONES[0].width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
    for (const button of await dialog.getByRole('button').all()) {
      const b = (await button.boundingBox())!
      expect(Math.min(b.width, b.height), await button.innerText()).toBeGreaterThanOrEqual(44)
    }

    // 거절: 창이 닫히지 않고 그 안에 이유가 보인다
    await tapOrPress(page, dialog.getByRole('button', { name: '무료 플랜으로 변경' }), hasTouch)
    await expect(dialog.getByRole('alert')).toContainText('결제 시스템을 일시적으로 사용할 수 없습니다.')
    await expect(dialog.getByRole('alert')).toBeInViewport()
    await expect(dialog.getByRole('button', { name: '다시 시도' })).toBeInViewport()

    // 다시 시도 → 결과 안내가 보이는 곳에 뜨고 포커스가 그리로 간다
    fail = false
    await tapOrPress(page, dialog.getByRole('button', { name: '다시 시도' }), hasTouch)
    const done = page.getByRole('status').filter({ hasText: '지금 요금제는 무료 플랜입니다.' })
    await expect(done).toBeInViewport()
    await expect(dialog).toHaveCount(0)
    expect(await done.evaluate((notice) => document.activeElement !== document.body && document.activeElement!.contains(notice))).toBe(true)
    const close = done.getByRole('button', { name: '닫기' })
    expect(Math.min(...Object.values(await close.evaluate((b) => ({ w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height }))))).toBeGreaterThanOrEqual(44)
    await tapOrPress(page, close, hasTouch)
    await expect(done).toHaveCount(0)
    await expect(page.getByRole('article', { name: '무료 플랜' }).getByRole('button', { name: '현재 플랜' })).toBeDisabled()
    expect(mock.api.callsTo('POST', '/api/payment/change-plan')).toHaveLength(2)
  })
})
