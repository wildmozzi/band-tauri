// @vitest-environment jsdom
// 프리미엄 안내 대화상자: 플랜 고르기와 업그레이드 버튼이 가는 곳(로그인 전·후), 닫기 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

const h = vi.hoisted(() => ({ user: null as { id: string } | null }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: h.user }) }))

import { PremiumModal } from './PremiumModal'

function Where() {
  const { pathname, search, state } = useLocation()
  return <span data-testid="where">{`${pathname}${search}|${(state as { from?: string } | null)?.from ?? ''}`}</span>
}
const onClose = vi.fn()
const show = async (requiredPlan: 'standard' | 'pro', isOpen = true) => {
  render(
    <MemoryRouter initialEntries={['/rooms']}>
      <Routes>
        <Route path="*" element={<PremiumModal isOpen={isOpen} onClose={onClose} feature="녹음 클라우드 저장" requiredPlan={requiredPlan} />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  )
  // 대화상자 조각(열 때 받는다)을 기다린다
  if (isOpen) await screen.findByRole('dialog', {}, { timeout: 5_000 })
  else await act(async () => {})
}
const where = () => screen.getByTestId('where').textContent
const dialog = () => screen.getByRole('dialog', { name: '프리미엄 기능입니다' })

beforeEach(() => {
  h.user = null
  onClose.mockReset()
})
afterEach(cleanup)

describe('PremiumModal', () => {
  it('닫혀 있으면 아무것도 그리지 않는다', async () => {
    await show('standard', false)
    expect(screen.queryByRole('dialog')).toBeNull()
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
