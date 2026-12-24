// @vitest-environment jsdom
// 사이트 머리글: 메뉴 목적지, 로그인·계정 영역, 테마 고르기(넓은 머리글의 팝업·메뉴 패널의 한 줄), 좁은 머리글의 메뉴 버튼과 패널 여닫기,
// 앱 안의 "Web" 표시 — 역할·이름으로 찾는다
import { act, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import type { ThemePreference } from '../../shared/lib/theme'
import { ROUTE_TABLE } from '../routeTable'
import { isCurrentNav, NAV_LINKS } from './navLinks'
import { SiteHeader, type SiteHeaderProps } from './SiteHeader'

afterEach(cleanup)

const ACCOUNT = { email: 'doyun@example.com', photoUrl: null }
const MENU = [
  ['홈', '/'],
  ['합주실', '/rooms'],
  ['녹음', '/recording'],
  ['Mix Lab', '/mix'],
  ['커뮤니티', '/community'],
  ['노래방(데모)', '/karaoke'],
]
const onOpenAudioSettings = vi.fn()
const onSignOut = vi.fn()
const onThemeChange = vi.fn()
const THEMES = ['시스템 설정', '다크', '라이트']

/** 테마 값을 가진 머리글(실제 앱에서는 Navigation이 useTheme으로 준다) — 고르면 그 값으로 다시 그린다 */
function Header(props: Partial<SiteHeaderProps>) {
  const [preference, setPreference] = useState<ThemePreference>('system')
  const onChange = (next: ThemePreference) => {
    onThemeChange(next)
    setPreference(next)
  }
  return (
    <SiteHeader
      account={null}
      plan={<Link to="/pricing">무료 플랜</Link>}
      compact={false}
      theme={{ preference, onChange }}
      onOpenAudioSettings={onOpenAudioSettings}
      onSignOut={onSignOut}
      {...props}
    />
  )
}

function Where() {
  const navigate = useNavigate()
  return (
    <>
      <span data-testid="where">{useLocation().pathname}</span>
      <button onClick={() => navigate(-1)}>뒤로</button>
      <button onClick={() => navigate('/community')}>다른 화면으로</button>
    </>
  )
}
function show(props: Partial<SiteHeaderProps> = {}, at = '/rooms') {
  onOpenAudioSettings.mockClear()
  onSignOut.mockClear()
  onThemeChange.mockClear()
  return render(
    <MemoryRouter initialEntries={[at]}>
      <Header {...props} />
      <Where />
    </MemoryRouter>,
  )
}
const where = () => screen.getByTestId('where').textContent
const banner = () => within(screen.getByRole('banner'))
/** 머리글의 한 줄 — 서비스 이름·메뉴·계정이 모두 이 내비게이션 안에 있다 */
const bar = () => within(banner().getByRole('navigation', { name: '주요 메뉴' }))
/** 넓은 머리글: 줄에 놓인 주 메뉴. 좁은 머리글: 열린 패널 안의 주 메뉴 */
const menuLinks = (scope = bar()) => within(scope.getByRole('list')).getAllByRole('link')
const menuButton = () => bar().getByRole('button', { name: '메뉴' })
/** 메뉴 버튼이 가리키는 패널 */
const panelEl = () => document.getElementById(menuButton().getAttribute('aria-controls')!)!
const panel = () => within(panelEl())
const isOpen = () => menuButton().getAttribute('aria-expanded') === 'true'
/** 메뉴 버튼을 누르고 패널이 열릴 때까지 기다린다(메뉴는 지연 조각 — 처음 한 번은 받는 동안 기다린다) */
async function openMenu() {
  fireEvent.click(menuButton())
  await waitFor(() => expect(isOpen()).toBe(true))
}
const current = (links: HTMLElement[]) => links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)
/** 넓은 머리글의 테마 버튼과 그 팝업 */
const themeButton = () => bar().getByRole('button', { name: '테마' })
const themePopup = () => document.getElementById(themeButton().getAttribute('aria-controls')!)!
const themeOpen = () => themeButton().getAttribute('aria-expanded') === 'true'
async function openThemePopup() {
  fireEvent.click(themeButton())
  await waitFor(() => expect(themeOpen()).toBe(true))
}
/** 라디오 묶음의 항목 이름과 고른 것 */
const radios = (group: HTMLElement) => within(group).getAllByRole('radio')
const checked = (group: HTMLElement) => radios(group).filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent)
/** 버튼 안 선 아이콘의 모양(path d) — 아이콘이 바뀌었는지 본다 */
const iconOf = (el: HTMLElement) => el.querySelector('svg')!.innerHTML

