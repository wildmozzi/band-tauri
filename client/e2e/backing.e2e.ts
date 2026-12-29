/**
 * 음원 함께 재생(P2-38 C2) — 데스크톱 앱 합주실 왼쪽 칸의 음원 칸.
 * - 흐름(가짜 Tauri + 가짜 시그널링 + 가짜 서버 API): 내 음원분리 기록에서 골라 넣기 → 받아서 엔진에 싣기 → 준비 표시 → 재생 →
 *   답이 없는 조작 안내, 내 PC의 파일 올리기(품질 경고에 답하기), 관람 중에는 보이지 않음
 * - 모양: 미리보기(/dev/room?backing=…)의 상태마다 왼쪽 칸이 가로로 넘치지 않고 창을 스크롤시키지 않는다(다크·라이트, 960×600·800×450)
 * 서버의 상태 중계는 흉내 내지 않고 시험이 backing-state를 직접 보낸다. 실제 엔진·소리·동기는 여기서 보지 못한다 — docs/HUMAN-CHECKS.md [사람]
 */
import type { Page } from '@playwright/test'
import type { BackingStats, EngineStats } from '../src/native/engineApi'
import type { ServerMessage } from '../../server/src/signaling/protocol'
import { BOB, REMOTE_PERFORMER, ROCK_ROOM } from './fixtures'
import type { MockBackend } from './mocks'
import { fulfillJson } from './mocks/http'
import { installFakeTauri, setTauriResponse, tauriCallArgs, tauriCalls } from './mocks/tauri'
import { relayout } from './relayout'
import { expect, test } from './test'
import { engineStatsFixture } from '../src/native/testing/engineStats'

const RATE = 48000
const TRACK_ID = 't-e2e'
const DURATION = 245 * RATE
const remote = { ...REMOTE_PERFORMER, isHost: false }
const BACKING_API = `/api/rooms/${ROCK_ROOM.id}/backing-track`

const stats: EngineStats = engineStatsFixture({ running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0, outputLevel: 0, xruns: 0, estLatencyMs: 8, devicePeriodMs: 2.7, peers: [] })
const backingStats = (state: BackingStats['state'], posSec: number): BackingStats => ({
  trackId: TRACK_ID, playing: state === 'playing', posFrames: 0, startUs: state === 'playing' ? 5_000_000 : null, refPeerId: state === 'playing' ? remote.oderId : null,
  state, playPosFrames: posSec * RATE, durationFrames: DURATION, synced: true, refClockUnsupported: false, syncErrorMs: null, speedPpm: null,
  speedLimited: 0, resyncs: 0, underrunFrames: 0, lateFrames: 0, memoryBytes: 1,
})
const ENGINE = {
  engine_start: { ssrc: 1234, key: 'e2e-key', candidates: [{ kind: 'lan' as const, addr: '192.168.0.10:50000' }] },
  engine_stats: stats,
  engine_backing_commit: { trackId: TRACK_ID, stems: ['vocals', 'drums'], durationFrames: DURATION, memoryBytes: 1 },
  engine_plan_backing_transport: { playing: true, posFrames: 0, startUs: 5_000_000 },
  // 파일 변환(엔진이 하는 일): 품질 경고가 있는 파일
  engine_backing_convert_begin: 7,
  engine_backing_convert_push: { received: 3 },
  engine_backing_convert_open: { container: 'mp4', codec: 'aac', sampleRate: 44100, channels: 2, durationFrames: null, warning: 'he-aac' },
  engine_backing_convert_status: { state: 'finished', progress: 1, frames: 1 },
  engine_backing_convert_finish: [1, 2, 3],
}

const HISTORY = [
  { id: 'sep-ok', original_filename: 'my-band-demo.mp3', status: 'completed', created_at: '2026-11-01T08:00:00.000Z', expires_at: '2999-01-01T00:00:00.000Z', vocals_url: 'http://x/v.ogg', drums_url: 'http://x/d.ogg' },
  { id: 'sep-wav', original_filename: 'old-take.mp3', status: 'completed', created_at: '2026-10-01T08:00:00.000Z', expires_at: '2999-01-01T00:00:00.000Z', vocals_url: 'http://x/v.wav' },
]

