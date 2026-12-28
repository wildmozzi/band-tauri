// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMeterMotion } from './meterMotion'

/** 프레임을 손으로 넘기는 가짜 requestAnimationFrame과 움직임 설정·문서 가려짐 */
function setup({ reduce = false }: { reduce?: boolean } = {}) {
  let queue: { id: number; run: FrameRequestCallback }[] = []
  let ids = 0
  let now = 0
  const media = { matches: reduce, listeners: [] as (() => void)[], addEventListener: (_: string, fn: () => void) => void media.listeners.push(fn) }
  vi.stubGlobal('matchMedia', () => media)
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    queue.push({ id: ++ids, run })
    return ids
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    queue = queue.filter((f) => f.id !== id)
  })
  const levels = new Map<HTMLElement, number>()
  const draws: number[] = []
  const motion = createMeterMotion(
    (bar, level) => {
      levels.set(bar, level)
      draws.push(level)
    },
    (bar) => levels.get(bar) ?? 0,
  )
  const bar = () => document.body.appendChild(document.createElement('span'))
  return {
    motion,
    bar,
    draws,
    media,
    level: (el: HTMLElement) => levels.get(el) ?? 0,
    pending: () => queue.length,
    /** 프레임 n개를 16.7 ms 간격으로 넘긴다 */
    frames(n: number, gap = 1000 / 60) {
      for (let i = 0; i < n; i++) {
        now += gap
        const due = queue
        queue = []
        for (const f of due) f.run(now)
      }
    },
  }
}

let hidden = false
beforeEach(() => {
  hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('meterMotion', () => {
  it('새 값까지 프레임마다 조금씩 옮기고, 닿으면 프레임을 더 돌지 않는다', () => {
    const t = setup()
    const bar = t.bar()
    t.motion.to(bar, 1)
    expect(t.draws).toEqual([]) // 바로 그리지 않는다
    expect(t.pending()).toBe(1)
    t.frames(1)
    expect(t.level(bar)).toBeCloseTo(0.42, 5)
    t.frames(1)
    expect(t.level(bar)).toBeCloseTo(0.42 + 0.58 * 0.42, 5)
    t.frames(30)
    expect(t.level(bar)).toBe(1) // 꼭 제 값에서 끝난다
    expect(t.pending()).toBe(0)
    const drawn = t.draws.length
    t.frames(5)
    expect(t.draws.length).toBe(drawn)
  })

  it('빠르게 오르고 천천히 내려온다', () => {
    const t = setup()
    const up = t.bar()
    const down = t.bar()
    t.motion.to(up, 1)
    t.frames(40)
    t.motion.to(down, 1)
    t.frames(40)
    t.motion.to(up, 0)
    t.motion.to(down, 0)
    t.frames(3)
    const fallen = 1 - t.level(up)
    expect(fallen).toBeCloseTo(1 - (1 - 0.085) ** 3, 5)
    const rise = setup()
    const bar = rise.bar()
    rise.motion.to(bar, 1)
    rise.frames(3)
    expect(rise.level(bar)).toBeGreaterThan(fallen * 2)
  })

  it('프레임이 늦으면 그만큼 더 옮긴다(같은 빠르기) — 한 번에 4프레임까지', () => {
    const t = setup()
    const bar = t.bar()
    t.motion.to(bar, 1)
    t.frames(1) // 첫 프레임은 간격을 모른다(1프레임)
    t.frames(1, (1000 / 60) * 2)
    expect(t.level(bar)).toBeCloseTo(1 - 0.58 ** 3, 5)
    t.frames(1, 5_000)
    expect(t.level(bar)).toBeCloseTo(1 - 0.58 ** 7, 5)
  })

  it('옮기는 중에 값이 또 오면 지금 자리에서 새 값으로 간다, 프레임 요청은 하나뿐', () => {
    const t = setup()
    const a = t.bar()
    const b = t.bar()
    t.motion.to(a, 1)
    t.motion.to(b, 0.5)
    expect(t.pending()).toBe(1)
    t.frames(2)
    const at = t.level(a)
    t.motion.to(a, 0.2)
    expect(t.pending()).toBe(1)
    t.frames(1)
    expect(t.level(a)).toBeLessThan(at)
    expect(t.level(a)).toBeGreaterThan(0.2)
  })

  it('움직임 줄이기 설정이면 바로 그리고 프레임을 돌지 않는다. 도중에 켜면 제 값으로 맞추고 멈춘다', () => {
    const t = setup({ reduce: true })
    const bar = t.bar()
    t.motion.to(bar, 0.7)
    expect(t.level(bar)).toBe(0.7)
    expect(t.pending()).toBe(0)

    const live = setup()
    const moving = live.bar()
    live.motion.to(moving, 0.9)
    live.frames(1)
    live.media.matches = true
    for (const fn of live.media.listeners) fn()
    expect(live.level(moving)).toBe(0.9)
    expect(live.pending()).toBe(0)
  })

  it('문서가 가려지면 멈추고 제 값으로 맞춘다. 가려진 동안 온 값은 바로 그린다', () => {
    const t = setup()
    const bar = t.bar()
    t.motion.to(bar, 0.8)
    t.frames(1)
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(t.level(bar)).toBe(0.8)
    expect(t.pending()).toBe(0)
    t.motion.to(bar, 0.3)
    expect(t.level(bar)).toBe(0.3)
    expect(t.pending()).toBe(0)
    // 다시 보이면 다음 값부터 옮긴다
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    t.motion.to(bar, 0.9)
    expect(t.level(bar)).toBe(0.3)
    expect(t.pending()).toBe(1)
  })

  it('DOM에서 빠진 막대는 버린다 — 남은 막대가 없으면 프레임이 멈춘다', () => {
    const t = setup()
    const bar = t.bar()
    t.motion.to(bar, 1)
    t.frames(1)
    bar.remove()
    t.frames(1)
    expect(t.pending()).toBe(0)
  })

  it('drop: 옮기기를 그만둔다. 값이 거의 같으면 프레임 없이 바로 맞춘다', () => {
    const t = setup()
    const bar = t.bar()
    t.motion.to(bar, 1)
    t.motion.drop(bar)
    t.frames(1)
    expect(t.level(bar)).toBe(0)
    expect(t.pending()).toBe(0)
    t.motion.to(bar, 0.001)
    expect(t.level(bar)).toBe(0.001)
    expect(t.pending()).toBe(0)
  })

  it('움직임 설정을 알 수 없으면(matchMedia 없음) 바로 그린다', () => {
    vi.stubGlobal('matchMedia', undefined)
    const levels = new Map<HTMLElement, number>()
    const motion = createMeterMotion((bar, level) => void levels.set(bar, level), (bar) => levels.get(bar) ?? 0)
    const bar = document.createElement('span')
    motion.to(bar, 0.6)
    expect(levels.get(bar)).toBe(0.6)
  })
})
