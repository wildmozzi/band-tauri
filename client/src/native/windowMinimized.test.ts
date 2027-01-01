// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { queueLevelPaint, resetLevelPaint, startLevelPaint } from '../shared/ui/kit/levelPaint'
import { applyWindowMinimized, watchWindowMinimized, type MinimizableWindow } from './windowMinimized'

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => null }))

/** 가짜 창: 최소화 여부를 바꾸고 이벤트를 낸다. answers에 넣은 답은 물어본 순서대로 직접 풀어 준다 */
class FakeWindow implements MinimizableWindow {
  minimized = false
  failing = false
  handlers = new Set<() => void>()
  held: (() => void)[] | null = null
  isMinimized(): Promise<boolean> {
    const now = this.minimized
    if (this.failing) return Promise.reject(new Error('window closed'))
    if (!this.held) return Promise.resolve(now)
    return new Promise((resolve) => this.held!.push(() => resolve(now)))
  }
  private listen(handler: () => void) {
    this.handlers.add(handler)
    return Promise.resolve(() => void this.handlers.delete(handler))
  }
  onResized = (handler: () => void) => this.listen(handler)
  onFocusChanged = (handler: () => void) => this.listen(handler)
  /** 최소화/복원: 크기와 포커스 이벤트가 둘 다 난다 */
  set(minimized: boolean) {
    this.minimized = minimized
    for (const h of [...this.handlers]) h()
  }
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

describe('watchWindowMinimized — 창이 최소화된 동안 그리기를 쉰다', () => {
  afterEach(() => {
    resetLevelPaint()
    document.documentElement.removeAttribute('data-window-minimized')
  })

  it('최소화·복원을 값이 바뀔 때만 알린다(크기·포커스 이벤트가 겹쳐 와도 한 번)', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    await watchWindowMinimized(win, (m) => seen.push(m))
    await settle()
    expect(seen).toEqual([]) // 처음부터 보이는 창: 알릴 것이 없다
    win.set(true)
    await settle()
    win.set(true) // 최소화된 채 온 이벤트
    await settle()
    win.set(false)
    await settle()
    expect(seen).toEqual([true, false])
  })

  it('최소화된 채 뜬 창은 처음부터 쉰다', async () => {
    const win = new FakeWindow()
    win.minimized = true
    const seen: boolean[] = []
    await watchWindowMinimized(win, (m) => seen.push(m))
    await settle()
    expect(seen).toEqual([true])
  })

  it('늦게 온 옛 답은 버린다 — 가장 나중에 물은 것만 쓴다', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    await watchWindowMinimized(win, (m) => seen.push(m))
    await settle()
    win.held = []
    win.minimized = true
    for (const h of [...win.handlers].slice(0, 1)) h() // 최소화됐을 때 물음(답: true)
    win.minimized = false
    for (const h of [...win.handlers].slice(0, 1)) h() // 바로 복원돼 다시 물음(답: false)
    const [first, second] = win.held
    second()
    await settle()
    first() // 옛 답(true)이 나중에 온다
    await settle()
    expect(seen).toEqual([])
  })

  it('물을 수 없으면 최소화가 아닌 것으로 본다(그리기가 멈춘 채 남지 않는다)', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    await watchWindowMinimized(win, (m) => seen.push(m))
    win.set(true)
    await settle()
    win.failing = true
    win.set(true)
    await settle()
    expect(seen).toEqual([true, false])
  })

  it('끝내면 듣기를 그만두고, 쉬고 있었으면 다시 그리게 한다', async () => {
    const win = new FakeWindow()
    const seen: boolean[] = []
    const stop = await watchWindowMinimized(win, (m) => seen.push(m))
    win.set(true)
    await settle()
    stop()
    expect(win.handlers.size).toBe(0)
    expect(seen).toEqual([true, false])
  })

  it('화면에 반영: <html data-window-minimized>를 붙이고 레벨 그리기를 쉰다 — 돌아오면 마지막 값을 바로 그린다', async () => {
    startLevelPaint({ motion: false })
    const win = new FakeWindow()
    await watchWindowMinimized(win)
    const drawn: number[] = []
    const bar = {}
    queueLevelPaint(bar, () => drawn.push(1))
    win.set(true)
    await settle()
    expect(document.documentElement.hasAttribute('data-window-minimized')).toBe(true)
    queueLevelPaint(bar, () => drawn.push(2))
    queueLevelPaint(bar, () => drawn.push(3))
    expect(drawn).toEqual([1])
    win.set(false)
    await settle()
    expect(document.documentElement.hasAttribute('data-window-minimized')).toBe(false)
    expect(drawn).toEqual([1, 3])
    applyWindowMinimized(false)
  })
})
