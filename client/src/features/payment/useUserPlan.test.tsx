// @vitest-environment jsdom
// 내 요금제: 기준은 서버. 저장소 값은 첫 그리기용이고 서버 답이 덮어쓴다. 로그아웃·사용자 전환에서 앞 사용자의 값이 섞이지 않는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { PlanChangeResponse, UserSubscription } from './paymentApi'
import type { UserPlan } from './plans'

const h = vi.hoisted(() => ({
  configured: true,
  getUserSubscription: vi.fn<() => Promise<UserSubscription>>(),
  downgradeToFree: vi.fn<() => Promise<PlanChangeResponse>>(),
}))
vi.mock('../../shared/lib/apiUrl', () => ({ isApiUrlConfigured: () => h.configured }))
vi.mock('./paymentApi', () => ({ paymentApi: { getUserSubscription: h.getUserSubscription, downgradeToFree: h.downgradeToFree } }))

import { readCachedPlan, useUserPlan } from './useUserPlan'

const answer = (id: string, planType: UserPlan): UserSubscription => ({ success: true, user: { id, planType } })
const FAILED: UserSubscription = { success: false, error: '구독 정보 조회에 실패했습니다.' }
/** 답을 시험이 원하는 때에 준다 */
function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const show = (userId: string | null) => renderHook(({ id }: { id: string | null }) => useUserPlan(id), { initialProps: { id: userId } })
const settle = () => act(async () => {})

beforeEach(() => {
  localStorage.clear()
  h.configured = true
  h.getUserSubscription.mockReset().mockResolvedValue(FAILED)
  h.downgradeToFree.mockReset()
})
afterEach(cleanup)

describe('useUserPlan 불러오기', () => {
  it('첫 그리기는 저장해 둔 값, 서버 답이 오면 그 값으로 바꾸고 저장한다', async () => {
    localStorage.setItem('userPlan_a', 'standard')
    const server = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(server.promise)
    const { result } = show('a')
    expect(result.current.userPlan).toBe('standard')
    await act(async () => server.resolve(answer('a', 'pro')))
    expect(result.current.userPlan).toBe('pro')
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  // 저장소에서 유료로 보이더라도(직접 고쳤거나 구독이 끝남) 서버가 무료라고 하면 무료다
  it('서버 답이 저장해 둔 값보다 낮으면 낮은 값으로 덮어쓴다', async () => {
    localStorage.setItem('userPlan_a', 'pro')
    h.getUserSubscription.mockResolvedValue(answer('a', 'free'))
    const { result } = show('a')
    expect(result.current.userPlan).toBe('pro')
    await settle()
    expect(result.current.userPlan).toBe('free')
    expect(localStorage.getItem('userPlan_a')).toBe('free')
  })

  it('서버에 닿지 못하면 저장해 둔 값을 그대로 둔다', async () => {
    localStorage.setItem('userPlan_a', 'standard')
    const { result } = show('a')
    await settle()
    expect(h.getUserSubscription).toHaveBeenCalledTimes(1)
    expect(result.current.userPlan).toBe('standard')
    expect(localStorage.getItem('userPlan_a')).toBe('standard')
  })

  it.each(['constructor', 'toString', '__proto__', 'admin', 'PRO', ''])('저장소의 값이 요금제가 아니면(%j) 무료로 시작한다', async (saved) => {
    localStorage.setItem('userPlan_a', saved)
    expect(readCachedPlan('a')).toBeNull()
    const { result } = show('a')
    expect(result.current.userPlan).toBe('free')
    await settle()
    expect(result.current.userPlan).toBe('free')
  })

  it('결제 서버가 설정되지 않았으면 묻지 않고 저장해 둔 값을 쓴다', async () => {
    h.configured = false
    localStorage.setItem('userPlan_a', 'standard')
    const { result } = show('a')
    await settle()
    expect(h.getUserSubscription).not.toHaveBeenCalled()
    expect(result.current.userPlan).toBe('standard')
  })

  it('로그인 전에는 무료이고 서버에 묻지 않는다', async () => {
    const { result } = show(null)
    await settle()
    expect(result.current.userPlan).toBe('free')
    expect(h.getUserSubscription).not.toHaveBeenCalled()
  })

  it('refreshPlan은 서버에 다시 물어 반영한다(결제 완료 뒤)', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'free'))
    const { result } = show('a')
    await settle()
    expect(result.current.userPlan).toBe('free')
    h.getUserSubscription.mockResolvedValue(answer('a', 'standard'))
    await act(() => result.current.refreshPlan())
    expect(h.getUserSubscription).toHaveBeenCalledTimes(2)
    expect(result.current.userPlan).toBe('standard')
    expect(localStorage.getItem('userPlan_a')).toBe('standard')
  })
})

