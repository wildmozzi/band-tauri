// @vitest-environment jsdom
// 프리미엄 안내 대화상자: 플랜 고르기와 업그레이드 버튼이 가는 곳(로그인 전·후), 닫기 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { PlanPricesState } from './planPrices'

const h = vi.hoisted(() => ({
  user: null as { id: string } | null,
  prices: { status: 'loading' } as PlanPricesState,
  /** 가격표를 읽은 횟수 — 닫혀 있을 때는 받지 않는다 */
  priceReads: 0,
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('./planPrices', async (original) => ({
  ...(await original<typeof import('./planPrices')>()),
  usePlanPrices: () => {
    h.priceReads++
    return h.prices
  },
}))

import { PremiumModal } from './PremiumModal'

function Where() {
  const { pathname, search, state } = useLocation()
  return <span data-testid="where">{`${pathname}${search}|${(state as { from?: string } | null)?.from ?? ''}`}</span>
}
const onClose = vi.fn()
const tree = (requiredPlan: 'standard' | 'pro', isOpen: boolean) => (
  <MemoryRouter initialEntries={['/rooms']}>
    <Routes>
      <Route path="*" element={<PremiumModal isOpen={isOpen} onClose={onClose} feature="녹음 클라우드 저장" requiredPlan={requiredPlan} />} />
    </Routes>
    <Where />
  </MemoryRouter>
)
let view: ReturnType<typeof render>
const show = async (requiredPlan: 'standard' | 'pro', isOpen = true) => {
  view = render(tree(requiredPlan, isOpen))
  // 대화상자 조각(열 때 받는다)을 기다린다
  if (isOpen) await screen.findByRole('dialog', {}, { timeout: 5_000 })
  else await act(async () => {})
}
/** 앱이 하듯 같은 자리에서 닫았다가(isOpen=false) 다른 요금제로 다시 연다 */
const reopen = async (requiredPlan: 'standard' | 'pro') => {
  view.rerender(tree(requiredPlan, false))
  expect(screen.queryByRole('dialog')).toBeNull()
  view.rerender(tree(requiredPlan, true))
  await screen.findByRole('dialog', {}, { timeout: 5_000 })
}
const where = () => screen.getByTestId('where').textContent
const dialog = () => screen.getByRole('dialog', { name: '프리미엄 기능입니다' })

beforeEach(() => {
  h.user = null
  h.prices = { status: 'ready', prices: { free: 0, standard: 2900, pro: 6900 } }
  h.priceReads = 0
  onClose.mockReset()
})
afterEach(cleanup)

describe('PremiumModal', () => {
  it('닫혀 있으면 아무것도 그리지 않고 가격표도 받지 않는다', async () => {
    await show('standard', false)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(h.priceReads).toBe(0)
  })

  // 예전에는 처음 열 때의 값이 남아, Standard로 열었다 닫고 Pro 기능에서 다시 열어도 Standard가 골라져 있었다
  it('다시 열면 그때의 requiredPlan에서 시작한다(앞서 열었을 때 고른 플랜이 남지 않는다)', async () => {
    h.user = { id: 'u1' }
    await show('standard')
    expect(screen.getByRole('button', { name: 'Standard로 업그레이드' })).toBeTruthy()
    await reopen('pro')
    expect(screen.getByRole('button', { name: 'Pro' }).getAttribute('aria-pressed')).toBe('true')
    expect(dialog().textContent).toContain('₩6,900')
    fireEvent.click(screen.getByRole('button', { name: 'Pro로 업그레이드' }))
    expect(where()).toBe('/payment?plan=pro|')

    // 안에서 다른 플랜을 골랐다가 닫아도, 다음에는 다시 requiredPlan이다
    await reopen('pro')
    fireEvent.click(screen.getByRole('button', { name: 'Standard' }))
    expect(screen.getByRole('button', { name: 'Standard로 업그레이드' })).toBeTruthy()
    await reopen('pro')
    expect(screen.getByRole('button', { name: 'Pro로 업그레이드' })).toBeTruthy()
  })

  it('가격은 서버 가격표 값이고, 아직 모르면 줄표다', async () => {
    h.prices = { status: 'ready', prices: { free: 0, standard: 3300, pro: 9900 } }
    await show('standard')
    expect(dialog().textContent).toContain('₩3,300 / 30일')
    fireEvent.click(screen.getByRole('button', { name: 'Pro' }))
    expect(dialog().textContent).toContain('₩9,900 / 30일')
    cleanup()
    h.prices = { status: 'loading' }
    await show('standard')
    expect(dialog().textContent).toContain('— / 30일')
    expect(dialog().textContent).not.toContain('₩')
  })

  it('혜택 문구는 서버가 하는 일만 말한다: 자동결제 없음·30일 이용, 변경 자유·데이터 보장을 약속하지 않는다', async () => {
    await show('standard')
    const text = dialog().textContent ?? ''
    expect(text).toContain('자동결제 없음')
    expect(text).toContain('한 번 결제하면 30일 동안 이용')
    for (const claim of ['자동결제됩니다', '매월', '/월', '다음 결제일', '환불 보장', '언제든', '데이터 보장', '데이터 유지']) expect(text).not.toContain(claim)
  })

  it('기능 이름과 고른 플랜(처음은 requiredPlan)의 가격·준비 중 기능을 보인다', async () => {
    await show('pro')
    expect(dialog().textContent).toContain('"녹음 클라우드 저장"')
    expect(dialog().textContent).toContain('₩6,900')
    expect(dialog().textContent).toContain('합주 녹음 자동 믹싱')
    expect(screen.getByRole('button', { name: 'Pro로 업그레이드' })).toBeTruthy()
  })

  it.each([
    ['standard', 'Pro', 'Pro로 업그레이드', 'pro'],
    ['pro', 'Standard', 'Standard로 업그레이드', 'standard'],
  ] as const)('로그인: %s에서 %s를 고르고 업그레이드 → /payment?plan=%s… 그리고 닫는다', async (initial, tab, upgrade, plan) => {
    h.user = { id: 'u1' }
    await show(initial)
    fireEvent.click(screen.getByRole('button', { name: tab }))
    fireEvent.click(screen.getByRole('button', { name: upgrade }))
    expect(where()).toBe(`/payment?plan=${plan}|`)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('로그인 전: 업그레이드는 로그인 화면으로, 돌아올 곳은 /payment?plan=…, 그리고 닫는다', async () => {
    await show('standard')
    fireEvent.click(screen.getByRole('button', { name: 'Standard로 업그레이드' }))
    expect(where()).toBe('/auth|/payment?plan=standard')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('모든 플랜 보기는 /pricing 링크이고 누르면 닫는다', async () => {
    await show('standard')
    const all = screen.getByRole('link', { name: '모든 플랜 보기' })
    expect(all.getAttribute('href')).toBe('/pricing')
    fireEvent.click(all)
    expect(where()).toBe('/pricing|')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('닫기 버튼과 Esc는 onClose', async () => {
    await show('standard')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
