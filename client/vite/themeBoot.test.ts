import { describe, expect, it } from 'vitest'
import { parseThemePreference, resolveTheme, SYSTEM_LIGHT_QUERY, THEME_STORAGE_KEY } from '../src/shared/lib/theme'
import appConfig from '../vite.config'
import { THEME_BOOT_SCRIPT, themeBoot } from './themeBoot'

interface Env {
  /** 저장값. 'throws'면 저장소 접근이 던진다(차단·사생활 보호 모드) */
  saved: string | null | 'throws'
  systemLight: boolean
  /** matchMedia가 없는 구형 환경 */
  noMatchMedia?: boolean
}

/** 스크립트를 가짜 문서에서 돌려 <html data-theme>에 넣은 값을 돌려준다 */
function boot({ saved, systemLight, noMatchMedia }: Env): string | undefined {
  const attrs: Record<string, string> = {}
  const document = { documentElement: { setAttribute: (name: string, value: string) => void (attrs[name] = value) } }
  const localStorage = {
    getItem(key: string) {
      if (saved === 'throws') throw new Error('SecurityError')
      return key === THEME_STORAGE_KEY ? saved : null
    },
  }
  const matchMedia = noMatchMedia ? undefined : (query: string) => ({ matches: query === SYSTEM_LIGHT_QUERY && systemLight })
  new Function('document', 'localStorage', 'matchMedia', THEME_BOOT_SCRIPT)(document, localStorage, matchMedia)
  return attrs['data-theme']
}

describe('첫 그리기 전 테마 스크립트', () => {
  const SAVED = [null, 'system', 'dark', 'light', '', 'sepia', 'DARK'] as const

  it.each(SAVED.flatMap((saved) => [false, true].map((systemLight) => ({ saved, systemLight }))))(
    '저장값 $saved · 시스템 라이트 $systemLight — 컨트롤러(theme.ts)와 같은 테마',
    ({ saved, systemLight }) => {
      expect(boot({ saved, systemLight })).toBe(resolveTheme(parseThemePreference(saved), systemLight))
    },
  )

  it('저장소가 막혀 있으면(접근이 던진다) 시스템 설정을 따른다', () => {
    expect(boot({ saved: 'throws', systemLight: true })).toBe('light')
    expect(boot({ saved: 'throws', systemLight: false })).toBe('dark')
  })

  it('matchMedia가 없으면 시스템 따르기는 다크, 고른 값은 그대로', () => {
    expect(boot({ saved: null, systemLight: true, noMatchMedia: true })).toBe('dark')
    expect(boot({ saved: 'light', systemLight: false, noMatchMedia: true })).toBe('light')
  })

  it('머리 맨 앞에 인라인으로 들어간다(src 없음 — 받기를 기다리지 않는다)', () => {
    const hook = themeBoot().transformIndexHtml
    if (typeof hook !== 'function') throw new Error('함수 훅이어야 함')
    expect(hook.call({} as never, '', {} as never)).toEqual([{ tag: 'script', children: THEME_BOOT_SCRIPT, injectTo: 'head-prepend' }])
  })

  it('앱 빌드에 들어 있다', () => {
    if (typeof appConfig === 'function' || appConfig instanceof Promise) throw new Error('객체 설정이어야 함')
    expect(appConfig.plugins?.flat().some((p) => p && typeof p === 'object' && 'name' in p && p.name === 'band-theme-boot')).toBe(true)
  })
})