// 이 파일의 첫 시험이다 — 머리글의 지연 조각(메뉴·테마 팝업)을 아직 받지 않았다(조각은 모듈에 한 번 받아 둔다).
// 받기 전에는 두 버튼 다 같은 모양의 대신 선 버튼이고, 누른 것은 받는 대로 열린다(메뉴·테마가 같은 useHeaderParts를 쓴다 — 누름은 테마 버튼으로 본다)
it('지연 조각을 받기 전: 메뉴 버튼·테마 버튼이 대신 서 있고, 누른 테마 버튼은 받는 대로 열린다', async () => {
  render(
    <MemoryRouter initialEntries={['/rooms']}>
      <Header compact />
      <Header />
    </MemoryRouter>,
  )
  const [narrow, wide] = screen.getAllByRole('navigation', { name: '주요 메뉴' }).map((nav) => within(nav))
  const menuPlaceholder = narrow.getByRole('button', { name: '메뉴' })
  const themePlaceholder = wide.getByRole('button', { name: '테마' })
  for (const placeholder of [menuPlaceholder, themePlaceholder]) {
    expect(placeholder.getAttribute('aria-expanded')).toBe('false')
    expect(placeholder.getAttribute('aria-haspopup')).toBe('dialog')
  }
  // 누르고 있는 동안 조각이 와도 버튼을 바꾸지 않는다(바뀌면 그 누름의 click이 사라진다)
  fireEvent.pointerDown(themePlaceholder)
  // 조각이 왔다 — 누르지 않은 머리글은 받는 대로 바뀐다. 누르고 있는 쪽은 그대로다
  await waitFor(() => expect(narrow.getByRole('button', { name: '메뉴' })).not.toBe(menuPlaceholder))
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(wide.getByRole('button', { name: '테마' })).toBe(themePlaceholder)
  fireEvent.pointerUp(themePlaceholder)
  fireEvent.click(themePlaceholder)
  await waitFor(() => expect(wide.getByRole('button', { name: '테마' }).getAttribute('aria-expanded')).toBe('true'))
  expect(wide.getByRole('dialog', { name: '테마' }).contains(document.activeElement)).toBe(true)
  cleanup()
})

describe('메뉴 목록', () => {
  it('모든 목적지가 라우트 표에 있다', () => {
    const paths: string[] = ROUTE_TABLE.map((r) => r.path)
    expect(NAV_LINKS.filter((item) => !paths.includes(item.to))).toEqual([])
  })

  it('지금 화면: 홈은 정확히 그 주소, 나머지는 하위 화면도 포함한다', () => {
    expect(isCurrentNav('/', '/')).toBe(true)
    expect(isCurrentNav('/rooms', '/')).toBe(false)
    expect(isCurrentNav('/rooms/abc', '/rooms')).toBe(true)
    expect(isCurrentNav('/roomsx', '/rooms')).toBe(false)
    expect(isCurrentNav('/community/create', '/community')).toBe(true)
  })
})

