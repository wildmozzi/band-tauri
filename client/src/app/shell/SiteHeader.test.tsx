// @vitest-environment jsdom
// 사이트 머리글: 메뉴 목적지, 로그인·계정 영역, 좁은 머리글의 계정 메뉴 여닫기 — 역할·이름으로 찾는다
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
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
  return <span data-testid="where">{useLocation().pathname}</span>
}
function show(props: Partial<SiteHeaderProps> = {}, at = '/rooms') {
  onOpenAudioSettings.mockClear()
  onSignOut.mockClear()
  return render(
    <MemoryRouter initialEntries={[at]}>
      <SiteHeader account={null} plan={<a href="/pricing">무료 플랜</a>} compact={false} onOpenAudioSettings={onOpenAudioSettings} onSignOut={onSignOut} {...props} />
      <Where />
    </MemoryRouter>,
  )
}
const where = () => screen.getByTestId('where').textContent
const banner = () => within(screen.getByRole('banner'))
/** 머리글의 한 줄 — 서비스 이름·메뉴·계정이 모두 이 내비게이션 안에 있다 */
const bar = () => within(banner().getByRole('navigation', { name: '주요 메뉴' }))
const menuLinks = () => within(bar().getByRole('list')).getAllByRole('link')
const accountButton = () => bar().getByRole('button', { name: '계정 메뉴' })
const accountMenu = () => within(document.getElementById(accountButton().getAttribute('aria-controls')!)!)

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

describe.each([
  ['넓은 머리글', false],
  ['좁은 머리글', true],
])('%s: 어느 폭에서나 같은 것', (_, compact) => {
  it('머리글 안의 내비게이션은 하나다', () => {
    show({ compact, account: ACCOUNT })
    expect(banner().getAllByRole('navigation')).toHaveLength(1)
  })

  it('메뉴 여섯 곳이 제 주소로 가고, 지금 화면만 aria-current다', () => {
    show({ compact }, '/rooms/room-1')
    expect(menuLinks().map((a) => [a.textContent, a.getAttribute('href')])).toEqual(MENU)
    expect(menuLinks().filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['합주실'])
    fireEvent.click(bar().getByRole('link', { name: '커뮤니티' }))
    expect(where()).toBe('/community')
    expect(menuLinks().filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['커뮤니티'])
  })

  it('서비스 이름은 홈으로, 오디오 설정 버튼은 창을 연다', () => {
    show({ compact })
    fireEvent.click(bar().getByRole('button', { name: '오디오 설정' }))
    expect(onOpenAudioSettings).toHaveBeenCalledTimes(1)
    fireEvent.click(bar().getByRole('link', { name: /^IndigoMuse/ }))
    expect(where()).toBe('/')
  })

  it('로그인 전: 로그인 링크만 있고 계정 항목은 없다', () => {
    show({ compact })
    expect(banner().queryByRole('button', { name: '로그아웃' })).toBeNull()
    expect(banner().queryByRole('button', { name: '계정 메뉴' })).toBeNull()
    expect(banner().queryByRole('link', { name: '프로필' })).toBeNull()
    expect(banner().queryByRole('link', { name: '무료 플랜' })).toBeNull()
    fireEvent.click(bar().getByRole('link', { name: '로그인' }))
    expect(where()).toBe('/auth')
  })
})

