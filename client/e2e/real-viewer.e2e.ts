/**
 * 웹 관람 끝에서 끝(P3-22b ⑧): 실제 시그널링 서버 프로세스 + 실제 방송 담당 앱 화면 + 실제 관람자 화면을 실제 WebRTC로 잇는다.
 * 다른 e2e는 시그널링을 손으로 쓴 가짜(mocks/signaling)로, 방송 상대를 같은 페이지의 보조 RTCPeerConnection으로 대신한다 — 여기서는 그 둘이 진짜다.
 *
 * ## 무엇이 실제이고 무엇이 가짜인가
 * 실제:
 * - 시그널링 서버: 따로 띄운 Node 프로세스에서 운영과 같은 `initializeWebSocket` + `signaling/*`(server/test/e2e/signalingProcess.ts).
 *   브라우저의 WebSocket이 그 프로세스에 직접 붙는다(Chromium 실행 인자로 `signaling.e2e.test` → 127.0.0.1:포트, 가로채기 없음).
 * - 방송 담당: 앱 화면 그대로(연주 세션 → MixSource → AudioWorklet 링 → MixBroadcaster → RTCPeerConnection, Opus 인코드, 레벨 데이터 채널).
 * - 관람자: 앱 화면 그대로(useViewerAudio → 재생 그래프, ViewerLevels → 연주자 카드 막대, 채팅). 두 화면은 **다른 브라우저 컨텍스트**다.
 * - 둘 사이 WebRTC: ICE·DTLS·SRTP·SCTP(127.0.0.1), 협상은 서버 중계 규칙을 그대로 거친다.
 * - 원격 연주자·공격자: 시험 프로세스가 서버에 직접 연 WebSocket(real/signalBot).
 * 가짜:
 * - Supabase(로그인·REST)와 서버 HTTP API: 다른 e2e와 같은 브라우저 안 가로채기(mocks/supabase·api). 서버의 토큰 검증은 그 가짜 토큰의
 *   `sub`을 읽는 시험용 검증기이고 방 정보는 DB 대신 표다 — **운영 서비스·비밀값을 쓰지 않는다**.
 * - Tauri IPC와 엔진: 방송 담당 화면은 가짜 Tauri(mocks/tauri)로 뜨고, `engine_subscribe_mix` 채널에는 시험 프로세스가 청크·레벨 묶음을
 *   넣는다(real/feed). 기본은 계산으로 만든 값(`SynthFeed`)이고, `VIEWER_FEED_BIN`을 주면 **실제 엔진**(band-engine 예제 `viewer_feed`)이
 *   낸 값을 옮긴다 — CI `Rust engine (Linux)` 잡이 그렇게 돈다. 어느 쪽이든 웹뷰 ↔ Rust 구간(IPC)은 건너뛴다.
 * - 회선: 한 기계의 루프백이다(손실·지터·NAT 없음). 소리 장치도 없다(헤드리스) — 스피커에서 나는 소리는 [사람] 확인(docs/HUMAN-CHECKS.md).
 * chromium만: 방송 담당이 데스크톱 앱(WebView2)이고, 주소 맞춤 실행 인자가 Chromium 것이다.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test'
import type { EngineStats } from '../src/native/engineApi'
import { engineStatsFixture } from '../src/native/testing/engineStats'
import { SIGNALING_URL } from './env'
import { ALICE, BOB, ROCK_ROOM, USERS, type FixtureUser } from './fixtures'
import { installMocks } from './mocks'
import { fakeAccessToken } from './mocks/supabase'
import { installFakeTauri } from './mocks/tauri'
import { createFeed, feedDelivered, feedMaxLevelGap, pumpFeed, TONE_HZ, type Feed, type FeedPump } from './real/feed'
import { SignalBot } from './real/signalBot'
import { RealSignalingServer } from './real/signalingServer'
import { barLength, installViewerProbe, measureSkew, probeDiagnostics, probePeerConnections, readAudio } from './real/viewerProbe'
import { expect, test as base } from './test'

/** 무음으로 보는 RMS 상한과 소리로 보는 하한(시험 분석기, 0..1). 소리는 가장 작을 때도 RMS 약 0.011(−39 dBFS)이다 */
const SILENT_RMS = 0.002
const AUDIBLE_RMS = 0.008
/** 레벨 막대와 소리의 시간 맞음 — viewerLevelsTiming.test.ts가 고정한 설계 기대(±50 ms) */
const LEVEL_SYNC_TOLERANCE_MS = 50
/** 틀이 끊긴 뒤 막대 자리가 사라지는 시간: viewerLevels `LEVELS_STALL_MS`(500 ms) + 받아 둔 틀을 늦춰 그리는 몫(최대 1초) + 확인 여유 */
const BAR_GONE_WITHIN_MS = 500 + 1000 + 1500

