// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createBrowserThemeController,
  DEFAULT_THEME_PREFERENCE,
  getThemeController,
  parseThemePreference,
  resolveTheme,
  THEME_ROLLOUT_COMPLETE,
  THEME_STORAGE_KEY,
  ThemeController,
  type ThemePreference,
} from './theme'

function fakeEnv(opts: { saved?: string; light?: boolean; rollout?: boolean; brokenStorage?: boolean } = {}) {
  const data = new Map<string, string>()
  if (opts.saved !== undefined) data.set(THEME_STORAGE_KEY, opts.saved)
  const mediaListeners = new Set<() => void>()
  const media = {
    matches: opts.light ?? false,
    addEventListener: (_: string, fn: () => void) => mediaListeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => mediaListeners.delete(fn),
  }
  const storageListeners = new Set<(e: StorageEvent) => void>()
  const attrs: string[] = []
  const theme = new ThemeController({
    root: {
      setAttribute: (name: string, value: string) => {
        if (name === 'data-theme') attrs.push(value)
      },
    },
    storage: () => {
      if (opts.brokenStorage) throw new Error('SecurityError')
      return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) }
    },
    matchMedia: () => media as unknown as MediaQueryList,
    events: {
      addEventListener: (_: string, fn: unknown) => storageListeners.add(fn as (e: StorageEvent) => void),
      removeEventListener: (_: string, fn: unknown) => storageListeners.delete(fn as (e: StorageEvent) => void),
    } as unknown as Window,
    rolloutComplete: opts.rollout,
  })
  return {
    theme,
    attrs,
    data,
    mediaListeners,
    storageListeners,
    setSystemLight(light: boolean) {
      media.matches = light
      mediaListeners.forEach((fn) => fn())
    },
    fromOtherTab(value: string | null, key: string | null = THEME_STORAGE_KEY) {
      if (value === null) data.delete(THEME_STORAGE_KEY)
      else data.set(THEME_STORAGE_KEY, value)
      storageListeners.forEach((fn) => fn({ key } as StorageEvent))
    },
  }
}

describe('해석', () => {
  it('기본값은 시스템 따르기, 모르는 저장값도 기본값', () => {
    expect(DEFAULT_THEME_PREFERENCE).toBe('system')
    for (const raw of [null, undefined, '', 'blue', 'DARK']) expect(parseThemePreference(raw)).toBe('system')
    for (const raw of ['system', 'dark', 'light']) expect(parseThemePreference(raw)).toBe(raw)
  })

  it.each<[ThemePreference, boolean, 'dark' | 'light']>([
    ['system', false, 'dark'],
    ['system', true, 'light'],
    ['dark', true, 'dark'],
    ['light', false, 'light'],
  ])('적용 완료: %s + 시스템 라이트 %s → %s, 적용 전이면 항상 dark', (pref, light, expected) => {
    expect(resolveTheme(pref, light, true)).toBe(expected)
    expect(resolveTheme(pref, light, false)).toBe('dark')
  })

  it('화면을 다 옮기기 전까지 스위치는 꺼져 있다(마지막 단계에서 이 단언과 함께 바꾼다)', () => {
    expect(THEME_ROLLOUT_COMPLETE).toBe(false)
    const { theme, attrs } = fakeEnv({ saved: 'light', light: true }) // rollout 미지정 = 상수
    theme.start()
    expect(attrs).toEqual(['dark'])
  })
})

