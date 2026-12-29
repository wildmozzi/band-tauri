/**
 * 관객 PA 탭(P2-30 C2 — 데스크톱 앱 합주실의 "관객 PA" 믹서). 미리보기(/dev/room?pa=… — 엔진·서버 없이 가짜 상태)로 본다.
 * - 모양: 탭 없음(권한 없음) / 관객 PA 탭 / 듣는 중 / 연주자 없음 × 다크·라이트, 큰 창(1280×800)과 가장 작은 창(800×450)
 * - 배치: 관객 PA 탭에서도 창 하나에 들어간다(페이지 스크롤 없음)
 * - 동작: 권한이 없으면 탭이 DOM에 없다, 조작하면 값이 따라 바뀐다, 탭을 떠나면 "관객 소리 듣기"가 꺼진다, 듣기 전 안내, 기본값으로
 * 실제 서버·엔진과의 왕복(조작 → 방송 소리)은 여기서 보지 못한다 — 규칙은 paSession·paLogic 단위 시험, 소리는 docs/HUMAN-CHECKS.md [사람]
 */
import type { Page } from '@playwright/test'
import { BOB } from './fixtures'
import { relayout } from './relayout'
import { expect, test } from './test'

const SHOT = { maxDiffPixelRatio: 0.001 } as const

const paMixer = (page: Page) => page.getByRole('tabpanel', { name: '관객 PA' })
const tab = (page: Page, name: '내 모니터' | '관객 PA') => page.getByRole('tab', { name })
const listenSwitch = (page: Page) => page.getByRole('switch', { name: '관객 소리 듣기' })

/** 미리보기 화면을 열고 다 그려질 때까지(지연 조각·글꼴) 기다린다 */
async function openPreview(page: Page, query: string) {
  await page.goto(`/dev/room?${query}`)
  await expect(page.getByRole('group', { name: '믹서' }).or(page.getByRole('tabpanel'))).toBeVisible()
  await expect(page.getByRole('button', { name: /녹음/ }).last()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  // 굵은 글자(스트립의 단추)가 글꼴 조각이 오기 전의 모양으로 남는 회차가 있다 — 다 받은 글꼴로 다시 배치한다(#382 리뷰 L4)
  await relayout(page)
}

test.beforeEach(async ({ mock }) => {
  await mock.loginAs(BOB) // 채팅 입력창이 보이게
})

test.describe('모양 (미리보기)', () => {
  const THEMES = ['dark', 'light'] as const
  const SIZES = [
    { width: 1280, height: 800 },
    { width: 800, height: 450 },
  ]
  const SHOTS = [
    ...THEMES.flatMap((theme) =>
      SIZES.flatMap(({ width, height }) => [
        // 권한자(연주 중인 방장): 관객 PA 탭
        { name: `audience-pa-tab-${theme}-${width}x${height}`, query: `view=performer&pa=tab&theme=${theme}`, width, height },
        // 권한 없는 연주자: 탭이 없다(지금까지의 화면 그대로)
        { name: `audience-pa-none-${theme}-${width}x${height}`, query: `view=member&theme=${theme}`, width, height },
      ]),
    ),
    ...THEMES.flatMap((theme) => [
      { name: `audience-pa-listening-${theme}`, query: `view=performer&pa=listening&theme=${theme}`, width: 960, height: 600 },
      { name: `audience-pa-empty-${theme}`, query: `view=viewer&pa=empty&theme=${theme}`, width: 960, height: 600 },
    ]),
    // 연주하지 않는 권한자(앱에서 관람 중): 스위치 대신 "방송으로 듣는 중"
    { name: 'audience-pa-viewer-dark', query: 'view=viewer&pa=tab&theme=dark', width: 960, height: 600 },
    // 연주하지 않는 권한자가 관람 연결로 연주자별 레벨을 받는다(P2-32): 채널 막대가 다시 그려진다(민재는 음소거 — 0)
    { name: 'audience-pa-viewer-levels-dark', query: 'view=viewer&pa=tab&theme=dark&levels=still', width: 960, height: 600 },
    { name: 'audience-pa-viewer-levels-light', query: 'view=viewer&pa=tab&theme=light&levels=still', width: 960, height: 600 },
    // 안내 한 줄(전달되지 않아 되돌림) — 가장 작은 창
    { name: 'audience-pa-undelivered-light-800x450', query: 'view=performer&pa=undelivered&theme=light', width: 800, height: 450 },
    // 권한이 없어져 탭이 닫힘(내 모니터 탭의 안내)
    { name: 'audience-pa-closed-dark', query: 'view=performer&pa=closed&theme=dark', width: 960, height: 600 },
    // 프로필 사진(P2-32): 관객 PA 채널 — 나·서연·하린은 사진, 유나는 이름 첫 글자, 민재는 못 불러오는 주소(첫 글자)
    { name: 'audience-pa-photo-light', query: 'view=performer&pa=tab&theme=light&photo=some', width: 960, height: 600, photos: 3 },
  ]
  for (const shot of SHOTS) {
    test(`${shot.name} (${shot.width}×${shot.height})`, async ({ page }) => {
      await page.setViewportSize({ width: shot.width, height: shot.height })
      await openPreview(page, shot.query)
      if ('photos' in shot && shot.photos) {
        // 사진이 다 그려지고, 못 불러오는 주소가 첫 글자로 돌아간 뒤에 찍는다
        const photos = page.getByRole('tabpanel').locator('img')
        const count = shot.photos
        await expect.poll(() => photos.evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length)).toBe(count)
        await expect(photos).toHaveCount(count)
      }
      await expect(page).toHaveScreenshot(`${shot.name}.png`, SHOT)
    })
  }

  test('듣기 전 안내 대화상자 (800×450, 밝은)', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 450 })
    await openPreview(page, 'view=performer&pa=tab&theme=light')
    await tab(page, '내 모니터').click()
    await page.getByRole('button', { name: '모니터링' }).click() // 모니터링을 꺼 둔 사람
    await tab(page, '관객 PA').click()
    await listenSwitch(page).click()
    await expect(page.getByRole('dialog', { name: '관객 소리 듣기' })).toBeVisible()
    await expect(page).toHaveScreenshot('audience-pa-listen-notice-light-800x450.png', SHOT)
  })
})