describe('넓은 머리글', () => {
  it('로그인 후: 요금제·프로필·이메일·로그아웃이 줄에 놓이고 로그인 링크·계정 메뉴 버튼은 없다', () => {
    show({ account: ACCOUNT })
    expect(bar().queryByRole('link', { name: '로그인' })).toBeNull()
    expect(bar().queryByRole('button', { name: '계정 메뉴' })).toBeNull()
    expect(bar().getByRole('link', { name: '무료 플랜' })).toBeTruthy()
    expect(bar().getByText('doyun@example.com')).toBeTruthy()
    fireEvent.click(bar().getByRole('button', { name: '로그아웃' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)
    fireEvent.click(bar().getByRole('link', { name: '프로필' }))
    expect(where()).toBe('/profile')
  })
})

describe('좁은 머리글의 계정 메뉴', () => {
  it('닫혀 있으면 줄에는 계정 메뉴 버튼뿐이고 프로필·이메일·요금제·로그아웃이 없다', () => {
    show({ account: ACCOUNT, compact: true })
    expect(bar().getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['오디오 설정', '계정 메뉴'])
    expect(accountButton().getAttribute('aria-expanded')).toBe('false')
    expect(accountButton().hasAttribute('aria-controls')).toBe(false)
    expect(banner().queryByRole('link', { name: '프로필' })).toBeNull()
    expect(banner().queryByText('doyun@example.com')).toBeNull()
    expect(banner().queryByRole('link', { name: '무료 플랜' })).toBeNull()
    expect(banner().queryByRole('button', { name: '로그아웃' })).toBeNull()
  })

  it('버튼을 누르면 이메일·프로필·요금제·로그아웃이 펼쳐지고, 버튼이 그 영역을 가리킨다 — 다시 누르면 닫힌다', () => {
    show({ account: ACCOUNT, compact: true })
    fireEvent.click(accountButton())
    expect(accountButton().getAttribute('aria-expanded')).toBe('true')
    expect(accountMenu().getByText('doyun@example.com')).toBeTruthy()
    expect(accountMenu().getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['D프로필', '/profile'],
      ['무료 플랜', '/pricing'],
    ])
    expect(accountMenu().getByRole('link', { name: '프로필' })).toBeTruthy()
    fireEvent.click(accountMenu().getByRole('button', { name: '로그아웃' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)

    fireEvent.click(accountButton())
    expect(accountButton().getAttribute('aria-expanded')).toBe('false')
    expect(banner().queryByRole('button', { name: '로그아웃' })).toBeNull()
  })

  it('프로필로 가면 닫힌다', () => {
    show({ account: ACCOUNT, compact: true })
    fireEvent.click(accountButton())
    fireEvent.click(accountMenu().getByRole('link', { name: '프로필' }))
    expect(where()).toBe('/profile')
    expect(accountButton().getAttribute('aria-expanded')).toBe('false')
  })

  it('메뉴로 다른 화면에 가면 닫힌다', () => {
    show({ account: ACCOUNT, compact: true }, '/rooms')
    fireEvent.click(accountButton())
    fireEvent.click(bar().getByRole('link', { name: '커뮤니티' }))
    expect(where()).toBe('/community')
    expect(accountButton().getAttribute('aria-expanded')).toBe('false')
    expect(banner().queryByRole('button', { name: '로그아웃' })).toBeNull()
  })

  it('Esc로 닫으면 포커스가 계정 메뉴 버튼으로 돌아온다', () => {
    show({ account: ACCOUNT, compact: true })
    fireEvent.click(accountButton())
    const signOut = accountMenu().getByRole('button', { name: '로그아웃' })
    signOut.focus()
    fireEvent.keyDown(signOut, { key: 'Escape' })
    expect(banner().queryByRole('button', { name: '로그아웃' })).toBeNull()
    expect(document.activeElement).toBe(accountButton())
  })

  it('머리글 밖을 누르면 닫히고, 머리글 안을 누르면 그대로다', () => {
    show({ account: ACCOUNT, compact: true })
    fireEvent.click(accountButton())
    fireEvent.pointerDown(accountMenu().getByText('doyun@example.com'))
    expect(accountButton().getAttribute('aria-expanded')).toBe('true')
    fireEvent.pointerDown(screen.getByTestId('where'))
    expect(accountButton().getAttribute('aria-expanded')).toBe('false')
  })

  it('넓어지면 열어 둔 계정 메뉴는 사라지고 계정 항목이 줄에 놓인다', () => {
    const { rerender } = show({ account: ACCOUNT, compact: true })
    fireEvent.click(accountButton())
    rerender(
      <MemoryRouter initialEntries={['/rooms']}>
        <SiteHeader account={ACCOUNT} compact={false} onOpenAudioSettings={onOpenAudioSettings} onSignOut={onSignOut} />
      </MemoryRouter>,
    )
    expect(banner().queryByRole('button', { name: '계정 메뉴' })).toBeNull()
    expect(banner().getAllByRole('button', { name: '로그아웃' })).toHaveLength(1)
    expect(bar().getByRole('link', { name: '프로필' })).toBeTruthy()
  })
})

describe('옆으로 미는 메뉴', () => {
  /** jsdom은 배치를 계산하지 않는다 — 목록의 보이는 폭과 항목의 자리를 정해 준다 */
  function layout(visibleWidth: number) {
    const spies = [
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(visibleWidth),
      vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(60),
      vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
        return MENU.findIndex(([label]) => label === this.textContent) * 60
      }),
    ]
    return () => spies.forEach((spy) => spy.mockRestore())
  }

  it('지금 화면의 항목이 가려져 있으면 그 항목이 보이게 민다, 보이면 그대로 둔다', () => {
    const restore = layout(150)
    // 보이는 폭 150: 처음에는 홈(0~60)·합주실(60~120)만 온전히 보인다
    show({ compact: true }, '/')
    const list = bar().getByRole('list')
    expect(list.scrollLeft).toBe(0)
    // 보이는 항목으로 옮기면 밀지 않는다
    fireEvent.click(bar().getByRole('link', { name: '합주실' }))
    expect(list.scrollLeft).toBe(0)
    // 오른쪽으로 가려진 항목(300~360)
    fireEvent.click(bar().getByRole('link', { name: '노래방(데모)' }))
    expect(list.scrollLeft).toBe(300)
    // 왼쪽으로 가려진 항목(240~300)
    fireEvent.click(bar().getByRole('link', { name: '커뮤니티' }))
    expect(list.scrollLeft).toBe(240)
    restore()
  })
})

it('머리글 높이를 --ui-nav-height로 알린다', () => {
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(52)
  show()
  expect(document.documentElement.style.getPropertyValue('--ui-nav-height')).toBe('52px')
  height.mockRestore()
})
