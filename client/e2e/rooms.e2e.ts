import { JAZZ_ROOM, POP_ROOM, PRIVATE_ROOM, ROCK_ROOM } from './fixtures'
import { genreButton, roomRow, roomRows } from './screens'
import { expect, test } from './test'

test.describe('합주실 목록', () => {
  test('공개 방만 보이고 비공개 방은 숨겨진다, 장르 필터가 동작한다', async ({ page }) => {
    await page.goto('/rooms')
    const cards = roomRows(page)
    await expect(cards).toHaveCount(3)
    await expect(cards.getByRole('heading', { level: 3 })).toHaveText([ROCK_ROOM.title, JAZZ_ROOM.title, POP_ROOM.title])
    await expect(page.getByText(PRIVATE_ROOM.title)).toHaveCount(0)

    // 비밀번호 방 표시, 승인제 표시
    const jazz = roomRow(page, JAZZ_ROOM.title)
    await expect(jazz.getByRole('img', { name: '비밀번호 필요' })).toBeVisible()
    await expect(roomRow(page, ROCK_ROOM.title).getByRole('img', { name: '비밀번호 필요' })).toHaveCount(0)
    await expect(jazz.getByText('승인', { exact: true })).toBeVisible()
    await expect(roomRow(page, ROCK_ROOM.title).getByText('자유', { exact: true })).toBeVisible()

    // 장르 필터
    await genreButton(page, '재즈').click()
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText(JAZZ_ROOM.title)

    await genreButton(page, '팝').click()
    // 비공개 팝 방은 필터에서도 보이지 않는다
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText(POP_ROOM.title)

    await genreButton(page, '메탈').click()
    await expect(page.getByText('해당 장르의 합주실이 없습니다.')).toBeVisible()

    await genreButton(page, '전체').click()
    await expect(cards).toHaveCount(3)
  })

  test('방 코드(초대 링크)로 비공개 방에 입장한다', async ({ page, mock }) => {
    await page.goto('/rooms')
    const codeInput = page.getByLabel('방 코드 또는 초대 링크')

    // 알아볼 수 없는 코드
    await codeInput.fill('not-a-room-code')
    await page.getByRole('button', { name: '입장', exact: true }).click()
    await expect(page.getByText('방 코드나 초대 링크를 확인해주세요.')).toBeVisible()

    // 초대 링크 형식
    await codeInput.fill(`https://band.e2e.test/rooms/${PRIVATE_ROOM.id.toUpperCase()}`)
    await page.getByRole('button', { name: '입장', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/rooms/${PRIVATE_ROOM.id}$`))
    await expect(page.getByRole('heading', { level: 1, name: PRIVATE_ROOM.title })).toBeVisible()

    // 비공개 방은 목록 조회가 아니라 get_room RPC로 읽는다, 시그널링 join은 그 방 id로
    expect(mock.supabase.db.count('POST', 'rpc/get_room')).toBeGreaterThan(0)
    await expect.poll(() => mock.signaling.messages('join').map(m => m.roomId)).toContain(PRIVATE_ROOM.id)
  })

  test('Supabase Realtime: 다른 사람이 방을 만들면 목록이 새로고침 없이 갱신된다', async ({ page, mock }) => {
    await page.goto('/rooms')
    const cards = roomRows(page)
    await expect(cards).toHaveCount(3)
    // 목록 화면이 rooms 변경을 구독했다(supabase-js realtime → 가짜 Realtime)
    await expect.poll(() => mock.supabase.realtimeSubscriptions('rooms')).toBeGreaterThan(0)

    const newRoom = { ...ROCK_ROOM, id: 'aaaaaaaa-0000-4000-8000-0000000000f1', title: '실시간으로 생긴 방', created_at: '2026-11-18T00:00:00.000Z' }
    mock.supabase.db.table('rooms').push(newRoom)
    expect(mock.supabase.pushTableChange('rooms', 'INSERT', newRoom)).toBeGreaterThan(0)
    await expect(cards).toHaveCount(4)
    await expect(cards.filter({ hasText: '실시간으로 생긴 방' })).toHaveCount(1)
  })
})
