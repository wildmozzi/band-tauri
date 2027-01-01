// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { queueLevelPaint, resetLevelPaint, startLevelPaint } from '../shared/ui/kit/levelPaint'
import { MINIMIZED_POLL_MS, VISIBLE_POLL_MS, watchWindowMinimized } from './windowMinimized'

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => null }))

/** 가짜 창: 최소화 여부를 바꾼다. held를 켜면 답을 직접 풀어 준다 */
class FakeWindow {
  minimized = false
  failing = false
  asks = 0
  held: (() => void)[] | null = null
  isMinimized = (): Promise<boolean> => {
    this.asks++
    const now = this.minimized
    if (this.failing) return Promise.reject(new Error('window closed'))
    if (!this.held) return Promise.resolve(now)
    return new Promise((resolve) => this.held!.push(() => resolve(now)))
  }
}

describe('watchWindowMinimized — 창이 최소화된 동안 그리기를 쉰다', () => {
  let stop: (() => void) | null = null
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    stop?.()
    stop = null
    resetLevelPaint()
    document.documentElement.removeAttribute('data-window-minimized')
    vi.useRealTimers()
  })
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  it('최소화·복원을 값이 바뀔 때만 알린다', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    stop = watchWindowMinimized(win.isMinimized, (m) => seen.push(m))
    await pass(VISIBLE_POLL_MS * 3)
    expect(seen).toEqual([]) // 처음부터 보이는 창: 알릴 것이 없다
    win.minimized = true
    await pass(VISIBLE_POLL_MS)
    expect(seen).toEqual([true])
    await pass(MINIMIZED_POLL_MS * 5) // 최소화된 채
    expect(seen).toEqual([true])
    win.minimized = false
    await pass(MINIMIZED_POLL_MS)
    expect(seen).toEqual([true, false])
  })

  it('보이는 동안은 1초에 한 번, 최소화된 동안은 0.2초에 한 번 묻는다', async () => {
    const win = new FakeWindow()
    stop = watchWindowMinimized(win.isMinimized, () => {})
    await pass(0)
    expect(win.asks).toBe(1) // 시작할 때 한 번
    await pass(VISIBLE_POLL_MS * 5)
    expect(win.asks).toBe(6)
    win.minimized = true
    await pass(VISIBLE_POLL_MS)
    const asks = win.asks
    await pass(MINIMIZED_POLL_MS * 5)
    expect(win.asks).toBe(asks + 5)
  })

  it('최소화된 채 뜬 창은 처음부터 쉰다', async () => {
    const win = new FakeWindow()
    win.minimized = true
    const seen: boolean[] = []
    stop = watchWindowMinimized(win.isMinimized, (m) => seen.push(m))
    await pass(0)
    expect(seen).toEqual([true])
  })

  it('페이지가 포커스를 받으면 기다리지 않고 바로 묻는다(복원)', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    win.minimized = true
    stop = watchWindowMinimized(win.isMinimized, (m) => seen.push(m))
    await pass(0)
    win.minimized = false
    window.dispatchEvent(new Event('focus'))
    await pass(0)
    expect(seen).toEqual([true, false])
  })

  it('답을 기다리는 동안에는 또 묻지 않는다. 답이 3초 안 오면 버리고 다시 묻고, 늦게 온 옛 답은 쓰지 않는다', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    stop = watchWindowMinimized(win.isMinimized, (m) => seen.push(m))
    await pass(0)
    win.held = []
    win.minimized = true
    await pass(VISIBLE_POLL_MS) // 묻는다(답: true) — 답이 오지 않는다
    await pass(VISIBLE_POLL_MS * 2)
    window.dispatchEvent(new Event('focus'))
    expect(win.held).toHaveLength(1)
    win.minimized = false
    await pass(VISIBLE_POLL_MS) // 3초가 지났다: 다시 묻는다(답: false)
    expect(win.held).toHaveLength(2)
    const [first, second] = win.held
    second()
    await pass(0)
    first() // 옛 답(true)이 나중에 온다
    await pass(0)
    expect(seen).toEqual([])
  })

  it('물을 수 없으면 최소화가 아닌 것으로 본다(그리기가 멈춘 채 남지 않는다)', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    stop = watchWindowMinimized(win.isMinimized, (m) => seen.push(m))
    win.minimized = true
    await pass(VISIBLE_POLL_MS)
    win.failing = true
    await pass(MINIMIZED_POLL_MS)
    expect(seen).toEqual([true, false])
  })

  it('끝내면 묻기를 그만두고, 쉬고 있었으면 다시 그리게 한다', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    const end = watchWindowMinimized(win.isMinimized, (m) => seen.push(m))
    win.minimized = true
    await pass(VISIBLE_POLL_MS)
    end()
    expect(seen).toEqual([true, false])
    const asks = win.asks
    window.dispatchEvent(new Event('focus'))
    await pass(VISIBLE_POLL_MS * 3)
    expect(win.asks).toBe(asks)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('화면에 반영: <html data-window-minimized>를 붙이고 레벨 그리기를 쉰다 — 돌아오면 마지막 값을 바로 그린다', async () => {
    startLevelPaint({ motion: false })
    const win = new FakeWindow()
    stop = watchWindowMinimized(win.isMinimized)
    const drawn: number[] = []
    const bar = {}
    queueLevelPaint(bar, () => drawn.push(1))
    win.minimized = true
    await pass(VISIBLE_POLL_MS)
    expect(document.documentElement.hasAttribute('data-window-minimized')).toBe(true)
    queueLevelPaint(bar, () => drawn.push(2))
    queueLevelPaint(bar, () => drawn.push(3))
    expect(drawn).toEqual([1])
    win.minimized = false
    await pass(MINIMIZED_POLL_MS)
    expect(document.documentElement.hasAttribute('data-window-minimized')).toBe(false)
    expect(drawn).toEqual([1, 3])
  })
})
