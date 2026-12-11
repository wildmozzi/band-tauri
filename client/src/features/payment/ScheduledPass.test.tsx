// @vitest-environment jsdom
// 예약된 이용권 구역: 예약이 있을 때만 보이고, 예약 취소는 확인 → 서버(cancelScheduled) → 견적을 다시 받아 그 답대로 그린다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { CancelScheduledResponse } from './paymentApi'
import type { PlanChangeState } from './planChange'

const h = vi.hoisted(() => ({
  change: (() => ({ status: 'off' })) as () => PlanChangeState,
  refreshChange: vi.fn(async () => {}),
  cancelScheduled: vi.fn<() => Promise<CancelScheduledResponse>>(),
}))
vi.mock('./paymentApi', () => ({ paymentApi: { cancelScheduled: h.cancelScheduled } }))
vi.mock('./planChange', async (original) => ({
  ...(await original<typeof import('./planChange')>()),
  usePlanChange: (userId: string | null, plan: string | null) => (userId && plan ? h.change() : { status: 'off' }),
  useRefreshPlanChange: () => h.refreshChange,
}))

import { FIXTURE_SCHEDULED, planChangeFixture } from './dev/planChangeFixtures'
import { formatDate } from './planChange'
import { ScheduledPass } from './ScheduledPass'

const withPass = (): PlanChangeState => ({ status: 'ready', info: planChangeFixture('pro', { scheduled: FIXTURE_SCHEDULED }) })
const without = (): PlanChangeState => ({ status: 'ready', info: planChangeFixture('pro') })
const show = () => render(<ScheduledPass userId="u1" plan="pro" />)
const dialog = () => screen.getByRole('dialog', { name: '예약을 취소할까요?' })
const confirm = () => within(dialog()).getByRole<HTMLButtonElement>('button', { name: /^예약 취소$|^다시 시도$|취소하는 중/ })

beforeEach(() => {
  h.change = withPass
  h.refreshChange.mockReset().mockResolvedValue()
  h.cancelScheduled.mockReset().mockResolvedValue({ success: true })
})
afterEach(cleanup)

describe('ScheduledPass', () => {
  it('예약이 없거나 견적을 아직 모르면 아무것도 그리지 않는다', () => {
    h.change = without
    const { container } = show()
    expect(container.textContent).toBe('')
    cleanup()
    h.change = () => ({ status: 'loading' })
    expect(show().container.textContent).toBe('')
  })

  it('예약이 있으면: 요금제·기간·결제 금액과 "예약 취소 (전액 환불)"이 보인다', () => {
    show()
    const section = screen.getByRole('region', { name: '예약된 이용권' })
    expect(section.textContent).toContain(`Standard 플랜 · ${formatDate(FIXTURE_SCHEDULED.startDate)}부터 30일 (${formatDate(FIXTURE_SCHEDULED.endDate)}까지) · 결제 금액 ₩2,900`)
    expect(section.textContent).toContain('시작 전에 취소하면 전액 환불됩니다.')
    expect(screen.getByRole('button', { name: '예약 취소 (전액 환불)' })).toBeTruthy()
    expect(h.cancelScheduled).not.toHaveBeenCalled()
  })

  it('버튼만 눌러서는 취소하지 않는다 — 확인 창에서 "예약 유지"를 누르면 서버에 보내지 않는다', () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: '예약 취소 (전액 환불)' }))
    expect(dialog().textContent).toContain('결제 금액 ₩2,900을 전액')
    fireEvent.click(within(dialog()).getByRole('button', { name: '예약 유지' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(h.cancelScheduled).not.toHaveBeenCalled()
  })

  it('확인하면 서버에 한 번 보내고, 견적을 다시 받은 뒤 서버 답대로 예약이 사라지고 환불 안내가 보인다', async () => {
    // 서버가 취소한 뒤의 견적에는 예약이 없다
    h.refreshChange.mockImplementation(async () => { h.change = without })
    show()
    fireEvent.click(screen.getByRole('button', { name: '예약 취소 (전액 환불)' }))
    await act(async () => fireEvent.click(confirm()))
    expect(h.cancelScheduled).toHaveBeenCalledTimes(1)
    expect(h.refreshChange).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('region', { name: '예약된 이용권' })).toBeNull()
    expect(screen.getByTestId('scheduled-cancelled').textContent).toContain('예약을 취소했습니다. 결제 금액은 전액 환불됩니다.')
  })

  it('서버가 거절하면 확인 창이 닫히지 않고 이유(role=alert)와 "다시 시도"가 보인다 — 예약은 그대로다', async () => {
    h.cancelScheduled.mockResolvedValueOnce({ success: false, error: '이미 시작된 이용권입니다.' })
    show()
    fireEvent.click(screen.getByRole('button', { name: '예약 취소 (전액 환불)' }))
    await act(async () => fireEvent.click(confirm()))
    expect(within(dialog()).getByRole('alert').textContent).toBe('이미 시작된 이용권입니다.')
    expect(confirm().textContent).toBe('다시 시도')
    expect(screen.queryByTestId('scheduled-cancelled')).toBeNull()
    await act(async () => fireEvent.click(confirm()))
    expect(h.cancelScheduled).toHaveBeenCalledTimes(2)
  })

  it('보내는 중에는 버튼이 꺼져 있다(두 번 보내지 않는다)', async () => {
    let done!: (r: CancelScheduledResponse) => void
    h.cancelScheduled.mockReturnValue(new Promise((resolve) => { done = resolve }))
    show()
    fireEvent.click(screen.getByRole('button', { name: '예약 취소 (전액 환불)' }))
    fireEvent.click(confirm())
    expect(confirm().disabled).toBe(true)
    expect(confirm().textContent).toBe('취소하는 중...')
    fireEvent.click(confirm())
    expect(h.cancelScheduled).toHaveBeenCalledTimes(1)
    await act(async () => done({ success: true }))
  })
})
