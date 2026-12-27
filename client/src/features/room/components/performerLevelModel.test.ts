import { describe, expect, it } from 'vitest'
import { fallToward, LEVEL_FALL_MS, levelToBar } from './performerLevelModel'

describe('연주자별 레벨 막대 그리기 규칙(P2-32)', () => {
  it('dB 눈금: −60 dB 이하는 0, 0 dB는 가득, −30 dB는 절반', () => {
    expect(levelToBar(0, 'db')).toBe(0)
    expect(levelToBar(NaN, 'db')).toBe(0)
    expect(levelToBar(0.0005, 'db')).toBe(0)
    expect(levelToBar(1, 'db')).toBe(1)
    expect(levelToBar(2, 'db')).toBe(1)
    expect(levelToBar(10 ** (-30 / 20), 'db')).toBeCloseTo(0.5, 5)
  })

  it('선형 눈금: 그대로(1에서 자른다)', () => {
    expect(levelToBar(0.25, 'linear')).toBe(0.25)
    expect(levelToBar(3, 'linear')).toBe(1)
  })

  it('오를 때는 바로, 내릴 때는 천천히(가득 → 바닥 약 300 ms)', () => {
    expect(fallToward(0.2, 0.9, 16)).toBe(0.9)
    expect(fallToward(1, 0, LEVEL_FALL_MS / 2)).toBeCloseTo(0.5, 5)
    expect(fallToward(1, 0, LEVEL_FALL_MS)).toBe(0)
    expect(fallToward(0.5, 0.45, 100)).toBe(0.45) // 목표 아래로 내려가지 않는다
  })
})
