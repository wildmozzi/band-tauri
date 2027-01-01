// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dropLevelPaint, queueLevelPaint, resetLevelPaint, setLevelFlushHook, setLevelPaintSuspended, startLevelPaint as start } from './levelPaint'
import { meterStill } from './meterState'
import { forceLevelSteps, installLevelMotion, levelFallsOn, resetLevelMotion } from './levelMotion'

/** 움직임 조각은 받지 않는다 — 살피기를 볼 때는 직접 installLevelMotion()을 부른다 */
const startLevelPaint = () => start({ motion: false })

describe('levelPaint — 레벨 그리기를 한 번에 모은다', () => {
  let now = 0
  beforeEach(() => {
    now = 10_000
    vi.useFakeTimers()
    vi.spyOn(performance, 'now').mockImplementation(() => now)
  })
  afterEach(() => {
    resetLevelPaint()
    resetLevelMotion()
    vi.restoreAllMocks()
    vi.useRealTimers()
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.documentElement.removeAttribute('data-level-motion')
  })
  /** ms만큼 시계와 타이머를 같이 민다 */
  const pass = async (ms: number) => {
    now += ms
    await vi.advanceTimersByTimeAsync(ms)
  }

  it('start() 전에는 모으지 않는다 — 온 그 자리에서 그린다(단위 시험의 기본)', () => {
    const drawn: string[] = []
    const a = {}
    queueLevelPaint(a, () => drawn.push('a1'))
    queueLevelPaint(a, () => drawn.push('a2'))
    expect(drawn).toEqual(['a1', 'a2'])
  })

  it('조용하던 뒤 처음 온 값과, 같은 작업 안에서 이어 온 값은 그 자리에서 그린다', async () => {
    startLevelPaint()
    const drawn: string[] = []
    queueLevelPaint({}, () => drawn.push('a'))
    queueLevelPaint({}, () => drawn.push('b'))
    expect(drawn).toEqual(['a', 'b'])
    await pass(100) // 다음 값(0.1초 뒤)도 간격이 넉넉하다
    queueLevelPaint({}, () => drawn.push('c'))
    expect(drawn).toEqual(['a', 'b', 'c'])
  })

  it('간격(90 ms) 안에 다른 곳에서 온 값은 모았다가 한 번에 그린다 — 받는 것마다 마지막 값만', async () => {
    startLevelPaint()
    const drawn: string[] = []
    const master = {}
    const card = {}
    queueLevelPaint(master, () => drawn.push('m0'))
    await pass(66)
    queueLevelPaint(master, () => drawn.push('m66'))
    await pass(14) // 80 ms
    queueLevelPaint(card, () => drawn.push('c80'))
    queueLevelPaint(master, () => drawn.push('m80'))
    expect(drawn).toEqual(['m0'])
    await pass(10) // 90 ms: 한 번에
    expect(drawn).toEqual(['m0', 'm80', 'c80'])
    await pass(20) // 110 ms: 방금 그렸으니 또 모은다
    queueLevelPaint(card, () => drawn.push('c110'))
    expect(drawn).toHaveLength(3)
    await pass(70)
    expect(drawn).toEqual(['m0', 'm80', 'c80', 'c110'])
  })

  it('받는 것이 사라지면 맡겨 둔 그리기를 버린다', async () => {
    startLevelPaint()
    const drawn: string[] = []
    const gone = {}
    queueLevelPaint({}, () => drawn.push('first'))
    await pass(10)
    queueLevelPaint(gone, () => drawn.push('gone'))
    dropLevelPaint(gone)
    await pass(200)
    expect(drawn).toEqual(['first'])
  })

  it('탭이 가려져 있으면 그리지 않고, 다시 보일 때 마지막 값만 그린다', async () => {
    startLevelPaint()
    const drawn: string[] = []
    const bar = {}
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    queueLevelPaint(bar, () => drawn.push('1'))
    await pass(500)
    queueLevelPaint(bar, () => drawn.push('2'))
    await pass(500)
    expect(drawn).toEqual([])
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(drawn).toEqual(['2'])
  })

  describe('그리기 쉬기 (데스크톱 앱 창 최소화 — setLevelPaintSuspended)', () => {
    it('쉬는 동안은 그리지 않고, 다시 그릴 때 받는 것마다 마지막 값만 그 자리에서 그린다', async () => {
      startLevelPaint()
      const drawn: string[] = []
      const a = {}
      const b = {}
      queueLevelPaint(a, () => drawn.push('a0'))
      await pass(500)
      setLevelPaintSuspended(true)
      queueLevelPaint(a, () => drawn.push('a1'))
      queueLevelPaint(b, () => drawn.push('b1'), true) // 오른 값도 쉰다
      await pass(500)
      queueLevelPaint(a, () => drawn.push('a2'))
      await pass(60_000)
      expect(drawn).toEqual(['a0'])
      expect(vi.getTimerCount()).toBe(0) // 쉬는 동안 타이머도 걸지 않는다
      setLevelPaintSuspended(false)
      expect(drawn).toEqual(['a0', 'a2', 'b1']) // 타이머·프레임을 기다리지 않는다
    })

    it('다시 그리는 첫 번만 내려오는 움직임 없이 그린다(옛 값에서 내려오지 않고 지금 값에 선다)', async () => {
      startLevelPaint()
      const still: boolean[] = []
      const bar = {}
      const paint = () => still.push(meterStill())
      queueLevelPaint(bar, paint)
      setLevelPaintSuspended(true)
      queueLevelPaint(bar, paint)
      setLevelPaintSuspended(false)
      expect(meterStill()).toBe(false)
      await pass(500)
      queueLevelPaint(bar, paint)
      expect(still).toEqual([false, true, false])
    })

    it('쉬기 전에 걸어 둔 타이머가 쉬는 동안 울려도 그리지 않는다', async () => {
      startLevelPaint()
      const drawn: string[] = []
      const bar = {}
      queueLevelPaint(bar, () => drawn.push('1'))
      await pass(10)
      queueLevelPaint(bar, () => drawn.push('2')) // 80 ms 뒤에 그리기로 걸린다
      setLevelPaintSuspended(true)
      await pass(500)
      expect(drawn).toEqual(['1'])
      setLevelPaintSuspended(false)
      expect(drawn).toEqual(['1', '2'])
    })

    it('쉬는 동안 온 값이 없으면 다시 그릴 것도 없다. 그 뒤의 값은 전처럼 그 자리에서 그린다', async () => {
      startLevelPaint()
      const drawn: string[] = []
      const bar = {}
      setLevelPaintSuspended(true)
      setLevelPaintSuspended(true)
      setLevelPaintSuspended(false)
      setLevelPaintSuspended(false)
      expect(drawn).toEqual([])
      queueLevelPaint(bar, () => drawn.push('1'))
      expect(drawn).toEqual(['1'])
    })

    it('사라진 받는 것은 다시 그릴 때 그리지 않는다', () => {
      startLevelPaint()
      const drawn: string[] = []
      const bar = {}
      queueLevelPaint({}, () => {})
      setLevelPaintSuspended(true)
      queueLevelPaint(bar, () => drawn.push('1'))
      dropLevelPaint(bar)
      setLevelPaintSuspended(false)
      expect(drawn).toEqual([])
    })

    it('탭이 가려져 있으면(웹) 쉬기를 풀어도 그리지 않는다 — 다시 보일 때 그린다', () => {
      startLevelPaint()
      const drawn: string[] = []
      setLevelPaintSuspended(true)
      queueLevelPaint({}, () => drawn.push('1'))
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      setLevelPaintSuspended(false)
      expect(drawn).toEqual([])
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      document.dispatchEvent(new Event('visibilitychange'))
      expect(drawn).toEqual(['1'])
    })
  })

  describe('느린 기기 살피기 (levelMotion)', () => {
    beforeEach(() => installLevelMotion(setLevelFlushHook))

    /** 0.1초마다 그리고, 그 프레임이 frameMs 걸린 것처럼 시계를 민다 — seconds초 동안 */
    const run = async (seconds: number, frameMs: number) => {
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        // 다음 프레임(8 ms 뒤)에 불리고, 프레임의 나머지 일이 frameMs 걸린다
        setTimeout(() => {
          cb(now)
          now += frameMs
        }, 8)
        return 1
      })
      for (let i = 0; i < seconds * 10; i++) {
        queueLevelPaint({}, () => undefined)
        await pass(100)
      }
    }

    it('프레임이 싸면(2 ms) 부드러운 그대로다', async () => {
      startLevelPaint()
      await run(10, 2)
      expect(levelFallsOn()).toBe(true)
      expect(document.documentElement.hasAttribute('data-level-motion')).toBe(false)
    })

    it('프레임이 계속 비싸면(12 ms × 초당 10번) 몇 초 안에 계단으로 바꾸고 <html>에 표시한다. 다시 싸지면 돌아온다', async () => {
      startLevelPaint()
      await run(6, 12)
      expect(levelFallsOn()).toBe(false)
      expect(document.documentElement.hasAttribute('data-level-motion')).toBe(true)
      await run(12, 1)
      expect(levelFallsOn()).toBe(true)
      expect(document.documentElement.hasAttribute('data-level-motion')).toBe(false)
    })

    it('계단을 억지로 켜는 스위치(미리보기 ?motion=step): 빠른 기기에서도 계단이고 <html>에 표시한다. 끄면 살핀 결과로 돌아간다', async () => {
      startLevelPaint()
      await run(3, 2)
      forceLevelSteps(true)
      expect(levelFallsOn()).toBe(false)
      expect(document.documentElement.hasAttribute('data-level-motion')).toBe(true)
      // 켠 동안에도 살피기는 돈다 — 프레임이 싸도 스위치가 이긴다
      await run(10, 2)
      expect(levelFallsOn()).toBe(false)
      expect(document.documentElement.hasAttribute('data-level-motion')).toBe(true)
      forceLevelSteps(false)
      expect(levelFallsOn()).toBe(true)
      expect(document.documentElement.hasAttribute('data-level-motion')).toBe(false)
    })

    it('스위치를 꺼도 그사이 기기가 느려져 있었으면 계단 그대로다(스위치는 살핀 결과를 덮기만 한다)', async () => {
      startLevelPaint()
      forceLevelSteps(true)
      await run(6, 12)
      forceLevelSteps(false)
      expect(levelFallsOn()).toBe(false)
      expect(document.documentElement.hasAttribute('data-level-motion')).toBe(true)
      await run(12, 1)
      expect(levelFallsOn()).toBe(true)
      expect(document.documentElement.hasAttribute('data-level-motion')).toBe(false)
    })

    it('화면 주기가 긴 기기(30 Hz — 다음 프레임이 33 ms 뒤)에서는 기다린 시간을 느림으로 치지 않는다 (#382 리뷰 M3)', async () => {
      startLevelPaint()
      // 프레임은 부른 지 33 ms 뒤에 온다. 시계를 1 ms씩 밀어 그때의 시각이 맞게 한다 —
      // 화면 주기를 17 ms로 못 박으면 그 차이 16 ms가 프레임마다 느림으로 쌓여 계단으로 넘어간다(#382 재리뷰 N2)
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        setTimeout(() => cb(now), 33)
        return 1
      })
      for (let i = 0; i < 150; i++) {
        queueLevelPaint({}, () => undefined)
        for (let ms = 0; ms < 100; ms++) await pass(1)
      }
      expect(levelFallsOn()).toBe(true)
    })

    it('오른 값(rise)은 길어야 60 ms만 기다린다 — 60 ms가 지났으면 바로, 기다리던 값도 같이 그린다 (#382 리뷰 M1)', async () => {
      startLevelPaint()
      const drawn: string[] = []
      const a = {}
      const b = {}
      queueLevelPaint(a, () => drawn.push('a1'))
      await pass(10)
      queueLevelPaint(b, () => drawn.push('b1')) // 내려가는 값: 90 ms까지 기다린다
      queueLevelPaint(a, () => drawn.push('a2'), true) // 오른 값: 그린 지 10 ms — 50 ms 더 기다린다
      await pass(40)
      expect(drawn).toEqual(['a1'])
      await pass(11)
      expect(drawn).toEqual(['a1', 'b1', 'a2'])
      await pass(70)
      queueLevelPaint(b, () => drawn.push('b2')) // 그린 지 70 ms: 내려가는 값은 기다린다
      queueLevelPaint(a, () => drawn.push('a3'), true) // 오른 값은 지금
      expect(drawn).toEqual(['a1', 'b1', 'a2', 'b2', 'a3'])
      await pass(200)
      expect(drawn).toHaveLength(5)
    })

    it('드물게 그리면(초당 2번) 프레임이 비싸도 부담이 아니다', async () => {
      startLevelPaint()
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
        setTimeout(() => {
          cb(now)
          now += 14
        }, 8)
        return 1
      })
      for (let i = 0; i < 40; i++) {
        queueLevelPaint({}, () => undefined)
        await pass(500)
      }
      expect(levelFallsOn()).toBe(true)
    })

    it('레벨이 오지 않으면 아무것도 돌리지 않는다(프레임 콜백 없음)', async () => {
      startLevelPaint()
      const raf = vi.fn()
      vi.stubGlobal('requestAnimationFrame', raf)
      await pass(5000)
      expect(raf).not.toHaveBeenCalled()
    })
  })
})
