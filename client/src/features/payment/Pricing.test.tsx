// @vitest-environment jsdom
// 요금제 화면: 버튼마다 가는 곳(로그인 전·후), 무료로 내리기(확인 → 서버 → 결과 안내), 서버 가격표 — 역할·이름으로 본다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { PlanPricesState } from './planPrices'
import type { DowngradeResult } from './useUserPlan'

const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  plan: 'free' as 'free' | 'standard' | 'pro',
  downgradeToFree: vi.fn<() => Promise<DowngradeResult>>(),
  prices: { status: 'loading' } as PlanPricesState,
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('./usePremium', () => ({ usePremium: () => ({ userPlan: h.plan, downgradeToFree: h.downgradeToFree }) }))
vi.mock('./planPrices', async (original) => ({
  ...(await original<typeof import('./planPrices')>()),
  usePlanPrices: () => h.prices,
}))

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
const card = (name: string) => screen.getByRole('article', { name })
const confirmDialog = () => screen.getByRole('dialog', { name: '무료 플랜으로 변경할까요?' })
const confirmButton = () => within(confirmDialog()).getByRole<HTMLButtonElement>('button', { name: /^무료 플랜으로 변경$|변경하는 중/ })
let alertSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  h.user = null
  h.plan = 'free'
  h.downgradeToFree.mockReset().mockResolvedValue({ ok: true })
  h.prices = { status: 'ready', prices: { free: 0, standard: 2900, pro: 6900 } }
  alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  alertSpy.mockRestore()
})

describe('Pricing 버튼 → 동작', () => {
  it.each([
    ['Standard 시작하기', 'standard'],
    ['Pro 시작하기', 'pro'],
  ] as const)('로그인 전: "%s"는 로그인 화면으로, 돌아올 곳은 /payment?plan=%s', (name, plan) => {
    show()
    fireEvent.click(button(name))
    expect(where()).toBe(`/auth|/payment?plan=${plan}`)
    expect(h.downgradeToFree).not.toHaveBeenCalled()
  })

  // 예전에는 로그인 전에도 무료 카드가 "현재 플랜"(꺼짐)이라 이 길에 닿을 수 없었다
  it('로그인 전: 현재 플랜 표시가 없고 "무료로 시작하기"가 켜져 있으며, 누르면 로그인 화면으로(돌아올 곳 없음 = 기본 도착지)', () => {
    show()
    expect(screen.queryByRole('button', { name: '현재 플랜' })).toBeNull()
    const free = button('무료로 시작하기')
    expect(free.disabled).toBe(false)
    fireEvent.click(free)
    expect(where()).toBe('/auth|')
    expect(h.downgradeToFree).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    ['Standard 시작하기', 'standard'],
    ['Pro 시작하기', 'pro'],
  ] as const)('로그인: "%s"는 결제 화면 /payment?plan=%s로', (name, plan) => {
    h.user = { id: 'u1', email: 'a@b.c' }
    show()
    fireEvent.click(button(name))
    expect(where()).toBe(`/payment?plan=${plan}|`)
    expect(h.downgradeToFree).not.toHaveBeenCalled()
  })

  it.each(['free', 'standard', 'pro'] as const)('지금 요금제(%s)의 버튼은 "현재 플랜"이고 꺼져 있다, 나머지 둘은 켜져 있다', (plan) => {
    h.user = { id: 'u1', email: 'a@b.c' }
    h.plan = plan
    show()
    const current = button('현재 플랜')
    expect(current.disabled).toBe(true)
    fireEvent.click(current)
    expect(where()).toBe('/pricing|')
    expect(h.downgradeToFree).not.toHaveBeenCalled()
    const others = { free: ['Standard 시작하기', 'Pro 시작하기'], standard: ['무료로 시작하기', 'Pro 시작하기'], pro: ['무료로 시작하기', 'Standard 시작하기'] }[plan]
    for (const name of others) expect(button(name).disabled).toBe(false)
  })
})