type State = Extract<ServerMessage, { type: 'backing-state' }>
const state = (seq: number, over: Partial<State> = {}): State => ({
  type: 'backing-state',
  seq,
  track: { trackId: TRACK_ID, title: 'my-band-demo.mp3', source: 'stems', stems: ['vocals', 'drums'], durationFrames: DURATION },
  transport: { playing: false, posFrames: 0, startUs: null, refPeerId: null },
  stemsOn: {},
  by: { clientId: 'me', nickname: BOB.nickname, action: 'load', at: 0 },
  ready: {},
  ...over,
})

function mockBackingApi(mock: MockBackend) {
  mock.api.on('GET /api/music/stem-history', (_call, route) => fulfillJson(route, 200, { success: true, separations: HISTORY }))
  mock.api.on(`POST ${BACKING_API}/from-stems`, (_call, route) => fulfillJson(route, 200, { success: true, trackId: TRACK_ID }))
  mock.api.on(`POST ${BACKING_API}/upload`, (_call, route) => fulfillJson(route, 200, { success: true, trackId: TRACK_ID }))
  mock.api.on(`GET ${BACKING_API}/${TRACK_ID}/urls`, (_call, route) =>
    fulfillJson(route, 200, {
      success: true,
      stems: ['vocals', 'drums'].map((name) => ({ name, url: 'data:application/octet-stream;base64,AAEC', bytes: 3 })),
    }),
  )
}

/** 데스크톱 앱 흉내로 방에 들어가 연주를 시작한다(자유참여 방) */
async function perform(page: Page, mock: MockBackend) {
  await installFakeTauri(page, ENGINE)
  mock.signaling.setRoom(ROCK_ROOM.id, { participants: [{ ...remote, isPerforming: true }] })
  mockBackingApi(mock)
  await mock.loginAs(BOB)
  await page.goto(`/rooms/${ROCK_ROOM.id}`)
  await expect(page.getByRole('heading', { level: 1, name: ROCK_ROOM.title })).toBeVisible()
  await page.getByRole('button', { name: '연주 참여하기' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /기타/ }).first().click()
  await expect.poll(() => mock.signaling.messages('start-performing').length).toBe(1)
}

const section = (page: Page) => page.getByRole('region', { name: '음원', exact: true })