describe('서비스 이름 옆 "Web" 표시', () => {
  it.each([false, true])('웹에서는 보이고 데스크톱 앱 안에서는 없다 (좁은 머리글 %s)', (compact) => {
    show({ compact })
    expect(bar().getByRole('link', { name: /^IndigoMuse/ }).textContent).toBe('IndigoMuseWeb')
    cleanup()
    show({ compact, nativeApp: true })
    expect(bar().getByRole('link', { name: /^IndigoMuse/ }).textContent).toBe('IndigoMuse')
    expect(banner().queryByText('Web')).toBeNull()
  })
})

describe('넓은 머리글', () => {
  it('머리글 안의 내비게이션은 하나이고 메뉴 버튼은 없다', () => {
    show({ account: ACCOUNT })
    expect(banner().getAllByRole('navigation')).toHaveLength(1)
    expect(bar().queryByRole('button', { name: '메뉴' })).toBeNull()
  })

  it('메뉴 여섯 곳이 줄에 놓여 제 주소로 가고, 지금 화면만 aria-current다', () => {
    show({}, '/rooms/room-1')
    expect(menuLinks().map((a) => [a.textContent, a.getAttribute('href')])).toEqual(MENU)
    expect(current(menuLinks())).toEqual(['합주실'])
    fireEvent.click(bar().getByRole('link', { name: '커뮤니티' }))
    expect(where()).toBe('/community')
    expect(current(menuLinks())).toEqual(['커뮤니티'])
  })

  it.each([
    ['로그인 전', null, ['테마', '오디오 설정']],
    ['로그인 후', ACCOUNT, ['테마', '오디오 설정', '로그아웃']],
  ])('테마 버튼은 오디오 설정 바로 앞에 있다 (%s)', (_, account, buttons) => {
    show({ account })
    expect(bar().getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(buttons)
  })

  it('서비스 이름은 홈으로, 오디오 설정 버튼은 창을 연다', () => {
    show()
    fireEvent.click(bar().getByRole('button', { name: '오디오 설정' }))
    expect(onOpenAudioSettings).toHaveBeenCalledTimes(1)
    fireEvent.click(bar().getByRole('link', { name: /^IndigoMuse/ }))
    expect(where()).toBe('/')
  })

  it('로그인 전: 로그인 링크만 있고 계정 항목은 없다', () => {
    show()
    expect(banner().queryByRole('button', { name: '로그아웃' })).toBeNull()
    expect(banner().queryByRole('link', { name: '프로필' })).toBeNull()
    expect(banner().queryByRole('link', { name: '무료 플랜' })).toBeNull()
    fireEvent.click(bar().getByRole('link', { name: '로그인' }))
    expect(where()).toBe('/auth')
  })

  it('로그인 후: 요금제·프로필·이메일·로그아웃이 줄에 놓이고 로그인 링크는 없다', () => {
    show({ account: ACCOUNT })
    expect(bar().queryByRole('link', { name: '로그인' })).toBeNull()
    expect(bar().getByRole('link', { name: '무료 플랜' })).toBeTruthy()
    expect(bar().getByText('doyun@example.com')).toBeTruthy()
    fireEvent.click(bar().getByRole('button', { name: '로그아웃' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)
    fireEvent.click(bar().getByRole('link', { name: '프로필' }))
    expect(where()).toBe('/profile')
  })
})

describe('넓은 머리글: 테마 팝업', () => {
  it.each([null, ACCOUNT])('테마 버튼을 누르면 작은 팝업에 셋이 있고 지금 고른 것에 포커스가 있다 (계정 %o)', async (account) => {
    show({ account })
    await openThemePopup()
    const popup = themePopup()
    expect(popup.getAttribute('role')).toBe('dialog')
    expect(popup.getAttribute('aria-label')).toBe('테마')
    const group = within(popup).getByRole('radiogroup', { name: '테마' })
    expect(radios(group).map((r) => r.textContent)).toEqual(THEMES)
    expect(checked(group)).toEqual(['시스템 설정'])
    expect(document.activeElement).toBe(within(group).getByRole('radio', { name: '시스템 설정' }))
  })

  it('고르면 바로 바뀌고 팝업은 열린 채다. 버튼의 아이콘이 고른 테마로 바뀐다', async () => {
    show()
    const before = iconOf(themeButton())
    await openThemePopup()
    const group = within(themePopup()).getByRole('radiogroup')
    fireEvent.click(within(group).getByRole('radio', { name: '라이트' }))
    expect(onThemeChange).toHaveBeenLastCalledWith('light')
    expect(checked(group)).toEqual(['라이트'])
    expect(themeOpen()).toBe(true)
    expect(iconOf(themeButton())).not.toBe(before)
    // 화살표로 옮기면 그 항목을 고른다
    fireEvent.keyDown(document.activeElement ?? group, { key: 'ArrowUp' })
    expect(onThemeChange).toHaveBeenCalledTimes(2)
  })

  it('Esc로 닫으면 포커스가 테마 버튼으로 돌아온다', async () => {
    show()
    await openThemePopup()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(themeOpen()).toBe(false)
    expect(banner().queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(themeButton())
  })

  it('바깥을 누르면 닫히고, 팝업 안을 누르면 그대로다. 버튼을 다시 누르면 닫힌다', async () => {
    show()
    await openThemePopup()
    fireEvent.pointerDown(within(themePopup()).getByRole('radio', { name: '다크' }))
    expect(themeOpen()).toBe(true)
    fireEvent.pointerDown(screen.getByTestId('where'))
    expect(themeOpen()).toBe(false)
    await openThemePopup()
    fireEvent.click(themeButton())
    expect(themeOpen()).toBe(false)
  })

  it('화면을 옮기면 닫힌다', async () => {
    show()
    await openThemePopup()
    fireEvent.click(screen.getByRole('button', { name: '다른 화면으로' }))
    expect(themeOpen()).toBe(false)
  })

  it('좁아지면 테마 팝업은 사라지고 메뉴 패널 안에서 같은 값을 보인다', async () => {
    const { rerender } = show()
    await openThemePopup()
    fireEvent.click(within(themePopup()).getByRole('radio', { name: '다크' }))
    rerender(
      <MemoryRouter initialEntries={['/rooms']}>
        <Header compact />
      </MemoryRouter>,
    )
    expect(banner().queryByRole('dialog')).toBeNull()
    expect(bar().queryByRole('button', { name: '테마' })).toBeNull()
    await openMenu()
    expect(checked(panel().getByRole('radiogroup', { name: '테마' }))).toEqual(['다크'])
  })
})

describe('폭이 바뀌어 머리글 버튼이 사라질 때의 포커스 (#287 리뷰 L-2)', () => {
  const at = (props: Partial<SiteHeaderProps>) => (
    <MemoryRouter initialEntries={['/rooms']}>
      <Header {...props} />
      <Where />
    </MemoryRouter>
  )

  it('테마 팝업 안에 있던 포커스는 좁아지면 메뉴 버튼으로 간다', async () => {
    const { rerender } = show()
    await openThemePopup()
    expect(themePopup().contains(document.activeElement)).toBe(true)
    rerender(at({ compact: true }))
    expect(document.activeElement).toBe(menuButton())
  })

  it('메뉴 패널 안에 있던 포커스는 넓어지면 테마 버튼으로 간다', async () => {
    const { rerender } = show({ compact: true })
    await openMenu()
    expect(panelEl().contains(document.activeElement)).toBe(true)
    rerender(at({}))
    expect(document.activeElement).toBe(themeButton())
  })

  it('머리글 밖에 있던 포커스는 건드리지 않는다', async () => {
    const { rerender } = show()
    const outside = screen.getByRole('button', { name: '뒤로' })
    outside.focus()
    rerender(at({ compact: true }))
    expect(document.activeElement).toBe(outside)
    rerender(at({}))
    expect(document.activeElement).toBe(outside)
  })

  it('머리글에서 빈 곳으로 놓은 포커스(body)는 다시 가져오지 않는다', async () => {
    const { rerender } = show()
    // jsdom은 아무것도 그리지 않는다(getClientRects가 늘 비었다) — 그려진 버튼에서 놓은 것으로 둔다
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 32, 32)] as unknown as DOMRectList)
    themeButton().focus()
    themeButton().blur()
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    rects.mockRestore()
    rerender(at({ compact: true }))
    expect(document.activeElement).toBe(document.body)
  })
})

describe('좁은 머리글: 메뉴 버튼', () => {
  it('메뉴 조각을 받은 뒤에는 대신 선 버튼이 진짜 버튼으로 바뀐다(누르고 있지 않을 때)', async () => {
    show({ compact: true })
    await openMenu()
    fireEvent.click(menuButton())
    expect(isOpen()).toBe(false)
  })

  it.each([
    ['로그인 전', null],
    ['로그인 후', ACCOUNT],
  ])('닫혀 있으면 줄에는 서비스 이름과 메뉴 버튼뿐이다 (%s)', (_, account) => {
    show({ account, compact: true })
    expect(banner().getAllByRole('navigation')).toHaveLength(1)
    expect(bar().getAllByRole('link').map((a) => a.textContent)).toEqual(['IndigoMuseWeb'])
    expect(bar().getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['메뉴'])
    expect(menuButton().getAttribute('aria-expanded')).toBe('false')
    expect(menuButton().getAttribute('aria-haspopup')).toBe('dialog')
    expect(menuButton().hasAttribute('aria-controls')).toBe(false)
    expect(banner().queryByRole('dialog')).toBeNull()
  })

  it('버튼을 누르면 패널이 열려 포커스가 안으로 가고, 버튼이 그 패널을 가리킨다 — 패널은 주요 메뉴 안에 있다', async () => {
    show({ compact: true })
    await openMenu()
    const el = panelEl()
    expect(el.getAttribute('role')).toBe('dialog')
    expect(el.getAttribute('aria-label')).toBe('메뉴')
    expect(banner().getByRole('navigation', { name: '주요 메뉴' }).contains(el)).toBe(true)
    expect(el.contains(document.activeElement)).toBe(true)
    // 다시 누르면 닫힌다
    fireEvent.click(menuButton())
    expect(isOpen()).toBe(false)
    expect(banner().queryByRole('dialog')).toBeNull()
  })

  it('패널: 메뉴 여섯 곳(지금 화면 표시) · 오디오 설정 · 로그인 (로그인 전)', async () => {
    show({ compact: true }, '/rooms/room-1')
    await openMenu()
    expect(menuLinks(panel()).map((a) => [a.textContent, a.getAttribute('href')])).toEqual(MENU)
    expect(current(menuLinks(panel()))).toEqual(['합주실'])
    expect(panel().getAllByRole('button').map((b) => b.textContent)).toEqual(['오디오 설정'])
    expect(radios(panel().getByRole('radiogroup', { name: '테마' })).map((r) => r.textContent)).toEqual(THEMES)
    expect(panel().getByRole('link', { name: '로그인' }).getAttribute('href')).toBe('/auth')
    expect(panel().queryByRole('button', { name: '로그아웃' })).toBeNull()
    expect(panel().queryByRole('link', { name: '프로필' })).toBeNull()
  })

  it('패널: 로그인 후에는 로그인 대신 이메일 · 프로필 · 요금제 · 로그아웃', async () => {
    show({ account: ACCOUNT, compact: true })
    await openMenu()
    expect(panel().getByText('doyun@example.com')).toBeTruthy()
    expect(panel().queryByRole('link', { name: '로그인' })).toBeNull()
    const links = panel().getAllByRole('link').slice(MENU.length)
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['D프로필', '/profile'],
      ['무료 플랜', '/pricing'],
    ])
    expect(panel().getAllByRole('button').map((b) => b.textContent)).toEqual(['오디오 설정', '로그아웃'])
    expect(radios(panel().getByRole('radiogroup', { name: '테마' })).map((r) => r.textContent)).toEqual(THEMES)
  })

  it('테마 한 줄: 셋이 바로 보이고, 고르면 바뀌고 메뉴는 열린 채다(포커스도 그 자리)', async () => {
    show({ compact: true })
    await openMenu()
    const group = panel().getByRole('radiogroup', { name: '테마' })
    expect(checked(group)).toEqual(['시스템 설정'])
    const light = within(group).getByRole('radio', { name: '라이트' })
    light.focus()
    fireEvent.click(light)
    expect(onThemeChange).toHaveBeenLastCalledWith('light')
    expect(isOpen()).toBe(true)
    expect(checked(panel().getByRole('radiogroup', { name: '테마' }))).toEqual(['라이트'])
    expect(document.activeElement).toBe(light)
  })

  it.each(MENU)('메뉴의 "%s"를 고르면 그 주소로 가고 닫히며, 포커스는 메뉴 버튼으로 돌아온다', async (name, to) => {
    show({ compact: true }, to === '/rooms' ? '/' : '/rooms')
    await openMenu()
    const link = panel().getByRole('link', { name })
    link.focus()
    fireEvent.click(link)
    expect(where()).toBe(to)
    expect(isOpen()).toBe(false)
    expect(banner().queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(menuButton())
    // 옮겨 간 화면에서 다시 열면 그 메뉴가 지금 화면이다
    await openMenu()
    expect(current(menuLinks(panel()))).toEqual([name])
  })

  it('지금 화면으로 가는 항목을 골라도 닫힌다, 패널의 빈 곳을 누르면 그대로다', async () => {
    show({ account: ACCOUNT, compact: true }, '/profile')
    await openMenu()
    fireEvent.click(panel().getByText('doyun@example.com'))
    expect(isOpen()).toBe(true)
    fireEvent.click(panel().getByRole('link', { name: '프로필' }))
    expect(where()).toBe('/profile')
    expect(isOpen()).toBe(false)
  })

  it('오디오 설정을 고르면 창을 열고 닫힌다', async () => {
    show({ compact: true })
    await openMenu()
    fireEvent.click(panel().getByRole('button', { name: '오디오 설정' }))
    expect(onOpenAudioSettings).toHaveBeenCalledTimes(1)
    expect(isOpen()).toBe(false)
  })

  it('로그인을 고르면 로그인 화면으로 가고 닫힌다', async () => {
    show({ compact: true })
    await openMenu()
    fireEvent.click(panel().getByRole('link', { name: '로그인' }))
    expect(where()).toBe('/auth')
    expect(isOpen()).toBe(false)
  })

  it('로그아웃을 고르면 로그아웃을 부르고 닫힌다', async () => {
    show({ account: ACCOUNT, compact: true })
    await openMenu()
    fireEvent.click(panel().getByRole('button', { name: '로그아웃' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)
    expect(isOpen()).toBe(false)
  })

  it.each(['프로필', '무료 플랜'])('"%s"로 가면 닫히고, 그 화면에 돌아와도 닫혀 있다', async (name) => {
    show({ account: ACCOUNT, compact: true })
    await openMenu()
    fireEvent.click(panel().getByRole('link', { name }))
    expect(where()).not.toBe('/rooms')
    expect(isOpen()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '뒤로' }))
    expect(where()).toBe('/rooms')
    expect(isOpen()).toBe(false)
    expect(banner().queryByRole('button', { name: '로그아웃' })).toBeNull()
    // 다시 열 수 있다
    await openMenu()
    expect(panel().getByRole('button', { name: '로그아웃' })).toBeTruthy()
  })

  it('Esc로 닫으면 포커스가 메뉴 버튼으로 돌아온다', async () => {
    show({ account: ACCOUNT, compact: true })
    await openMenu()
    const signOut = panel().getByRole('button', { name: '로그아웃' })
    signOut.focus()
    fireEvent.keyDown(signOut, { key: 'Escape' })
    expect(isOpen()).toBe(false)
    expect(banner().queryByRole('button', { name: '로그아웃' })).toBeNull()
    expect(document.activeElement).toBe(menuButton())
  })

  it('바깥을 누르면 닫히고, 패널 안을 누르면 그대로다', async () => {
    show({ account: ACCOUNT, compact: true })
    await openMenu()
    fireEvent.pointerDown(panel().getByText('doyun@example.com'))
    expect(isOpen()).toBe(true)
    fireEvent.pointerDown(screen.getByTestId('where'))
    expect(isOpen()).toBe(false)
  })

  it('Tab으로 패널 밖에 나가면 닫히고 포커스는 나간 자리에 둔다, 패널 안에서 옮겨 다니는 동안은 열려 있다', async () => {
    show({ account: ACCOUNT, compact: true })
    await openMenu()
    const signOut = panel().getByRole('button', { name: '로그아웃' })
    fireEvent.blur(signOut, { relatedTarget: panel().getByRole('link', { name: '프로필' }) })
    expect(isOpen()).toBe(true)
    // 창을 바꿔 포커스가 어디로도 가지 않은 경우는 그대로 둔다
    fireEvent.blur(signOut, { relatedTarget: null })
    expect(isOpen()).toBe(true)
    const outside = screen.getByRole('button', { name: '뒤로' })
    outside.focus()
    fireEvent.blur(signOut, { relatedTarget: outside })
    expect(isOpen()).toBe(false)
    expect(document.activeElement).toBe(outside)
  })

  it('넓어지면 열어 둔 패널은 사라지고 메뉴와 계정 항목이 줄에 놓인다', async () => {
    const { rerender } = show({ account: ACCOUNT, compact: true })
    await openMenu()
    rerender(
      <MemoryRouter initialEntries={['/rooms']}>
        <Header account={ACCOUNT} compact={false} />
      </MemoryRouter>,
    )
    expect(banner().queryByRole('button', { name: '메뉴' })).toBeNull()
    expect(banner().queryByRole('dialog')).toBeNull()
    expect(banner().getAllByRole('button', { name: '로그아웃' })).toHaveLength(1)
    expect(menuLinks()).toHaveLength(MENU.length)
    // 다시 좁아져도 닫힌 채다
    rerender(
      <MemoryRouter initialEntries={['/rooms']}>
        <Header account={ACCOUNT} compact />
      </MemoryRouter>,
    )
    expect(isOpen()).toBe(false)
    expect(banner().queryByRole('dialog')).toBeNull()
  })

  it('패널 밖의 일로 화면이 바뀌어도(누르기 없이) 닫힌다', async () => {
    show({ compact: true })
    await openMenu()
    // fireEvent.click은 pointerdown을 보내지 않는다 — 바깥 누르기가 아니라 화면이 바뀐 것으로 닫혀야 한다
    fireEvent.click(screen.getByRole('button', { name: '다른 화면으로' }))
    expect(where()).toBe('/community')
    expect(isOpen()).toBe(false)
  })
})

it('머리글 높이를 --ui-nav-height로 알리고, 높이가 바뀌면 다음 프레임에 다시 알린다(관찰 콜백 안에서 화면을 바꾸지 않는다, P2-36 ①)', async () => {
  const observed: Array<{ el: Element; run: () => void }> = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly run: () => void) {}
      observe(el: Element) {
        observed.push({ el, run: this.run })
      }
      disconnect() {}
    },
  )
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(52)
  show()
  expect(document.documentElement.style.getPropertyValue('--ui-nav-height')).toBe('52px')
  height.mockReturnValue(60)
  observed.find((o) => o.el === screen.getByRole('banner'))!.run()
  expect(document.documentElement.style.getPropertyValue('--ui-nav-height')).toBe('52px')
  await new Promise((resolve) => requestAnimationFrame(resolve))
  expect(document.documentElement.style.getPropertyValue('--ui-nav-height')).toBe('60px')
  height.mockRestore()
  vi.unstubAllGlobals()
})