describe('Pricing 무료로 내리기 (서버에서 해지)', () => {
  beforeEach(() => {
    h.user = { id: 'u1', email: 'a@b.c' }
    h.plan = 'pro'
  })

  it('"무료로 시작하기"는 바로 바꾸지 않고 확인을 묻는다 — 취소하면 서버에 보내지 않는다', () => {
    show()
    fireEvent.click(button('무료로 시작하기'))
    expect(confirmDialog().textContent).toContain('지금 구독이 바로 해지됩니다.')
    expect(h.downgradeToFree).not.toHaveBeenCalled()
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(h.downgradeToFree).not.toHaveBeenCalled()
    expect(where()).toBe('/pricing|')
  })

  it('확인하면 서버에 한 번 보내고, 보내는 동안 버튼이 꺼지며, 되면 화면 안 안내(role=status) — alert 없음, 이동 없음', async () => {
    let resolve!: (r: DowngradeResult) => void
    h.downgradeToFree.mockReturnValue(new Promise((r) => (resolve = r)))
    show()
    fireEvent.click(button('무료로 시작하기'))
    fireEvent.click(confirmButton())
    expect(h.downgradeToFree).toHaveBeenCalledTimes(1)
    // 보내는 중: 다시 눌러도 또 보내지 않고, 닫히지도 않는다
    expect(confirmButton().disabled).toBe(true)
    expect(confirmButton().textContent).toBe('변경하는 중...')
    fireEvent.click(confirmButton())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(confirmDialog()).toBeTruthy()
    expect(button('Standard 시작하기').disabled).toBe(true)
    expect(h.downgradeToFree).toHaveBeenCalledTimes(1)

    await act(async () => resolve({ ok: true }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('무료 플랜으로 변경되었습니다.')
    expect(alertSpy).not.toHaveBeenCalled()
    expect(where()).toBe('/pricing|')
  })

  it('서버가 거절하면 그 이유를 화면 안에 알리고(role=alert) 요금제는 그대로다', async () => {
    h.downgradeToFree.mockResolvedValue({ ok: false, error: '결제 시스템을 일시적으로 사용할 수 없습니다.' })
    show()
    fireEvent.click(button('무료로 시작하기'))
    await act(async () => fireEvent.click(confirmButton()))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('결제 시스템을 일시적으로 사용할 수 없습니다.')
    expect(alertSpy).not.toHaveBeenCalled()
    // 요금제는 서버 답으로만 바뀐다 — 실패했으니 Pro가 여전히 현재 플랜이고 다시 시도할 수 있다
    expect(within(card('Pro 플랜')).getByRole<HTMLButtonElement>('button', { name: '현재 플랜' }).disabled).toBe(true)
    expect(button('무료로 시작하기').disabled).toBe(false)
  })
})

describe('Pricing 가격 (서버 가격표)', () => {
  it('카드의 가격은 서버 가격표 값이다', () => {
    show()
    expect(card('무료 플랜').textContent).toContain('₩0/월')
    expect(card('Standard 플랜').textContent).toContain('₩2,900/월')
    expect(card('Pro 플랜').textContent).toContain('₩6,900/월')
  })

  it('서버 가격이 바뀌면 화면도 그 값을 보인다(화면에 적어 둔 가격이 없다)', () => {
    h.prices = { status: 'ready', prices: { free: 0, standard: 3300, pro: 12000 } }
    show()
    expect(card('Standard 플랜').textContent).toContain('₩3,300/월')
    expect(card('Pro 플랜').textContent).toContain('₩12,000/월')
    expect(document.body.textContent).not.toContain('2,900')
  })

  it('받는 중에는 가격 자리가 줄표이고 버튼은 쓸 수 있다', () => {
    h.prices = { status: 'loading' }
    show()
    expect(card('Standard 플랜').textContent).toContain('—/월')
    expect(document.body.textContent).not.toContain('₩')
    expect(button('Standard 시작하기').disabled).toBe(false)
  })

  it('못 받으면 안내와 다시 시도가 보이고, 가격 자리는 줄표다', () => {
    const retry = vi.fn()
    h.prices = { status: 'failed', retry }
    show()
    expect(screen.getByRole('alert').textContent).toContain('요금제 가격을 불러오지 못했습니다.')
    expect(card('Pro 플랜').textContent).toContain('—/월')
    fireEvent.click(button('다시 시도'))
    expect(retry).toHaveBeenCalledTimes(1)
  })
})
