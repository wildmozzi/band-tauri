import { describe, expect, it } from 'vitest'
import {
  DEGRADE_AFTER_MS,
  FAST_LOAD,
  MOTION_BUDGET_START,
  RECOVER_AFTER_MS,
  RECOVER_MAX_MS,
  SLOW_LOAD,
  nextMotionBudget,
  type MotionBudget,
} from './motionBudget'

/** load(ms/초)를 every ms마다 until까지 넣는다 — 마지막 상태와 그때의 시각 */
function feed(start: MotionBudget, from: number, until: number, load: number, every = 400): [MotionBudget, number] {
  let b = start
  let t = from
  for (; t <= until; t += every) b = nextMotionBudget(b, load, t)
  return [b, t - every]
}

describe('nextMotionBudget — 느린 기기에서 레벨 막대를 계단으로', () => {
  it('처음에는 부드럽고, 보통 기기의 부담(초당 25 ms)에서는 그대로다', () => {
    expect(MOTION_BUDGET_START.smooth).toBe(true)
    const [b] = feed(MOTION_BUDGET_START, 0, 60_000, 25)
    expect(b.smooth).toBe(true)
    expect(b.since).toBe(-1)
  })

  it('느림이 2초 이어지면 계단으로 바꾼다 — 그 전에는 바꾸지 않는다', () => {
    const [before, at] = feed(MOTION_BUDGET_START, 0, DEGRADE_AFTER_MS - 400, 120)
    expect(before.smooth).toBe(true)
    const after = nextMotionBudget(before, 120, at + 400)
    expect(after.smooth).toBe(false)
    expect(after.changedAt).toBe(at + 400)
  })

  it('한 번 튄 값으로는 바꾸지 않는다(평균으로 본다)', () => {
    let [b, t] = feed(MOTION_BUDGET_START, 0, 4000, 20)
    b = nextMotionBudget(b, 400, (t += 400)) // 탭 전환·GC 같은 긴 멈춤 한 번
    expect(b.smooth).toBe(true)
    ;[b] = feed(b, t + 400, t + 6000, 20)
    expect(b.smooth).toBe(true)
  })

  it('두 문턱 사이면 지금 그대로다 — 부드러울 때도 계단일 때도', () => {
    const between = (SLOW_LOAD + FAST_LOAD) / 2
    expect(feed(MOTION_BUDGET_START, 0, 30_000, between)[0].smooth).toBe(true)
    const [steps, t] = feed(MOTION_BUDGET_START, 0, 5000, 150)
    expect(steps.smooth).toBe(false)
    expect(feed(steps, t + 400, t + 60_000, between)[0].smooth).toBe(false)
  })

  it('빠름이 6초 이어지면 다시 부드럽게 — 그사이 한 번이라도 느리면 처음부터 다시 센다', () => {
    const [steps, t] = feed(MOTION_BUDGET_START, 0, 5000, 150)
    const [waiting, t2] = feed(steps, t + 400, t + 400 + RECOVER_AFTER_MS + 2000, 10)
    expect(waiting.smooth).toBe(true)
    // 가다가 느린 값이 끼면 돌아오지 않는다
    let [b, u] = feed(steps, t + 400, t + 4000, 10)
    b = nextMotionBudget(b, 300, (u += 400))
    b = nextMotionBudget(b, 300, (u += 400))
    ;[b] = feed(b, u + 400, u + 4000, 10)
    expect(b.smooth).toBe(false)
    expect(t2).toBeGreaterThan(t)
  })

  it('돌아온 지 30초 안에 또 느려지면 다음에는 두 배 오래 지켜본 뒤에 돌아온다(최대 1분)', () => {
    let [b, t] = feed(MOTION_BUDGET_START, 0, 5000, 150)
    expect(b.wait).toBe(RECOVER_AFTER_MS)
    ;[b, t] = feed(b, t + 400, t + 12_000, 10) // 돌아온다
    expect(b.smooth).toBe(true)
    ;[b, t] = feed(b, t + 400, t + 6000, 150) // 곧 다시 느려진다
    expect(b.smooth).toBe(false)
    expect(b.wait).toBe(RECOVER_AFTER_MS * 2)
    ;[b, t] = feed(b, t + 400, t + 400 + RECOVER_AFTER_MS + 2000, 10)
    expect(b.smooth).toBe(false) // 6초로는 모자라다
    ;[b, t] = feed(b, t + 400, t + RECOVER_AFTER_MS + 2000, 10)
    expect(b.smooth).toBe(true)
    for (let i = 0; i < 8; i++) {
      const slow = feed(b, t + 400, t + 6000, 150)
      const back = feed(slow[0], slow[1] + 400, slow[1] + 400 + slow[0].wait + 4000, 10)
      b = back[0]
      t = back[1]
    }
    expect(b.wait).toBe(RECOVER_MAX_MS)
  })

  it('오래 재지 않았으면(레벨이 멈춰 있었다) 이어진 시간을 처음부터 센다', () => {
    let b = nextMotionBudget(MOTION_BUDGET_START, 200, 0)
    b = nextMotionBudget(b, 200, 400)
    // 10초 뒤의 느린 값 하나: 2초가 이어진 것이 아니다
    b = nextMotionBudget(b, 200, 10_400)
    expect(b.smooth).toBe(true)
    expect(b.since).toBe(10_400)
  })
})
