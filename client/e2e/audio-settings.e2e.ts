/**
 * 오디오 설정과 그 둘레(앱 업데이트 알림·에코 측정) — UI 개편 3단계 d.
 * 시각 기준은 미리보기(/dev/shell — 엔진 없이 가짜 값으로 그린다)로 찍는다. 데스크톱 앱 창 크기(800×600, 960×600)와 휴대폰 390×780,
 * 다크·라이트. 기준 갱신 방법은 visual.e2e.ts 머리말과 같다.
 * 실제 화면에서의 동작(가짜 Tauri로 장치·드라이버·기본 장치 대체·지연 로딩)은 device-fallback·device-settings-per-pc·driver-support·
 * lazy-settings·ui-modal 스펙이 본다.
 */
import type { Locator, Page } from '@playwright/test'
import type { DeviceInfo, EngineStats, LoopbackReport } from '../src/native/engineApi'
import { installFakeTauri, tauriCallArgs, tauriCalls } from './mocks/tauri'
import { relayout } from './relayout'
import { expect, test } from './test'
import { engineStatsFixture } from '../src/native/testing/engineStats'

const APP_SIZES = { '800': { width: 800, height: 600 }, '960': { width: 960, height: 600 } } as const
const PHONE = { width: 390, height: 780 }
/** 절 하나를 통째로 찍을 때 — 절이 창보다 길면 붙어 있는 머리글이 그 위에 찍힌다 */
const TALL = { width: 800, height: 1400 }
const THEMES = ['dark', 'light'] as const
const SHOT = { maxDiffPixelRatio: 0.001 } as const

const preview = (page: Page) => page.getByTestId('shell-preview')
const dialog = (page: Page) => page.getByRole('dialog', { name: '오디오 설정' })
const section = (scope: Page | Locator, name: string) => scope.getByRole('region', { name })
const latency = (page: Page) => page.locator('#latency-measure')

async function open(page: Page, query: string) {
  await page.goto(`/dev/shell?${query}`)
  await expect(preview(page).getByTestId('app-header')).toBeVisible()
  await page.mouse.move(0, 0)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForLoadState('networkidle')
  await relayout(page)
}

/** 가로로 넘치는 것이 없다 */
async function expectNoSidewaysScroll(scope: Locator, what: string) {
  const overflow = await scope.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow, `${what}: 가로 넘침`).toBeLessThanOrEqual(0)
}

