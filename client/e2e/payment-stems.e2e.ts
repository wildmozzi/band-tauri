import { fileURLToPath } from 'node:url'
import type { Locator, Page } from '@playwright/test'
import { ALICE, STEM_HISTORY } from './fixtures'
import { siteHeader } from './screens'
import { expect, test } from './test'

/** 마우스를 내렸다 올린다(진짜 누르기) */
async function press(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.up()
}

test.describe('결제', () => {
  test('결제 진입 → 승인 503 → 결제 확인 중 → 주문 조회로 완료', async ({ page, mock, consoleErrors }) => {
    // 승인 응답 503은 의도한 시나리오 (브라우저가 실패 응답을 콘솔에 남긴다)
    consoleErrors.allow(/status of 503.*\/api\/payment\/confirm/)

    const orderStatuses = ['processing', 'paid']
    mock.api.on('POST /api/payment/confirm', (_call, route) =>
      route.fulfill({
        status: 503,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
        body: JSON.stringify({ success: false, error: '결제 결과를 확인하지 못했습니다.' }),
      }),
    )
    mock.api.on('GET /api/payment/orders/*', (call, route) =>
      route.fulfill({
        status: 200,
        headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: { orderId: call.path.split('/').pop(), status: orderStatuses.shift() ?? 'paid' } }),
      }),
    )

    await mock.loginAs(ALICE)
    // 요금제 화면에서 진입 (직접 URL 진입은 아래 테스트)
    await page.goto('/pricing')
    await expect(siteHeader(page).getByText(ALICE.email, { exact: true })).toBeVisible()
    await press(page, page.getByRole('button', { name: 'Standard 시작하기' }))
    await expect(page).toHaveURL(/\/payment\?plan=standard$/)
    await expect(page.getByRole('heading', { name: '결제하기' })).toBeVisible()
    const pay = page.getByRole('button', { name: '₩2,900 결제하기' })
    await expect(pay).toBeDisabled()
    // 사용자가 누르는 글자(label)를 누른다 — 실제 체크박스는 보이지 않게 겹쳐 있다 (P3-12 ⑪)
    const agree = page.getByRole('checkbox', { name: '이용약관 및 개인정보처리방침에 동의합니다.' })
    await press(page, page.getByText('이용약관 및 개인정보처리방침에 동의합니다.'))
    await expect(agree).toBeChecked()
    await press(page, pay)

    // 토스 결제창(스텁) → successUrl → 승인 503 → 결제 확인 중
    await expect(page).toHaveURL(/\/payment\/success\?planType=standard&paymentKey=pk_e2e_test&orderId=order_e2e_standard_1&amount=2900/)
    await expect(page.getByRole('status')).toContainText('결제 확인 중')
    // 결과 미확정 상태는 새로고침 복원용으로 저장된다
    expect(await page.evaluate(() => localStorage.getItem('bandspace.payment.checking'))).toContain('order_e2e_standard_1')

    // 조회: processing → paid (폴링 2초 + 4초)
    await expect(page.getByRole('heading', { name: '결제가 완료되었습니다!' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByRole('main')).toContainText('요금제Standard 플랜')
    expect(await page.evaluate(() => localStorage.getItem('bandspace.payment.checking'))).toBeNull()

    // 서버 호출 순서와 본인 확인
    const order = mock.api.callsTo('POST', '/api/payment/orders')
    expect(order).toHaveLength(1)
    expect(order[0]).toMatchObject({ userId: ALICE.id, body: { planType: 'standard' } })
    const confirm = mock.api.callsTo('POST', '/api/payment/confirm')
    expect(confirm).toHaveLength(1)
    expect(confirm[0]).toMatchObject({
      userId: ALICE.id,
      body: { paymentKey: 'pk_e2e_test', orderId: 'order_e2e_standard_1', amount: 2900, planType: 'standard' },
    })
    expect(mock.api.callsTo('GET', '/api/payment/orders/*').map(c => c.path)).toEqual([
      '/api/payment/orders/order_e2e_standard_1',
      '/api/payment/orders/order_e2e_standard_1',
    ])
  })

  // P3-12 ⑩: 예전에는 세션 복원 전(user=null)에 Payment가 /auth로 보내고, Auth가 from 대신 '/'로 보내 결제 화면에 도달하지 못했다
  test('로그인 상태에서 결제 URL을 직접 열면 결제 화면이 보인다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.goto('/payment?plan=standard')
    await expect(page.getByRole('heading', { name: '결제하기' })).toBeVisible()
    await expect(siteHeader(page).getByText(ALICE.email, { exact: true })).toBeVisible()
    await expect(page).toHaveURL(/\/payment\?plan=standard$/)
  })
})

