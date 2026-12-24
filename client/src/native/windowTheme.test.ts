import { describe, expect, it, vi } from 'vitest'
import { ThemeController } from '../shared/lib/theme'
import { syncWindowTheme } from './windowTheme'

function controller(stored: string | null) {
  const store = new Map<string, string>(stored ? [['band.theme', stored]] : [])
  return new ThemeController({
    root: { setAttribute: () => {} },
    storage: () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }),
  })
}

describe('syncWindowTheme', () => {
  it('지금 고른 값을 바로, 바뀔 때만 다시 앱에 알린다', () => {
    const c = controller('light')
    const send = vi.fn(() => Promise.resolve(null))
    const stop = syncWindowTheme(c, send)
    expect(send.mock.calls).toEqual([['light']])
    c.setPreference('light')
    expect(send).toHaveBeenCalledTimes(1)
    c.setPreference('dark')
    c.setPreference('system')
    expect(send.mock.calls).toEqual([['light'], ['dark'], ['system']])
    stop()
    c.setPreference('light')
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('알리기 실패는 경고만 남긴다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    syncWindowTheme(controller(null), () => Promise.reject(new Error('x')))
    await Promise.resolve()
    await Promise.resolve()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
