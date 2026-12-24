/**
 * 여러 스펙이 같이 쓰는 화면 요소 찾기 — 역할·이름으로만 찾는다(새 화면의 클래스 이름은 빌드가 정한다).
 * 앱 틀(사이트 머리글·바닥글)과 합주실 목록.
 */
import { expect, type Locator, type Page } from '@playwright/test'

/** 사이트 머리글. 미리보기(/dev/shell)의 머리글은 실제 틀의 본문 안에 그려져 banner 역할이 아니므로 표식으로 찾는다 — 실제 화면의 역할은 shell 스펙이 본다 */
export const siteHeader = (page: Page): Locator => page.getByTestId('app-header')
/** 머리글의 한 줄(서비스 이름·주 메뉴·계정) */
export const mainNav = (page: Page): Locator => siteHeader(page).getByRole('navigation', { name: '주요 메뉴' })
/** 주 메뉴의 링크 여섯(넓은 머리글은 줄에, 좁은 머리글은 열린 메뉴 패널에 있다) */
export const menuLinks = (page: Page): Locator => mainNav(page).getByRole('list').getByRole('link')
/** 좁은 머리글(폭 900px 이하)의 메뉴 버튼 — 주 메뉴·오디오 설정·계정 항목(또는 로그인)을 모은 패널을 연다 */
export const menuButton = (page: Page): Locator => siteHeader(page).getByRole('button', { name: '메뉴', exact: true })
/** 메뉴 버튼이 여는 패널 */
export const siteMenu = (page: Page): Locator => siteHeader(page).getByRole('dialog', { name: '메뉴' })
/** 좁은 머리글의 메뉴를 열고 패널이 보일 때까지 기다린다(이미 열려 있으면 그대로) */
export async function openSiteMenu(page: Page): Promise<void> {
  if (!(await siteMenu(page).isVisible())) await menuButton(page).click()
  await siteMenu(page).waitFor()
}
/** 넓은 머리글(폭 901px~)의 테마 버튼 — 지금 고른 테마의 아이콘, 누르면 작은 팝업에 시스템 설정·다크·라이트 */
export const themeButton = (page: Page): Locator => siteHeader(page).getByRole('button', { name: '테마', exact: true })
/** 테마 버튼이 여는 팝업 */
export const themePopup = (page: Page): Locator => siteHeader(page).getByRole('dialog', { name: '테마' })
/** 테마 고르기(라디오 묶음)의 한 항목. 넓은 머리글 팝업·좁은 머리글 메뉴 패널·프로필 탭이 같은 부품이다 */
export const themeChoice = (scope: Locator, name: '시스템 설정' | '다크' | '라이트'): Locator => scope.getByRole('radio', { name, exact: true })
/** 그 묶음에서 고른 항목 */
export const chosenTheme = (scope: Locator): Locator => scope.getByRole('radio', { checked: true })
/**
 * 머리글의 지연 조각(메뉴·테마 팝업)이 와서 대신 서 있던 버튼이 진짜 버튼으로 바뀔 때까지 기다린다.
 * 바뀌는 순간 버튼 요소가 새것이 되므로, 버튼들을 한꺼번에 재는 검사(evaluateAll)는 그 뒤에 한다
 */
export async function headerPartsReady(page: Page): Promise<void> {
  await expect(siteHeader(page).locator('[data-placeholder]')).toHaveCount(0)
}
/** 사이트 바닥글 */
export const siteFooter = (page: Page): Locator => page.getByTestId('app-footer')

/** 로그인 화면의 로그인 폼 */
export const signInForm = (page: Page): Locator => page.getByRole('form', { name: '로그인' })

/** 합주실 목록 구획 */
export const roomList = (page: Page): Locator => page.getByRole('region', { name: '공개 합주실' })
/** 목록의 줄 전부(줄 안의 악기 자리 목록은 뺀다) */
export const roomRows = (page: Page): Locator => roomList(page).getByRole('listitem').filter({ has: page.getByRole('heading', { level: 3 }) })
/** 그 이름의 방 한 줄 */
export const roomRow = (page: Page, title: string): Locator => roomRows(page).filter({ has: page.getByRole('heading', { level: 3, name: title }) })
/** 줄을 덮는 방 이름 링크 — 누르면 그 방으로 들어간다 */
export const roomLink = (page: Page, title: string): Locator => roomRow(page, title).getByRole('link')
/** 장르 고르기 버튼 */
export const genreButton = (page: Page, name: string): Locator => page.getByRole('group', { name: '장르' }).getByRole('button', { name, exact: true })

/** 앱 전역 알림 줄(shared/ui/notify NoticeHost) — 실패는 bad(aria-live=assertive), 안내·주의는 calm(polite) 영역에 뜬다 */
export const appNotices = (page: Page, group: 'bad' | 'calm') => page.getByTestId('app-notices').locator(`[data-tone-group="${group}"]`)