test.describe('시각 기준', () => {
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'chromium', '시각 기준 이미지는 chromium만'))

  for (const theme of THEMES) {
    for (const [size, viewport] of Object.entries(APP_SIZES)) {
      test(`설정 화면 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await open(page, `screen=audio-settings&audio=ready&update=up-to-date&theme=${theme}`)
        await expect(page.getByRole('heading', { level: 1, name: '오디오 설정' })).toBeVisible()
        await expect(page).toHaveScreenshot(`page-${theme}-${size}.png`, { ...SHOT, fullPage: true })
      })

      test(`오디오 설정 창 (${theme}, ${size})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await open(page, `dialog=audio-settings&audio=ready&theme=${theme}`)
        await expect(dialog(page)).toBeVisible()
        await expect(page).toHaveScreenshot(`dialog-${theme}-${size}.png`, SHOT)
      })
    }

    test(`창: 저장된 장치가 없음 · 장치 검색 실패 · 찾는 중 (${theme})`, async ({ page }) => {
      await page.setViewportSize(APP_SIZES['800'])
      await open(page, `dialog=audio-settings&audio=device-missing&theme=${theme}`)
      await expect(page.getByTestId('driver-notice')).toBeVisible()
      await expect(page).toHaveScreenshot(`dialog-device-missing-${theme}.png`, SHOT)
      await open(page, `dialog=audio-settings&audio=error&theme=${theme}`)
      await expect(dialog(page).getByRole('alert')).toBeVisible()
      await expect(dialog(page)).toHaveScreenshot(`dialog-error-${theme}.png`, SHOT)
      // 고리는 도는 중이라 멈춘 모습으로 찍는다
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await open(page, `dialog=audio-settings&audio=loading&theme=${theme}`)
      await expect(dialog(page).getByRole('status')).toHaveText('오디오 장치를 검색하는 중...')
      await expect(dialog(page)).toHaveScreenshot(`dialog-loading-${theme}.png`, SHOT)
    })

    test(`테스트 모니터 · 지연 측정 중 · 결과 (${theme})`, async ({ page }) => {
      await page.setViewportSize(TALL)
      await open(page, `screen=audio-settings&audio=measuring&theme=${theme}`)
      await expect(section(page, '테스트 모니터').getByRole('meter', { name: '출력 레벨' })).toHaveAttribute('aria-valuenow', '95')
      await expect(section(page, '테스트 모니터')).toHaveScreenshot(`test-monitor-${theme}.png`, SHOT)
      await expect(latency(page).getByRole('status')).toHaveText('측정하고 있습니다. 출력에서 짧은 소리가 납니다.')
      await expect(latency(page)).toHaveScreenshot(`measuring-${theme}.png`, SHOT)
      await open(page, `screen=audio-settings&audio=measured&theme=${theme}`)
      await expect(latency(page).getByTestId('measure-verdict')).toBeVisible()
      await expect(latency(page)).toHaveScreenshot(`measured-${theme}.png`, SHOT)
      await open(page, `screen=audio-settings&audio=unstable&theme=${theme}`)
      await expect(latency(page).getByTestId('measure-verdict')).toHaveAttribute('data-verdict', 'unstable')
      await expect(latency(page)).toHaveScreenshot(`measured-unstable-${theme}.png`, SHOT)
    })

    test(`합주 중: 피어별 지터 버퍼 · 스레드 정책 결과 (${theme})`, async ({ page }) => {
      await page.setViewportSize(APP_SIZES['800'])
      await open(page, `screen=audio-settings&audio=in-room&theme=${theme}`)
      await expect(section(page, '지터 버퍼')).toHaveScreenshot(`jitter-in-room-${theme}.png`, SHOT)
      await expect(section(page, '고급')).toHaveScreenshot(`advanced-in-room-${theme}.png`, SHOT)
    })

    test(`앱 업데이트 알림 (${theme})`, async ({ page }) => {
      await page.setViewportSize(APP_SIZES['800'])
      await open(page, `screen=rooms&update=available&theme=${theme}`)
      await expect(page.getByTestId('update-notice')).toHaveScreenshot(`update-available-${theme}.png`, SHOT)
      await open(page, `screen=rooms&update=deferred&theme=${theme}`)
      await expect(page.getByTestId('update-notice')).toHaveScreenshot(`update-deferred-${theme}.png`, SHOT)
      await open(page, `screen=rooms&update=downloading&theme=${theme}`)
      await expect(page.getByTestId('update-notice')).toHaveScreenshot(`update-downloading-${theme}.png`, SHOT)
    })

    test(`웹: 앱 전용 안내 — 창과 화면 (${theme}, phone)`, async ({ page }) => {
      await page.setViewportSize(PHONE)
      await open(page, `dialog=audio-settings&audio=web&theme=${theme}`)
      await expect(dialog(page).getByRole('heading', { name: '데스크톱 앱 전용 기능' })).toBeVisible()
      await expect(page).toHaveScreenshot(`web-dialog-${theme}-phone.png`, SHOT)
      await open(page, `screen=audio-settings&audio=web&theme=${theme}`)
      await expect(page).toHaveScreenshot(`web-page-${theme}-phone.png`, { ...SHOT, fullPage: true })
    })

    test(`에코 측정 대화상자: 결과 (${theme})`, async ({ page }) => {
      await page.setViewportSize(APP_SIZES['800'])
      await open(page, `dialog=echo&echo=measured&theme=${theme}`)
      await expect(page.getByRole('dialog', { name: '에코 측정 — 도윤' })).toHaveScreenshot(`echo-measured-${theme}.png`, SHOT)
    })
  }
})