describe('useUserPlan 로그아웃 · 사용자 전환', () => {
  it('로그아웃하면 바로 무료다 — 앞 사용자의 요금제가 남지 않는다(저장해 둔 값은 다음 로그인의 첫 그리기용으로 남는다)', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'pro'))
    const { result, rerender } = show('a')
    await settle()
    expect(result.current.userPlan).toBe('pro')
    rerender({ id: null })
    expect(result.current.userPlan).toBe('free')
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  it('다른 사용자로 바뀌면 그 사용자의 값만 쓴다 — 서버가 답하기 전에도 앞 사용자의 요금제를 보이지 않는다', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'pro'))
    const { result, rerender } = show('a')
    await settle()
    expect(result.current.userPlan).toBe('pro')

    const server = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(server.promise)
    rerender({ id: 'b' })
    expect(result.current.userPlan).toBe('free')
    await act(async () => server.resolve(answer('b', 'standard')))
    expect(result.current.userPlan).toBe('standard')
    expect(localStorage.getItem('userPlan_b')).toBe('standard')
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  it('앞 사용자의 답이 늦게 와도 지금 사용자에게 반영하지 않는다', async () => {
    const slow = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValueOnce(slow.promise).mockResolvedValue(answer('b', 'free'))
    const { result, rerender } = show('a')
    rerender({ id: 'b' })
    await settle()
    expect(result.current.userPlan).toBe('free')
    await act(async () => slow.resolve(answer('a', 'pro')))
    expect(result.current.userPlan).toBe('free')
    expect(localStorage.getItem('userPlan_b')).toBe('free')
    expect(localStorage.getItem('userPlan_a')).toBeNull()
  })
})

describe('useUserPlan 무료로 내리기', () => {
  it('서버에 보내고, 서버가 답한 요금제로 바꾸고 저장한다', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'pro'))
    h.downgradeToFree.mockResolvedValue({ success: true, newPlan: 'free' })
    const { result } = show('a')
    await settle()
    let outcome: unknown
    await act(async () => { outcome = await result.current.downgradeToFree() })
    expect(h.downgradeToFree).toHaveBeenCalledTimes(1)
    expect(outcome).toEqual({ ok: true })
    expect(result.current.userPlan).toBe('free')
    expect(localStorage.getItem('userPlan_a')).toBe('free')
  })

  it('서버가 거절하면 요금제도 저장해 둔 값도 그대로이고 이유를 돌려준다', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'pro'))
    h.downgradeToFree.mockResolvedValue({ success: false, error: '결제 시스템을 일시적으로 사용할 수 없습니다.' })
    const { result } = show('a')
    await settle()
    let outcome: unknown
    await act(async () => { outcome = await result.current.downgradeToFree() })
    expect(outcome).toEqual({ ok: false, error: '결제 시스템을 일시적으로 사용할 수 없습니다.' })
    expect(result.current.userPlan).toBe('pro')
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  it('해지 전에 보낸 조회의 답(옛 요금제)이 해지 뒤에 와도 되돌리지 않는다', async () => {
    localStorage.setItem('userPlan_a', 'pro')
    const slow = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(slow.promise)
    h.downgradeToFree.mockResolvedValue({ success: true, newPlan: 'free' })
    const { result } = show('a')
    await act(async () => { await result.current.downgradeToFree() })
    expect(result.current.userPlan).toBe('free')
    await act(async () => slow.resolve(answer('a', 'pro')))
    expect(result.current.userPlan).toBe('free')
    expect(localStorage.getItem('userPlan_a')).toBe('free')
  })

  it('로그인 전에는 서버에 보내지 않는다', async () => {
    const { result } = show(null)
    let outcome: unknown
    await act(async () => { outcome = await result.current.downgradeToFree() })
    expect(outcome).toEqual({ ok: false, error: '로그인이 필요합니다.' })
    expect(h.downgradeToFree).not.toHaveBeenCalled()
  })
})
