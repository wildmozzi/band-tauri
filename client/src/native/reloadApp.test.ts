// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RELOAD_IN_ROOM_MESSAGE, RELOAD_IN_ROOM_TITLE, reloadApp } from './reloadApp'
import { isInRoom, setUpdaterInRoom } from './updaterGate'
import { removeTestHost, resetNotices, stubConfirm } from '../shared/ui/notify/testing'

const reload = vi.fn()
vi.stubGlobal('location', { reload })

beforeEach(() => resetNotices())
afterEach(() => {
  setUpdaterInRoom(false)
  resetNotices()
  vi.clearAllMocks()
})

describe('reloadApp', () => {
  it('방 밖에서는 묻지 않고 새로고침한다', async () => {
    const confirm = stubConfirm(false)
    await reloadApp()
    expect(isInRoom()).toBe(false)
    expect(confirm.requests).toEqual([])
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('합주실에 있으면 먼저 묻고(앱 안 확인 창), 취소하면 그대로 둔다', async () => {
    setUpdaterInRoom(true)
    expect(isInRoom()).toBe(true)
    const confirm = stubConfirm(false)
    await reloadApp()
    expect(confirm.requests).toMatchObject([{ title: RELOAD_IN_ROOM_TITLE, message: RELOAD_IN_ROOM_MESSAGE, confirmLabel: '새로고침' }])
    expect(reload).not.toHaveBeenCalled()
    confirm.answer = true
    await reloadApp()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('확인 창을 그릴 곳(NoticeHost)이 없으면 묻지도 새로고침하지도 않는다', async () => {
    removeTestHost()
    setUpdaterInRoom(true)
    await reloadApp()
    expect(reload).not.toHaveBeenCalled()
  })
})