/** 레벨 묶음(100 ms마다)이 앱에 전해진 간격이 이보다 벌어진 측정 구간은 버린다 — 시험의 옮기는 길이 밀린 것 */
const FEED_HICCUP_MS = 180

const DRUMMER = '원격드러머'
/** 서버가 아는 세 번째 계정(방장도 연주자도 아니다) — 신원을 속여 보는 사람 */
const MALLORY: FixtureUser = { id: '33333333-3333-4333-8333-333333333333', email: 'mallory@e2e.test', password: 'unused', nickname: '침입자', name: '맬러리' }

const stats: EngineStats = engineStatsFixture({
  running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0, outputLevel: 0, xruns: 0, estLatencyMs: 8, devicePeriodMs: 2.7, peers: [],
})

const token = (user: FixtureUser) => fakeAccessToken(user, Math.floor(Date.now() / 1000) + 3600)

interface Stage {
  signaling: RealSignalingServer
  feed: Feed
  /** 방송 담당(방장 앨리스)의 앱 화면과 그 화면으로 가는 피드 */
  host: Page
  pump: FeedPump
  /** 원격 연주자(밥) — 소리의 주인 */
  drummer: SignalBot
  /** 원격 연주자를 (다시) 들여보낸다 — 서버가 다시 뜨면 새 clientId를 받는다 */
  joinDrummer(): Promise<SignalBot>
  /** 방송 담당 화면을 (다시) 열어 연주를 시작한다 */
  openHost(): Promise<Page>
  /** 서버에 직접 붙는 연결 하나(끝에 닫는다) */
  connectBot(): Promise<SignalBot>
  /** 방송 담당 화면에서 허용할 콘솔 오류 */
  allowHostError(pattern: RegExp): void
}

