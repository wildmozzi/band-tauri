import { describe, expect, it } from 'vitest'
import { levelToBar } from './performerLevelModel'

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
})
