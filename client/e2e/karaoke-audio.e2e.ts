/**
 * 노래방의 소리 엔진(Tone.js)은 소리가 처음 필요할 때 받는다 (P2-41 ①②) — chromium·webkit·webkit-iphone.
 *
 * Tone.js는 import되는 순간 AudioContext와 Worker를 만든다. 화면과 같은 묶음에 있던 때에는
 * - Web Audio가 없는 브라우저(Windows용 Playwright WebKit)에서 `/karaoke`가 `param must be an AudioParam`으로 통째로 멈췄고
 * - 소리를 쓰지 않는 미리보기도 열자마자 오디오 컨텍스트를 열었다(Linux WebKit에서 페이지가 닫히던 시험이 여는 화면).
 * 여기서는 ① 화면을 여는 것만으로는 오디오 컨텍스트·Worker를 만들지 않는지 ② Web Audio가 없어도 화면이 뜨고 이유를 알리는지
 * ③ Web Audio가 있으면 기록에서 불러와 재생까지 되는지(chromium만 — WebKit에서 Tone.js를 실제로 받는 시험은 아래 이유로 돌리지 않는다)를 본다.
 * 실제 Safari·iPhone의 소리는 [사람] 확인이다.
 * 기록을 열거나 파일을 고르면 소리 엔진을 미리 받는다 — 그 뒤의 누르기가 누르는 순간에 오디오 컨텍스트를 깨울 수 있게(Safari, #358 리뷰 M1).
 * Playwright의 브라우저는 자동재생 제한을 걸지 않아 그 규칙 자체는 여기서 보지 못한다(단위 시험 players.lazy가 순서를 본다).
 */
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import { ALICE, STEM_HISTORY } from './fixtures'
import { appNotices } from './screens'
import { expect, test } from './test'

const UNSUPPORTED = '이 브라우저에서는 소리를 재생할 수 없습니다(Web Audio 미지원). 다른 브라우저에서 열어 주세요.'
const STEM_AUDIO = fileURLToPath(new URL('../src/features/demo-karaoke/__fixtures__/stem-0.5s.ogg', import.meta.url))

/** 페이지가 만든 AudioContext·Worker를 센다(문서가 뜨기 전에 건다) */
async function countAudio(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    const made: string[] = []
    w.__audioMade = made
    for (const name of ['AudioContext', 'webkitAudioContext', 'OfflineAudioContext', 'Worker']) {
      const Original = w[name] as (new (...args: unknown[]) => object) | undefined
      if (!Original) continue
      w[name] = new Proxy(Original, {
        construct(target, args, newTarget) {
          made.push(name)
          return Reflect.construct(target, args, newTarget === w[name] ? target : newTarget)
        },
      })
    }
  })
  return () => page.evaluate(() => (window as unknown as { __audioMade: string[] }).__audioMade)
}

/** Web Audio가 없는 브라우저를 흉내 낸다(이미 없는 Windows WebKit에서는 그대로) */
const removeWebAudio = (page: Page) =>
  page.addInitScript(() => {
    for (const name of ['AudioContext', 'webkitAudioContext', 'OfflineAudioContext', 'webkitOfflineAudioContext']) delete (window as unknown as Record<string, unknown>)[name]
  })

const hasWebAudio = (page: Page) => page.evaluate(() => 'AudioContext' in window || 'webkitAudioContext' in window)
const history = (page: Page) => page.getByRole('region', { name: '분리 히스토리' })
const player = (page: Page) => page.getByRole('region', { name: '플레이어' })

async function serveStemAudio(page: Page) {
  await page.route('**/storage/v1/object/public/audio-stems/**', (route) =>
    route.fulfill({ status: 200, contentType: 'audio/ogg', headers: { 'Access-Control-Allow-Origin': '*' }, path: STEM_AUDIO }),
  )
}

async function loadFirstFromHistory(page: Page) {
  await page.getByRole('button', { name: '이전 분리 결과 보기' }).click()
  await history(page).getByRole('listitem').first().getByRole('button', { name: '불러오기' }).click()
}

test('/karaoke를 열고 탭을 오가도 오디오 컨텍스트·Worker를 만들지 않는다 — 화면은 두 탭 모두 뜬다', async ({ page }) => {
  const made = await countAudio(page)
  await page.goto('/karaoke')
  await expect(page.getByRole('heading', { level: 1, name: '노래방 (데모)' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'MP3 파일 업로드' })).toBeVisible()
  // Web Audio가 있는 브라우저에서는 주의가 없다(없는 Windows WebKit에서는 뜬다 — 아래 시험)
  await expect(page.getByText(UNSUPPORTED)).toHaveCount((await hasWebAudio(page)) ? 0 : 1)

  await page.getByRole('tab', { name: '가상음악' }).click()
  await expect(page.getByRole('region', { name: '악보 및 플레이어' })).toBeVisible()
  await page.getByRole('tab', { name: '음악재생 방' }).click()
  await expect(page.getByRole('region', { name: 'MP3 파일 업로드' })).toBeVisible()
  expect(await made()).toEqual([])
})

