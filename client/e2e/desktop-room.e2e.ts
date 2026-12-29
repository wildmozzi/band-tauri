/**
 * 데스크톱 앱 합주실 화면(UI 개편 2단계, B8 배치: 왼쪽 메트로놈·녹음 / 가운데 세로 믹서 / 오른쪽 채팅).
 * - 모양: 미리보기(/dev/room — 엔진·서버 없이 가짜 상태로 그린다)를 기준 이미지와 비교한다. 다크·라이트 960×600(설계 크기),
 *   낮고 좁은 800×450, 앱에서 관람 중인 화면
 * - 배치: 창 하나에 들어간다(페이지 스크롤 없음), 창이 낮아지면 페이더가 줄어든다, 정말 안 들어갈 때만 스크롤
 * - 동작(가짜 Tauri + 가짜 시그널링): 창 전체를 쓴다(내비게이션 없음), 방장의 참여 요청 팝업, 상태 줄·엔진 진단, 관람 중 채팅
 * 실제 엔진·오디오·Tauri 창은 여기서 보지 못한다 — docs/HUMAN-CHECKS.md [사람]
 */
import type { Page } from '@playwright/test'
import type { DeviceInfo, EngineStats, PeerStats } from '../src/native/engineApi'
import { ALICE, BOB, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import type { MockBackend } from './mocks'
import { installFakeTauri, setTauriResponse, tauriCallArgs } from './mocks/tauri'
import { relayout } from './relayout'
import { expect, test } from './test'
import { engineStatsFixture, peerStatsFixture } from '../src/native/testing/engineStats'

const SHOT = { maxDiffPixelRatio: 0.001 } as const
const remote = { ...REMOTE_PERFORMER, isHost: false }

const peerStats: PeerStats = peerStatsFixture({
  peerId: remote.oderId, state: 'connected', path: 'lan', rttMs: 12, jitterMs: 0.4, bufferMs: 5, targetMs: 5,
  concealPct: 0, corrTimePct: 0, maxCorrCents: 0, lossPct: 0, late: 0, concealed: 0, level: 0, playoutMs: 9,
})
const stats: EngineStats = engineStatsFixture({
  running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0, outputLevel: 0, xruns: 0, estLatencyMs: 8, devicePeriodMs: 2.7, peers: [peerStats],
})
const devices: DeviceInfo[] = [
  { id: 'wasapi::내장 마이크', name: '내장 마이크', driver: 'wasapiShared', isInput: true, isDefault: true, channels: 2, sampleRates: [48000] },
  { id: 'wasapi::스피커', name: '스피커', driver: 'wasapiShared', isInput: false, isDefault: true, channels: 2, sampleRates: [48000] },
]
const ENGINE = {
  engine_start: { ssrc: 1234, key: 'e2e-key', candidates: [{ kind: 'lan' as const, addr: '192.168.0.10:50000' }] },
  engine_stats: stats,
  engine_supported_drivers: ['wasapiExclusive' as const, 'wasapiShared' as const],
  engine_list_devices: devices,
}

const mixer = (page: Page) => page.getByRole('group', { name: '믹서' })

/** 미리보기 화면을 열고 다 그려질 때까지(지연 조각·글꼴) 기다린다 */
async function openPreview(page: Page, query: string) {
  await page.goto(`/dev/room?${query}`)
  await expect(mixer(page)).toBeVisible()
  await expect(page.getByRole('button', { name: /녹음/ }).last()).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  // 굵은 글자(스트립의 단추)가 글꼴 조각이 오기 전의 모양으로 남는 회차가 있다 — 다 받은 글꼴로 다시 배치한다(#382 리뷰 L4)
  await relayout(page)
}

/** 데스크톱 앱 흉내로 방에 들어간다 */
async function enterRoom(page: Page, mock: MockBackend, user = BOB) {
  await mock.loginAs(user)
  await page.goto(`/rooms/${ROCK_ROOM.id}`)
  await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
}

/** 자유참여 방: 악기를 고르면 바로 엔진을 시작한다 */
async function startPerforming(page: Page, mock: MockBackend) {
  await page.getByRole('button', { name: '연주 참여하기' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /기타/ }).first().click()
  await expect.poll(() => mock.signaling.messages('start-performing').length).toBe(1)
}

test.describe('모양 (미리보기)', () => {
  test.beforeEach(async ({ mock }) => {
    await mock.loginAs(BOB) // 채팅 입력창이 보이게
  })

  const SHOTS = [
    { name: 'desktop-room-dark', query: 'view=performer&theme=dark', width: 960, height: 600 },
    { name: 'desktop-room-light', query: 'view=performer&theme=light', width: 960, height: 600 },
    { name: 'desktop-room-dark-800x450', query: 'view=performer&theme=dark', width: 800, height: 450 },
    { name: 'desktop-room-viewer-light', query: 'view=viewer&theme=light', width: 960, height: 600 },
    // 프로필 사진(P2-32): 믹서 채널 — 나·서연·하린은 사진, 유나는 이름 첫 글자, 민재는 못 불러오는 주소(첫 글자). 관객 PA 탭은 audience-pa.e2e
    { name: 'desktop-room-photo-dark', query: 'view=performer&theme=dark&photo=some', width: 960, height: 600, photos: 3 },
    { name: 'desktop-room-photo-light', query: 'view=performer&theme=light&photo=some', width: 960, height: 600, photos: 3 },
    // 클릭 소리 팝업(출력 지연 보정 줄): 가장 낮은 창에서 보정 없음(가장 긴 내용), 큰 창에서 드라이버 보고
    ...(['dark', 'light'] as const).flatMap((theme) => [
      { name: `desktop-room-click-popup-none-${theme}-800x450`, query: `view=performer&theme=${theme}&latency=none`, width: 800, height: 450, popup: true },
      { name: `desktop-room-click-popup-driver-${theme}-1280x800`, query: `view=performer&theme=${theme}`, width: 1280, height: 800, popup: true },
      // 방장이 아닌 연주자: ⚙ 단추가 칸 위쪽이라 아래로 연다(낮은 창에서는 방장도 — P2-29 후속)
      { name: `desktop-room-click-popup-member-none-${theme}-800x450`, query: `view=member&theme=${theme}&latency=none`, width: 800, height: 450, popup: true },
    ]),
  ]
  for (const shot of SHOTS) {
    test(`${shot.name} (${shot.width}×${shot.height})`, async ({ page }) => {
      await page.setViewportSize({ width: shot.width, height: shot.height })
      await openPreview(page, shot.query)
      if ('popup' in shot) {
        await page.getByRole('button', { name: '클릭 소리 (나만)' }).click()
        // 팝업의 글자가 한글 글꼴의 다른 조각을 부른다 — 그 조각이 오기 전에 찍으면 글자 모양이 회차마다 달라진다(#382 리뷰 L4)
        await page.waitForLoadState('networkidle')
        await page.evaluate(() => document.fonts.ready)
      }
      if ('photos' in shot && shot.photos) {
        // 사진이 다 그려지고, 못 불러오는 주소가 첫 글자로 돌아간 뒤에 찍는다
        const photos = mixer(page).locator('img')
        const count = shot.photos
        await expect.poll(() => photos.evaluateAll((imgs) => imgs.filter((i) => (i as HTMLImageElement).naturalWidth > 0).length)).toBe(count)
        await expect(photos).toHaveCount(count)
      }
      await expect(page).toHaveScreenshot(`${shot.name}.png`, SHOT)
    })
  }
})

test.describe('배치 (미리보기)', () => {
  const pageOverflow = (page: Page) =>
    page.evaluate(() => {
      const el = document.documentElement
      return { x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight }
    })
  const faderHeight = async (page: Page) => (await page.getByRole('slider', { name: '서연 음량' }).boundingBox())!.height

  test('창 하나에 다 들어간다 — 960×600부터 800×450까지 페이지 스크롤이 없고 세 칸이 모두 보인다', async ({ page, mock }) => {
    await mock.loginAs(BOB)
    await page.setViewportSize({ width: 960, height: 600 })
    await openPreview(page, 'view=performer')
    for (const [width, height] of [[960, 600], [1280, 800], [960, 450], [800, 600], [800, 450]]) {
      await test.step(`${width}×${height}`, async () => {
        await page.setViewportSize({ width, height })
        expect(await pageOverflow(page)).toEqual({ x: 0, y: 0 })
        // 머리글 끝, 왼쪽 칸 맨 아래, 믹서 맨 아래, 상태 줄, 채팅 입력창
        for (const target of [
          page.getByRole('button', { name: '나가기' }),
          page.getByRole('button', { name: '멀티트랙 녹음' }),
          page.getByRole('group', { name: '전체 채널' }).getByRole('button', { name: '음소거' }),
          page.getByRole('button', { name: '자세히' }),
          page.getByRole('textbox', { name: '메시지' }),
        ]) {
          await expect(target).toBeInViewport({ ratio: 1 })
        }
      })
    }
  })

  test('새 줄(정한 마디 수·녹음 전 카운트인)을 켜도 800×450에서 왼쪽 칸이 창 안에 들어간다 — 페이지·칸 스크롤 없이 녹음 단추까지 (P2-29 후속)', async ({ page, mock }) => {
    await mock.loginAs(BOB)
    await page.setViewportSize({ width: 800, height: 450 })
    await openPreview(page, 'view=performer&theme=dark')
    const side = page.getByRole('complementary', { name: '메트로놈과 녹음' })
    const metronome = page.getByRole('region', { name: '공유 메트로놈' })
    await metronome.getByText('정한 마디만 울리기').click()
    const countIn = page.getByRole('group', { name: '녹음 전 카운트인' })
    await countIn.getByText('녹음 전 카운트인').click()
    expect(await pageOverflow(page)).toEqual({ x: 0, y: 0 })
    // 왼쪽 칸 자체도 스크롤하지 않는다(낮은 창에서 간격·큰 숫자·단추 높이를 줄이고, 내 클릭 줄을 한 줄로)
    expect(await side.evaluate((e) => e.scrollHeight - e.clientHeight)).toBe(0)
    for (const target of [
      metronome.getByRole('spinbutton', { name: '울릴 마디 수' }),
      metronome.getByRole('slider', { name: '클릭 크기' }),
      countIn.getByRole('spinbutton', { name: '카운트인 마디 수' }),
      countIn.getByRole('checkbox', { name: '녹음 중에도 클릭' }),
      page.getByRole('button', { name: '멀티트랙 녹음' }),
      page.getByRole('button', { name: '자세히' }),
    ]) {
      await expect(target).toBeInViewport({ ratio: 1 })
    }
    await page.mouse.move(0, 0)
    await expect(page).toHaveScreenshot('desktop-room-new-rows-dark-800x450.png', SHOT)
  })

  test('업데이트 알림이 떠 있으면 그 높이만큼 아래를 비운다 — 상태 줄과 믹서가 알림에 가리지 않고 페이지도 스크롤되지 않는다 (#270 리뷰 L-6)', async ({ page, mock }) => {
    await mock.loginAs(BOB)
    await page.setViewportSize({ width: 960, height: 600 })
    await openPreview(page, 'view=performer')
    const bottomOf = async (target: ReturnType<typeof mixer>) => {
      const box = (await target.boundingBox())!
      return box.y + box.height
    }
    const status = page.getByRole('button', { name: '자세히' })
    expect(await bottomOf(status)).toBeGreaterThan(600 - 40)
    // 업데이트 알림(settings/UpdateNotice)이 뜨면 이 값을 적는다: 알림 높이 + 아래 여백 + 간격
    await page.evaluate(() => document.documentElement.style.setProperty('--ui-bottom-notice', '84px'))
    for (const [width, height] of [[960, 600], [800, 600]]) {
      await page.setViewportSize({ width, height })
      expect(await bottomOf(status), `상태 줄 아래 ${width}×${height}`).toBeLessThanOrEqual(height - 84)
      expect(await bottomOf(page.getByRole('textbox', { name: '메시지' })), '채팅 입력창 아래').toBeLessThanOrEqual(height - 84)
      expect(await bottomOf(mixer(page)), '믹서 아래').toBeLessThanOrEqual(height - 84)
      expect(await pageOverflow(page)).toEqual({ x: 0, y: 0 })
    }
    await page.evaluate(() => document.documentElement.style.removeProperty('--ui-bottom-notice'))
    expect(await bottomOf(status)).toBeGreaterThan(600 - 40)
  })

  test('창이 낮아지면 페이더가 줄어들고, 정말 안 들어가는 크기에서만 페이지가 스크롤된다', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 })
    await openPreview(page, 'view=performer')
    const tall = await faderHeight(page)
    await page.setViewportSize({ width: 960, height: 450 })
    const short = await faderHeight(page)
    expect(short).toBeLessThan(tall)
    expect(short).toBeGreaterThanOrEqual(48) // 잡을 수 있는 길이는 남는다
    // 방 소개는 믹서보다 먼저 자리를 내준다
    await expect(page.getByRole('region', { name: '방 소개' })).toHaveCSS('height', '0px')

    await page.setViewportSize({ width: 700, height: 380 })
    const overflow = await pageOverflow(page)
    expect(overflow.x).toBeGreaterThan(0)
    expect(overflow.y).toBeGreaterThan(0)
  })

  test('앱에서 관람 중이면 연주자는 이름만 보이고, 합주 방송·전체 채널로 소리를 조절한다', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 })
    await openPreview(page, 'view=viewer')
    await expect(page.getByRole('group', { name: '서연 채널' }).getByRole('slider')).toHaveCount(0)
    await expect(page.getByRole('group', { name: '합주 방송 채널' }).getByRole('slider', { name: '방송 음량' })).toBeVisible()
    // 패닝은 방송 채널에만(전체 채널에는 연주 중·관람 중 모두 없다)
    await expect(page.getByRole('group', { name: '합주 방송 채널' }).getByRole('slider', { name: '방송 패닝' })).toBeVisible()
    await expect(page.getByRole('group', { name: '전체 채널' }).getByRole('slider', { name: /패닝/ })).toHaveCount(0)
    await expect(page.getByRole('region', { name: '공유 메트로놈' })).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: '합주 방송 수신 중' })).toBeVisible()
    await expect(page.getByText('이 방은 방장 승인이 필요합니다')).toBeVisible()
    // 안내 줄이 자리를 차지해도 방 소개는 반쯤 잘린 줄 없이 들어가는 문단만 보인다
    const intro = page.getByRole('region', { name: '방 소개' })
    await expect(intro.getByText('블루스, 방장 도윤')).toBeInViewport({ ratio: 1 })
    const clipped = await intro.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return Array.from(el.querySelectorAll('p')).filter((p) => {
        const r = p.getBoundingClientRect()
        const visible = r.left < box.right && r.top < box.bottom
        return visible && r.bottom > box.bottom + 0.5
      }).length
    })
    expect(clipped).toBe(0)
  })

  test('연주 중이 아니어도 상태 줄의 "자세히"에서 진단 내보내기에 닿는다', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 })
    await openPreview(page, 'view=viewer')
    await page.getByRole('button', { name: '자세히' }).click()
    const diag = page.getByRole('dialog', { name: '엔진 진단' })
    await expect(diag).toContainText('연주 중이 아니라 엔진 통계가 없습니다')
    await expect(diag.getByRole('button', { name: '진단 내보내기' })).toBeInViewport({ ratio: 1 })
  })

  // 방장(performer)은 ⚙ 단추가 칸 아래쪽이라 위로 열고, 방장이 아닌 연주자(member)는 단추가 칸 위쪽이라 위에 자리가 없어 아래로 연다
  for (const view of ['performer', 'member'] as const)
  for (const [query, text] of [
    ['', /^출력 지연 보정: 드라이버 보고 8\.4ms$/],
    ['&latency=none', /^출력 지연 보정: 없음지연 측정 열기$/],
  ] as const) {
    test(`출력 지연 보정은 왼쪽 칸이 아니라 클릭 소리 팝업에 있고, 800×450에서도 화면 안에 보인다 — ${view}${query && ', 보정 없음'}`, async ({ page }) => {
      await page.setViewportSize({ width: 800, height: 450 })
      await openPreview(page, `view=${view}${query}`)
      // 미리보기는 실제 엔진처럼 메트로놈 통계를 보낸다 — 왼쪽 칸에는 줄이 없고 녹음 단추가 보인다
      await expect(page.getByTestId('metronome-latency')).toHaveCount(0)
      await expect(page.getByRole('button', { name: '멀티트랙 녹음' })).toBeInViewport({ ratio: 1 })
      await page.getByRole('button', { name: '클릭 소리 (나만)' }).click()
      const popup = page.getByRole('dialog', { name: '클릭 소리 (나만)' })
      await expect(popup.getByTestId('metronome-latency')).toHaveText(text)
      await expect(popup).toBeInViewport({ ratio: 1 })
      // 왼쪽 칸은 세로 스크롤 상자라 넘친 팝업이 잘린다 — 팝업이 칸 안에서 끝난다
      const side = (await page.getByRole('complementary', { name: '메트로놈과 녹음' }).boundingBox())!
      const box = (await popup.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(side.x)
      expect(box.x + box.width).toBeLessThanOrEqual(side.x + side.width)
      expect(box.y).toBeGreaterThanOrEqual(side.y)
      expect(box.y + box.height).toBeLessThanOrEqual(side.y + side.height)
      // 낮은 창에서는 왼쪽 칸을 좁혀(P2-29 후속) ⚙ 단추가 칸 위쪽에 오므로 방장도 아래로 연다(넉넉한 쪽을 고른다)
      await expect(popup).toHaveAttribute('data-side', 'bottom')
      // 팝업에서 고를 소리 칸이 보인다
      await expect(popup.getByRole('combobox', { name: '클릭 소리' })).toBeInViewport({ ratio: 1 })
      expect(await pageOverflow(page)).toEqual({ x: 0, y: 0 })
    })
  }

  test('채널 메뉴는 800×450에서도 화면 안에 들어오고 페이지를 스크롤시키지 않는다 — 내리기 확인까지', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 450 })
    await openPreview(page, 'view=performer')
    await page.getByRole('button', { name: '하린 메뉴' }).click()
    const menu = page.getByRole('dialog', { name: '하린 메뉴' })
    await menu.getByRole('button', { name: '관람자로 내리기' }).click()
    const confirm = menu.getByRole('alertdialog', { name: '관람자로 내리기 확인' })
    await confirm.getByRole('button', { name: '취소' }).scrollIntoViewIfNeeded()
    await expect(confirm.getByRole('button', { name: '내리기', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(confirm.getByRole('button', { name: '취소' })).toBeInViewport({ ratio: 1 })
    const box = (await menu.boundingBox())!
    expect(box.y + box.height).toBeLessThanOrEqual(450)
    expect(await pageOverflow(page)).toEqual({ x: 0, y: 0 })
  })

  test('가장 좁은 스트립(800px, 관람 중 8칸)에서도 방장·방송 표시가 스트립 안에 있고 메뉴 버튼과 겹치지 않는다', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 600 })
    await openPreview(page, 'view=viewer')
    const strip = page.getByRole('group', { name: '도윤 채널' })
    const frame = (await strip.boundingBox())!
    for (const name of ['방장', '관람자에게 믹스를 송출하는 연주자']) {
      const mark = (await strip.getByRole('img', { name }).boundingBox())!
      expect(mark.x, name).toBeGreaterThanOrEqual(frame.x)
      expect(mark.x + mark.width, name).toBeLessThanOrEqual(frame.x + frame.width)
    }
  })
})

