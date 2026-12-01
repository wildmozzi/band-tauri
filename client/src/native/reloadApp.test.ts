// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RELOAD_IN_ROOM_MESSAGE, reloadApp } from './reloadApp'
import { isInRoom, setUpdaterInRoom } from './updaterGate'

const reload = vi.fn()
vi.stubGlobal('location', { reload })

afterEach(() => {
  setUpdaterInRoom(false)
  vi.clearAllMocks()
})

describe('reloadApp', () => {
  it('방 밖에서는 묻지 않고 새로고침한다', () => {
    const confirm = vi.spyOn(window, 'confirm')
    reloadApp()
    expect(isInRoom()).toBe(false)
    expect(confirm).not.toHaveBeenCalled()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('합주실에 있으면 먼저 묻고, 취소하면 그대로 둔다', () => {
    setUpdaterInRoom(true)
    expect(isInRoom()).toBe(true)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    reloadApp()
    expect(confirm).toHaveBeenCalledWith(RELOAD_IN_ROOM_MESSAGE)
    expect(reload).not.toHaveBeenCalled()
    reloadApp()
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
