// @vitest-environment jsdom
// 앱 조립: 화면이 틀 숨김을 요청하면 머리글·바닥글이 사라지고, 미니 플레이어·업데이트 알림은 어느 화면에서나 놓인다
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import App from './App'
import { SCREEN_ERROR_TITLE } from './AppErrorBoundary'
import { PIECE_ERROR_MESSAGE } from '../shared/lib/preloadable'

type Children = { children: ReactNode }

// 오류 경계 자리(#343 리뷰 H-1): 라우트 밖 겹이 멈춰도 RoomProvider(합주 세션)가 언마운트되지 않는지 센다
const h = vi.hoisted(() => ({ roomProviderUnmounts: 0, miniPlayerThrows: false, headerPieceThrows: false }))

vi.mock('../features/auth', () => ({ AuthProvider: ({ children }: Children) => <>{children}</> }))
vi.mock('../features/room', async () => {
  const { createElement, Fragment, useEffect } = await import('react')
  return {
    RoomProvider: ({ children }: Children) => {
      useEffect(() => () => void (h.roomProviderUnmounts += 1), [])
      return createElement(Fragment, null, children)
    },
    FloatingMiniPlayer: () => {
      if (h.miniPlayerThrows) throw new Error('미니 플레이어 오류')
      return createElement('div', { role: 'region', 'aria-label': '미니 플레이어' })
    },
    SessionEndedNotice: () => null,
    SessionRescue: () => createElement('div', { role: 'region', 'aria-label': '합주실 연결' }),
  }
})
vi.mock('../features/settings', () => ({
  AudioSettingsProvider: ({ children }: Children) => <>{children}</>,
  UpdateNotice: () => <div role="status">업데이트 알림</div>,
}))
vi.mock('../features/payment', () => ({
  PremiumProvider: ({ children }: Children) => <>{children}</>,
  PremiumModal: () => null,
  usePremium: () => ({ premiumModal: { isOpen: false, feature: '', requiredPlan: 'standard' }, closePremiumModal: () => {} }),
}))
// 머리글: 연주 중에도 여는 지연 창(오디오 설정 같은 preloadable 조각)을 하나 둔다 — headerPieceThrows면 그 창이 그리다가 던진다
vi.mock('./shell/Navigation', async () => {
  const { createElement, Fragment } = await import('react')
  const { preloadableModule } = await import('../shared/lib/preloadable')
  const Dialog = ({ onClose }: { onClose: () => void }) => {
    if (h.headerPieceThrows) throw new Error('창 오류')
    return createElement('div', { role: 'dialog', 'aria-label': '오디오 설정', onClick: onClose })
  }
  const LazyDialog = preloadableModule(async () => ({ Dialog })).component('Dialog')
  return {
    Navigation: ({ hidden }: { hidden: boolean }) =>
      hidden ? null : createElement(Fragment, null, createElement('header', null, '머리글'), createElement(LazyDialog, { onClose: () => {} })),
  }
})
vi.mock('./routes', async () => {
  // 이 공장은 파일 맨 위로 끌어올려져 JSX 런타임보다 먼저 돈다 — 요소는 createElement로 만든다
  const { createElement } = await import('react')
  const { useHideAppChrome } = await import('../shared/lib/appChrome')
  function BrokenScreen(): never {
    throw new Error('화면 오류')
  }
  function FullWindowScreen() {
    useHideAppChrome()
    return createElement('p', null, '창 전체를 쓰는 화면')
  }
  return {
    APP_ROUTES: [
      { path: '/', element: createElement('p', null, '홈 화면') },
      { path: '/full', element: createElement(FullWindowScreen) },
      { path: '/broken', element: createElement(BrokenScreen) },
    ],
  }
})

const show = (path: string) => {
  window.history.replaceState(null, '', path)
  return render(<App />)
}
afterEach(() => {
  cleanup()
  Object.assign(h, { roomProviderUnmounts: 0, miniPlayerThrows: false, headerPieceThrows: false })
})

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

describe('오류 경계 자리 (P2-39 ②, #343 리뷰 H-1)', () => {
  let error: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => error.mockRestore())

  it('화면이 멈추면 화면 자리만 안내로 바뀐다 — 머리글·미니 플레이어·RoomProvider는 그대로', () => {
    show('/broken')
    expect(within(screen.getByRole('main')).getByRole('heading', { name: SCREEN_ERROR_TITLE })).toBeTruthy()
    expect(screen.getByText('머리글')).toBeTruthy()
    expect(screen.getByRole('region', { name: '미니 플레이어' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '합주실 연결' })).toBeNull()
    expect(h.roomProviderUnmounts).toBe(0)
  })

  it('머리글의 지연 창이 그리다가 던지면 그 창 자리만 안내 — 화면·머리글은 그대로, RoomProvider는 언마운트되지 않는다', async () => {
    h.headerPieceThrows = true
    show('/')
    expect((await screen.findByRole('alert')).textContent).toContain(PIECE_ERROR_MESSAGE)
    expect(screen.getByRole('main').textContent).toBe('홈 화면')
    expect(screen.getByText('머리글')).toBeTruthy()
    expect(h.roomProviderUnmounts).toBe(0)
  })

  it('라우트 밖 겹(미니 플레이어)이 지연 조각이 아닌데 던져도 RoomProvider 안쪽 경계가 잡는다 — 세션은 남고 다시 시도로 돌아온다', () => {
    h.miniPlayerThrows = true
    show('/')
    expect(screen.getByRole('heading', { level: 1, name: SCREEN_ERROR_TITLE })).toBeTruthy()
    expect(screen.queryByRole('main')).toBeNull()
    expect(h.roomProviderUnmounts).toBe(0)
    // 안내 아래에 세션 조작(음소거·나가기)이 같이 놓인다(재리뷰 L-c) — 화면 자리의 안내에는 없다
    expect(screen.getByRole('region', { name: '합주실 연결' })).toBeTruthy()
    h.miniPlayerThrows = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByRole('main').textContent).toBe('홈 화면')
    expect(h.roomProviderUnmounts).toBe(0)
  })
})