/** 가짜 스템 주소(fixtures/stems.ts의 Storage URL)에 진짜 0.5초 Ogg Opus를 준다 — 브라우저가 받아 디코딩한다 */
const STEM_AUDIO = fileURLToPath(new URL('../src/features/demo-karaoke/__fixtures__/stem-0.5s.ogg', import.meta.url))
async function serveStemAudio(page: Page) {
  const requested: string[] = []
  await page.route('**/storage/v1/object/public/audio-stems/**', (route) => {
    requested.push(new URL(route.request().url()).pathname.split('/audio-stems/')[1])
    return route.fulfill({ status: 200, contentType: 'audio/ogg', headers: { 'Access-Control-Allow-Origin': '*' }, path: STEM_AUDIO })
  })
  return requested
}
const history = (page: Page) => page.getByRole('region', { name: '분리 히스토리' })
const mixer = (page: Page) => page.getByRole('region', { name: '세션 선택' })
const player = (page: Page) => page.getByRole('region', { name: '플레이어' })
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }

test.describe('음원 분리', () => {
  test('로그인 사용자의 분리 히스토리를 보여 준다', async ({ page, mock }) => {
    await mock.loginAs(ALICE)
    await page.goto('/karaoke')
    await page.getByRole('button', { name: '이전 분리 결과 보기' }).click()

    const panel = history(page)
    await expect(panel.getByRole('heading', { name: '분리 히스토리' })).toBeVisible()
    await expect(panel.getByRole('listitem')).toHaveCount(STEM_HISTORY.length)
    for (const [i, separation] of STEM_HISTORY.entries()) await expect(panel.getByRole('listitem').nth(i)).toContainText(separation.original_filename)
    // 만든 날과 만료일
    await expect(panel.getByRole('listitem').first()).toContainText('2026년 11월 1일')
    await expect(panel.getByRole('listitem').first()).toContainText('만료: 2026년 12월 1일')
    expect(mock.api.callsTo('GET', '/api/music/stem-history').map(c => c.userId)).toEqual([ALICE.id])

    await page.getByRole('button', { name: '히스토리 닫기' }).click()
    await expect(panel).toHaveCount(0)
  })

  test('비로그인이면 히스토리 버튼이 없다', async ({ page, mock }) => {
    await page.goto('/karaoke')
    await expect(page.getByRole('tab', { name: '음악재생 방' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('button', { name: '파일 선택' })).toBeVisible()
    await expect(page.getByRole('button', { name: '이전 분리 결과 보기' })).toHaveCount(0)
    expect(mock.api.callsTo('GET', '/api/music/stem-history')).toHaveLength(0)
  })

  test('기록에서 불러오기 → 진짜 스템을 받아 디코딩해 플레이어에 올리고, 세션 끄기·재생·일시정지·정지·내려받기가 된다 (진짜 마우스 누름)', async ({ page, mock }) => {
    const requested = await serveStemAudio(page)
    await mock.loginAs(ALICE)
    await page.goto('/karaoke')
    await press(page, page.getByRole('button', { name: '이전 분리 결과 보기' }))
    await press(page, history(page).getByRole('listitem').first().getByRole('button', { name: '불러오기' }))

    // 그 기록에 있는 세션만(피아노·기타 없음) 받아 올린다
    await expect(page.getByRole('status')).toHaveText(`"${STEM_HISTORY[0].original_filename}" 불러오기 완료`)
    expect([...requested].sort()).toEqual(['a/sep1/bass.ogg', 'a/sep1/drums.ogg', 'a/sep1/other.ogg', 'a/sep1/vocals.ogg'])
    await expect(mixer(page).getByRole('switch')).toHaveCount(4)
    for (const name of ['보컬', '드럼', '베이스', '기타 악기']) await expect(mixer(page).getByRole('switch', { name, exact: true })).toBeChecked()
    await expect(history(page)).toHaveCount(0)
    // 길이는 디코딩한 소리에서 읽는다(0.5초)
    const seek = player(page).getByRole('slider', { name: '재생 위치' })
    await expect(seek).toHaveAttribute('aria-valuetext', '0:00 / 0:00')

    // 세션 끄기 → 그 볼륨이 꺼진다
    await press(page, page.getByTestId('stem-drums').locator('label'))
    await expect(mixer(page).getByRole('switch', { name: '드럼' })).not.toBeChecked()
    await expect(mixer(page).getByRole('slider', { name: '드럼 볼륨' })).toBeDisabled()

    // 재생 → 일시정지 → 정지 (플레이어가 실패하면 "재생 실패" 알림창이 떠 시험이 멈춘다)
    const play = player(page).getByRole('button', { name: '재생', exact: true })
    const pause = player(page).getByRole('button', { name: '일시정지' })
    const stop = player(page).getByRole('button', { name: '정지', exact: true })
    await press(page, play)
    await expect(pause).toBeEnabled()
    await expect(play).toBeDisabled()
    await press(page, pause)
    await expect(play).toBeEnabled()
    // 재생 위치는 키보드로도 옮긴다(P2-41 ⑤) — 슬라이더라 Tab에 멈추고 End·Home으로 끝·처음
    await seek.focus()
    await page.keyboard.press('End')
    await expect(seek).toHaveAttribute('aria-valuenow', '100')
    await page.keyboard.press('Home')
    await expect(seek).toHaveAttribute('aria-valuenow', '0')
    await press(page, stop)
    await expect(stop).toBeDisabled()

    // 내려받기: 스템 주소에서 받아 "<세션>.ogg"로 저장한다
    const downloading = page.waitForEvent('download')
    await press(page, page.getByRole('button', { name: '보컬 다운로드' }))
    expect((await downloading).suggestedFilename()).toBe('vocals.ogg')

    // 다시 열면 불러온 기록이 표시돼 있다
    await press(page, page.getByRole('button', { name: '이전 분리 결과 보기' }))
    await expect(history(page).getByRole('listitem').first()).toHaveAttribute('aria-current', 'true')
  })

  test('MP3 업로드 및 분리 → 로그인 토큰과 파일을 서버로 보내고, 받은 스템을 올려 세션과 플레이어를 보인다', async ({ page, mock }) => {
    const requested = await serveStemAudio(page)
    const uploads: { auth: string | undefined; body: string }[] = []
    await page.route('**/api/music/separate-stems', async (route) => {
      const request = route.request()
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
      uploads.push({ auth: request.headers()['authorization'], body: request.postDataBuffer()?.toString('latin1') ?? '' })
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: CORS,
        body: JSON.stringify({
          success: true,
          stems: { vocals: STEM_HISTORY[0].vocals_url, guitar: STEM_HISTORY[1].guitar_url },
          availableStems: ['vocals', 'guitar'],
          originalFile: 'new-song.mp3',
        }),
      })
    })
    await mock.loginAs(ALICE)
    await page.goto('/karaoke')
    const submit = page.getByRole('button', { name: '업로드 및 분리' })
    await expect(submit).toBeDisabled()
    await page.getByLabel('MP3 파일', { exact: true }).setInputFiles({ name: 'new-song.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('ID3-e2e-mp3') })
    await expect(page.getByTestId('stem-upload-file')).toHaveText('new-song.mp3')
    await press(page, submit)

    await expect(page.getByRole('status')).toHaveText('음원 분리 완료!')
    expect(uploads).toHaveLength(1)
    expect(uploads[0].auth).toMatch(/^Bearer /)
    expect(uploads[0].body).toContain('name="file"; filename="new-song.mp3"')
    expect(uploads[0].body).toContain('ID3-e2e-mp3')
    expect([...requested].sort()).toEqual(['a/sep1/vocals.ogg', 'a/sep2/guitar.ogg'])
    await expect(mixer(page).getByRole('switch')).toHaveCount(2)
    await expect(player(page).getByRole('button', { name: '재생', exact: true })).toBeEnabled()
    await expect(page.getByTestId('stem-upload-file')).toHaveText('선택한 파일이 없습니다')
    // 같은 이름의 기록이 없어 묻지 않았고(물으면 시험이 멈춘다), 업로드 전에 내 기록을 다시 읽었다
    expect(mock.api.callsTo('GET', '/api/music/stem-history').length).toBeGreaterThanOrEqual(1)
  })

  test('서버가 분리를 거절하면 서버가 준 이유를 알림창과 실패 안내로 보인다. 만료되지 않은 같은 이름의 기록이 있으면 먼저 묻는다', async ({ page, mock, consoleErrors }) => {
    consoleErrors.allow(/status of 403 .*\/api\/music\/separate-stems/)
    consoleErrors.allow(/Separation error \(Backend\)|\[MusicRoom\] Upload error/)
    const reason = '이번 달 음원 분리 횟수를 모두 사용했습니다. 요금제를 확인해 주세요.'
    // 만료되지 않은 기록 하나: 같은 이름(브라우저가 붙인 " (1)"은 무시)이면 묻는다
    const live = { ...STEM_HISTORY[0], expires_at: '2999-01-01T00:00:00.000Z' }
    mock.api.on('GET /api/music/stem-history', (_call, route) =>
      route.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ success: true, separations: [live] }) }),
    )
    await page.route('**/api/music/separate-stems', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fulfill({ status: 204, headers: CORS })
        : route.fulfill({ status: 403, contentType: 'application/json', headers: CORS, body: JSON.stringify({ success: false, error: reason }) }),
    )
    await mock.loginAs(ALICE)
    await page.goto('/karaoke')
    const name = live.original_filename.replace('.mp3', ' (1).mp3')
    await page.getByLabel('MP3 파일', { exact: true }).setInputFiles({ name, mimeType: 'audio/mpeg', buffer: Buffer.from('ID3-e2e-mp3') })
    await press(page, page.getByRole('button', { name: '업로드 및 분리' }))
    await press(page, page.getByRole('dialog', { name: '같은 이름의 분리 기록이 있습니다' }).getByRole('button', { name: '계속 분리' }))

    await expect(page.getByRole('alert').filter({ hasText: /^오류:/ })).toHaveText(`오류: ${reason}`) // 화면 안 안내
    // 화면 안 안내가 있으니 알림 줄로 한 번 더 읽지 않는다
    await expect(page.getByTestId('app-notices')).toHaveText('')
    await expect(mixer(page)).toHaveCount(0)
    await expect(page.getByTestId('stem-upload-file')).toHaveText(name) // 고른 파일은 남는다
    await expect(page.getByRole('button', { name: '업로드 및 분리' })).toBeEnabled()
  })
})