test.describe('음원 함께 재생 (가짜 Tauri)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 })
  })

  test('기록에서 고른다 → 받아서 싣고 준비를 알린다 → 재생 → 답이 없는 조작은 전달되지 않았다고 알린다', async ({ page, mock }) => {
    await perform(page, mock)
    const backing = section(page)
    await expect(backing).toHaveAttribute('data-status', 'empty')

    // 고르기: 두 번 누르면 곡이 들어간다(열기 → 기록 누르기)
    await backing.getByRole('button', { name: '음원 고르기' }).click()
    const dialog = page.getByRole('dialog', { name: '음원 고르기' })
    await expect(dialog.getByText(/헤드폰으로 들으세요/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: /old-take/ })).toBeDisabled() // 예전 WAV 기록
    await dialog.getByRole('button', { name: /my-band-demo/ }).click()
    await expect(dialog).toHaveCount(0)
    expect(mock.api.callsTo('POST', `${BACKING_API}/from-stems`).map((c) => c.body)).toEqual([{ separationId: 'sep-ok' }])

    // 서버가 곡을 알린다 → 받아서 엔진에 싣고 준비를 알린다
    mock.signaling.pushToRoom(ROCK_ROOM.id, state(1))
    await expect.poll(() => mock.signaling.messages('backing-ready').map((m) => m.status)).toContain('ready')
    expect((await tauriCalls(page)).filter((c) => c.startsWith('engine_backing_'))).toEqual(
      expect.arrayContaining(['engine_backing_begin', 'engine_backing_load_stem', 'engine_backing_commit']),
    )
    await setTauriResponse(page, 'engine_stats', { ...stats, backing: backingStats('ready', 0) })
    await expect(backing).toHaveAttribute('data-status', 'ready')
    await expect(backing.getByTestId('backing-time')).toHaveText('0:00 / 4:05')

    // 준비: 상대는 준비, 나는 아직 서버 답을 못 받았다
    mock.signaling.pushToRoom(ROCK_ROOM.id, { type: 'backing-ready-state', trackId: TRACK_ID, ready: { [remote.oderId]: 'ready' } })
    await backing.getByRole('button', { name: '음원 자세히' }).click()
    await expect(backing.getByTestId('backing-ready')).toContainText('준비 1/2')

    // 재생: 엔진이 계산한 값으로 조작을 보내고, 서버가 돌려준 계획으로 재생 중이 된다
    await backing.getByRole('button', { name: '음원 재생 (모두에게)' }).click()
    await expect.poll(() => mock.signaling.messages('backing-control').map((m) => [m.op, m.playing, m.startUs])).toEqual([['transport', true, 5_000_000]])
    mock.signaling.pushToRoom(
      ROCK_ROOM.id,
      state(2, {
        transport: { playing: true, posFrames: 0, startUs: 5_000_000, refPeerId: remote.oderId },
        by: { clientId: remote.oderId, nickname: remote.nickname, action: 'play', at: 0 },
        ready: { [remote.oderId]: 'ready' },
      }),
    )
    await setTauriResponse(page, 'engine_stats', { ...stats, backing: backingStats('playing', 83) })
    await expect(backing).toHaveAttribute('data-status', 'playing')
    await expect(backing.getByTestId('backing-time')).toHaveText('1:23 / 4:05')
    await expect(backing.getByTestId('backing-by')).toHaveText(`${remote.nickname}님이 재생함`)
    expect((await tauriCallArgs(page, 'engine_set_backing_transport')).length).toBeGreaterThan(0)

    // 일시정지를 눌렀는데 서버 답이 없다 → 3초 뒤 안내, 닫으면 사라진다
    await setTauriResponse(page, 'engine_plan_backing_transport', { playing: false, posFrames: 83 * RATE, startUs: null })
    await backing.getByRole('button', { name: '음원 일시정지 (모두에게)' }).click()
    await expect(backing.getByRole('alert')).toContainText('조작이 전달되지 않았습니다', { timeout: 10_000 })
    await backing.getByRole('button', { name: '닫기' }).click()
    await expect(backing.getByRole('alert')).toHaveCount(0)

    // 내 음량은 엔진에만(서버로 가지 않는다)
    await backing.getByRole('slider', { name: '음원 크기 (나만)' }).fill('0.5')
    await expect.poll(async () => (await tauriCallArgs(page, 'engine_set_backing_gain')).at(-1)).toMatchObject({ gain: 0.5, muted: false })
  })

  test('파일 올리기: 품질 경고(HE-AAC)를 묻고, 올리지 않으면 그치고, 그대로 올리면 서버에 올린다', async ({ page, mock }) => {
    await perform(page, mock)
    const backing = section(page)
    const file = { name: 'shuffle.m4a', mimeType: 'audio/mp4', buffer: Buffer.from([1, 2, 3]) }
    const pick = async () => {
      await backing.getByRole('button', { name: '음원 고르기' }).click()
      await page.getByRole('tab', { name: '파일 올리기' }).click()
      await page.getByTestId('backing-file').setInputFiles(file)
      return page.getByRole('alertdialog', { name: '음질 확인' })
    }

    let ask = await pick()
    await expect(ask).toContainText('HE-AAC')
    await expect(backing).toHaveAttribute('data-status', 'converting')
    await ask.getByRole('button', { name: '올리지 않기' }).click()
    await expect(ask).toHaveCount(0)
    await expect(backing).toHaveAttribute('data-status', 'empty')
    expect(mock.api.callsTo('POST', `${BACKING_API}/upload`)).toHaveLength(0)
    expect(await tauriCalls(page)).toContain('engine_backing_convert_cancel')
    await page.getByRole('dialog', { name: '음원 고르기' }).getByRole('button', { name: '닫기' }).click()

    ask = await pick()
    await ask.getByRole('button', { name: '그대로 올리기' }).click()
    await expect.poll(() => mock.api.callsTo('POST', `${BACKING_API}/upload`).length).toBe(1)
    await expect(page.getByRole('dialog', { name: '음원 고르기' })).toHaveCount(0) // 올렸으면 닫힌다
    expect(await tauriCalls(page)).toContain('engine_backing_convert_start')
  })

  test('관람 중(연주 전)에는 음원 칸이 없다', async ({ page, mock }) => {
    await installFakeTauri(page, ENGINE)
    mock.signaling.setRoom(ROCK_ROOM.id, { participants: [remote] })
    await mock.loginAs(BOB)
    await page.goto(`/rooms/${ROCK_ROOM.id}`)
    await expect(page.getByRole('button', { name: '연주 참여하기' })).toBeVisible()
    await expect(section(page)).toHaveCount(0)
  })
})