const test = base.extend<{ stage: Stage }, { signalingServer: RealSignalingServer }>({
  signalingServer: [
    // eslint-disable-next-line no-empty-pattern -- Playwright fixture는 첫 인자를 구조 분해로 받아야 한다
    async ({}, use) => {
      const server = new RealSignalingServer({
        rooms: { [ROCK_ROOM.id]: { hostId: ROCK_ROOM.host_id, freeJoin: ROCK_ROOM.free_join, maxParticipants: ROCK_ROOM.max_participants } },
        userIds: [...USERS, MALLORY].map((u) => u.id),
      })
      await use(server)
      await server.kill()
    },
    { scope: 'worker' },
  ],
  // 브라우저가 가짜 주소(ws://signaling.e2e.test)를 실제 서버 프로세스로 풀게 한다 — 앱 빌드는 다른 e2e와 같은 것 그대로다
  launchOptions: [
    async ({ launchOptions, signalingServer }, use) => {
      const { hostname, port } = new URL(SIGNALING_URL)
      await use({
        ...launchOptions,
        args: [...(launchOptions.args ?? []), `--host-resolver-rules=MAP ${hostname}:${port || 80} 127.0.0.1:${signalingServer.port}`],
      })
    },
    { scope: 'worker' },
  ],
  // 셋째 인자 이름이 `use`면 린트(react-hooks)가 훅 호출로 본다
  stage: async ({ browser, baseURL, context, page: viewer, signalingServer }, run, testInfo) => {
    async function connectBot() {
      const bot = await SignalBot.connect(signalingServer.url)
      bots.push(bot)
      return bot
    }
    async function openHost() {
      const { page, context: ctx } = await newAppContext(browser, baseURL!, async (c) => {
        const mock = await installMocks(c)
        await mock.loginAs(ALICE)
      })
      contexts.push(ctx)
      page.on('console', (msg) => {
        if (msg.type() === 'error' && !allowed.some((re) => re.test(msg.text()))) hostErrors.push(msg.text())
      })
      page.on('pageerror', (err) => hostErrors.push(`pageerror: ${err.message}`))
      await installFakeTauri(page, { engine_start: feed!.descriptor, engine_stats: stats })
      const pump = await pumpFeed(page, feed!)
      pumps.push(pump)
      await page.goto(`/rooms/${ROCK_ROOM.id}`)
      // 파일의 첫 화면은 브라우저·서버·(있으면) 엔진이 막 뜬 직후라 넉넉히 기다린다
      await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible({ timeout: 20_000 })
      // 연주 시작: 악기 고르기 → start-performing → 엔진 켬(가짜 Tauri) → descriptor를 서버에 보낸다
      await page.getByRole('button', { name: /연주 참여하기/ }).click()
      await page.getByRole('dialog', { name: '악기 선택' }).getByRole('button', { name: / 자리$/ }).first().click()
      await expect(page.getByRole('button', { name: '관람자로 전환' })).toBeVisible()
      stage!.host = page
      stage!.pump = pump
      return page
    }
    async function joinDrummer() {
      const bot = await connectBot()
      await bot.join(ROCK_ROOM.id, DRUMMER, token(BOB))
      bot.send({ type: 'start-performing', instrument: 'drums', nickname: DRUMMER })
      // 연주 시작은 본인에게 답이 없다(다른 사람에게만 performer-updated) — 거부(error)가 없었는지만 본다
      await bot.settled()
      expect(bot.inbox.filter((m) => m.type === 'error'), '원격 연주자의 연주 시작이 거부됐다').toEqual([])
      feed!.setRemotePeer(bot.id)
      stage!.drummer = bot
      return bot
    }

    const contexts: BrowserContext[] = []
    const bots: SignalBot[] = []
    const pumps: FeedPump[] = []
    const hostErrors: string[] = []
    const allowed: RegExp[] = []
    let feed: Feed | null = null
    let stage: Stage | null = null
    // 준비(서버·피드·방송 담당 화면·원격 연주자)가 중간에 실패해도 그때까지 연 것을 닫는다
    try {
      // 시험마다 새 서버 프로세스(앞 시험의 방·유예 상태가 남지 않게)
      await signalingServer.kill()
      await signalingServer.start()
      // 관람자 컨텍스트(기본 page): 가짜 시그널링 대신 실제 서버로 바로 보낸다(나중에 건 라우트가 먼저다)
      await passSignalingThrough(context)
      const live = (feed = await createFeed())
      // host·pump·drummer는 바로 아래 openHost·joinDrummer가 채운다
      const staged = (stage = { signaling: signalingServer, feed: live, joinDrummer, openHost, connectBot, allowHostError: (re: RegExp) => void allowed.push(re) } as unknown as Stage)
      await openHost()
      await joinDrummer()

      await run(staged)
    } finally {
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('signaling-server.log', { body: signalingServer.output() || '(없음)', contentType: 'text/plain' })
        await testInfo.attach('viewer-probe.json', { body: await probeDiagnostics(viewer), contentType: 'application/json' })
        await testInfo.attach('drummer-inbox.json', { body: JSON.stringify(stage?.drummer?.inbox ?? [], null, 1), contentType: 'application/json' })
      }
      for (const bot of bots) bot.close()
      // 화면을 먼저 닫는다(피드 스트림이 끊겨 페이지가 콘솔 오류를 남기지 않게)
      for (const ctx of contexts) await ctx.close().catch(() => {})
      for (const pump of pumps) await pump.stop()
      await feed?.stop()
    }
    expect(hostErrors, '방송 담당 화면의 콘솔 에러').toEqual([])
  },
})