test.describe('배치', () => {
  // 장치를 못 찾아도 앱 업데이트를 손으로 확인할 수 있어야 한다(PR #279 리뷰 M-1). 창에는 덧붙는 절이 없다
  for (const audio of ['error', 'loading'] as const) {
    test(`설정 화면(${audio}): 오디오 설정 아래에 앱 업데이트 절이 그대로 있다`, async ({ page }) => {
      await page.setViewportSize(APP_SIZES['800'])
      await open(page, `screen=audio-settings&audio=${audio}&update=up-to-date`)
      const update = section(preview(page), '앱 업데이트')
      await expect(update.getByRole('button', { name: '업데이트 확인' })).toBeVisible()
      await update.getByRole('button', { name: '업데이트 확인' }).click({ trial: true })
      await expect(preview(page).getByRole('combobox')).toHaveCount(0)
    })
  }

  for (const [size, viewport] of Object.entries(APP_SIZES)) {
    test(`창 ${size}: 스크롤은 본문 한 곳에서만 일어나고 아래 줄(완료)은 늘 보인다`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await open(page, 'dialog=audio-settings&audio=measured')
      const panel = dialog(page)
      const box = (await panel.boundingBox())!
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
      await expectNoSidewaysScroll(panel, '창')
      // 창 안에서 세로로 스크롤되는 것은 본문 하나뿐이다(겹친 스크롤 없음)
      const scrollers = await panel.evaluate((el) =>
        [el, ...Array.from(el.querySelectorAll('*'))].filter((n) => /auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1).length,
      )
      expect(scrollers).toBe(1)

      const done = panel.getByRole('button', { name: '완료' })
      await expect(done).toBeInViewport({ ratio: 1 })
      // 맨 아래 절까지 실제로 굴려 내려가도 아래 줄은 그 자리다
      await section(panel, '프리셋').hover()
      await page.mouse.wheel(0, 20_000)
      await expect(section(panel, '진단 내보내기').getByRole('button', { name: '진단 내보내기' })).toBeInViewport({ ratio: 1 })
      await expect(done).toBeInViewport({ ratio: 1 })
      await done.click({ trial: true })
    })

    test(`화면 ${size}: 화면 전체가 스크롤되고 안쪽에 따로 스크롤되는 곳이 없다`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await open(page, 'screen=audio-settings&audio=measured&update=available')
      await expectNoSidewaysScroll(page.locator('html'), '화면')
      const inner = await preview(page).evaluate(
        (el) => Array.from(el.querySelectorAll('*')).filter((n) => /auto|scroll/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight + 1).length,
      )
      expect(inner).toBe(0)
      // 이름 칸과 조작 칸이 나란히 놓인다(이름이 조작 위로 올라가지 않는다)
      const label = await section(page, '입력').getByText('드라이버', { exact: true }).boundingBox()
      const control = await page.locator('#input-driver').boundingBox()
      expect(label!.x + label!.width).toBeLessThanOrEqual(control!.x)
      expect(Math.abs(label!.y + label!.height / 2 - (control!.y + control!.height / 2))).toBeLessThanOrEqual(2)
    })
  }

  test('"지연 측정" 절로 굴리면 제목이 본문 위쪽에 가리지 않고 보인다', async ({ page }) => {
    await page.setViewportSize(APP_SIZES['800'])
    await open(page, 'dialog=audio-settings&audio=ready')
    await latency(page).evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await expect(latency(page).getByRole('heading', { name: '지연 측정 (하드웨어 루프백)' })).toBeInViewport({ ratio: 1 })
  })

  test('앱 업데이트 알림은 창 폭 안에 가운데로 뜨고, 좁으면 줄을 바꾼다. 차지한 높이는 아래 여백으로 알린다', async ({ page }) => {
    for (const viewport of [APP_SIZES['800'], PHONE]) {
      await page.setViewportSize(viewport)
      await open(page, 'screen=rooms&update=deferred')
      const box = (await page.getByTestId('update-notice').boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(16)
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width - 16)
      expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(1)
      expect(Math.round(viewport.height - (box.y + box.height))).toBe(24)
      await page.getByTestId('update-notice').getByRole('button', { name: '나중에' }).click({ trial: true })
    }
  })

  test('휴대폰: 설정 화면이 한 단으로 접히고 가로로 넘치지 않는다', async ({ page }) => {
    await page.setViewportSize(PHONE)
    await open(page, 'screen=audio-settings&audio=measured&update=available')
    await expectNoSidewaysScroll(page.locator('html'), '화면')
    // 좁으면 이름이 조작 위로 올라간다
    const label = await section(page, '입력').getByText('드라이버', { exact: true }).boundingBox()
    const control = await page.locator('#input-driver').boundingBox()
    expect(label!.y + label!.height).toBeLessThanOrEqual(control!.y)
  })
})