test.describe('음원 칸 모양 (미리보기)', () => {
  // 기준 이미지: 설계 크기(960×600)의 다크, 주요 상태는 라이트와 좁은 창(800×450)도
  const SHOTS: { name: string; query: string; width?: number; height?: number; open?: 'panel' | 'picker' | 'tracks' }[] = [
    { name: 'backing-empty-dark', query: 'backing=empty&theme=dark' },
    { name: 'backing-picker-dark', query: 'backing=empty&theme=dark', open: 'picker' },
    { name: 'backing-picker-light', query: 'backing=ready&theme=light', open: 'picker' },
    { name: 'backing-converting-dark', query: 'backing=converting&theme=dark' },
    { name: 'backing-confirm-light', query: 'backing=confirm&theme=light', open: 'picker' },
    { name: 'backing-ready-dark', query: 'backing=ready&theme=dark', open: 'panel' },
    { name: 'backing-ready-light', query: 'backing=ready&theme=light', open: 'panel' },
    { name: 'backing-playing-dark', query: 'backing=playing&theme=dark', open: 'panel' },
    { name: 'backing-playing-light', query: 'backing=playing&theme=light', open: 'panel' },
    { name: 'backing-playing-dark-800x450', query: 'backing=playing&theme=dark', width: 800, height: 450 },
    { name: 'backing-replacing-dark', query: 'backing=replacing&theme=dark', open: 'panel' },
    { name: 'backing-tracks-dark', query: 'backing=playing&theme=dark', open: 'tracks' },
    { name: 'backing-unsynced-dark', query: 'backing=unsynced&theme=dark', open: 'panel' },
    { name: 'backing-error-dark', query: 'backing=error&theme=dark' },
    { name: 'backing-error-light', query: 'backing=error&theme=light' },
  ]
  for (const shot of SHOTS) {
    test(`기준 이미지: ${shot.name}`, async ({ page }) => {
      await page.setViewportSize({ width: shot.width ?? 960, height: shot.height ?? 600 })
      await page.goto(`/dev/room?view=performer&${shot.query}`)
      const backing = section(page)
      await expect(backing).toBeVisible()
      await expect(page.getByRole('button', { name: /녹음/ }).last()).toBeVisible()
      // 굵은 글자가 글꼴 조각이 오기 전의 모양으로 남는 회차가 있다 — 조작하기 전에 다 받은 글꼴로 다시 배치한다(#382 리뷰 L4)
      await page.evaluate(() => document.fonts.ready)
      await page.waitForLoadState('networkidle')
      await relayout(page)
      if (shot.open === 'picker') {
        await backing.getByRole('button', { name: /음원 고르기|확인/ }).or(backing.getByRole('button', { name: '음원 자세히' })).first().click()
        if (await backing.getByRole('button', { name: '바꾸기' }).count()) await backing.getByRole('button', { name: '바꾸기' }).click()
        await expect(page.getByRole('dialog', { name: '음원 고르기' })).toBeVisible()
      } else if (shot.open) {
        await backing.getByRole('button', { name: '음원 자세히' }).click()
        // 준비를 알리지 않은 연주자는 5초 뒤 "앱 업데이트 필요"로 바뀐다 — 바뀐 뒤의 모습을 찍는다
        if (shot.query.includes('backing=ready')) await expect(backing.getByTestId('backing-ready')).toContainText('앱 업데이트 필요', { timeout: 10_000 })
        if (shot.open === 'tracks') {
          await backing.getByRole('button', { name: '트랙' }).click()
          await expect(page.getByRole('dialog', { name: '음원 트랙' })).toBeVisible()
        }
      }
      await page.mouse.move(0, 0)
      await page.evaluate(() => document.fonts.ready)
      await page.waitForLoadState('networkidle')
      await expect(page).toHaveScreenshot(`${shot.name}.png`, { maxDiffPixelRatio: 0.001 })
    })
  }

  const STATES = ['empty', 'converting', 'confirm', 'loading', 'ready', 'playing', 'unsynced', 'error', 'undelivered', 'left', 'replacing'] as const
  for (const theme of ['dark', 'light'] as const) {
    for (const size of [{ width: 960, height: 600 }, { width: 800, height: 450 }]) {
      test(`상태마다 왼쪽 칸이 가로로 넘치지 않고 창이 스크롤되지 않는다 (${theme}, ${size.width}×${size.height})`, async ({ page }) => {
        await page.setViewportSize(size)
        for (const kind of STATES) {
          await page.goto(`/dev/room?view=performer&backing=${kind}&theme=${theme}`)
          const backing = section(page)
          await expect(backing, kind).toBeVisible()
          if (await backing.getByRole('button', { name: '음원 자세히' }).count()) await backing.getByRole('button', { name: '음원 자세히' }).click()
          const overflow = await page.evaluate(() => {
            const side = document.querySelector('aside')!
            const root = document.documentElement
            return { side: side.scrollWidth - side.clientWidth, pageX: root.scrollWidth - root.clientWidth, pageY: root.scrollHeight - root.clientHeight }
          })
          expect(overflow, kind).toEqual({ side: 0, pageX: 0, pageY: 0 })
        }
      })
    }
  }

  test('위치 막대: Tab으로 들어오거나 수식키를 떼는 것은 이동이 아니고, 방향키로 값을 바꾸고 뗄 때만 이동한다 (#327 리뷰 H1)', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 })
    await page.goto('/dev/room?view=performer&backing=ready')
    const backing = section(page)
    const expand = backing.getByRole('button', { name: '음원 자세히' })
    await expand.click()
    const bar = backing.getByRole('slider', { name: '재생 위치 (모두에게)' })
    const by = backing.getByTestId('backing-by')
    await expect(by).toHaveText('서연님이 곡을 넣음')
    await expand.focus()
    await page.keyboard.press('Tab')
    await expect(bar).toBeFocused()
    await page.keyboard.press('Shift')
    await page.keyboard.press('Home') // 이미 처음이다 — 값이 그대로면 보내지 않는다
    await expect(by).toHaveText('서연님이 곡을 넣음')
    await page.keyboard.press('ArrowRight')
    await expect(by).toHaveText('내가 위치를 옮김')
    await expect(backing.getByTestId('backing-time')).toHaveText('0:01 / 4:05')
    // 끌어서 놓기: 손잡이를 잡고 막대 밖(아래)에서 놓아도 이동한다
    const box = (await bar.boundingBox())!
    await page.mouse.move(box.x + 4, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
    await page.mouse.move(box.x + box.width / 2, box.y + 80, { steps: 2 })
    await page.mouse.up()
    await expect(backing.getByTestId('backing-time')).not.toHaveText('0:01 / 4:05')
  })

  test('미리보기에서 누르면 따라 바뀐다: 재생 → 일시정지, 트랙 켜기, 내리기', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 })
    await page.goto('/dev/room?view=performer&backing=ready')
    const backing = section(page)
    await backing.getByRole('button', { name: '음원 재생 (모두에게)' }).click()
    await expect(backing).toHaveAttribute('data-status', 'playing')
    await backing.getByRole('button', { name: '음원 자세히' }).click()
    await expect(backing.getByTestId('backing-by')).toHaveText('내가 재생함')
    await backing.getByRole('button', { name: '트랙' }).click()
    const tracks = page.getByRole('dialog', { name: '음원 트랙' })
    await expect(tracks.getByRole('switch', { name: '보컬' })).not.toBeChecked()
    await tracks.getByRole('switch', { name: '보컬' }).check()
    await expect(tracks.getByRole('slider', { name: '보컬 크기 (나만)' })).toBeEnabled()
    await tracks.getByRole('button', { name: '닫기' }).click()
    await backing.getByRole('button', { name: '내리기' }).click()
    await expect(backing).toHaveAttribute('data-status', 'empty')
    await expect(backing.getByRole('button', { name: '음원 고르기' })).toBeVisible()
  })
})
