import { describe, expect, it } from 'vitest'
import { isPaidPlan, isUserPlan, PAID_PLANS, PLAN_NAMES, USER_PLANS } from './plans'

// 주소·저장소·서버 응답에서 온 글자가 객체 키로 쓰이기 전에 거치는 검사 — 물려받은 키 이름이 통과하면 안 된다
const NOT_PLANS = ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', '', ' ', 'Standard', 'PRO', 'pro ', 'enterprise', null, undefined, 0, {}, ['pro']]

describe('요금제 검사', () => {
  it('있는 요금제만 통과한다', () => {
    expect(USER_PLANS.filter(isUserPlan)).toEqual(['free', 'standard', 'pro'])
    expect(USER_PLANS.filter(isPaidPlan)).toEqual(['standard', 'pro'])
    expect([...PAID_PLANS]).toEqual(['standard', 'pro'])
  })

  it.each(NOT_PLANS)('%j 는 요금제가 아니다', (value) => {
    expect(isUserPlan(value)).toBe(false)
    expect(isPaidPlan(value)).toBe(false)
  })

  it('모든 요금제에 화면 이름이 있다', () => {
    expect(USER_PLANS.map((plan) => PLAN_NAMES[plan])).toEqual(['무료 플랜', 'Standard 플랜', 'Pro 플랜'])
  })
})