/** 그 컨텍스트의 시그널링 WebSocket을 가짜(mocks/signaling) 대신 실제 주소로 보낸다 — 브라우저가 직접 붙고 Playwright는 끼어들지 않는다 */
async function passSignalingThrough(context: BrowserContext) {
  const host = new URL(SIGNALING_URL).host
  await context.routeWebSocket((url) => url.host === host, (ws) => {
    ws.connectToServer()
  })
}

/** 앱 설정(playwright.config의 use)과 같은 새 컨텍스트 + 페이지. `prepare`로 가짜 백엔드·로그인을 심은 뒤 시그널링을 실제 서버로 돌린다 */
async function newAppContext(browser: Browser, baseURL: string, prepare: (context: BrowserContext) => Promise<void>) {
  const context = await browser.newContext({ baseURL, locale: 'ko-KR', timezoneId: 'Asia/Seoul', colorScheme: 'dark' })
  await prepare(context)
  await passSignalingThrough(context)
  return { context, page: await context.newPage() }
}

const broadcast = (page: Page) => page.getByTestId('broadcast-status')
const cards = (page: Page) => page.getByRole('region', { name: '연주자' }).getByRole('listitem')

/** 관람자 화면을 열어 방송이 LIVE가 될 때까지 */
async function watch(page: Page) {
  await page.goto(`/rooms/${ROCK_ROOM.id}`)
  await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
  await expect(broadcast(page)).toHaveAttribute('data-status', 'live', { timeout: 20_000 })
}

/**
 * 소리가 실제로 온다: 받은 트랙에 건 시험 분석기의 RMS(무음 아님)와 가장 센 주파수(보낸 음), 그리고 회선의 소리 패킷.
 * 기다리는 상한은 넉넉히 둔다(정상은 1~2초): 실시간 소리를 재는 시험이라 러너가 다른 일로 바쁘면 다시 붙는 데 오래 걸린다
 */
async function expectTone(page: Page) {
  await expect.poll(async () => (await readAudio(page)).rms, { timeout: 30_000, message: '관람자가 받은 소리의 RMS(시험 분석기)' }).toBeGreaterThan(AUDIBLE_RMS)
  await expect.poll(async () => Math.abs((await readAudio(page)).peakHz - TONE_HZ), { timeout: 10_000, message: `가장 센 주파수가 ${TONE_HZ} Hz에서 벗어난 정도` }).toBeLessThan(15)
  // 회선으로 소리 패킷이 계속 들어온다(브라우저 통계). 디코드된 에너지(`totalAudioEnergy`)는 쓰지 못한다: 앱이 재생을 Web Audio로 하면서
  // 오디오 요소를 음소거해 두기 때문에(useWebAudioMixer) 브라우저가 그 값을 0으로 센다
  const before = (await readAudio(page)).packets
  await expect.poll(async () => (await readAudio(page)).packets - before, { timeout: 10_000, message: '그 사이 받은 소리 패킷 수' }).toBeGreaterThan(20)
}

async function expectSilence(page: Page) {
  await expect.poll(async () => (await readAudio(page)).rms, { timeout: 10_000, message: '소리가 멎은 뒤 RMS' }).toBeLessThan(SILENT_RMS)
}

/** 소리도 오고, 소리를 내는 연주자의 막대도 움직인다 */
async function expectToneAndBar(page: Page) {
  await expectTone(page)
  await expect.poll(() => barLength(page, DRUMMER), { timeout: 20_000, message: '소리를 내는 연주자의 막대 길이' }).toBeGreaterThan(40)
}

/** 원격 연주자가 본 입·퇴장(관람자·공격자의 clientId를 서버가 알려 준 대로 얻는다) */
const joinedIds = (bot: SignalBot) => bot.inbox.filter((m) => m.type === 'participant-joined').map((m) => String((m.participant as { oderId: string }).oderId))
const leftIds = (bot: SignalBot) => bot.inbox.filter((m) => m.type === 'participant-left').map((m) => String(m.oderId))

