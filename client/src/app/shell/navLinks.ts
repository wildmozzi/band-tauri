/** 사이트 머리글의 주 메뉴. 경로는 routeTable.ts에 있는 것만 적는다(SiteHeader.test가 대조한다) */
export const NAV_LINKS = [
  { to: '/', label: '홈' },
  { to: '/rooms', label: '합주실' },
  { to: '/recording', label: '녹음' },
  { to: '/mix', label: 'Mix Lab' },
  { to: '/community', label: '커뮤니티' },
  { to: '/karaoke', label: '노래방(데모)' },
] as const

/** 지금 보는 화면이 그 메뉴에 속하는가 — 홈은 정확히 그 주소일 때만, 나머지는 하위 화면(/rooms/:id, /community/create)도 포함 */
export function isCurrentNav(pathname: string, to: string): boolean {
  return to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`)
}
