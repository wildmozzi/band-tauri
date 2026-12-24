import { describe, expect, it, vi } from 'vitest'
import { ThemeController } from '../shared/lib/theme'
import { syncWindowTheme } from './windowTheme'

function controller(stored: string | null, system?: { light: boolean; fire?: () => void }) {
  const store = new Map<string, string>(stored ? [['band.theme', stored]] : [])
  const listeners = new Set<() => void>()
  const media = system
    ? () => ({
        get matches() {
          return system.light
        },
        addEventListener: (_: string, f: () => void) => void listeners.add(f),
        removeEventListener: (_: string, f: () => void) => void listeners.delete(f),
      })
    : undefined
  if (system) system.fire = () => listeners.forEach((f) => f())
  const c = new ThemeController({
    root: { setAttribute: () => {} },
    storage: () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }),
    matchMedia: media as never,
  })
  c.start()
  return c
}

describe('syncWindowTheme', () => {
  it('지금 고른 값을 바로, 바뀔 때만 다시 앱에 알린다', () => {
    const c = controller('light')
    const send = vi.fn(() => Promise.resolve(null))
    const stop = syncWindowTheme(c, send)
    expect(send.mock.calls).toEqual([['light', 'light']])
    c.setPreference('light')
    expect(send).toHaveBeenCalledTimes(1)
    c.setPreference('dark')
    c.setPreference('system')
    expect(send.mock.calls).toEqual([['light', 'light'], ['dark', 'dark'], ['system', 'dark']])
    stop()
    c.setPreference('light')
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('시스템 따르기 중 OS 테마가 바뀌면 웹뷰가 그리는 테마(resolved)를 다시 알린다 (#361 리뷰 L-2)', () => {
    const system = { light: false } as { light: boolean; fire?: () => void }
    const c = controller('system', system)
    const send = vi.fn(() => Promise.resolve(null))
    syncWindowTheme(c, send)
    system.light = true
    system.fire!()
    expect(send.mock.calls).toEqual([['system', 'dark'], ['system', 'light']])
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