test.describe('배치·동작 (미리보기)', () => {
  const pageOverflow = (page: Page) =>
    page.evaluate(() => {
      const el = document.documentElement
      return { x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight }
    })

  test('권한이 없으면 탭이 DOM에 없다 — 제목 "내 모니터"만 있고 관객 PA에 관한 것은 아무것도 없다', async ({ page }) => {
    await openPreview(page, 'view=member')
    await expect(page.getByRole('heading', { level: 2, name: '내 모니터' })).toBeVisible()
    await expect(page.getByRole('tablist')).toHaveCount(0)
    await expect(page.getByRole('tab')).toHaveCount(0)
    expect(await page.getByTestId('room-preview').innerText()).not.toContain('관객 PA')
    await expect(page.locator('[id^="mixer-panel-"]')).toHaveCount(0)
  })

  test('관객 PA 탭에서도 창 하나에 다 들어간다 — 1280×800부터 800×450까지, 안내 한 줄이 떠 있어도', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 })
    await openPreview(page, 'view=performer&pa=undelivered')
    await expect(page.getByRole('alert')).toContainText('전달되지 않았습니다')
    for (const [width, height] of [[1280, 800], [960, 600], [960, 450], [800, 600], [800, 450]]) {
      await test.step(`${width}×${height}`, async () => {
        await page.setViewportSize({ width, height })
        expect(await pageOverflow(page)).toEqual({ x: 0, y: 0 })
        for (const target of [
          page.getByRole('button', { name: '기본값으로' }),
          listenSwitch(page),
          page.getByRole('button', { name: '관람자로 전환' }),
          page.getByRole('group', { name: '서연 관객 PA 채널' }).getByRole('button', { name: '음소거' }),
          page.getByRole('slider', { name: '방송 전체 음량' }),
          page.getByRole('button', { name: '자세히' }),
        ]) {
          await expect(target).toBeInViewport({ ratio: 1 })
        }
        // 도구 줄의 글자가 서로 겹치지 않는다: 방송 담당 표시가 스위치 왼쪽에서 끝난다
        const receiver = (await page.getByTestId('pa-broadcaster').boundingBox())!
        const listen = (await listenSwitch(page).locator('xpath=ancestor::label').boundingBox())!
        expect(receiver.x + receiver.width).toBeLessThanOrEqual(listen.x)
      })
    }
  })

  test('탭을 오가며 조작한다 — 관객 PA 값은 개인 믹서와 따로이고, 탭을 떠나면 "관객 소리 듣기"가 꺼진다', async ({ page }) => {
    await openPreview(page, 'view=performer&pa=tab')
    await expect(tab(page, '관객 PA')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByText('관람자에게 들리는 소리')).toBeVisible()
    await expect(page.getByTestId('pa-broadcaster')).toHaveText('방송 담당: 나')
    // 내 입력도 PA 채널 하나다
    await expect(paMixer(page).getByRole('group', { name: '도윤 관객 PA 채널' })).toContainText('내 입력')

    // 키보드로 음량을 바꾸면 글자가 따라 바뀐다(개인 믹서의 서연 음량은 그대로)
    const fader = page.getByRole('slider', { name: '서연 관객 음량' })
    await expect(fader).toHaveAttribute('aria-valuetext', '−3 dB')
    await fader.focus()
    await page.keyboard.press('Home')
    await expect(fader).toHaveAttribute('aria-valuetext', '−∞ dB')
    // 음소거하면 그 채널의 페이더·패닝이 꺼진다
    const minjae = page.getByRole('group', { name: '민재 관객 PA 채널' })
    await expect(minjae.getByRole('button', { name: '음소거' })).toHaveAttribute('aria-pressed', 'true')
    await expect(minjae.getByRole('slider', { name: '민재 관객 음량' })).toBeDisabled()
    await minjae.getByRole('button', { name: '음소거' }).click()
    await expect(minjae.getByRole('slider', { name: '민재 관객 음량' })).toBeEnabled()

    // 듣는 중: 머리줄과 방송 전체 채널에 표시
    await listenSwitch(page).click()
    await expect(listenSwitch(page)).toBeChecked()
    await expect(page.getByRole('group', { name: '방송 전체 채널' })).toContainText('듣는 중')
    await expect(page.locator('header').filter({ has: page.getByRole('tablist') })).toContainText('듣는 중')

    // 내 모니터로: 개인 믹서 값은 건드려지지 않았고, 돌아오면 듣기는 꺼져 있다
    await tab(page, '내 모니터').click()
    await expect(page.getByText('내 귀에만 들리는 소리')).toBeVisible()
    await expect(page.getByRole('slider', { name: '서연 음량' })).toHaveAttribute('aria-valuetext', '−3 dB')
    await expect(page.getByRole('group', { name: '관객 PA 도구' })).toHaveCount(0)
    await tab(page, '관객 PA').click()
    await expect(listenSwitch(page)).not.toBeChecked()
    await expect(fader).toHaveAttribute('aria-valuetext', '−∞ dB')
  })

  test('모니터링을 꺼 둔 사람이 처음 켜면 하울링 안내 — 취소하면 켜지지 않고, "다시 보지 않기"로 확인하면 다음부터 묻지 않는다', async ({ page }) => {
    await openPreview(page, 'view=performer&pa=tab')
    await tab(page, '내 모니터').click()
    await page.getByRole('button', { name: '모니터링' }).click()
    await tab(page, '관객 PA').click()

    await listenSwitch(page).click()
    const notice = page.getByRole('dialog', { name: '관객 소리 듣기' })
    await expect(notice).toContainText('관객 소리에는 내 소리도 들어 있습니다. 스피커로 듣고 있다면 하울링이 날 수 있어요.')
    await notice.getByRole('button', { name: '취소' }).click()
    await expect(listenSwitch(page)).not.toBeChecked()

    await listenSwitch(page).click()
    await notice.getByRole('checkbox', { name: '다시 보지 않기' }).check()
    await notice.getByRole('button', { name: '확인' }).click()
    await expect(listenSwitch(page)).toBeChecked()

    await listenSwitch(page).click()
    await expect(listenSwitch(page)).not.toBeChecked()
    await listenSwitch(page).click()
    await expect(notice).toHaveCount(0)
    await expect(listenSwitch(page)).toBeChecked()
  })

  test('기본값으로: 한 번 확인한 뒤 전원 0 dB·가운데·음소거 해제, 방송 전체 0 dB', async ({ page }) => {
    await openPreview(page, 'view=performer&pa=tab')
    await page.getByRole('button', { name: '기본값으로' }).click()
    const confirm = page.getByRole('dialog', { name: '관객 PA를 기본값으로' })
    await confirm.getByRole('button', { name: '취소' }).click()
    await expect(page.getByRole('slider', { name: '방송 전체 음량' })).toHaveAttribute('aria-valuetext', '−1 dB')
    await page.getByRole('button', { name: '기본값으로' }).click()
    await confirm.getByRole('button', { name: '기본값으로' }).click()
    await expect(confirm).toHaveCount(0)
    for (const name of ['도윤', '서연', '민재', '하린', '유나']) {
      await expect(page.getByRole('slider', { name: `${name} 관객 음량` })).toHaveAttribute('aria-valuetext', '0 dB')
      await expect(page.getByRole('slider', { name: `${name} 관객 패닝` })).toHaveAttribute('aria-valuetext', '가운데')
    }
    await expect(page.getByRole('group', { name: '민재 관객 PA 채널' }).getByRole('button', { name: '음소거' })).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByRole('slider', { name: '방송 전체 음량' })).toHaveAttribute('aria-valuetext', '0 dB')
  })

  test('연주하지 않는 권한자: 스위치 대신 "방송으로 듣는 중", 연주자가 없으면 채널 없이 방송 전체만', async ({ page }) => {
    await openPreview(page, 'view=viewer&pa=tab')
    await expect(page.getByText('방송으로 듣는 중')).toBeVisible()
    await expect(listenSwitch(page)).toHaveCount(0)
    await expect(page.getByTestId('pa-broadcaster')).toHaveText('방송 담당: 도윤')
    // 연주자별 레벨이 오지 않으면(옛 방송 담당 앱) 채널 막대 없이 방송 레벨만
    await expect(page.getByRole('meter', { name: /관객 레벨$/ })).toHaveCount(0)
    await expect(page.getByRole('meter', { name: '방송 레벨' })).toBeVisible()
    // 관람 연결로 연주자별 레벨이 오면(P2-32) 채널마다 막대 — 방송 담당 엔진이 PA 게인까지 곱해 보낸 값 그대로(도윤 0.2 → 20)
    await openPreview(page, 'view=viewer&pa=tab&levels=still')
    await expect(page.getByRole('meter', { name: /관객 레벨$/ })).toHaveCount(5)
    await expect(page.getByRole('meter', { name: '도윤 관객 레벨' })).toHaveAttribute('aria-valuenow', '20')
    await expect(page.getByRole('meter', { name: '민재 관객 레벨' })).toHaveAttribute('aria-valuenow', '0')
    await expect(page.getByRole('meter', { name: '방송 레벨' })).toBeVisible()
    await openPreview(page, 'view=viewer&pa=empty')
    await expect(page.getByTestId('pa-broadcaster')).toContainText('연주자가 없습니다')
    // 연주자가 없으면 들을 방송도 없다 — 글자의 있고 없음은 기준 이미지 허용치에 묻히므로 단언으로 본다(리뷰 M2)
    await expect(page.getByText('방송으로 듣는 중')).toHaveCount(0)
    await expect(listenSwitch(page)).toHaveCount(0)
    await expect(paMixer(page).getByRole('group', { name: '빈자리' })).toHaveCount(6)
    await expect(page.getByRole('slider', { name: '방송 전체 음량' })).toBeEnabled()
  })

  test('패닝 손잡이를 실제 포인터로 잡고 있는 동안에는 다른 권한자의 값으로 덮이지 않고, 놓으면 따른다 (#378 리뷰 M1)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openPreview(page, 'view=performer&pa=tab')
    const pan = page.getByRole('slider', { name: '서연 관객 패닝' })
    const remote = (value: number) => page.evaluate((v) => window.dispatchEvent(new CustomEvent('preview-pa-remote', { detail: { peerId: 'seoyeon', pan: v } })), value)
    // 잡지 않았을 때는 다른 권한자의 값이 그대로 보인다
    await remote(0.5)
    await expect(pan).toHaveAttribute('aria-valuetext', '오 50')

    // 손잡이 몸통(range가 아니라 그 위의 그림 — 포인터는 여기로 온다)을 누르고 끈다
    const box = (await pan.locator('xpath=..').boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 30, { steps: 4 })
    const dragged = await pan.getAttribute('aria-valuetext')
    expect(dragged).not.toBe('오 50')
    // 누르고 있는 동안 다른 권한자가 바꿔도 내 손 밑의 값은 그대로다
    await remote(-1)
    await page.waitForTimeout(150)
    await expect(pan).toHaveAttribute('aria-valuetext', dragged!)
    // 놓으면 세션의 값(나중에 온 것)을 따른다
    await page.mouse.up()
    await expect(pan).toHaveAttribute('aria-valuetext', '왼 100')
  })

  test('권한이 없어져 탭이 닫히면 내 모니터에 이유가 뜨고, 닫을 수 있다', async ({ page }) => {
    await openPreview(page, 'view=performer&pa=closed')
    await expect(page.getByRole('tab')).toHaveCount(0)
    const notice = page.getByRole('status').filter({ hasText: '관객 PA 조절 권한이 없어져' })
    await expect(notice).toBeVisible()
    await notice.getByRole('button', { name: '닫기' }).click()
    await expect(notice).toHaveCount(0)
  })
})
