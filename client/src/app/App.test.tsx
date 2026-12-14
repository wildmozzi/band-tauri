// @vitest-environment jsdom
// 앱 조립: 화면이 틀 숨김을 요청하면 머리글·바닥글이 사라지고, 미니 플레이어·업데이트 알림은 어느 화면에서나 놓인다
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import App from './App'

type Children = { children: ReactNode }

vi.mock('../features/auth', () => ({ AuthProvider: ({ children }: Children) => <>{children}</> }))
vi.mock('../features/room', () => ({
  RoomProvider: ({ children }: Children) => <>{children}</>,
  FloatingMiniPlayer: () => <div role="region" aria-label="미니 플레이어" />,
  SessionEndedNotice: () => null,
}))
vi.mock('../features/settings', () => ({
  AudioSettingsProvider: ({ children }: Children) => <>{children}</>,
  UpdateNotice: () => <div role="status">업데이트 알림</div>,
}))
vi.mock('../features/payment', () => ({
  PremiumProvider: ({ children }: Children) => <>{children}</>,
  PremiumModal: () => null,
  usePremium: () => ({ premiumModal: { isOpen: false, feature: '', requiredPlan: 'standard' }, closePremiumModal: () => {} }),
}))
vi.mock('./shell/Navigation', () => ({ Navigation: ({ hidden }: { hidden: boolean }) => (hidden ? null : <header>머리글</header>) }))
vi.mock('./routes', async () => {
  // 이 공장은 파일 맨 위로 끌어올려져 JSX 런타임보다 먼저 돈다 — 요소는 createElement로 만든다
  const { createElement } = await import('react')
  const { useHideAppChrome } = await import('../shared/lib/appChrome')
  function FullWindowScreen() {
    useHideAppChrome()
    return createElement('p', null, '창 전체를 쓰는 화면')
  }
  return {
    APP_ROUTES: [
      { path: '/', element: createElement('p', null, '홈 화면') },
      { path: '/full', element: createElement(FullWindowScreen) },
    ],
  }
})

const show = (path: string) => {
  window.history.replaceState(null, '', path)
  return render(<App />)
}
afterEach(cleanup)

describe('App', () => {
  it('보통 화면: 머리글 · 본문 · 바닥글, 그리고 미니 플레이어와 업데이트 알림', () => {
    show('/')
    expect(screen.getByRole('banner')).toBeTruthy()
    expect(screen.getByRole('main').textContent).toBe('홈 화면')
    expect(screen.getByRole('contentinfo')).toBeTruthy()
    expect(screen.getByRole('region', { name: '미니 플레이어' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('업데이트 알림')
  })

  it('창 전체를 쓰는 화면: 머리글과 바닥글을 그리지 않는다 — 미니 플레이어와 업데이트 알림은 남는다', () => {
    show('/full')
    expect(screen.getByRole('main').textContent).toBe('창 전체를 쓰는 화면')
    expect(screen.queryByRole('banner')).toBeNull()
    expect(screen.queryByRole('contentinfo')).toBeNull()
    expect(screen.getByRole('region', { name: '미니 플레이어' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('업데이트 알림')
  })
})