test.describe('접근성', () => {
  test('Tab으로 위에서 아래로 차례대로 옮겨 가고, 포커스가 보인다', async ({ page }) => {
    await page.setViewportSize(APP_SIZES['800'])
    await open(page, 'dialog=audio-settings&audio=ready')
    const names: string[] = []
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab')
      names.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent?.trim() ?? ''))
    }
    expect(names).toEqual([
      '닫기',
      '초저지연',
      '균형',
      '안정',
      'WASAPI 독점으로 바꾸기',
      '입력 드라이버',
      '입력 장치',
      '출력 드라이버',
      '출력 장치',
      '장치 새로고침',
      '장치 버퍼',
      '네트워크 프레임',
    ])
    const ring = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement!)
      return `${style.outlineStyle} ${style.boxShadow}`
    })
    expect(ring).not.toBe('none none')
  })

  test('고대비 모드: 레벨 막대의 클립 표시와 판정 점이 색 없이도 갈린다', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', '고대비 흉내는 chromium만')
    await page.setViewportSize(TALL)
    // 고대비 흉내의 시스템 색은 색 구성을 따른다 — 기준 이미지는 밝은 쪽으로 찍는다
    await page.emulateMedia({ forcedColors: 'active', colorScheme: 'light' })
    await open(page, 'screen=audio-settings&audio=measured')
    await expect(section(page, '테스트 모니터')).toHaveScreenshot('test-monitor-forced-colors.png', SHOT)
    await expect(latency(page)).toHaveScreenshot('measured-forced-colors.png', SHOT)
  })

  test('움직임 줄이기: 장치를 찾는 고리가 돌지 않는다', async ({ page }) => {
    await page.setViewportSize(APP_SIZES['800'])
    await open(page, 'dialog=audio-settings&audio=loading')
    const spinner = dialog(page).getByRole('status').locator('span').first()
    await expect(spinner).not.toHaveCSS('animation-name', 'none')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(spinner).toHaveCSS('animation-name', 'none')
  })
})

