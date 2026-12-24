import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Avatar, Icon, IconButton, UiButton, uiButtonClass, uiFocusRing, uiText } from '../../shared/ui/kit/core'
import { cx } from '../../shared/ui/cx'
import { SERVICE_NAME } from '../../shared/lib/brand'
import type { ThemePreference } from '../../shared/lib/theme'
import { THEME_CHOICE_INFO } from '../../shared/ui/theme/themeChoiceInfo'
import { isCurrentNav, NAV_LINKS } from './navLinks'
import styles from './SiteHeader.module.css'

export interface SiteHeaderAccount {
  email: string
  /** 프로필 사진 주소. 없으면 이메일 첫 글자 */
  photoUrl: string | null
}

export interface SiteHeaderProps {
  /** 로그인한 사용자. null이면 로그인 링크를 보인다 */
  account: SiteHeaderAccount | null
  /** 로그인한 사용자의 요금제 표시 자리 */
  plan?: ReactNode
  /** 좁은 머리글: 주 메뉴와 계정 항목·오디오 설정을 메뉴 버튼 하나 아래로 접는다(useCompactHeader) */
  compact: boolean
  /** 데스크톱 앱 안: 서비스 이름 옆의 "Web" 표시를 뺀다 */
  nativeApp?: boolean
  /** 테마 고르기(로그인과 상관없이 늘 있다). 지금 고른 값과 바꾸는 함수 — 실제 앱은 useTheme, 미리보기는 자기 값 */
  theme: { preference: ThemePreference; onChange: (preference: ThemePreference) => void }
  onOpenAudioSettings: () => void
  onSignOut: () => void
}

/** 머리글 높이를 --ui-nav-height(기본값은 tokens.css)로 알린다 — 웹 관람 화면이 남은 화면 높이에 맞춰 채팅 입력창을 첫 화면에 둔다 */
function useReportHeight(ref: { readonly current: HTMLElement | null }) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const apply = () => document.documentElement.style.setProperty('--ui-nav-height', `${el.offsetHeight}px`)
    apply()
    if (typeof ResizeObserver === 'undefined') return
    // 관찰 콜백 안에서는 적지 않고 다음 프레임에 적는다(useRowScroll과 같은 이유): 이 값이 웹 관람 화면의 높이를 바꾸면 문서의
    // 세로 스크롤 막대가 생기거나 사라져 머리글 폭이 바뀌고, 좁은 폭에서는 버튼 줄바꿈이 달라져 머리글 높이가 같은 프레임에 다시 바뀐다.
    // 관찰하는 것 중 가장 얕은 머리글이 콜백 뒤에 다시 바뀌면 WebKit이 "ResizeObserver loop completed with undelivered
    // notifications" 오류를 낸다(mobile-layout 웹 방장 시험이 develop에서 50번 중 6번 실패, P2-36 ①)
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(apply)
    })
    observer.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [ref])
}

type HeaderParts = typeof import('./headerParts')
let headerParts: HeaderParts | null = null
/** 머리글의 지연 조각(메뉴·테마 팝업·메뉴 안의 테마 고르기)을 받는다(이미 받았으면 바로). 실패하면 다음 호출이 다시 받는다 */
const loadHeaderParts = () =>
  headerParts ? Promise.resolve(headerParts) : import('./headerParts').then((m) => (headerParts = m))

/**
 * 머리글의 지연 조각(headerParts). 머리글이 처음 그려질 때 받기 시작하고, 받으면 다시 그린다.
 * 받기 전·받기 실패 동안은 같은 모양의 버튼(메뉴·테마, data-placeholder — e2e가 바뀌기를 기다린다)이 대신 서 있다 — 누르면 다시 받고, 받는 대로 열린 채로 그려진다.
 * 대신 선 버튼을 누르고 있는 동안에는 바꾸지 않는다(holding): 누르는 사이 버튼이 바뀌면 그 누름(click)이 사라진다
 */
