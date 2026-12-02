/**
 * 테마 전환. 고른 값을 해석·저장·구독하고 <html data-theme>와 <meta name="theme-color">에 적용한다.
 *
 * - 기본은 시스템 설정 따르기('system'). 직접 고른 값('dark'·'light')은 이 기기(localStorage)에 남고 시스템 설정을 이긴다.
 * - 첫 그리기 전의 적용은 index.html 머리의 작은 스크립트(vite/themeBoot.ts)가 한다 — 같은 규칙인지는 그쪽 시험이 이 모듈과 대조한다.
 *   그 뒤는 이 컨트롤러가 맡는다(시스템 설정 변경, 다른 탭·창의 변경, 화면에서 고르기).
 * - 테마 상태는 여기 한곳에만 둔다(나중의 사용자 강조색도 이 컨트롤러에 더한다 — tokens.css의 data-accent 자리).
 */
export type ThemePreference = 'system' | 'dark' | 'light'
export type ResolvedTheme = 'dark' | 'light'

export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'dark', 'light']
export const THEME_STORAGE_KEY = 'band.theme'
export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system'
export const SYSTEM_LIGHT_QUERY = '(prefers-color-scheme: light)'

/** 브라우저 주소창·작업 전환 화면의 색(<meta name="theme-color">) = 그 테마의 바탕 --ui-bg (tokens.test.ts가 대조한다) */
export const THEME_COLOR: Record<ResolvedTheme, string> = { dark: '#0e0f11', light: '#f6f6fa' }

export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  return THEME_PREFERENCES.find((p) => p === raw) ?? DEFAULT_THEME_PREFERENCE
}

export function resolveTheme(preference: ThemePreference, systemPrefersLight: boolean): ResolvedTheme {
  if (preference === 'system') return systemPrefersLight ? 'light' : 'dark'
  return preference
}

export interface ThemeSnapshot {
  /** 사용자가 고른 값 */
  readonly preference: ThemePreference
  /** 지금 화면에 적용된 테마 */
  readonly resolved: ResolvedTheme
}

export interface ThemeEnv {
  root: Pick<HTMLElement, 'setAttribute'>
  /** <meta name="theme-color">. 없으면 건너뛴다 */
  themeColorMeta?: Pick<HTMLElement, 'setAttribute'> | null
  /** 저장소 접근 자체가 던질 수 있어(차단·사생활 보호 모드) 함수로 받는다 */
  storage: () => Pick<Storage, 'getItem' | 'setItem'>
  /** 없으면(구형 환경) 시스템 설정을 다크로 본다 */
  matchMedia?: (query: string) => Pick<MediaQueryList, 'matches' | 'addEventListener' | 'removeEventListener'>
  /** 다른 탭의 변경(storage 이벤트)을 받는 곳 */
  events?: Pick<Window, 'addEventListener' | 'removeEventListener'>
}

/** React 밖 컨트롤러. getSnapshot·subscribe는 useSyncExternalStore에 그대로 쓸 수 있다(스냅샷은 바뀔 때만 새 참조) */
export class ThemeController {
  private snapshot: ThemeSnapshot
  private readonly listeners = new Set<() => void>()
  private readonly media: ReturnType<NonNullable<ThemeEnv['matchMedia']>> | null
  private started = false
  private stopped = false

  constructor(private readonly env: ThemeEnv) {
    this.media = env.matchMedia?.(SYSTEM_LIGHT_QUERY) ?? null
    this.snapshot = this.compute(this.load())
  }

  /** 지금 테마를 적용하고 시스템 설정·다른 탭의 변경을 따라간다. 첫 그리기 전에 동기로 부른다 */
  start(): void {
    // 멈춘 동안 놓친 시스템·저장값 변경을 다시 읽는다
    if (this.stopped) {
      this.stopped = false
      this.update(this.load(this.snapshot.preference))
    }
    this.apply()
    if (this.started) return
    this.started = true
    this.media?.addEventListener('change', this.onSystemChange)
    this.env.events?.addEventListener('storage', this.onStorage)
  }

  stop(): void {
    this.stopped = this.started
    this.started = false
    this.media?.removeEventListener('change', this.onSystemChange)
    this.env.events?.removeEventListener('storage', this.onStorage)
  }

  getSnapshot = (): ThemeSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** 저장에 실패해도 이번 실행에는 적용된다 */
  setPreference = (preference: ThemePreference): void => {
    try {
      this.env.storage().setItem(THEME_STORAGE_KEY, preference)
    } catch {
      // 저장 불가(차단·용량) — 이번 실행만 유지
    }
    this.update(preference)
  }

  private load(fallback: ThemePreference = DEFAULT_THEME_PREFERENCE): ThemePreference {
    try {
      return parseThemePreference(this.env.storage().getItem(THEME_STORAGE_KEY))
    } catch {
      return fallback
    }
  }

  private compute(preference: ThemePreference): ThemeSnapshot {
    return { preference, resolved: resolveTheme(preference, this.media?.matches ?? false) }
  }

  private update(preference: ThemePreference): void {
    const next = this.compute(preference)
    if (next.preference === this.snapshot.preference && next.resolved === this.snapshot.resolved) return
    this.snapshot = next
    this.apply()
    for (const listener of [...this.listeners]) listener()
  }

  private apply(): void {
    const { resolved } = this.snapshot
    this.env.root.setAttribute('data-theme', resolved)
    this.env.themeColorMeta?.setAttribute('content', THEME_COLOR[resolved])
  }

  private readonly onSystemChange = () => this.update(this.snapshot.preference)

  private readonly onStorage = (e: StorageEvent) => {
    // key null = 저장소 전체 비움
    if (e.key === THEME_STORAGE_KEY || e.key === null) this.update(this.load())
  }
}

let appTheme: ThemeController | null = null

/** 브라우저 환경에 이은 컨트롤러 */
export function createBrowserThemeController(): ThemeController {
  return new ThemeController({
    root: document.documentElement,
    themeColorMeta: document.querySelector<HTMLMetaElement>('meta[name="theme-color"]'),
    storage: () => window.localStorage,
    matchMedia: typeof window.matchMedia === 'function' ? (q) => window.matchMedia(q) : undefined,
    events: window,
  })
}

/** 앱 전역 테마 컨트롤러. 처음 부를 때 만든다 */
export function getThemeController(): ThemeController {
  appTheme ??= createBrowserThemeController()
  return appTheme
}
