// @vitest-environment jsdom
// 내 요금제: 기준은 서버. 서버 답 전·답을 받지 못했을 때는 "모름"(무료로 치지 않는다). 저장소 값은 기다리는 동안의 첫 그리기용.
// 로그아웃·사용자 전환에서 앞 사용자의 값이 섞이지 않는다. 무료로 내리기는 해지 요청 뒤 서버에 다시 물어 본 답을 반영한다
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

import { useUserPlan } from './useUserPlan'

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
/** 지금 요금제와 상태 */
const shown = (result: { current: ReturnType<typeof useUserPlan> }) => [result.current.userPlan, result.current.planStatus]

beforeEach(() => {
  localStorage.clear()
  h.configured = true
  h.getUserSubscription.mockReset().mockResolvedValue(FAILED)
  h.downgradeToFree.mockReset()
})
afterEach(cleanup)

describe('useUserPlan 불러오기', () => {
  it('기다리는 동안은 저장해 둔 값(loading), 서버 답이 오면 그 값(ready)으로 바꾸고 저장한다', async () => {
    localStorage.setItem('userPlan_a', 'standard')
    const server = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(server.promise)
    const { result } = show('a')
    expect(shown(result)).toEqual(['standard', 'loading'])
    await act(async () => server.resolve(answer('a', 'pro')))
    expect(shown(result)).toEqual(['pro', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  // 저장소에서 유료로 보이더라도(직접 고쳤거나 구독이 끝남) 서버가 무료라고 하면 무료다
  it('서버 답이 저장해 둔 값보다 낮으면 낮은 값으로 덮어쓴다', async () => {
    localStorage.setItem('userPlan_a', 'pro')
    h.getUserSubscription.mockResolvedValue(answer('a', 'free'))
    const { result } = show('a')
    expect(shown(result)).toEqual(['pro', 'loading'])
    await settle()
    expect(shown(result)).toEqual(['free', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBe('free')
  })

  // 예전에는 저장 값이 없으면 서버 답 전에도 '무료'였다 — 유료 사용자가 새 기기에서 같은 요금제를 또 결제할 수 있었다
  it('저장해 둔 값이 없으면 서버 답 전에는 요금제를 모른다(무료가 아니다)', async () => {
    const server = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(server.promise)
    const { result } = show('a')
    expect(shown(result)).toEqual([null, 'loading'])
    await act(async () => server.resolve(answer('a', 'pro')))
    expect(shown(result)).toEqual(['pro', 'ready'])
  })

  it('서버 답을 받지 못하면 요금제를 모른다(failed) — 저장해 둔 값도 보이지 않고, 저장 값은 지우지 않는다', async () => {
    localStorage.setItem('userPlan_a', 'standard')
    const { result } = show('a')
    await settle()
    expect(h.getUserSubscription).toHaveBeenCalledTimes(1)
    expect(shown(result)).toEqual([null, 'failed'])
    expect(localStorage.getItem('userPlan_a')).toBe('standard')
  })

  it.each(['constructor', 'toString', '__proto__', 'admin', 'PRO', ''])('저장소의 값이 요금제가 아니면(%j) 쓰지 않는다', async (saved) => {
    localStorage.setItem('userPlan_a', saved)
    const server = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(server.promise)
    const { result } = show('a')
    expect(shown(result)).toEqual([null, 'loading'])
    await act(async () => server.resolve(answer('a', 'free')))
    expect(shown(result)).toEqual(['free', 'ready'])
  })

  it('결제 서버가 설정되지 않았으면 묻지 않고 요금제를 모른다(failed)', async () => {
    h.configured = false
    localStorage.setItem('userPlan_a', 'standard')
    const { result } = show('a')
    await settle()
    expect(h.getUserSubscription).not.toHaveBeenCalled()
    expect(shown(result)).toEqual([null, 'failed'])
  })

  it('로그인 전에는 무료(ready)이고 서버에 묻지 않는다', async () => {
    const { result } = show(null)
    await settle()
    expect(shown(result)).toEqual(['free', 'ready'])
    expect(h.getUserSubscription).not.toHaveBeenCalled()
    let got: unknown
    await act(async () => { got = await result.current.refreshPlan() })
    expect(got).toBe(false)
    expect(h.getUserSubscription).not.toHaveBeenCalled()
  })
})

describe('useUserPlan refreshPlan (결제 완료 뒤 · 다시 확인)', () => {
  it('서버에 다시 물어 반영하고 true를 돌려준다', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'free'))
    const { result } = show('a')
    await settle()
    expect(shown(result)).toEqual(['free', 'ready'])
    h.getUserSubscription.mockResolvedValue(answer('a', 'standard'))
    let got: unknown
    await act(async () => { got = await result.current.refreshPlan() })
    expect(got).toBe(true)
    expect(h.getUserSubscription).toHaveBeenCalledTimes(2)
    expect(shown(result)).toEqual(['standard', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBe('standard')
  })

  // 결제 직후 조회가 실패했는데 앞서 받은 '무료'를 계속 보이면, 방금 산 요금제를 또 살 수 있다
  it('다시 묻기가 실패하면 false를 돌려주고, 앞서 받은 값을 계속 보이지 않는다(모름)', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'free'))
    const { result } = show('a')
    await settle()
    h.getUserSubscription.mockResolvedValue(FAILED)
    let got: unknown
    await act(async () => { got = await result.current.refreshPlan() })
    expect(got).toBe(false)
    expect(shown(result)).toEqual([null, 'failed'])
  })

  it('못 받은 상태에서 다시 물으면 기다리는 중으로 돌아갔다가 답을 반영한다', async () => {
    const { result } = show('a')
    await settle()
    expect(shown(result)).toEqual([null, 'failed'])
    const server = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(server.promise)
    let asked!: Promise<boolean>
    act(() => { asked = result.current.refreshPlan() })
    expect(shown(result)).toEqual([null, 'loading'])
    await act(async () => { server.resolve(answer('a', 'pro')); await asked })
    expect(shown(result)).toEqual(['pro', 'ready'])
  })
})

describe('useUserPlan 로그아웃 · 사용자 전환', () => {
  it('로그아웃하면 바로 무료(로그인 전)다 — 앞 사용자의 요금제가 남지 않는다', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'pro'))
    const { result, rerender } = show('a')
    await settle()
    expect(shown(result)).toEqual(['pro', 'ready'])
    rerender({ id: null })
    expect(shown(result)).toEqual(['free', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  it('다른 사용자로 바뀌면 그 사용자의 값만 쓴다 — 서버가 답하기 전에도 앞 사용자의 요금제를 보이지 않는다', async () => {
    h.getUserSubscription.mockResolvedValue(answer('a', 'pro'))
    const { result, rerender } = show('a')
    await settle()
    expect(shown(result)).toEqual(['pro', 'ready'])

    const server = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(server.promise)
    rerender({ id: 'b' })
    expect(shown(result)).toEqual([null, 'loading'])
    await act(async () => server.resolve(answer('b', 'standard')))
    expect(shown(result)).toEqual(['standard', 'ready'])
    expect(localStorage.getItem('userPlan_b')).toBe('standard')
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  it('앞 사용자의 답이 늦게 와도 지금 사용자에게 반영하지 않는다', async () => {
    const slow = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValueOnce(slow.promise).mockResolvedValue(answer('b', 'free'))
    const { result, rerender } = show('a')
    rerender({ id: 'b' })
    await settle()
    expect(shown(result)).toEqual(['free', 'ready'])
    await act(async () => slow.resolve(answer('a', 'pro')))
    expect(shown(result)).toEqual(['free', 'ready'])
    expect(localStorage.getItem('userPlan_b')).toBe('free')
    expect(localStorage.getItem('userPlan_a')).toBeNull()
  })

  // 로그아웃도 요청 번호를 올린다 — 로그아웃한 뒤에 온 답은 상태에도 저장소에도 남기지 않는다
  it('로그아웃 뒤에 온 답은 버린다(저장하지 않는다)', async () => {
    const slow = pending<UserSubscription>()
    h.getUserSubscription.mockReturnValue(slow.promise)
    const { result, rerender } = show('a')
    rerender({ id: null })
    await act(async () => slow.resolve(answer('a', 'pro')))
    expect(shown(result)).toEqual(['free', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBeNull()
  })
})

describe('useUserPlan 무료로 내리기', () => {
  /** 처음 조회는 pro, 그 뒤 조회(해지 뒤 다시 묻기)는 after */
  const proThen = (after: UserSubscription) => h.getUserSubscription.mockReset().mockResolvedValueOnce(answer('a', 'pro')).mockResolvedValue(after)
  const downgrade = async (result: { current: ReturnType<typeof useUserPlan> }) => {
    let outcome: unknown
    await act(async () => { outcome = await result.current.downgradeToFree() })
    return outcome
  }

  it('해지를 요청한 뒤 서버에 요금제를 다시 묻고, 무료라고 답하면 무료로 바꾸고 저장한다', async () => {
    proThen(answer('a', 'free'))
    h.downgradeToFree.mockResolvedValue({ success: true })
    const { result } = show('a')
    await settle()
    expect(await downgrade(result)).toEqual({ outcome: 'free' })
    expect(h.downgradeToFree).toHaveBeenCalledTimes(1)
    expect(h.getUserSubscription).toHaveBeenCalledTimes(2)
    // 해지 요청이 먼저, 다시 묻기가 그 뒤다
    expect(h.downgradeToFree.mock.invocationCallOrder[0]).toBeLessThan(h.getUserSubscription.mock.invocationCallOrder[1])
    expect(shown(result)).toEqual(['free', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBe('free')
  })

  // 서버의 해지 응답은 실제 구독 상태와 무관하게 newPlan: 'free'로 답한다. 구독이 둘(Standard → Pro로 올린 사용자)이면 하나만 해지돼 여전히 유료다
  it('해지 요청은 성공했는데 서버가 여전히 유료라고 답하면 무료로 바꾸지 않고 그 요금제를 돌려준다', async () => {
    proThen(answer('a', 'standard'))
    h.downgradeToFree.mockResolvedValue({ success: true })
    const { result } = show('a')
    await settle()
    expect(await downgrade(result)).toEqual({ outcome: 'still-paid', plan: 'standard' })
    expect(shown(result)).toEqual(['standard', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBe('standard')
  })

  it('해지 요청은 성공했는데 요금제를 다시 읽지 못하면 무료라고 하지 않는다(모름)', async () => {
    proThen(FAILED)
    h.downgradeToFree.mockResolvedValue({ success: true })
    const { result } = show('a')
    await settle()
    expect(await downgrade(result)).toEqual({ outcome: 'unverified' })
    expect(shown(result)).toEqual([null, 'failed'])
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  it('서버가 거절하면 요금제도 저장해 둔 값도 그대로이고 이유를 돌려준다(다시 묻지 않는다)', async () => {
    proThen(answer('a', 'free'))
    h.downgradeToFree.mockResolvedValue({ success: false, error: '결제 시스템을 일시적으로 사용할 수 없습니다.' })
    const { result } = show('a')
    await settle()
    expect(await downgrade(result)).toEqual({ outcome: 'rejected', error: '결제 시스템을 일시적으로 사용할 수 없습니다.' })
    expect(h.getUserSubscription).toHaveBeenCalledTimes(1)
    expect(shown(result)).toEqual(['pro', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBe('pro')
  })

  it('해지 전에 보낸 조회의 답(옛 요금제)이 해지 뒤에 와도 되돌리지 않는다', async () => {
    localStorage.setItem('userPlan_a', 'pro')
    const slow = pending<UserSubscription>()
    h.getUserSubscription.mockReset().mockReturnValueOnce(slow.promise).mockResolvedValue(answer('a', 'free'))
    h.downgradeToFree.mockResolvedValue({ success: true })
    const { result } = show('a')
    expect(await downgrade(result)).toEqual({ outcome: 'free' })
    await act(async () => slow.resolve(answer('a', 'pro')))
    expect(shown(result)).toEqual(['free', 'ready'])
    expect(localStorage.getItem('userPlan_a')).toBe('free')
  })

  it('로그인 전에는 서버에 보내지 않는다', async () => {
    const { result } = show(null)
    expect(await downgrade(result)).toEqual({ outcome: 'rejected', error: '로그인이 필요합니다.' })
    expect(h.downgradeToFree).not.toHaveBeenCalled()
  })
})