function useHeaderParts() {
  const [, setLoads] = useState(0)
  const [holding, setHolding] = useState(false)
  const load = useCallback(() => {
    loadHeaderParts().then(() => setLoads((n) => n + 1), (error: unknown) => console.error('[SiteHeader] 머리글 조각을 불러오지 못했습니다:', error))
  }, [])
  useEffect(() => {
    if (!headerParts) load()
  }, [load])
  // 손을 떼면(어디서든) 그 누름의 click까지 지나간 뒤에 놓는다 — mouseup과 click은 같은 작업 안에서 잇달아 온다
  useEffect(() => {
    if (!holding) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const release = () => (timer = setTimeout(() => setHolding(false)))
    document.addEventListener('pointerup', release, true)
    document.addEventListener('pointercancel', release, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerup', release, true)
      document.removeEventListener('pointercancel', release, true)
    }
  }, [holding])
  return { parts: holding ? null : headerParts, load, hold: () => setHolding(true) }
}

/**
 * 머리글 안에 있던 키보드 포커스를 머리글 버튼이 바뀌거나 사라질 때 잃지 않게 한다(#287 리뷰 M-1·L-2):
 * - 지연 조각이 와서 대신 선 버튼(메뉴·테마)이 진짜 버튼으로 바뀌는 때 — 그 버튼에 포커스가 있었으면 바뀐 버튼으로
 * - 900px을 넘나들어 열린 팝업·메뉴와 그 버튼이 사라지는 때 — 그 폭의 버튼(좁으면 메뉴, 넓으면 테마)으로
 * 포커스가 머리글 안에 있다가 갈 곳 없이(body) 빠진 때만 옮긴다 — 다른 곳으로 간 포커스나 사용자가 바깥 빈 곳을 눌러 놓은 포커스는 건드리지 않는다.
 * 사라진 요소에서 나간 것인지는 blur 뒤에 그 요소가 아직 문서에 그려져 있는지로 가린다(브라우저마다 사라지는 요소의 blur를 보내기도 안 보내기도 한다).
 */
function useKeepHeaderFocus(headerRef: { readonly current: HTMLElement | null }, trigger: string, changed: unknown) {
  const inside = useRef(false)
  const onFocus = () => {
    inside.current = true
  }
  const onBlur = (e: FocusEvent) => {
    const to = e.relatedTarget as Node | null
    if (to) {
      inside.current = !!headerRef.current?.contains(to)
      return
    }
    const from = e.target as Element
    setTimeout(() => {
      // 숨겨진 요소도 사라진 것으로 본다: 900px 이하에서는 CSS가 JS보다 먼저 넓은 줄을 숨겨(display: none) 브라우저가 그 포커스를 놓는다
      const gone = !from.isConnected || from.getClientRects().length === 0
      if (!gone && !headerRef.current?.contains(document.activeElement)) inside.current = false
    })
  }
  useLayoutEffect(() => {
    if (!inside.current) return
    const active = document.activeElement
    if (active && active !== document.body) return
    headerRef.current?.querySelector<HTMLElement>(`button[aria-label="${trigger}"]`)?.focus({ preventScroll: true })
  }, [headerRef, trigger, changed])
  return { onFocus, onBlur }
}

/**
 * 좁은 머리글 메뉴 패널의 "아래에 더 있음" 표시(#287 리뷰 M-2): 패널이 화면보다 길면 안에서 스크롤되는데, 항목 경계에서 딱 끝나면
 * 더 있는 줄 모른다. 아래에 가려진 것이 있는 동안 패널 아래 끝을 흐리고 아래 화살표를 둔다(끝까지 내리면 사라진다)
 */
function useMoreBelow() {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [more, setMore] = useState(false)
  const check = useCallback(() => {
    if (el) setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 1)
  }, [el])
  useLayoutEffect(() => {
    if (!el) return
    // ResizeObserver는 지켜보기 시작할 때 한 번 부르므로 처음 값도 여기서 정해진다
    window.addEventListener('resize', check)
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check)
    observer?.observe(el)
    for (const child of Array.from(el.children)) observer?.observe(child)
    return () => {
      window.removeEventListener('resize', check)
      observer?.disconnect()
    }
  }, [el, check])
  return [setEl, check, more] as const
}

