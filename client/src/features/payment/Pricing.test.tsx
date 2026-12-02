// @vitest-environment jsdom
// 요금제 화면: 버튼마다 가는 곳(로그인 전·후)과 무료 플랜 변경 — 모양이 바뀌어도 같은 동작인지 역할·이름으로 본다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  plan: 'free' as 'free' | 'standard' | 'pro',
  setUserPlan: vi.fn(),
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('./usePremium', () => ({ usePremium: () => ({ userPlan: h.plan, setUserPlan: h.setUserPlan }) }))

import { Pricing } from './Pricing'

/** 지금 주소와 넘겨받은 state.from */
function Where() {
  const { pathname, search, state } = useLocation()
  return <span data-testid="where">{`${pathname}${search}|${(state as { from?: string } | null)?.from ?? ''}`}</span>
}
const show = () =>
  render(
    <MemoryRouter initialEntries={['/pricing']}>
      <Routes>
        <Route path="/pricing" element={<Pricing />} />
        <Route path="*" element={null} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
const where = () => screen.getByTestId('where').textContent
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
let alertSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  h.user = null
  h.plan = 'free'
  h.setUserPlan.mockReset()
  alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  alertSpy.mockRestore()
})

describe('Pricing 버튼 → 동작', () => {
  it.each([
    ['무료로 시작하기', 'free'],
    ['Standard 시작하기', 'standard'],
    ['Pro 시작하기', 'pro'],
  ] as const)('로그인 전: "%s"는 로그인 화면으로, 돌아올 곳은 /payment?plan=%s', (name, plan) => {
    // 로그인 전에는 요금제가 무료로 보이지만(현재 플랜 표시) 로그인 전 판단이 먼저다 — 무료 버튼이 꺼져 있으므로 standard 사용자로 둔다
    h.plan = plan === 'free' ? 'standard' : 'free'
    show()
    fireEvent.click(button(name))
    expect(where()).toBe(`/auth|/payment?plan=${plan}`)
    expect(h.setUserPlan).not.toHaveBeenCalled()
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it.each([
    ['Standard 시작하기', 'standard'],
    ['Pro 시작하기', 'pro'],
  ] as const)('로그인: "%s"는 결제 화면 /payment?plan=%s로', (name, plan) => {
    h.user = { id: 'u1', email: 'a@b.c' }
    show()
    fireEvent.click(button(name))
    expect(where()).toBe(`/payment?plan=${plan}|`)
    expect(h.setUserPlan).not.toHaveBeenCalled()
  })

  it('로그인: 유료 사용자가 "무료로 시작하기"를 누르면 setUserPlan("free") + 알림, 이동 없음', () => {
    h.user = { id: 'u1', email: 'a@b.c' }
    h.plan = 'pro'
    show()
    fireEvent.click(button('무료로 시작하기'))
    expect(h.setUserPlan).toHaveBeenCalledTimes(1)
    expect(h.setUserPlan).toHaveBeenCalledWith('free')
    expect(alertSpy).toHaveBeenCalledWith('무료 플랜으로 변경되었습니다.')
    expect(where()).toBe('/pricing|')
  })

  it.each(['free', 'standard', 'pro'] as const)('지금 요금제(%s)의 버튼은 "현재 플랜"이고 꺼져 있다, 나머지 둘은 켜져 있다', (plan) => {
    h.user = { id: 'u1', email: 'a@b.c' }
    h.plan = plan
    show()
    const current = button('현재 플랜')
    expect(current.disabled).toBe(true)
    fireEvent.click(current)
    expect(where()).toBe('/pricing|')
    expect(h.setUserPlan).not.toHaveBeenCalled()
    const others = { free: ['Standard 시작하기', 'Pro 시작하기'], standard: ['무료로 시작하기', 'Pro 시작하기'], pro: ['무료로 시작하기', 'Standard 시작하기'] }[plan]
    for (const name of others) expect(button(name).disabled).toBe(false)
  })
})
