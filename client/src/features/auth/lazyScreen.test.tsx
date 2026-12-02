// @vitest-environment jsdom
// 로그인 화면 조각: 로그인 전이면 미리 받고, 받지 못해도 그 자리에 안내와 다시 시도. 받은 조각은 기억되므로 시험마다 모듈을 새로 불러온다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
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
let Auth: typeof import('./AuthRoute').Auth
/** 조각을 아직 받지 않은 새 모듈 */
async function reload() {
  vi.resetModules()
  lazy = await import('./lazyScreen')
  ;({ Auth } = await import('./AuthRoute'))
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
        <Route path="/auth" element={<Auth />} />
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
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('미리 받기', () => {
  it('로그인 전이면 정해진 시간 뒤에 한 번 받고, 화면은 기다림 없이 바로 그려진다', async () => {
    vi.useFakeTimers()
    render(<Preloader />)
    await act(() => vi.advanceTimersByTimeAsync(lazy.AUTH_PRELOAD_DELAY_MS - 1))
    expect(h.loads).toBe(0)
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(h.loads).toBe(1)
    open()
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

  it('미리 받지 못해도 조용하고, 화면을 열 때 다시 받는다', async () => {
    vi.useFakeTimers()
    h.fail = true
    render(<Preloader />)
    await act(() => vi.advanceTimersByTimeAsync(lazy.AUTH_PRELOAD_DELAY_MS))
    expect(h.loads).toBe(1)
    expect(screen.queryByRole('alert')).toBeNull()
    vi.useRealTimers()
    h.fail = false
    open()
    expect(screen.getByRole('status').textContent).toBe('불러오는 중...')
    expect(await screen.findByRole('heading', { name: '로그인 화면' })).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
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

  it('그때 받지 못해도 화면을 열 때 다시 받는다', async () => {
    h.fail = true
    window.history.replaceState(null, '', '/auth')
    await reload()
    await act(async () => {})
    h.fail = false
    open()
    expect(await screen.findByRole('heading', { name: '로그인 화면' })).toBeTruthy()
  })
})

describe('이미 로그인한 사용자', () => {
  it.each([
    ['/payment?plan=pro', '/payment?plan=pro'],
    ['//evil.example', '/rooms'],
    [undefined, '/rooms'],
  ])('화면 조각을 받지 않고(받지 못하는 상황에서도) 돌아갈 곳으로 간다: %s → %s', (from, expected) => {
    h.fail = true
    h.auth = { user: { id: 'u1' }, loading: false }
    open(from)
    const where = screen.getByTestId('where')
    expect([where.textContent, where.dataset.by]).toEqual([expected, 'REPLACE'])
    expect(h.loads).toBe(0)
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

it('받지 못하면 그 자리에 안내가 뜨고, 다시 시도하면 열린다', async () => {
  h.fail = true
  open()
  expect((await screen.findByRole('alert')).textContent).toContain('로그인 화면을 불러오지 못했습니다.')
  h.fail = false
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
  expect(await screen.findByRole('heading', { name: '로그인 화면' })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})
