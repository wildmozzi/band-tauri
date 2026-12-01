import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Avatar, IconButton, UiButton, uiButtonClass, uiFocusRing, uiText } from '../../shared/ui/kit/core'
import { cx } from '../../shared/ui/cx'
import { SERVICE_NAME } from '../../shared/lib/brand'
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
  /** 좁은 머리글: 계정 항목(프로필·이메일·요금제·로그아웃)을 계정 메뉴 버튼 아래로 접는다(useCompactHeader) */
  compact: boolean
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
    const observer = new ResizeObserver(apply)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
}

/**
 * 사이트 머리글(웹·데스크톱 앱 공통) 한 줄: 서비스 이름 · 주 메뉴 · 오디오 설정 · 로그인 또는 계정.
 * 그리기만 한다 — 로그인 상태·오디오 설정 창·좁은 폭 판정은 Navigation이 넘긴다.
 * 폭이 좁아도 한 줄(52px)이다: 주 메뉴는 그 자리에서 옆으로 밀고(CSS), 계정 항목은 계정 메뉴 버튼 아래에 펼친다(compact).
 */
export function SiteHeader({ account, plan, compact, onOpenAudioSettings, onSignOut }: SiteHeaderProps) {
  const { pathname } = useLocation()
  const headerRef = useRef<HTMLElement | null>(null)
  const linksRef = useRef<HTMLUListElement | null>(null)
  const accountButtonRef = useRef<HTMLButtonElement | null>(null)
  const menuId = useId()
  // 계정 메뉴는 연 화면에서만 열려 있다 — 다른 화면으로 가면 닫힌다
  const [menuPath, setMenuPath] = useState<string | null>(null)
  const menuOpen = compact && account != null && menuPath === pathname
  const closeMenu = () => setMenuPath(null)
  useReportHeight(headerRef)

  // 옆으로 미는 메뉴에서 지금 화면의 항목이 가려져 있으면 보이는 곳으로 민다(가로로만 — 페이지는 움직이지 않는다)
  useEffect(() => {
    const list = linksRef.current
    const current = list?.querySelector<HTMLElement>('[aria-current="page"]')
    if (!list || !current) return
    const hidden = current.offsetLeft < list.scrollLeft || current.offsetLeft + current.offsetWidth > list.scrollLeft + list.clientWidth
    if (hidden) list.scrollLeft = current.offsetLeft
  }, [pathname, compact])

  // 계정 메뉴 밖을 누르면 닫는다
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (!headerRef.current?.contains(e.target as Node)) setMenuPath(null)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [menuOpen])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !menuOpen) return
    closeMenu()
    accountButtonRef.current?.focus()
  }

  const signOut = (
    <UiButton touch variant="ghost" onClick={onSignOut}>
      로그아웃
    </UiButton>
  )

  return (
    <header ref={headerRef} className={cx(uiText, styles.header)} data-testid="app-header" onKeyDown={onKeyDown}>
      <nav aria-label="주요 메뉴" className={styles.bar}>
        <Link to="/" className={cx(uiFocusRing, styles.brand)}>
          <span className={styles.mark} aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" focusable="false">
              <path d="M4 14v-4M9 18V6M14 15V9M19 13v-2" />
            </svg>
          </span>
          <span className={styles.name}>{SERVICE_NAME}</span>
          <small className={styles.edition}>Web</small>
        </Link>
        <ul ref={linksRef} className={styles.links}>
          {NAV_LINKS.map((item) => (
            <li key={item.to}>
              <Link to={item.to} aria-current={isCurrentNav(pathname, item.to) ? 'page' : undefined} className={cx(uiFocusRing, styles.link)}>
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
        <div className={styles.actions}>
          <IconButton touch icon="settings" aria-label="오디오 설정" onClick={onOpenAudioSettings} />
          {!account ? (
            <Link to="/auth" className={uiButtonClass({ variant: 'primary', touch: true })}>
              로그인
            </Link>
          ) : compact ? (
            <IconButton
              ref={accountButtonRef}
              touch
              icon="user"
              aria-label="계정 메뉴"
              aria-expanded={menuOpen}
              aria-controls={menuOpen ? menuId : undefined}
              onClick={() => setMenuPath(menuOpen ? null : pathname)}
            />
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
      </nav>
      {menuOpen && (
        <div id={menuId} className={styles.accountMenu}>
          <p className={styles.menuEmail}>{account.email}</p>
          <Link to="/profile" className={cx(uiFocusRing, styles.menuProfile)} onClick={closeMenu}>
            <Avatar size="sm" name={account.email} src={account.photoUrl} />
            프로필
          </Link>
          {plan}
          {signOut}
        </div>
      )}
    </header>
  )
}