test.describe('웹 관람 끝에서 끝: 실제 서버 · 실제 방송 담당 화면 · 실제 관람자 화면', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', '방송 담당이 데스크톱 앱(WebView2) — chromium만')
  // 실시간 소리를 재므로 이 파일의 시험은 한 워커에서 차례로 돈다(서로 CPU를 다투지 않게)
  test.describe.configure({ mode: 'default', timeout: 120_000 })

  test.beforeEach(async ({ page }) => {
    await installViewerProbe(page)
  })

  test('소리가 실제로 오고(무음 아님), 소리를 내는 연주자의 막대만 소리에 맞춰 움직인다 — 채팅도 온다', async ({ page, stage }) => {
    await watch(page)
    await expect(cards(page)).toHaveCount(2)
    // 방장 표시는 서버가 정한 방장(앨리스)에게만
    await expect(cards(page).filter({ hasText: ALICE.nickname }).getByLabel('방장')).toBeVisible()
    await expect(cards(page).filter({ hasText: DRUMMER }).getByLabel('방장')).toHaveCount(0)

    // 아직 아무도 소리를 내지 않는다: 연결은 LIVE인데 무음이고, 레벨은 오고 있어 막대 자리는 있다(0)
    await expect.poll(() => barLength(page, DRUMMER), { timeout: 15_000 }).toBe(0)
    await expectSilence(page)
    expect((await feedDelivered(stage.host)).chunks).toBeGreaterThan(0)

    // 원격 연주자가 소리를 낸다(440 Hz, 음량이 2초 주기로 오르내린다)
    stage.feed.setTone(true)
    await expectToneAndBar(page)
    // 방송 화면의 전체 레벨 막대(앱 재생 그래프의 분석기)도 움직인다
    await expect.poll(() => page.getByRole('region', { name: '합주 방송' }).locator('[data-part="window"]').first().evaluate((el) => (el as HTMLElement).style.transform), { timeout: 10_000 })
      .not.toMatch(/translateX\(-?100%\)/)

    // 막대와 소리의 시간 맞음: 4초(음량이 두 번 오르내린다) 동안의 막대 변화와 소리 크기를 같은 시계로 견준다.
    // 시험이 묶음을 페이지로 옮기는 길(가짜 IPC 구간)이 그 구간 안에 밀렸으면(묶음 간격 > 180 ms — 정상 100 ms, 링이 흡수하는 몫 60 ms) 그 구간은
    // 제품이 아니라 시험 도구를 잰 것이라 버리고 다시 잰다(여섯 번까지 — 같은 PC에서 다른 일이 돌면 밀린다). 밀리지 않은 구간은 그대로 판정한다
    let skew = null
    for (let attempt = 1; attempt <= 6 && !skew; attempt++) {
      await page.waitForTimeout(4_500)
      const gap = await feedMaxLevelGap(stage.host, 4_500)
      const measured = await measureSkew(page, DRUMMER, 4_000)
      // 앱은 스피커에서 소리가 나는 때에 맞추려고 막대를 재생 장치의 출력 지연만큼(없거나 0이면 20 ms) 더 늦춘다. 시험 분석기는 스피커 앞(재생 그래프)에서 잰다
      const outputMs = measured.appOutputLatencyMs && measured.appOutputLatencyMs > 0 ? Math.min(300, measured.appOutputLatencyMs) : 20
      const error = measured.lagMs - outputMs
      const clean = gap <= FEED_HICCUP_MS
      test.info().annotations.push({
        type: 'level-sync',
        description: `feed=${stage.feed.kind} try=${attempt} ${clean ? 'clean' : 'DISCARDED(feed hiccup)'} maxLevelGap=${gap.toFixed(0)} ms lag=${measured.lagMs} ms (bar after analyser), app output latency=${measured.appOutputLatencyMs?.toFixed(1) ?? 'n/a'} ms → error=${error.toFixed(0)} ms, r=${measured.correlation.toFixed(3)}, points=${measured.points}`,
      })
      if (clean) skew = { ...measured, error }
    }
    expect(skew, '시험의 피드가 여섯 번 내리 밀렸다(측정 불가)').not.toBeNull()
    expect(skew!.points, '견준 막대 변화 수').toBeGreaterThan(20)
    expect(skew!.correlation, '막대와 소리 크기의 상관').toBeGreaterThan(0.9)
    expect(Math.abs(skew!.error), `막대와 소리의 어긋남 ${skew!.error} ms (설계 기대 ±${LEVEL_SYNC_TOLERANCE_MS} ms)`).toBeLessThanOrEqual(LEVEL_SYNC_TOLERANCE_MS)
    // 소리를 내지 않는 방송 담당(앨리스)의 막대는 내내 0이다 — 남의 소리가 내 막대로 가지 않는다
    expect(await barLength(page, ALICE.nickname)).toBe(0)
    const aliceMoved = await page.evaluate((who) => (window as unknown as { __e2eProbe: { bars: { card: string; length: number | null }[] } }).__e2eProbe.bars.some((b) => b.card.includes(who) && (b.length ?? 0) > 0), ALICE.nickname)
    expect(aliceMoved, '소리를 내지 않은 연주자의 막대가 움직였다').toBe(false)

    // 소리를 끄면 무음이 되고 막대도 0으로 내려온다
    stage.feed.setTone(false)
    await expectSilence(page)
    await expect.poll(() => barLength(page, DRUMMER), { timeout: 10_000 }).toBe(0)
    await expect(broadcast(page)).toHaveAttribute('data-status', 'live')

    // 채팅: 서버가 다시 만든 메시지가 관람자 화면에 온다
    stage.drummer.send({ type: 'chat', message: '드럼 소리 잘 들리나요?' })
    await expect(page.getByText('드럼 소리 잘 들리나요?')).toBeVisible()
  })

  test('나갔다 다시 들어와도, 새로고침해도 소리와 막대가 돌아온다 — 서버는 매번 떠난 것을 알고 새 관람자로 받는다', async ({ page, stage }) => {
    stage.feed.setTone(true)
    await watch(page)
    await expectToneAndBar(page)
    const [first] = joinedIds(stage.drummer)
    expect(first).toBeTruthy()

    // 나가기: 서버가 퇴장을 알린다(유령 자리 없음)
    await page.getByRole('button', { name: '나가기', exact: true }).click()
    await expect.poll(() => leftIds(stage.drummer)).toContain(first)
    await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toHaveCount(0)

    // 다시 들어오기: 새 clientId로 들어오고 방송 담당이 새로 offer한다
    await watch(page)
    await expectToneAndBar(page)
    await expect.poll(() => joinedIds(stage.drummer).length).toBe(2)
    const second = joinedIds(stage.drummer)[1]
    expect(second).not.toBe(first)

    // 새로고침: 옛 연결은 떠나고(1001 — 익명은 유예 없음) 새 연결로 다시 듣는다
    await page.reload()
    await expect(broadcast(page)).toHaveAttribute('data-status', 'live', { timeout: 20_000 })
    await expectToneAndBar(page)
    await expect.poll(() => leftIds(stage.drummer)).toContain(second)
    expect(joinedIds(stage.drummer)).toHaveLength(3)
  })

  test('서버가 죽었다 다시 떠도 방송 담당과 관람자가 스스로 다시 붙어 소리와 막대가 돌아온다', async ({ page, stage, consoleErrors }) => {
    // 서버가 없는 동안 브라우저가 연결 실패를 콘솔에 남긴다(앱의 오류가 아니다)
    consoleErrors.allow(/WebSocket connection to .* failed/)
    stage.allowHostError(/WebSocket connection to .* failed/)
    stage.feed.setTone(true)
    await watch(page)
    await expectToneAndBar(page)
    const oldDrummer = stage.drummer.id

    // 프로세스를 그 자리에서 죽인다: 닫힘 프레임 없이 끊긴다(1006)
    await stage.signaling.kill()
    await expect(page.getByTestId('reconnect-banner')).toBeVisible({ timeout: 15_000 })
    // 시그널링이 끊긴 동안 옛 LIVE 표시를 남기지 않는다
    await expect(broadcast(page)).not.toHaveAttribute('data-status', 'live')

    // 새 프로세스(메모리 상태 없음 — 운영 배포와 같다): 모두 새 clientId로 다시 들어온다. 방송 담당은 엔진을 다시 켜고 연주를 다시 시작한다
    await stage.signaling.start()
    const drummer = await stage.joinDrummer()
    expect(drummer.id).not.toBe(oldDrummer)
    await expect(page.getByTestId('reconnect-banner')).toHaveCount(0, { timeout: 30_000 })
    await expect(broadcast(page)).toHaveAttribute('data-status', 'live', { timeout: 30_000 })
    // 새 id의 연주자 카드에 막대가 다시 붙는다(레벨 틀의 표식이 새 clientId를 가리킨다)
    await expect(cards(page)).toHaveCount(2)
    await expectToneAndBar(page)
  })

  test('보내는 쪽이 멎으면 무음·막대 없음이 되고 이어지면 돌아온다 — 방송 담당 앱이 죽었다 다시 떠도 돌아온다', async ({ page, stage }) => {
    stage.feed.setTone(true)
    await watch(page)
    await expectToneAndBar(page)

    // ① 엔진 → 앱 사이가 멎는다(청크도 레벨 묶음도 오지 않는다): 소리가 멎고, 막대 자리가 사라진다. 연결은 그대로다
    stage.pump.setPaused(true)
    await expectSilence(page)
    await expect.poll(() => barLength(page, DRUMMER), { timeout: BAR_GONE_WITHIN_MS, message: '틀이 끊긴 뒤 막대 자리' }).toBeNull()
    await expect(broadcast(page)).toHaveAttribute('data-status', 'live')
    stage.pump.setPaused(false)
    await expectToneAndBar(page)

    // ② 방송 담당 앱이 통째로 사라진다(창이 닫힘): 소리가 멎는다
    const answered = await probePeerConnections(page)
    await stage.host.context().close()
    await expectSilence(page)
    // 같은 사람이 앱을 다시 켜고 연주를 시작한다: 새 연결로 다시 들린다(관람자는 아무것도 누르지 않는다)
    await stage.openHost()
    await expect(broadcast(page)).toHaveAttribute('data-status', 'live', { timeout: 30_000 })
    await expectToneAndBar(page)
    expect(await probePeerConnections(page), '새 방송 연결을 받았다').toBeGreaterThan(answered)
  })

  test('신원은 속일 수 없다: 메시지에 실은 userId·isHost·from을 서버가 읽지 않는다', async ({ page, stage }) => {
    const warnings: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'warning') warnings.push(msg.text())
    })
    stage.feed.setTone(true)
    await watch(page)
    await expectToneAndBar(page)
    const [viewerId] = joinedIds(stage.drummer)
    const hostId = String((stage.drummer.inbox.find((m) => m.type === 'room-state')!.participants as { oderId: string; isHost: boolean }[]).find((p) => p.isHost)!.oderId)
    const connections = await probePeerConnections(page)

    // ① 로그인한 다른 사람이 방장 계정의 userId와 isHost를 실어 들어온다: 서버가 정한 신원은 토큰의 것이고 방장이 아니다
    const mallory = await stage.connectBot()
    const state = await mallory.join(ROCK_ROOM.id, MALLORY.nickname, token(MALLORY), { userId: ALICE.id, isHost: true, isRejoin: true })
    expect(state.isHost).toBe(false)
    expect(mallory.inbox.find((m) => m.type === 'auth-result')).toMatchObject({ authenticated: true, userId: MALLORY.id })
    await expect.poll(() => stage.drummer.inbox.some((m) => m.type === 'participant-joined' && (m.participant as { oderId: string }).oderId === mallory.id)).toBe(true)
    const seen = stage.drummer.inbox.find((m) => m.type === 'participant-joined' && (m.participant as { oderId: string }).oderId === mallory.id)!
    expect(seen.participant).toMatchObject({ isHost: false, nickname: MALLORY.nickname })

    // ② 방장만 할 수 있는 일: 연주자 내리기는 무시되고(원격 연주자는 그대로 연주자), 관객 PA는 거부된다
    mallory.send({ type: 'demote-performer', targetId: stage.drummer.id, userId: ALICE.id, isHost: true })
    mallory.send({ type: 'pa-mix-get', userId: ALICE.id, isHost: true })
    await mallory.waitFor((m) => m.type === 'error' && m.code === 'pa-not-allowed')
    await mallory.settled()
    await stage.drummer.settled()
    expect(stage.drummer.has((m) => m.type === 'demoted-to-viewer')).toBe(false)

    // ③ 연주자가 아닌 사람이 관람자에게 방송을 밀어 넣는다(offer에 방장 clientId를 from으로 실어): 서버가 넘기지 않는다
    mallory.send({ type: 'offer', to: viewerId, from: hostId, userId: ALICE.id, offer: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' } })
    // 연주자에게도 보내 본다 — 받는 쪽 받은 편지함을 직접 볼 수 있다(아래)
    mallory.send({ type: 'offer', to: stage.drummer.id, from: hostId, userId: ALICE.id, offer: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n' } })
    // ④ 채팅에 남의 이름·신원을 실어 보낸다: 서버가 다시 만든다(이름은 입장 때 이름, from은 보낸 연결)
    mallory.send({ type: 'chat', message: '방장인 척하는 채팅', nickname: ALICE.nickname, from: hostId, userId: ALICE.id, isHost: true })
    // 같은 연결로 뒤에 보낸 채팅이 화면에 보이면 앞의 offer도 서버 처리가 끝났다
    const line = page.getByRole('log', { name: '채팅 내용' }).locator('p').filter({ hasText: '방장인 척하는 채팅' })
    await expect(line).toBeVisible()
    await expect(line).toContainText(MALLORY.nickname)
    await expect(line).not.toContainText(ALICE.nickname)
    const relayed = stage.drummer.inbox.find((m) => m.type === 'chat' && m.message === '방장인 척하는 채팅')!
    expect(relayed).toMatchObject({ from: mallory.id, nickname: MALLORY.nickname })
    expect(relayed).not.toHaveProperty('userId')
    expect(relayed).not.toHaveProperty('isHost')
    // 채팅이 원격 연주자에게 닿았으니 그 앞의 offer도 처리가 끝났다: 연주자가 아닌 사람의 offer는 누구에게도 가지 않았다
    expect(stage.drummer.inbox.filter((m) => m.type === 'offer')).toEqual([])
    // 관람자 화면은 그 offer를 받지 않았다: 받았다면 앱이 "연주자가 아닌 클라이언트의 offer 무시"를 남긴다(앱 쪽 두 번째 방어선) — 서버에서 막혔다
    expect(warnings.filter((w) => w.includes('offer 무시'))).toEqual([])
    expect(await probePeerConnections(page)).toBe(connections)

    // ⑤ 익명 연결이 방장 계정을 자처한다: 여전히 익명이다(연주·채팅 불가)
    const anon = await stage.connectBot()
    const anonState = await anon.join(ROCK_ROOM.id, '익명방장', null, { userId: ALICE.id, isHost: true })
    expect(anonState.isHost).toBe(false)
    anon.send({ type: 'start-performing', instrument: 'guitar', nickname: '익명방장', userId: ALICE.id, isHost: true })
    await anon.waitFor((m) => m.type === 'error' && m.code === 'login-required')
    anon.send({ type: 'chat', message: '익명의 채팅', userId: ALICE.id })
    await anon.waitFor((m) => m.type === 'error' && m.code === 'chat-login-required')

    // 그동안 관람자 화면은 그대로다: 방장 표시는 앨리스에게만, 연주자 둘, 소리와 막대도 그대로
    await expect(cards(page)).toHaveCount(2)
    await expect(cards(page).filter({ hasText: ALICE.nickname }).getByLabel('방장')).toBeVisible()
    await expect(cards(page).getByLabel('방장')).toHaveCount(1)
    await expect(page.getByText('익명의 채팅')).toHaveCount(0)
    await expect(broadcast(page)).toHaveAttribute('data-status', 'live')
    await expectToneAndBar(page)
  })
})