test('소리를 쓰지 않는 미리보기(/dev/shell?screen=karaoke)도 오디오 컨텍스트·Worker를 만들지 않는다', async ({ page }) => {
  const made = await countAudio(page)
  await page.goto('/dev/shell?screen=karaoke&user=member')
  await expect(page.getByRole('button', { name: '이전 분리 결과 보기' })).toBeVisible()
  await page.getByRole('tab', { name: '가상음악' }).click()
  await expect(page.getByRole('region', { name: '악보 및 플레이어' })).toBeVisible()
  expect(await made()).toEqual([])
})

test('Web Audio가 없는 브라우저: 화면은 뜨고 소리를 낼 수 없다고 알린다 — 기록을 불러오면 이유를 말하고 화면은 그대로다', async ({ page, mock, consoleErrors }) => {
  // 플레이어가 거절한 이유를 기록으로 남긴다(화면 오류가 아니다)
  consoleErrors.allow(/Failed to load from history: AudioUnsupportedError/)
  await removeWebAudio(page)
  await serveStemAudio(page)
  await mock.loginAs(ALICE)
  await page.goto('/karaoke')
  await expect(page.getByRole('heading', { level: 1, name: '노래방 (데모)' })).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: UNSUPPORTED })).toBeVisible()

  await loadFirstFromHistory(page)
  await expect(appNotices(page, 'bad')).toContainText(UNSUPPORTED)
  // 화면은 살아 있다: 제목·올리기·기록 버튼이 그대로이고 다른 탭으로 옮겨진다
  await expect(page.getByRole('region', { name: 'MP3 파일 업로드' })).toBeVisible()
  await expect(page.getByRole('button', { name: '이전 분리 결과 보기' })).toBeEnabled()

  // 분리는 이용 횟수를 쓰는데 재생이 안 된다 — 먼저 묻고, 취소하면 서버에 보내지 않는다(#358 리뷰 L5)
  let separations = 0
  await page.route('**/api/music/separate-stems', (route) => {
    separations += 1
    return route.abort()
  })
  await page.getByLabel('MP3 파일', { exact: true }).setInputFiles({ name: 'new-song.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('ID3-e2e-mp3') })
  await page.getByRole('button', { name: '업로드 및 분리' }).click()
  const ask = page.getByRole('dialog', { name: '이 브라우저에서는 재생할 수 없습니다' })
  await expect(ask).toContainText('내려받을 수만 있고')
  await ask.getByRole('button', { name: '취소' }).click()
  await expect(ask).toHaveCount(0)
  await expect(page.getByRole('button', { name: '업로드 및 분리' })).toBeEnabled()
  expect(separations).toBe(0)
  await page.getByRole('tab', { name: '가상음악' }).click()
  await expect(page.getByRole('region', { name: '악보 및 플레이어' })).toBeVisible()
})

test('Web Audio가 있는 브라우저: 기록에서 불러올 때 소리 엔진을 받아 스템을 올리고 재생·일시정지·정지가 된다', async ({ page, mock, browserName }) => {
  // WebKit에서는 돌리지 않는다. Windows용 Playwright WebKit에는 Web Audio가 없고(e2e/README), CI(Linux)의 WebKit은 Tone.js를 받은 직후
  // (Tone이 AudioContext를 여는 자리) 페이지가 가끔 멈춘다: CI 실행 51652680150에서 webkit이 두 번 다(재시도 포함) Tone.js 버전 안내를 찍은 뒤
  // page.evaluate에 12초 동안 답하지 않았다(같은 실행의 webkit-iphone과 앞 실행 51641400352의 webkit·webkit-iphone은 통과).
  // #285의 "노래방 조각을 받은 직후 페이지가 닫힘"과 같은 모양이다 — 브라우저 안의 일이라 앱에서 고칠 수 없고, 실제 Safari는 [사람] 확인(HUMAN-CHECKS E7)
  test.skip(browserName === 'webkit', 'Playwright WebKit: Windows에는 Web Audio가 없고 Linux(CI)는 Tone.js가 AudioContext를 열 때 페이지가 가끔 멈춘다')
  const made = await countAudio(page)
  await serveStemAudio(page)
  await mock.loginAs(ALICE)
  await page.goto('/karaoke')
  await expect(page.getByRole('button', { name: '이전 분리 결과 보기' })).toBeVisible()
  expect(await made()).toEqual([])

  // 기록을 열면 소리 엔진을 미리 받는다(불러오기를 누르기 전에 컨텍스트가 생긴다)
  await page.getByRole('button', { name: '이전 분리 결과 보기' }).click()
  await expect.poll(made).toContain('AudioContext')
  await expect.poll(made).toContain('Worker')
  await history(page).getByRole('listitem').first().getByRole('button', { name: '불러오기' }).click()
  await expect(page.getByRole('status')).toHaveText(`"${STEM_HISTORY[0].original_filename}" 불러오기 완료`)
  await expect(page.getByRole('region', { name: '세션 선택' }).getByRole('switch')).toHaveCount(4)

  const play = player(page).getByRole('button', { name: '재생', exact: true })
  const pause = player(page).getByRole('button', { name: '일시정지' })
  const stop = player(page).getByRole('button', { name: '정지', exact: true })
  await play.click()
  await expect(pause).toBeEnabled()
  await pause.click()
  await expect(play).toBeEnabled()
  await stop.click()
  await expect(stop).toBeDisabled()
})
