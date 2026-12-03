import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseThemePreference, resolveTheme, SYSTEM_LIGHT_QUERY, THEME_COLOR, THEME_STORAGE_KEY } from '../src/shared/lib/theme'
import appConfig from '../vite.config'
import { injectThemeBoot, THEME_BOOT_SCRIPT, themeBoot } from './themeBoot'

interface Env {
  /** 저장값. 'throws'면 저장소 접근이 던진다(차단·사생활 보호 모드) */
  saved: string | null | 'throws'
  systemLight: boolean
  /** matchMedia가 없는 구형 환경 */
  noMatchMedia?: boolean
  /** <meta name="theme-color">가 없는 문서 */
  noMeta?: boolean
}

/** 스크립트를 가짜 문서에서 돌려 <html data-theme>와 theme-color meta의 content에 넣은 값을 돌려준다 */
function run({ saved, systemLight, noMatchMedia, noMeta }: Env): { theme?: string; color?: string } {
  const attrs: Record<string, string> = {}
  const meta: Record<string, string> = {}
  const document = {
    documentElement: { setAttribute: (name: string, value: string) => void (attrs[name] = value) },
    querySelector: (selector: string) =>
      !noMeta && selector === 'meta[name="theme-color"]' ? { setAttribute: (name: string, value: string) => void (meta[name] = value) } : null,
  }
  const localStorage = {
    getItem(key: string) {
      if (saved === 'throws') throw new Error('SecurityError')
      return key === THEME_STORAGE_KEY ? saved : null
    },
  }
  const matchMedia = noMatchMedia ? undefined : (query: string) => ({ matches: query === SYSTEM_LIGHT_QUERY && systemLight })
  new Function('document', 'localStorage', 'matchMedia', THEME_BOOT_SCRIPT)(document, localStorage, matchMedia)
  return { theme: attrs['data-theme'], color: meta.content }
}
const boot = (env: Env) => run(env).theme

describe('첫 그리기 전 테마 스크립트', () => {
  const SAVED = [null, 'system', 'dark', 'light', '', 'sepia', 'DARK'] as const

  it.each(SAVED.flatMap((saved) => [false, true].map((systemLight) => ({ saved, systemLight }))))(
    '저장값 $saved · 시스템 라이트 $systemLight — 컨트롤러(theme.ts)와 같은 테마와 주소창 색',
    ({ saved, systemLight }) => {
      const expected = resolveTheme(parseThemePreference(saved), systemLight)
      expect(run({ saved, systemLight })).toEqual({ theme: expected, color: THEME_COLOR[expected] })
    },
  )

  it('theme-color meta가 없어도 테마는 정한다(던지지 않는다)', () => {
    expect(run({ saved: 'light', systemLight: false, noMeta: true })).toEqual({ theme: 'light', color: undefined })
  })

  it('저장소가 막혀 있으면(접근이 던진다) 시스템 설정을 따른다', () => {
    expect(boot({ saved: 'throws', systemLight: true })).toBe('light')
    expect(boot({ saved: 'throws', systemLight: false })).toBe('dark')
  })

  it('matchMedia가 없으면 시스템 따르기는 다크, 고른 값은 그대로', () => {
    expect(boot({ saved: null, systemLight: true, noMatchMedia: true })).toBe('dark')
    expect(boot({ saved: 'light', systemLight: false, noMatchMedia: true })).toBe('light')
  })

  it('index.html의 theme-color meta 바로 뒤에 인라인으로 들어간다(src 없음 — 받기를 기다리지 않는다). 스타일시트·앱 묶음보다 앞이다', () => {
    const hook = themeBoot().transformIndexHtml
    if (typeof hook !== 'object' || !('handler' in hook)) throw new Error('handler 훅이어야 함')
    expect(hook.handler).toBe(injectThemeBoot)
    const html = injectThemeBoot(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))
    const head = html.slice(0, html.indexOf('</head>'))
    const meta = head.indexOf('<meta name="theme-color"')
    const script = head.indexOf(`<script>${THEME_BOOT_SCRIPT}</script>`)
    expect(meta).toBeGreaterThan(-1)
    expect(script).toBeGreaterThan(meta)
    // meta와 스크립트 사이에는 다른 요소가 없다(줄바꿈·들여쓰기만)
    expect(head.slice(head.indexOf('>', meta) + 1, script).trim()).toBe('')
    for (const later of ['<link rel="stylesheet"', '<script type="module"', '<style']) {
      const at = html.indexOf(later)
      if (at >= 0) expect(at, later).toBeGreaterThan(script)
    }
  })

  it('theme-color meta가 없거나 여럿이면 빌드를 멈춘다', () => {
    expect(() => injectThemeBoot('<head><title>x</title></head>')).toThrow(/하나 있어야/)
    const meta = '<meta name="theme-color" content="#0e0f11" />'
    expect(() => injectThemeBoot(`<head>${meta}${meta}</head>`)).toThrow(/지금 2개/)
  })

  it('앱 빌드에 들어 있다', () => {
    if (typeof appConfig === 'function' || appConfig instanceof Promise) throw new Error('객체 설정이어야 함')
    expect(appConfig.plugins?.flat().some((p) => p && typeof p === 'object' && 'name' in p && p.name === 'band-theme-boot')).toBe(true)
  })
})
