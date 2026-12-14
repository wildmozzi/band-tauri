// @vitest-environment jsdom
// 내 요금제 표시: 머리글의 이름표와 홈의 카드 — 역할·이름으로 찾는다
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import tagStyles from '../../shared/ui/kit/Tag.module.css'
import { PlanStatus } from './PlanStatus'
import type { UserPlan } from './plans'
import { PremiumContext, PLAN_LIMITS, type PremiumContextType } from './usePremium'

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}
function show(plan: UserPlan | null, compact = false, planStatus: PremiumContextType['planStatus'] = plan ? 'ready' : 'loading') {
  const premium = { userPlan: plan, planStatus, planLimits: PLAN_LIMITS[plan ?? 'free'] } as PremiumContextType
  return render(
    <MemoryRouter initialEntries={['/']}>
      <PremiumContext.Provider value={premium}>
        <PlanStatus compact={compact} />
      </PremiumContext.Provider>
      <Where />
    </MemoryRouter>,
  )
}
const where = () => screen.getByTestId('where').textContent

afterEach(cleanup)

describe('PlanStatus', () => {
  it.each([
    ['free', '무료 플랜'],
    ['standard', 'Standard'],
    ['pro', 'Pro'],
  ] as const)('이름표(%s)는 요금제 이름을 적은 요금제 화면 링크다', (plan, name) => {
    show(plan, true)
    expect(screen.getAllByRole('link')).toHaveLength(1)
    fireEvent.click(screen.getByRole('link', { name }))
    expect(where()).toBe('/pricing')
  })

  it.each([
    ['free', false],
    ['standard', true],
    ['pro', true],
  ] as const)('유료 요금제만 강조색 이름표다 (%s)', (plan, accent) => {
    show(plan, true)
    expect(screen.getByRole('link').firstElementChild!.classList.contains(tagStyles.accent)).toBe(accent)
  })

  it('카드는 요금제 이름과 한도 셋을 적고, 업그레이드 링크는 요금제 화면으로 간다', () => {
    show('standard')
    expect(screen.getByRole('heading', { level: 3, name: 'Standard' })).toBeTruthy()
    expect(screen.getAllByRole('term').map((dt) => [dt.textContent, dt.nextElementSibling?.textContent])).toEqual([
      ['동시 연주', '최대 6명'],
      ['합주실 정원 (관람 포함)', '최대 20명'],
      ['비공개 방', '가능'],
    ])
    fireEvent.click(screen.getByRole('link', { name: '업그레이드' }))
    expect(where()).toBe('/pricing')
  })

  // 서버 답 전·답을 받지 못했을 때 '무료 플랜'이라고 적지 않는다
  it.each([
    ['loading', '요금제 확인 중'],
    ['failed', '요금제 확인 안 됨'],
  ] as const)('요금제를 모르면(%s) 이름표는 "%s"(강조색 아님)이고 요금제 화면 링크다', (status, name) => {
    show(null, true, status)
    const link = screen.getByRole('link', { name })
    expect(link.firstElementChild!.classList.contains(tagStyles.accent)).toBe(false)
    expect(document.body.textContent).not.toContain('무료')
    fireEvent.click(link)
    expect(where()).toBe('/pricing')
  })

  it('요금제를 모르면 카드에 요금제 이름 대신 확인 상태를 적고 업그레이드 링크가 없다', () => {
    show(null, false, 'failed')
    expect(screen.getByRole('heading', { level: 3, name: '요금제 확인 안 됨' })).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
    expect(document.body.textContent).not.toContain('무료')
  })

  it('가장 높은 요금제에는 업그레이드 링크가 없다', () => {
    show('pro')
    expect(screen.getByRole('heading', { level: 3, name: 'Pro' })).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })
})
