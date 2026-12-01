/**
 * 테마 전환 기반 (UI 개편 1단계). 선택값을 해석·저장·구독하고 <html data-theme>에 적용한다.
 *
 * 화면을 새 토큰(--ui-*)으로 다 옮기기 전까지는 옛 화면이 다크 전용이라 THEME_ROLLOUT_COMPLETE=false로 항상 다크를 적용한다.
 * 마지막 단계에서 true로 바꾸면 저장값·시스템 설정 따르기가 켜진다(저장은 지금도 된다).
 */
export type ThemePreference = 'system' | 'dark' | 'light'
export type ResolvedTheme = 'dark' | 'light'

export const THEME_ROLLOUT_COMPLETE: boolean = false
export const THEME_STORAGE_KEY = 'band.theme'
export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system'

const SYSTEM_LIGHT_QUERY = '(prefers-color-scheme: light)'

export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  return raw === 'system' || raw === 'dark' || raw === 'light' ? raw : DEFAULT_THEME_PREFERENCE
}

export function resolveTheme(preference: ThemePreference, systemPrefersLight: boolean, rolloutComplete: boolean): ResolvedTheme {
  if (!rolloutComplete) return 'dark'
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
  /** 저장소 접근 자체가 던질 수 있어(차단·사생활 보호 모드) 함수로 받는다 */
  storage: () => Pick<Storage, 'getItem' | 'setItem'>
  /** 없으면(구형 환경) 시스템 설정을 다크로 본다 */
  matchMedia?: (query: string) => Pick<MediaQueryList, 'matches' | 'addEventListener' | 'removeEventListener'>
  /** 다른 탭의 변경(storage 이벤트)을 받는 곳 */
  events?: Pick<Window, 'addEventListener' | 'removeEventListener'>
  rolloutComplete?: boolean
}

/** React 밖 컨트롤러. getSnapshot·subscribe는 useSyncExternalStore에 그대로 쓸 수 있다(스냅샷은 바뀔 때만 새 참조) */
export class ThemeController {
  private snapshot: ThemeSnapshot
  private readonly rolloutComplete: boolean
  private readonly listeners = new Set<() => void>()
  private readonly media: ReturnType<NonNullable<ThemeEnv['matchMedia']>> | null
  private started = false
  private stopped = false

  constructor(private readonly env: ThemeEnv) {
    this.rolloutComplete = env.rolloutComplete ?? THEME_ROLLOUT_COMPLETE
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
    return { preference, resolved: resolveTheme(preference, this.media?.matches ?? false, this.rolloutComplete) }
  }

  private update(preference: ThemePreference): void {
    const next = this.compute(preference)
    if (next.preference === this.snapshot.preference && next.resolved === this.snapshot.resolved) return
    this.snapshot = next
    this.apply()
    for (const listener of [...this.listeners]) listener()
  }

  private apply(): void {
    this.env.root.setAttribute('data-theme', this.snapshot.resolved)
  }

  private readonly onSystemChange = () => this.update(this.snapshot.preference)

  private readonly onStorage = (e: StorageEvent) => {
    // key null = 저장소 전체 비움
    if (e.key === THEME_STORAGE_KEY || e.key === null) this.update(this.load())
  }
}

let appTheme: ThemeController | null = null

/** 브라우저 환경에 이은 컨트롤러(스위치 값은 시험에서만 준다) */
export function createBrowserThemeController(rolloutComplete?: boolean): ThemeController {
  return new ThemeController({
    root: document.documentElement,
    storage: () => window.localStorage,
    matchMedia: typeof window.matchMedia === 'function' ? (q) => window.matchMedia(q) : undefined,
    events: window,
    rolloutComplete,
  })
}

/** 앱 전역 테마 컨트롤러. 처음 부를 때 만든다 */
export function getThemeController(): ThemeController {
  appTheme ??= createBrowserThemeController()
  return appTheme
}