test.describe('동작 (가짜 Tauri)', () => {
  test('창 전체를 쓴다 — 내비게이션·바닥글이 없고 오디오 설정은 머리글에서 열며, 목록으로 나가면 미니 플레이어와 함께 다시 보인다', async ({ page, mock }) => {
    await installFakeTauri(page, ENGINE)
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await enterRoom(page, mock)
    await expect(page.getByRole('navigation')).toHaveCount(0)
    await expect(page.getByRole('contentinfo')).toHaveCount(0)
    await expect(page.getByText('연주자 1/6, 관람 1명')).toBeVisible()

    await page.getByRole('button', { name: '오디오 설정' }).click()
    await expect(page.getByRole('button', { name: '테스트 시작' })).toBeVisible()
    await page.getByRole('button', { name: '완료' }).click()

    await page.getByRole('button', { name: '합주실 목록으로' }).click()
    await expect(page).toHaveURL(/\/rooms$/)
    await expect(page.getByRole('navigation')).toBeVisible()
    await expect(page.getByRole('region', { name: '미니 플레이어' })).toBeVisible()
    expect(mock.signaling.messages('leave')).toHaveLength(0)
  })

  test('방장: 참여 요청이 오면 머리글에 버튼이 뜨고, 팝업에서 받거나 사유를 골라 거절한다', async ({ page, mock }) => {
    await installFakeTauri(page, {})
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [{ oderId: 'viewer-1', nickname: '지호' }, { oderId: 'viewer-2', nickname: '수아' }] })
    await enterRoom(page, mock, ALICE) // ROCK_ROOM의 방장
    const requests = page.getByRole('button', { name: /참여 요청/ })
    await expect(requests).toHaveCount(0)

    mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'perform-request-received', request: { oderId: 'viewer-1', nickname: '지호', instrument: 'guitar', timestamp: 1 } })
    mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'perform-request-received', request: { oderId: 'viewer-2', nickname: '수아', instrument: 'drums', timestamp: 2 } })
    await expect(requests).toHaveText('참여 요청 2')
    await expect(page.getByRole('status').filter({ hasText: '수아님이 드럼 연주를 요청했습니다' })).toHaveCount(1)

    await requests.click()
    const popup = page.getByRole('dialog', { name: '참여 요청' })
    await expect(popup).toContainText('지호')
    await expect(popup).toContainText('연주에 참여하고 싶어 해요')
    await popup.getByRole('button', { name: '받기' }).first().click()
    await expect.poll(() => mock.signaling.messages('approve-perform')).toEqual([{ type: 'approve-perform', targetId: 'viewer-1' }])
    await expect(requests).toHaveText('참여 요청 1')

    // 거절은 사유를 고른 뒤에 보낸다
    await popup.getByRole('button', { name: '거절' }).click()
    expect(mock.signaling.messages('reject-perform')).toHaveLength(0)
    await popup.getByRole('button', { name: '해당 악기 자리가 찼습니다' }).click()
    await expect.poll(() => mock.signaling.messages('reject-perform')).toEqual([{ type: 'reject-perform', targetId: 'viewer-2', reason: '해당 악기 자리가 찼습니다' }])
    await expect(popup).toContainText('대기 중인 요청이 없습니다')
    // 닫으면 포커스가 여는 버튼에 남고(버튼이 바로 사라지지 않는다), 다른 곳으로 옮기면 빈 버튼은 사라진다
    await page.keyboard.press('Escape')
    await expect(requests).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(requests).toHaveCount(0)
    await expect(page.getByRole('button', { name: '방 정보' })).toBeFocused()
  })

  test('연주 중: 내 채널·상대 채널·메트로놈·녹음이 보이고, 상태 줄의 "자세히"가 엔진 진단을 연다', async ({ page, mock }) => {
    await installFakeTauri(page, ENGINE)
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await enterRoom(page, mock)
    // 관람 중에는 연주자 조작이 없다
    await expect(page.getByRole('group', { name: `${remote.nickname} 채널` }).getByRole('slider')).toHaveCount(0)
    await startPerforming(page, mock)

    await expect(page.getByText('연주자 2/6, 관람 0명')).toBeVisible()
    await expect(page.getByRole('group', { name: '내 채널' }).getByRole('button', { name: '모니터링' })).toBeVisible()
    await expect(page.getByRole('group', { name: `${remote.nickname} 채널` }).getByRole('slider', { name: `${remote.nickname} 음량` })).toBeVisible()
    await expect(mixer(page).getByText('빈자리')).toHaveCount(4)
    await expect(page.getByRole('region', { name: '공유 메트로놈' })).toBeVisible()
    await expect(page.getByRole('button', { name: '멀티트랙 녹음' })).toBeEnabled()

    await expect(page.getByRole('status').filter({ hasText: '오디오 정상' })).toBeVisible()
    await expect(page.getByText('처리 8.0 ms')).toBeVisible()
    await page.getByRole('button', { name: '자세히' }).click()
    const diag = page.getByRole('dialog', { name: '엔진 진단' })
    await expect(diag).toContainText('48kHz · 버퍼 128')
    await expect(diag).toContainText(`${remote.nickname} 연결됨 · RTT 12ms`)
    await expect(diag.getByRole('button', { name: '진단 내보내기' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(diag).toHaveCount(0)

    // 음소거는 엔진의 그 연주자에게 간다
    const strip = page.getByRole('group', { name: `${remote.nickname} 채널` })
    await strip.getByRole('button', { name: '음소거' }).click()
    await expect(strip.getByRole('button', { name: '음소거', pressed: true })).toBeVisible()
    await expect(strip.getByRole('slider', { name: `${remote.nickname} 음량` })).toBeDisabled()
  })

  test('방장: 메트로놈을 정한 마디만 울리게 켜면 엔진과 방에 마디 수가 간다 (P2-29)', async ({ page, mock }) => {
    await installFakeTauri(page, { ...ENGINE, engine_set_metronome: { running: true, bpm: 120, beatsPerBar: 4, startUs: 5_000_000, refPeerId: null, bars: 2 } })
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await enterRoom(page, mock, ALICE)
    await startPerforming(page, mock)
    const metronome = page.getByRole('region', { name: '공유 메트로놈' })
    // 기본은 계속 울림: 마디 수 칸이 없다
    await expect(metronome.getByRole('checkbox', { name: '정한 마디만 울리기' })).not.toBeChecked()
    await expect(metronome.getByRole('spinbutton', { name: '울릴 마디 수' })).toHaveCount(0)
    await metronome.getByText('정한 마디만 울리기').click()
    const bars = metronome.getByRole('spinbutton', { name: '울릴 마디 수' })
    await expect(bars).toHaveValue('1')
    await bars.fill('2')
    await metronome.getByRole('button', { name: '메트로놈 시작' }).click()
    await expect.poll(() => mock.signaling.messages('metronome').length).toBe(1)
    expect(await tauriCallArgs(page, 'engine_set_metronome')).toEqual([{ metronome: { running: true, bpm: 120, beatsPerBar: 4, bars: 2 } }])
    expect(mock.signaling.messages('metronome')[0]).toMatchObject({ state: { running: true, bpm: 120, beatsPerBar: 4, startUs: 5_000_000, bars: 2 } })
    await expect(metronome.getByText('BPM, 4/4, 2마디만')).toBeVisible()
    // 정한 마디를 다 울리면(시작 여유 1초 + 8박 − 반 박 = 4.75초 뒤) 스스로 정지를 알리고 화면도 멈춘다
    await expect.poll(() => mock.signaling.messages('metronome').length, { timeout: 10_000 }).toBe(2)
    // (가짜 엔진은 늘 같은 계획을 돌려주므로 정지인지는 엔진에 넘긴 설정으로 본다 — 정지는 bars 없는 옛 모양)
    expect((await tauriCallArgs(page, 'engine_set_metronome'))[1]).toEqual({ metronome: { running: false, bpm: 120, beatsPerBar: 4 } })
    await expect(metronome.getByRole('button', { name: '메트로놈 시작' })).toBeVisible()
  })

  test('방장: 6/8을 고르면 박 단위 8이 엔진과 방에 가고, 내 클릭 소리·첫 박 강조는 엔진에만 가고 다시 열어도 남는다 (P2-31)', async ({ page, mock }) => {
    await installFakeTauri(page, { ...ENGINE, engine_set_metronome: { running: true, bpm: 120, beatsPerBar: 6, startUs: 5_000_000, refPeerId: null, beatUnit: 8 } })
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await enterRoom(page, mock, ALICE)
    // 앱 시작에 저장값(기본: 삐, 강조 켬)을 엔진에 한 번 밀어 넣는다
    await expect.poll(async () => (await tauriCallArgs(page, 'engine_set_metronome_sound')).at(-1)).toEqual({ sound: 'beep', accent: true })
    await startPerforming(page, mock)
    const metronome = page.getByRole('region', { name: '공유 메트로놈' })
    const meter = metronome.getByRole('combobox', { name: '박자' })
    await expect(meter).toHaveValue('4/4')
    await meter.selectOption('6/8')
    await expect(metronome.getByText('BPM, 6/8')).toBeVisible()
    await metronome.getByRole('button', { name: '메트로놈 시작' }).click()
    await expect.poll(() => mock.signaling.messages('metronome').length).toBe(1)
    expect(await tauriCallArgs(page, 'engine_set_metronome')).toEqual([{ metronome: { running: true, bpm: 120, beatsPerBar: 6, beatUnit: 8 } }])
    expect(mock.signaling.messages('metronome')[0]).toMatchObject({ state: { running: true, bpm: 120, beatsPerBar: 6, startUs: 5_000_000, beatUnit: 8 } })
    // 박 칸: 1박 강박, 4박 묶음 첫 박
    await expect(metronome.getByTestId('metronome-beats').locator('[data-level]')).toHaveCount(6)
    expect(await metronome.getByTestId('metronome-beats').locator('[data-level]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.level).join(''))).toBe('200100')

    // 내 클릭 소리·첫 박 강조: 엔진에만(방에는 보내지 않는다)
    await metronome.getByRole('button', { name: '클릭 소리 (나만)' }).click()
    const soundPopup = page.getByRole('dialog', { name: '클릭 소리 (나만)' })
    await soundPopup.getByRole('combobox', { name: '클릭 소리' }).selectOption('wood')
    await soundPopup.getByText('첫 박 강조').click()
    await expect.poll(async () => (await tauriCallArgs(page, 'engine_set_metronome_sound')).at(-1)).toEqual({ sound: 'wood', accent: false })
    expect(mock.signaling.messages('metronome')).toHaveLength(1)

    // 다시 열어도(앱 재시작) 남고 엔진에 다시 밀어 넣는다
    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
    await expect.poll(async () => (await tauriCallArgs(page, 'engine_set_metronome_sound')).at(-1)).toEqual({ sound: 'wood', accent: false })
  })

  test('방장: 녹음 전 카운트인을 켜면 1마디를 세고 녹음을 시작하고, 세는 중에는 취소할 수 있다 (P2-29)', async ({ page, mock }) => {
    const recording = { folder: 'C:\\Music\\Band Recordings\\s', format: 'wav24', sampleRate: 48000, durationSec: 0, bytes: 0, tracks: 2, droppedFrames: 0, error: null }
    await installFakeTauri(page, {
      ...ENGINE,
      engine_record_folder: 'C:\\Music\\Band Recordings',
      engine_record_start: recording,
      // 300BPM 4/4 1마디: 정렬 박 0(카운트인 첫 박 — 시작 여유 1초 뒤)보다 0.4초 앞, 계획을 넣고 0.6초 뒤에 녹음 시작(P2-29 후속)
      engine_set_metronome: { running: true, bpm: 300, beatsPerBar: 4, startUs: 5_000_000, refPeerId: null, bars: 1 },
    })
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await enterRoom(page, mock, ALICE)
    await startPerforming(page, mock)
    const metronome = page.getByRole('region', { name: '공유 메트로놈' })
    await metronome.getByRole('spinbutton', { name: '빠르기(BPM)' }).fill('300')

    const countIn = page.getByRole('group', { name: '녹음 전 카운트인' })
    await expect(countIn.getByRole('checkbox', { name: '녹음 전 카운트인' })).not.toBeChecked()
    await countIn.getByText('녹음 전 카운트인').click()
    await expect(countIn.getByRole('spinbutton', { name: '카운트인 마디 수' })).toHaveValue('1')
    await expect(countIn.getByRole('checkbox', { name: '녹음 중에도 클릭' })).not.toBeChecked()

    // 세는 중 취소: 메트로놈을 끄고 녹음하지 않는다
    await page.getByRole('button', { name: '멀티트랙 녹음' }).click()
    await page.getByRole('button', { name: '카운트인 취소' }).click()
    await expect(page.getByRole('button', { name: '멀티트랙 녹음' })).toBeVisible()
    await expect.poll(() => mock.signaling.messages('metronome').length).toBe(2)
    expect((await tauriCallArgs(page, 'engine_set_metronome'))[1]).toEqual({ metronome: { running: false, bpm: 300, beatsPerBar: 4 } })
    await page.waitForTimeout(2200)
    expect(await tauriCallArgs(page, 'engine_record_start')).toHaveLength(0)

    // 다시: 메트로놈 칸의 빠르기·박자로 1마디만 울리는 계획 → 정렬 박 앞에서 녹음 시작, 엔진에 그 계획의 박을 알려 파일 첫 샘플을 맞춘다
    await page.getByRole('button', { name: '멀티트랙 녹음' }).click()
    await expect(page.getByRole('status').filter({ hasText: '카운트인 1마디' })).toBeVisible()
    expect(await tauriCallArgs(page, 'engine_record_start')).toHaveLength(0)
    await expect.poll(() => tauriCallArgs(page, 'engine_record_start').then((calls) => calls.length)).toBe(1)
    expect(((await tauriCallArgs(page, 'engine_record_start'))[0] as { options: Record<string, unknown> }).options).toMatchObject({ align: { startUs: 5_000_000, beat: 0 } })
    await setTauriResponse(page, 'engine_stats', { ...stats, recording })
    await expect(page.getByRole('button', { name: '녹음 정지' })).toBeVisible()
    const configs = (await tauriCallArgs(page, 'engine_set_metronome')) as { metronome: Record<string, unknown> }[]
    expect(configs.filter((c) => c.metronome.running).map((c) => c.metronome)).toEqual([
      { running: true, bpm: 300, beatsPerBar: 4, bars: 1 },
      { running: true, bpm: 300, beatsPerBar: 4, bars: 1 },
    ])
    expect(mock.signaling.messages('metronome')[2]).toMatchObject({ state: { running: true, bpm: 300, beatsPerBar: 4, bars: 1 } })
  })

  test('방장이 아닌 연주자: 카운트인·마디 수 설정이 없고, 녹음은 메트로놈을 건드리지 않고 바로 시작한다 (P2-29)', async ({ page, mock }) => {
    const recording = { folder: 'C:\\Music\\Band Recordings\\s', format: 'wav24', sampleRate: 48000, durationSec: 0, bytes: 0, tracks: 2, droppedFrames: 0, error: null }
    await installFakeTauri(page, { ...ENGINE, engine_record_folder: 'C:\\Music\\Band Recordings', engine_record_start: recording })
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await enterRoom(page, mock)
    await startPerforming(page, mock)
    await expect(page.getByRole('region', { name: '공유 메트로놈' })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: '정한 마디만 울리기' })).toHaveCount(0)
    await expect(page.getByRole('group', { name: '녹음 전 카운트인' })).toHaveCount(0)
    await setTauriResponse(page, 'engine_stats', { ...stats, recording })
    await page.getByRole('button', { name: '멀티트랙 녹음' }).click()
    await expect(page.getByRole('button', { name: '녹음 정지' })).toBeVisible()
    expect(await tauriCallArgs(page, 'engine_record_start')).toHaveLength(1)
    expect(await tauriCallArgs(page, 'engine_set_metronome')).toHaveLength(0)
    expect(mock.signaling.messages('metronome')).toHaveLength(0)
  })

  test('앱에서 관람 중에도 채팅을 주고받는다', async ({ page, mock }) => {
    await installFakeTauri(page, {})
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await enterRoom(page, mock)
    const chat = page.getByRole('complementary', { name: '채팅' })
    await expect(chat).toContainText('채팅을 시작해보세요!')
    // 앱에서 관람 중이면 내 닉네임은 여기서만 보인다
    await expect(chat.getByRole('textbox', { name: '메시지' })).toHaveAttribute('placeholder', `${BOB.nickname}(으)로 메시지 입력`)
    await expect(chat.getByRole('button', { name: '전송' })).toBeDisabled()
    await chat.getByRole('textbox', { name: '메시지' }).fill('안녕하세요')
    await chat.getByRole('textbox', { name: '메시지' }).press('Enter')
    await expect.poll(() => mock.signaling.messages('chat').map(m => m.message)).toEqual(['안녕하세요'])
    await expect(chat.getByRole('textbox', { name: '메시지' })).toHaveValue('')
    mock.signaling.pushChat(ROCK_ROOM.id, remote, '어서 오세요!')
    await expect(chat.getByRole('log')).toContainText('안녕하세요')
    await expect(chat.getByRole('log')).toContainText('어서 오세요!')
  })
})