describe('ThemeController (적용 완료)', () => {
  it('저장값을 읽어 start()에서 동기로 적용한다', () => {
    const { theme, attrs } = fakeEnv({ saved: 'light', rollout: true })
    expect(theme.getSnapshot()).toEqual({ preference: 'light', resolved: 'light' })
    theme.start()
    expect(attrs).toEqual(['light'])
  })

  it('system이면 시스템 변경을 즉시 따르고 구독자에게 알린다', () => {
    const { theme, attrs, setSystemLight } = fakeEnv({ rollout: true })
    const listener = vi.fn()
    const unsubscribe = theme.subscribe(listener)
    theme.start()
    setSystemLight(true)
    expect(theme.getSnapshot()).toEqual({ preference: 'system', resolved: 'light' })
    expect(attrs).toEqual(['dark', 'light'])
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    setSystemLight(false)
    expect(attrs).toEqual(['dark', 'light', 'dark'])
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('직접 고른 테마는 시스템 변경에 흔들리지 않는다(스냅샷 참조도 그대로)', () => {
    const { theme, attrs, setSystemLight } = fakeEnv({ saved: 'dark', rollout: true })
    theme.start()
    const before = theme.getSnapshot()
    setSystemLight(true)
    expect(theme.getSnapshot()).toBe(before)
    expect(attrs).toEqual(['dark'])
  })

  it('고르면 저장·적용·알림', () => {
    const { theme, attrs, data } = fakeEnv({ rollout: true })
    const listener = vi.fn()
    theme.subscribe(listener)
    theme.start()
    theme.setPreference('light')
    expect(data.get(THEME_STORAGE_KEY)).toBe('light')
    expect(attrs[attrs.length - 1]).toBe('light')
    expect(listener).toHaveBeenCalledTimes(1)
    theme.setPreference('light')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('저장소가 막혀 있어도 기본값으로 시작하고 고른 값이 이번 실행에 적용된다', () => {
    const { theme, attrs } = fakeEnv({ brokenStorage: true, rollout: true })
    theme.start()
    expect(theme.getSnapshot().preference).toBe('system')
    theme.setPreference('light')
    expect(attrs).toEqual(['dark', 'light'])
  })

  it('다른 탭에서 바꾸면 따라간다, 다른 키는 무시한다', () => {
    const { theme, attrs, fromOtherTab } = fakeEnv({ rollout: true })
    theme.start()
    fromOtherTab('light', 'other-key')
    expect(attrs).toEqual(['dark'])
    fromOtherTab('light')
    expect(attrs[attrs.length - 1]).toBe('light')
    fromOtherTab(null, null) // clear()
    expect(theme.getSnapshot()).toEqual({ preference: 'system', resolved: 'dark' })
  })

  it('start는 여러 번 불러도 한 번만 구독하고 stop이 해제한다', () => {
    const { theme, mediaListeners, storageListeners } = fakeEnv({ rollout: true })
    theme.start()
    theme.start()
    expect([mediaListeners.size, storageListeners.size]).toEqual([1, 1])
    theme.stop()
    expect([mediaListeners.size, storageListeners.size]).toEqual([0, 0])
  })

  it('멈춘 동안 놓친 시스템·저장값 변경을 다시 시작할 때 읽는다', () => {
    const { theme, attrs, data, setSystemLight } = fakeEnv({ rollout: true })
    theme.start()
    theme.stop()
    setSystemLight(true)
    expect(attrs).toEqual(['dark'])
    theme.start()
    expect(theme.getSnapshot()).toEqual({ preference: 'system', resolved: 'light' })
    theme.stop()
    data.set(THEME_STORAGE_KEY, 'dark')
    theme.start()
    expect(theme.getSnapshot()).toEqual({ preference: 'dark', resolved: 'dark' })
    expect(attrs[attrs.length - 1]).toBe('dark')
  })

  it('저장소가 막혀 있으면 다시 시작해도 고른 값을 지킨다', () => {
    const { theme } = fakeEnv({ brokenStorage: true, rollout: true })
    theme.start()
    theme.setPreference('light')
    theme.stop()
    theme.start()
    expect(theme.getSnapshot().preference).toBe('light')
  })

  it('matchMedia가 없으면 system은 다크', () => {
    const theme = new ThemeController({
      root: { setAttribute: () => {} },
      storage: () => ({ getItem: () => null, setItem: () => {} }),
      rolloutComplete: true,
    })
    expect(theme.getSnapshot().resolved).toBe('dark')
  })
})

describe('ThemeController (적용 전)', () => {
  it('저장값·시스템 설정·선택과 상관없이 항상 다크, 선택은 저장된다', () => {
    const { theme, attrs, data, setSystemLight } = fakeEnv({ saved: 'light', light: true, rollout: false })
    theme.start()
    setSystemLight(false)
    setSystemLight(true)
    theme.setPreference('system')
    theme.setPreference('light')
    expect(new Set(attrs)).toEqual(new Set(['dark']))
    expect(data.get(THEME_STORAGE_KEY)).toBe('light')
    expect(theme.getSnapshot()).toEqual({ preference: 'light', resolved: 'dark' })
  })
})

describe('브라우저 조립', () => {
  let systemListeners: Set<() => void>
  let systemLight: boolean
  beforeEach(() => {
    systemListeners = new Set()
    systemLight = false
    localStorage.clear()
    document.documentElement.removeAttribute('data-theme')
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query === '(prefers-color-scheme: light)' && systemLight
      },
      addEventListener: (_: string, fn: () => void) => systemListeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => systemListeners.delete(fn),
    }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })
  const applied = () => document.documentElement.getAttribute('data-theme')

  it('html 속성·localStorage·시스템 설정·다른 탭(storage 이벤트)이 모두 이어져 있다', () => {
    const theme = createBrowserThemeController(true)
    theme.start()
    expect(applied()).toBe('dark')
    systemLight = true
    systemListeners.forEach((fn) => fn())
    expect(applied()).toBe('light')

    theme.setPreference('dark')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(applied()).toBe('dark')

    localStorage.setItem(THEME_STORAGE_KEY, 'light')
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }))
    expect(applied()).toBe('light')

    theme.stop()
    expect(systemListeners.size).toBe(0)
    localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }))
    expect(applied()).toBe('light')
  })

  it('matchMedia가 없는 환경에서도 시작한다', () => {
    vi.stubGlobal('matchMedia', undefined)
    const theme = createBrowserThemeController(true)
    theme.start()
    expect(applied()).toBe('dark')
    theme.stop()
  })

  it('앱 전역 컨트롤러는 하나이고 지금 스위치(꺼짐)를 따른다', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light')
    systemLight = true
    const theme = getThemeController()
    expect(getThemeController()).toBe(theme)
    theme.start()
    expect(theme.getSnapshot()).toEqual({ preference: 'light', resolved: 'dark' })
    expect(applied()).toBe('dark')
    expect(systemListeners.size).toBe(1)
    theme.stop()
  })
})