/**
 * 사이트 머리글(웹·데스크톱 앱 공통) 한 줄(52px): 서비스 이름 · 주 메뉴 · 테마 · 오디오 설정 · 로그인 또는 계정.
 * 그리기만 한다 — 로그인 상태·테마·오디오 설정 창·좁은 폭·앱 안인지는 Navigation이 넘긴다.
 * 좁은 머리글(compact)은 서비스 이름 · 메뉴 버튼이다: 주 메뉴·오디오 설정·테마·계정 항목(또는 로그인)을 버튼 아래 패널(kit Popover) 하나에 모은다.
 * 테마는 로그인 전에도 고른다: 넓은 머리글은 오디오 설정 옆 테마 버튼의 작은 팝업(ThemeMenu), 좁은 머리글은 메뉴 패널 안의 한 줄(셋이 바로 보인다).
 */
export function SiteHeader({ account, plan, compact, nativeApp = false, theme, onOpenAudioSettings, onSignOut }: SiteHeaderProps) {
  const { pathname } = useLocation()
  const headerRef = useRef<HTMLElement | null>(null)
  const [menuWanted, setMenuWanted] = useState(false)
  // 넓어지면 메뉴는 닫힌다 — 다시 좁아져도 닫힌 채다
  if (menuWanted && !compact) setMenuWanted(false)
  const menuOpen = menuWanted && compact
  // 테마 팝업은 넓은 머리글에만 있다 — 좁아지면 닫힌다
  const [themeWanted, setThemeWanted] = useState(false)
  if (themeWanted && compact) setThemeWanted(false)
  const { parts, load: loadParts, hold: holdPlaceholder } = useHeaderParts()
  const themeLabelId = useId()
  // 화면을 옮기면 메뉴·팝업을 닫는다 — 그 화면에 돌아와도 닫혀 있다
  const [seenPath, setSeenPath] = useState(pathname)
  if (seenPath !== pathname) {
    setSeenPath(pathname)
    setMenuWanted(false)
    setThemeWanted(false)
  }
  useReportHeight(headerRef)
  // 바뀐 대신 선 버튼(parts), 넘나든 폭(compact) — 잃은 포커스를 그 폭의 버튼으로
  const keepFocus = useKeepHeaderFocus(headerRef, compact ? '메뉴' : '테마', `${compact}${parts ? 1 : 0}`)
  const [setMenuBody, onMenuScroll, menuMore] = useMoreBelow()

  // 메뉴 안의 링크·버튼을 고르면 닫는다 — 지금 화면으로 가는 링크는 경로가 바뀌지 않아도 닫힌다.
  // 닫히며 포커스는 메뉴 버튼으로 돌아간다(Popover). 오디오 설정 창은 그 버튼을 돌아올 자리로 기억한다.
  // 테마 고르기(라디오)는 닫지 않는다 — 바뀐 화면을 보고 다시 고를 수 있다
  const onMenuClick = (e: MouseEvent) => {
    if ((e.target as Element).closest('a, button:not([role="radio"])')) setMenuWanted(false)
  }

  const navList = (
    <ul className={compact ? styles.menuLinks : styles.links}>
      {NAV_LINKS.map((item) => (
        <li key={item.to}>
          <Link to={item.to} aria-current={isCurrentNav(pathname, item.to) ? 'page' : undefined} className={cx(uiFocusRing, compact ? styles.menuItem : styles.link)}>
            {item.label}
          </Link>
        </li>
      ))}
    </ul>
  )
  const signIn = (
    <Link to="/auth" className={uiButtonClass({ variant: 'primary', touch: true })}>
      로그인
    </Link>
  )
  const signOut = (
    <UiButton touch variant="ghost" onClick={onSignOut}>
      로그아웃
    </UiButton>
  )

  return (
    <header ref={headerRef} className={cx(uiText, styles.header)} data-testid="app-header" onFocus={keepFocus.onFocus} onBlur={keepFocus.onBlur}>
      <nav aria-label="주요 메뉴" className={styles.bar}>
        <Link to="/" className={cx(uiFocusRing, styles.brand)}>
          <span className={styles.mark} aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" focusable="false">
              <path d="M4 14v-4M9 18V6M14 15V9M19 13v-2" />
            </svg>
          </span>
          <span>{SERVICE_NAME}</span>
          {!nativeApp && <small className={styles.edition}>Web</small>}
        </Link>
        {compact ? (
          <div className={styles.actions}>
            {parts ? (
              <parts.SiteMenu open={menuOpen} onOpenChange={setMenuWanted} className={styles.menuPanel}>
                <div ref={setMenuBody} className={styles.menuBody} onClick={onMenuClick} onScroll={onMenuScroll}>
                  {navList}
                  <div className={styles.menuGroup}>
                    <button type="button" className={cx(uiFocusRing, styles.menuItem)} onClick={onOpenAudioSettings}>
                      <Icon name="settings" />
                      오디오 설정
                    </button>
                  </div>
                  <div className={styles.menuGroup}>
                    {account ? (
                      <>
                        <p className={styles.menuEmail}>{account.email}</p>
                        <Link to="/profile" className={cx(uiFocusRing, styles.menuItem)}>
                          <Avatar size="sm" name={account.email} src={account.photoUrl} />
                          프로필
                        </Link>
                        {plan != null && <div className={styles.menuPlan}>{plan}</div>}
                        <button type="button" className={cx(uiFocusRing, styles.menuItem)} onClick={onSignOut}>
                          로그아웃
                        </button>
                      </>
                    ) : (
                      signIn
                    )}
                  </div>
                  {/* 테마는 맨 아래 — 로그인·계정 항목이 먼저 보인다(낮은 화면에서는 패널 안에서 내려 본다) */}
                  <div className={cx(styles.menuGroup, styles.menuTheme)}>
                    <span id={themeLabelId} className={styles.menuThemeLabel}>
                      <Icon name={THEME_CHOICE_INFO[theme.preference].icon} />
                      테마
                    </span>
                    <parts.ThemeChoices layout="segments" value={theme.preference} onChange={theme.onChange} aria-labelledby={themeLabelId} />
                  </div>
                </div>
                {menuMore && (
                  <div className={styles.menuMore} data-testid="menu-more" aria-hidden="true">
                    <Icon name="back" className={styles.menuMoreIcon} />
                  </div>
                )}
              </parts.SiteMenu>
            ) : (
              // 메뉴 조각을 받기 전: 같은 모양의 버튼. 누른 것은 기억했다가 받는 대로 연다
              <IconButton
                touch
                icon="menu"
                aria-label="메뉴"
                aria-haspopup="dialog"
                aria-expanded={false}
                data-placeholder=""
                onPointerDown={holdPlaceholder}
                onClick={() => {
                  setMenuWanted(true)
                  loadParts()
                }}
              />
            )}
          </div>
        ) : (
          <>
            {navList}
            <div className={cx(styles.actions, styles.wideActions)}>
              {parts ? (
                <parts.ThemeMenu
                  open={themeWanted}
                  onOpenChange={setThemeWanted}
                  preference={theme.preference}
                  onChange={theme.onChange}
                  className={styles.themePanel}
                />
              ) : (
                // 테마 팝업 조각을 받기 전: 같은 모양의 버튼. 누른 것은 기억했다가 받는 대로 연다
                <IconButton
                  touch
                  icon={THEME_CHOICE_INFO[theme.preference].icon}
                  aria-label="테마"
                  aria-haspopup="dialog"
                  aria-expanded={false}
                  data-placeholder=""
                  onPointerDown={holdPlaceholder}
                  onClick={() => {
                    setThemeWanted(true)
                    loadParts()
                  }}
                />
              )}
              <IconButton touch icon="settings" aria-label="오디오 설정" onClick={onOpenAudioSettings} />
              {!account ? (
                signIn
              ) : (
                <>
                  {plan}
                  <Link to="/profile" aria-label="프로필" className={cx(uiFocusRing, styles.profile)}>
                    <Avatar name={account.email} src={account.photoUrl} />
                  </Link>
                  <span className={styles.email} title={account.email}>
                    {account.email}
                  </span>
                  {signOut}
                </>
              )}
            </div>
          </>
        )}
      </nav>
    </header>
  )
}
