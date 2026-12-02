// @vitest-environment jsdom
// 로그인 화면 조각: 언제 받는지(처음 주소·로그인 전 미리 받기), 이미 로그인한 사용자는 받지 않고 돌려보내기(AuthRoute).
// 그리기·받기 실패 안내·다시 시도는 라우트 화면의 경계(app/routeScreen)가 한다 — e2e auth-profile·lazy-recovery가 본다.
// 받은 조각은 기억되므로 시험마다 모듈을 새로 불러온다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom'

const h = vi.hoisted(() => ({ fail: false, loads: 0, auth: { user: null as { id: string } | null, loading: false } }))
vi.mock('./useAuth', () => ({ useAuth: () => h.auth }))
vi.mock('./lazyImports', () => ({
  importAuth: async () => {
    h.loads++
    if (h.fail) throw new Error('Failed to fetch dynamically imported module')
    return { Auth: () => <h1>로그인 화면</h1> }
  },
}))

let lazy: typeof import('./lazyScreen')
let AuthRoute: typeof import('./AuthRoute').AuthRoute
/** 조각을 아직 받지 않은 새 모듈 */
async function reload() {
  vi.resetModules()
  lazy = await import('./lazyScreen')
  ;({ AuthRoute } = await import('./AuthRoute'))
}
function Where() {
  const { pathname, search } = useLocation()
  return (
    <span data-testid="where" data-by={useNavigationType()}>
      {pathname + search}
    </span>
  )
}
/** /auth에 온 사용자. from은 보낸 화면 */
const open = (from?: unknown) =>
  render(
    <MemoryRouter initialEntries={[{ pathname: '/auth', state: { from } }]}>
      <Routes>
        <Route
          path="/auth"
          element={
            <AuthRoute>
              <p>지연 로그인 화면</p>
            </AuthRoute>
          }
        />
        <Route path="*" element={null} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
function Preloader() {
  lazy.useAuthScreenPreload()
  return null
}

beforeEach(async () => {
  await reload()
  h.fail = false
  h.loads = 0
  h.auth = { user: null, loading: false }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('미리 받기', () => {
  it('로그인 전이면 정해진 시간 뒤에 한 번 받고, 받은 화면은 기다림 없이 그린다', async () => {
    vi.useFakeTimers()
    render(<Preloader />)
    await act(() => vi.advanceTimersByTimeAsync(lazy.AUTH_PRELOAD_DELAY_MS - 1))
    expect(h.loads).toBe(0)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect([h.loads, lazy.authScreen.isLoaded()]).toEqual([1, true])
    const Screen = lazy.authScreen.component('Auth')
    render(<Screen />)
    expect(screen.getByRole('heading', { name: '로그인 화면' })).toBeTruthy()
    expect(h.loads).toBe(1)
  })

  it('로그인했거나, 세션을 확인하는 중이거나, 그 전에 떠나면 받지 않는다', async () => {
    vi.useFakeTimers()
    h.auth = { user: { id: 'u1' }, loading: false }
    render(<Preloader />)
    h.auth = { user: null, loading: true }
    render(<Preloader />)
    h.auth = { user: null, loading: false }
    render(<Preloader />).unmount()
    await act(() => vi.advanceTimersByTimeAsync(lazy.AUTH_PRELOAD_DELAY_MS * 2))
    expect(h.loads).toBe(0)
  })

  it('미리 받지 못해도 조용하고(던지지 않는다) 다음에 다시 받는다', async () => {
    vi.useFakeTimers()
    h.fail = true
    render(<Preloader />)
    await act(() => vi.advanceTimersByTimeAsync(lazy.AUTH_PRELOAD_DELAY_MS))
    expect([h.loads, lazy.authScreen.isLoaded()]).toEqual([1, false])
    h.fail = false
    await lazy.authScreen.preload()
    expect([h.loads, lazy.authScreen.isLoaded()]).toEqual([2, true])
  })
})

describe('처음 주소', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))
  it.each([
    ['/auth', 1],
    ['/auth/', 1],
    ['/', 0],
    ['/auth/x', 0],
  ])('%s로 들어오면 그리기 전에 받는 횟수: %i', async (path, loads) => {
    window.history.replaceState(null, '', path)
    await reload()
    expect(h.loads).toBe(loads)
  })

  it('그때 받지 못해도 조용하고, 다음에 다시 받는다', async () => {
    h.fail = true
    window.history.replaceState(null, '', '/auth')
    await reload()
    await act(async () => {})
    h.fail = false
    await lazy.authScreen.preload()
    expect([h.loads, lazy.authScreen.isLoaded()]).toEqual([2, true])
  })
})

describe('AuthRoute', () => {
  it('로그인 전이면 로그인 화면(children)을 그린다 — 세션 확인 중에도', () => {
    for (const loading of [false, true]) {
      h.auth = { user: null, loading }
      open()
      expect(screen.getByText('지연 로그인 화면')).toBeTruthy()
      expect(screen.getByTestId('where').textContent).toBe('/auth')
      cleanup()
    }
  })

  it.each([
    ['/payment?plan=pro', '/payment?plan=pro'],
    ['//evil.example', '/rooms'],
    [undefined, '/rooms'],
  ])('이미 로그인했으면 화면을 그리지 않고(조각을 받지 않고) 돌아갈 곳으로 간다: %s → %s', (from, expected) => {
    h.auth = { user: { id: 'u1' }, loading: false }
    open(from)
    const where = screen.getByTestId('where')
    expect([where.textContent, where.dataset.by]).toEqual([expected, 'REPLACE'])
    expect(screen.queryByText('지연 로그인 화면')).toBeNull()
    expect(h.loads).toBe(0)
  })
})
