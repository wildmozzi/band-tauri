import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Avatar, IconButton, ScrollRow, UiButton, uiButtonClass, uiFocusRing, uiText } from '../../shared/ui/kit/core'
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
 * 폭이 좁아도 한 줄(52px)이다: 주 메뉴는 그 자리에서 옆으로 밀고(kit ScrollRow), 계정 항목은 계정 메뉴 버튼 아래에 펼친다(compact).
 */
export function SiteHeader({ account, plan, compact, onOpenAudioSettings, onSignOut }: SiteHeaderProps) {
  const { pathname } = useLocation()
  const headerRef = useRef<HTMLElement | null>(null)
  const accountButtonRef = useRef<HTMLButtonElement | null>(null)
  const menuId = useId()
  const [menuWanted, setMenuWanted] = useState(false)
  const menuOpen = menuWanted && compact && account != null
  const closeMenu = () => setMenuWanted(false)
  // 화면을 옮기면 계정 메뉴를 닫는다 — 그 화면에 돌아와도 닫혀 있다
  const [seenPath, setSeenPath] = useState(pathname)
  if (seenPath !== pathname) {
    setSeenPath(pathname)
    setMenuWanted(false)
  }
  useReportHeight(headerRef)

  // 계정 메뉴 밖을 누르면 닫는다
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      if (!headerRef.current?.contains(e.target as Node)) setMenuWanted(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [menuOpen])

  // 메뉴 안의 항목을 골라 닫히면 포커스가 있던 항목이 사라진다 — 그때만 메뉴를 연 버튼으로 돌려놓는다.
  // Tab으로 나가 닫힌 것은 포커스가 이미 다음 자리에 가 있으므로 건드리지 않는다
  const returnFocus = useRef(false)
  useEffect(() => {
    if (menuOpen || !returnFocus.current) return
    returnFocus.current = false
    accountButtonRef.current?.focus()
  }, [menuOpen])

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !menuOpen) return
    closeMenu()
    accountButtonRef.current?.focus()
  }
  // Tab으로 머리글 밖에 나가면 닫는다(포커스가 어디로도 가지 않는 경우 — 창 전환 — 는 그대로 둔다)
  const onBlur = (e: FocusEvent) => {
    if (menuOpen && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) closeMenu()
  }
  // 메뉴 안의 링크·버튼을 고르면 닫는다 — 지금 화면으로 가는 링크(프로필 화면에서 프로필)는 경로가 바뀌지 않아도 닫힌다
  const onMenuClick = (e: MouseEvent) => {
    if (!(e.target as Element).closest('a, button')) return
    returnFocus.current = true
    closeMenu()
  }

  const signOut = (
    <UiButton touch variant="ghost" onClick={onSignOut}>
      로그아웃
    </UiButton>
  )

  return (
    <header ref={headerRef} className={cx(uiText, styles.header)} data-testid="app-header" onKeyDown={onKeyDown} onBlur={onBlur}>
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
        <ScrollRow as="ul" current={pathname} className={styles.links}>
          {NAV_LINKS.map((item) => (
            <li key={item.to}>
              <Link to={item.to} aria-current={isCurrentNav(pathname, item.to) ? 'page' : undefined} className={cx(uiFocusRing, styles.link)}>
                {item.label}
              </Link>
            </li>
          ))}
        </ScrollRow>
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
              onClick={() => setMenuWanted(!menuOpen)}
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
        <div id={menuId} className={styles.accountMenu} onClick={onMenuClick}>
          <p className={styles.menuEmail}>{account.email}</p>
          <Link to="/profile" className={cx(uiFocusRing, styles.menuProfile)}>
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
