// @vitest-environment jsdom
// 사이트 머리글: 메뉴 목적지, 로그인·계정 영역, 좁은 머리글의 메뉴 버튼과 패널 여닫기, 앱 안의 "Web" 표시 — 역할·이름으로 찾는다
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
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
  return render(
    <MemoryRouter initialEntries={[at]}>
      <SiteHeader account={null} plan={<Link to="/pricing">무료 플랜</Link>} compact={false} onOpenAudioSettings={onOpenAudioSettings} onSignOut={onSignOut} {...props} />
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

describe('좁은 머리글: 메뉴 버튼', () => {
  // 이 파일의 첫 좁은 머리글 시험이다 — 메뉴 조각을 아직 받지 않았다
  it('메뉴 조각을 받기 전에 누른 것도 받는 대로 열린다', async () => {
    show({ compact: true })
    const placeholder = menuButton()
    expect(placeholder.getAttribute('aria-expanded')).toBe('false')
    expect(placeholder.getAttribute('aria-haspopup')).toBe('dialog')
    // 누르고 있는 동안 조각이 와도 버튼을 바꾸지 않는다(바뀌면 그 누름의 click이 사라진다)
    fireEvent.pointerDown(placeholder)
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(menuButton()).toBe(placeholder)
    fireEvent.pointerUp(placeholder)
    fireEvent.click(placeholder)
    await waitFor(() => expect(isOpen()).toBe(true))
    expect(panelEl().contains(document.activeElement)).toBe(true)
  })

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
        <SiteHeader account={ACCOUNT} compact={false} onOpenAudioSettings={onOpenAudioSettings} onSignOut={onSignOut} />
      </MemoryRouter>,
    )
    expect(banner().queryByRole('button', { name: '메뉴' })).toBeNull()
    expect(banner().queryByRole('dialog')).toBeNull()
    expect(banner().getAllByRole('button', { name: '로그아웃' })).toHaveLength(1)
    expect(menuLinks()).toHaveLength(MENU.length)
    // 다시 좁아져도 닫힌 채다
    rerender(
      <MemoryRouter initialEntries={['/rooms']}>
        <SiteHeader account={ACCOUNT} compact onOpenAudioSettings={onOpenAudioSettings} onSignOut={onSignOut} />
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

it('머리글 높이를 --ui-nav-height로 알리고, 높이가 바뀌면 다시 알린다', () => {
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
  expect(document.documentElement.style.getPropertyValue('--ui-nav-height')).toBe('60px')
  height.mockRestore()
  vi.unstubAllGlobals()
})