test.describe('실제 화면(가짜 Tauri): 누르면 엔진 커맨드로 이어진다', () => {
  const STATS: EngineStats = engineStatsFixture({ running: true, sampleRate: 48000, deviceBuffer: 128, inputLevel: 0.5, outputLevel: 0.95, xruns: 0, estLatencyMs: 10.3, resampler: null, peers: [] })
  const DEVICES: DeviceInfo[] = (['wasapiShared', 'wasapiExclusive'] as const).flatMap((driver) =>
    [true, false].map((isInput) => ({ id: `${driver}:${isInput ? 'in' : 'out'}`, name: 'Scarlett Solo USB', driver, isInput, isDefault: true, channels: 2, sampleRates: [48000] })),
  )
  const REPORT = {
    verdict: 'ok',
    message: '8회 중 8회 검출, 흩어짐 0.21ms.',
    runs: [],
    detectedRuns: 8,
    roundTripMs: 9.85,
    minMs: 9.75,
    maxMs: 9.96,
    stdDevMs: 0.07,
    sampleRate: 48000,
    inputBufferFrames: 128,
    outputBufferFrames: 128,
    bufferRoundTripMs: 5.33,
    driverInputLatencyMs: null,
    driverOutputLatencyMs: null,
    driverRoundTripMs: null,
    estLatencyMs: 10.33,
    offsetMs: 4.52,
    driverErrorMs: null,
    correctedEstLatencyMs: 14.85,
    backend: 'wasapiExclusive',
  } satisfies LoopbackReport

  test('설정 화면 800×600: 독점으로 바꾸기 → 테스트 시작(레벨·통계) → 지연 측정 → 진단 내보내기 → 테스트 끄기', async ({ page }) => {
    await page.setViewportSize(APP_SIZES['800'])
    await installFakeTauri(page, {
      engine_list_devices: DEVICES,
      engine_supported_drivers: ['wasapiShared', 'wasapiExclusive'],
      engine_stats: STATS,
      engine_measure_loopback: REPORT,
      diag_export: 'D:/diag/band-diag-e2e.zip',
    })
    await page.goto('/settings/audio')
    await expect(page.getByRole('heading', { level: 1, name: '오디오 설정' })).toBeVisible()

    // 공유 → 독점: 입력·출력이 같이 바뀌고 안내가 강조 없는 줄로 바뀐다
    await page.getByTestId('exclusive-hint').getByRole('button', { name: 'WASAPI 독점으로 바꾸기' }).click()
    await expect(page.locator('#input-driver')).toHaveValue('wasapiExclusive')
    await expect(page.locator('#output-driver')).toHaveValue('wasapiExclusive')
    await expect(page.getByTestId('exclusive-hint')).toContainText('WASAPI 독점 모드(권장)입니다.')
    await expect(page.getByTestId('exclusive-hint').getByRole('button')).toHaveCount(0)

    // 테스트 모니터: 바꾼 설정으로 시작하고, 레벨 막대와 통계가 엔진 값을 따른다
    const monitor = section(page, '테스트 모니터')
    await monitor.getByRole('button', { name: '테스트 시작' }).click()
    await expect(monitor.getByRole('button', { name: '테스트 중 (끄기)' })).toBeVisible()
    const started = (await tauriCallArgs(page, 'engine_test_start')) as { config: { inputDriver: string; outputDriver: string } }[]
    expect(started).toHaveLength(1)
    expect([started[0].config.inputDriver, started[0].config.outputDriver]).toEqual(['wasapiExclusive', 'wasapiExclusive'])
    await expect(monitor.getByRole('meter', { name: '입력 레벨' })).toHaveAttribute('aria-valuenow', '50')
    await expect(monitor.getByRole('meter', { name: '출력 레벨' })).toHaveAttribute('aria-valuenow', '95')
    await expect(monitor.getByText('로컬 처리 지연')).toBeVisible()

    // 지연 측정: 돌고 있는 테스트 엔진에서 고른 횟수로 재고 결과를 보인다
    await page.getByRole('combobox', { name: '반복' }).selectOption('5')
    await latency(page).getByRole('button', { name: '측정 실행' }).click()
    await expect(latency(page).getByTestId('measure-verdict')).toContainText('8회 중 8회 검출')
    expect(await tauriCallArgs(page, 'engine_measure_loopback')).toEqual([{ runs: 5 }])
    expect((await tauriCalls(page)).filter((c) => c === 'engine_test_start')).toHaveLength(1)
    await expect(latency(page).getByTestId('measure-metronome')).toContainText('메트로놈 클릭 보정에 적용됨(보정값 4.5ms')

    // 진단 내보내기
    const diag = section(page, '진단 내보내기')
    await diag.getByRole('button', { name: '진단 내보내기' }).click()
    await expect(diag.getByRole('status')).toContainText('band-diag-e2e.zip')
    expect((await tauriCalls(page)).filter((c) => c === 'diag_export')).toHaveLength(1)

    // 끄기: 레벨이 0으로 돌아가고 통계가 사라진다
    await monitor.getByRole('button', { name: '테스트 중 (끄기)' }).click()
    await expect(monitor.getByRole('button', { name: '테스트 시작' })).toBeVisible()
    expect((await tauriCalls(page)).filter((c) => c === 'engine_test_stop').length).toBeGreaterThanOrEqual(1)
    await expect(monitor.getByRole('meter', { name: '입력 레벨' })).toHaveAttribute('aria-valuenow', '0')
    await expect(monitor.getByText('로컬 처리 지연')).toHaveCount(0)
  })
})
