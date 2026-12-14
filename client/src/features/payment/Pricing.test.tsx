// @vitest-environment jsdom
// 요금제 화면: 버튼마다 가는 곳(로그인 전·후), 내 요금제를 모를 때, 무료로 내리기(확인 → 서버 → 서버가 답한 요금제로 안내), 서버 가격표 — 역할·이름으로 본다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import type { PlanChangeState } from './planChange'
import type { PlanPricesState } from './planPrices'
import type { DowngradeResult, PlanStatus } from './useUserPlan'

const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  plan: 'free' as 'free' | 'standard' | 'pro' | null,
  planStatus: 'ready' as PlanStatus,
  refreshPlan: vi.fn(async () => true),
  downgradeToFree: vi.fn<() => Promise<DowngradeResult>>(),
  prices: { status: 'loading' } as PlanPricesState,
  change: (() => ({ status: 'off' })) as () => PlanChangeState,
  refreshChange: vi.fn(async () => {}),
}))
vi.mock('./planChange', async (original) => ({
  ...(await original<typeof import('./planChange')>()),
  usePlanChange: (userId: string | null, plan: string | null) => (userId && plan ? h.change() : { status: 'off' }),
  useRefreshPlanChange: () => h.refreshChange,
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('./usePremium', () => ({
  usePremium: () => ({ userPlan: h.plan, planStatus: h.planStatus, refreshPlan: h.refreshPlan, downgradeToFree: h.downgradeToFree }),
}))
vi.mock('./planPrices', async (original) => ({
  ...(await original<typeof import('./planPrices')>()),
  usePlanPrices: () => h.prices,
}))

import { FIXTURE_SCHEDULED, planChangeFixture, SCHEDULED_EXISTS_REASON } from './dev/planChangeFixtures'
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
const START = ['무료로 시작하기', 'Standard 시작하기', 'Pro 시작하기']
const confirmDialog = () => screen.getByRole('dialog', { name: '무료 플랜으로 변경할까요?' })
const confirmButton = () => within(confirmDialog()).getByRole<HTMLButtonElement>('button', { name: /^무료 플랜으로 변경$|^다시 시도$|요청하는 중/ })
/** 무료로 시작하기 → 확인 */
const downgrade = async () => {
  fireEvent.click(button('무료로 시작하기'))
  await act(async () => fireEvent.click(confirmButton()))
}
let alertSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  h.user = null
  h.plan = 'free'
  h.planStatus = 'ready'
  h.refreshPlan.mockClear()
  h.downgradeToFree.mockReset().mockResolvedValue({ outcome: 'free' })
  h.prices = { status: 'ready', prices: { free: 0, standard: 2900, pro: 6900 } }
  // 서버 견적은 지금 요금제(15일 남음)에 맞춘 값이다 — 시험마다 바꿀 수 있다
  h.change = () => ({ status: 'ready', info: planChangeFixture(h.plan ?? 'free') })
  h.refreshChange.mockClear()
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
    expect(alertSpy).not.toHaveBeenCalled()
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
    expect(h.downgradeToFree).not.toHaveBeenCalled()
  })

  it('무료 사용자: 무료 카드의 버튼은 "현재 플랜"이고 꺼져 있다, 나머지 둘은 켜져 있다', () => {
    h.user = { id: 'u1', email: 'a@b.c' }
    show()
    const current = button('현재 플랜')
    expect(current.disabled).toBe(true)
    fireEvent.click(current)
    expect(where()).toBe('/pricing|')
    expect(h.downgradeToFree).not.toHaveBeenCalled()
    for (const name of ['Standard 시작하기', 'Pro 시작하기']) expect(button(name).disabled).toBe(false)
  })
})

// 예전에는 서버 답 전·실패 때 '무료'로 쳐서, 유료 사용자에게 무료가 "현재 플랜"이고 자기 요금제의 "시작하기"가 켜져 있었다(같은 요금제를 또 결제)
describe('Pricing 내 요금제를 모를 때', () => {
  beforeEach(() => {
    h.user = { id: 'u1', email: 'a@b.c' }
  })

  it.each([
    ['loading', null, '내 요금제를 확인하는 중입니다.'],
    // 기다리는 동안 저장해 둔 값이 있어도 현재 플랜으로 표시하지 않는다
    ['loading', 'free', '내 요금제를 확인하는 중입니다.'],
    ['failed', null, '내 요금제를 확인하지 못했습니다.'],
  ] as const)('%s(보이는 값 %s): 현재 플랜 표시가 없고 세 버튼이 모두 꺼져 있으며 버튼 아래에 이유가 있다', (status, plan, reason) => {
    h.planStatus = status
    h.plan = plan
    show()
    expect(screen.queryByRole('button', { name: '현재 플랜' })).toBeNull()
    for (const name of START) {
      expect(button(name).disabled).toBe(true)
      fireEvent.click(button(name))
    }
    expect(where()).toBe('/pricing|')
    expect(screen.queryByRole('dialog')).toBeNull()
    for (const name of ['무료 플랜', 'Standard 플랜', 'Pro 플랜']) expect(card(name).textContent).toContain(reason)
  })

  it('못 받았으면 안내와 "다시 확인"이 있고, 누르면 서버에 다시 묻는다. 기다리는 중에는 안내가 없다', () => {
    h.planStatus = 'failed'
    h.plan = null
    const view = show()
    expect(screen.getByRole('alert').textContent).toContain('내 요금제를 확인하지 못해 요금제를 바꿀 수 없습니다.')
    fireEvent.click(button('다시 확인'))
    expect(h.refreshPlan).toHaveBeenCalledTimes(1)
    view.unmount()
    h.planStatus = 'loading'
    show()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull()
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
    expect(confirmDialog().textContent).toContain('유료 구독 해지를 요청합니다.')
    expect(h.downgradeToFree).not.toHaveBeenCalled()
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(h.downgradeToFree).not.toHaveBeenCalled()
    expect(where()).toBe('/pricing|')
  })

  it('확인 창은 하는 일만 말한다 — 해지가 끝났다거나 환불을 받을 수 있다는 말이 없다', () => {
    show()
    fireEvent.click(button('무료로 시작하기'))
    const text = confirmDialog().textContent ?? ''
    expect(text).toContain('이 변경은 결제를 취소하거나 환불하지 않습니다.')
    for (const claim of ['바로 해지', '해지됩니다', '자동으로 환불', '환불 보장', '환불받']) expect(text).not.toContain(claim)
  })

  it('확인하면 서버에 한 번 보내고, 보내는 동안 버튼이 꺼지고 닫히지 않는다', async () => {
    let resolve!: (r: DowngradeResult) => void
    h.downgradeToFree.mockReturnValue(new Promise((r) => (resolve = r)))
    show()
    fireEvent.click(button('무료로 시작하기'))
    fireEvent.click(confirmButton())
    expect(h.downgradeToFree).toHaveBeenCalledTimes(1)
    expect(confirmButton().disabled).toBe(true)
    expect(confirmButton().textContent).toBe('요청하는 중...')
    expect(within(confirmDialog()).getByRole<HTMLButtonElement>('button', { name: '취소' }).disabled).toBe(true)
    fireEvent.click(confirmButton())
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(confirmDialog()).toBeTruthy()
    expect(h.downgradeToFree).toHaveBeenCalledTimes(1)
    await act(async () => resolve({ outcome: 'free' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('서버가 무료라고 답하면: 화면 안 안내(role=status)에 지금 요금제, 포커스가 안내로 — alert 없음, 이동 없음', async () => {
    show()
    await downgrade()
    expect(screen.queryByRole('dialog')).toBeNull()
    const notice = screen.getByRole('status')
    expect(notice.textContent).toContain('지금 요금제는 무료 플랜입니다.')
    // 확인 창이 닫히며 돌아갈 버튼은 꺼질 수 있다 — 포커스가 body로 빠지지 않고 안내에 있다
    expect(document.activeElement).not.toBe(document.body)
    expect(document.activeElement?.contains(notice)).toBe(true)
    expect(alertSpy).not.toHaveBeenCalled()
    expect(where()).toBe('/pricing|')
    // 닫기
    fireEvent.click(button('닫기'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  // 서버의 해지 응답은 늘 무료라고 답하지만, 구독이 둘이면(Standard → Pro) 하나만 해지돼 여전히 유료다 — 그때 "무료로 변경됨"이라 하면 거짓이다
  it('요청은 성공했는데 서버가 여전히 유료라고 답하면: 무료가 됐다고 하지 않고 지금 요금제와 다시 시도를 알린다(role=alert)', async () => {
    h.downgradeToFree.mockResolvedValue({ outcome: 'still-paid', plan: 'standard' })
    show()
    await downgrade()
    expect(screen.queryByRole('dialog')).toBeNull()
    const notice = screen.getByRole('alert')
    expect(notice.textContent).toContain('남은 구독이 있어 지금 요금제는 Standard 플랜입니다.')
    expect(notice.textContent).toContain('다시 시도해 주세요.')
    expect(document.body.textContent).not.toContain('지금 요금제는 무료 플랜입니다.')
    expect(screen.queryByRole('status')).toBeNull()
    expect(document.activeElement?.contains(notice)).toBe(true)

    // 다시 시도하면 앞 안내는 지워진다
    fireEvent.click(button('무료로 시작하기'))
    expect(confirmDialog()).toBeTruthy()
    expect(screen.queryByText(/남은 구독이 있어/)).toBeNull()
  })

  it('요청은 성공했는데 요금제를 다시 읽지 못하면: 무료가 됐다고 하지 않고 확인하지 못했다고 알린다', async () => {
    // 실제 훅과 같게: 다시 읽지 못하면 요금제는 모르는 상태(failed)가 된다
    h.downgradeToFree.mockImplementation(async () => {
      h.planStatus = 'failed'
      h.plan = null
      return { outcome: 'unverified' }
    })
    show()
    await downgrade()
    expect(screen.getAllByRole('alert').map((n) => n.textContent).join('|')).toContain('요청은 처리됐지만 지금 요금제를 확인하지 못했습니다.')
    expect(document.body.textContent).not.toContain('지금 요금제는 무료 플랜입니다.')
  })

  it('확인하지 못했다는 안내는 요금제를 다시 받으면(다시 확인) 사라진다', async () => {
    h.downgradeToFree.mockImplementation(async () => {
      h.planStatus = 'failed'
      h.plan = null
      return { outcome: 'unverified' }
    })
    const view = show()
    await downgrade()
    expect(screen.getByText(/지금 요금제를 확인하지 못했습니다\. 요금제를 다시 확인해 주세요\./)).toBeTruthy()
    h.planStatus = 'ready'
    h.plan = 'free'
    view.rerender(
      <MemoryRouter initialEntries={['/pricing']}>
        <Routes>
          <Route path="/pricing" element={<Pricing />} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.queryByText(/요청은 처리됐지만/)).toBeNull()
    expect(button('현재 플랜').disabled).toBe(true)
  })

  it('서버가 거절하면 확인 창이 닫히지 않고 그 안에 이유(role=alert)와 "다시 시도"가 보인다 — 다시 누르면 다시 보낸다', async () => {
    h.downgradeToFree.mockResolvedValueOnce({ outcome: 'rejected', error: '결제 시스템을 일시적으로 사용할 수 없습니다.' })
    show()
    await downgrade()
    expect(within(confirmDialog()).getByRole('alert').textContent).toBe('결제 시스템을 일시적으로 사용할 수 없습니다.')
    expect(confirmButton().textContent).toBe('다시 시도')
    expect(confirmButton().disabled).toBe(false)
    expect(alertSpy).not.toHaveBeenCalled()
    // 요금제는 서버 답으로만 바뀐다 — 실패했으니 Pro가 여전히 현재 플랜이다
    expect(within(card('Pro 플랜')).getByText('현재 플랜')).toBeTruthy()

    await act(async () => fireEvent.click(confirmButton()))
    expect(h.downgradeToFree).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('지금 요금제는 무료 플랜입니다.')
  })

  it('거절된 뒤 취소하고 다시 열면 앞 이유가 남아 있지 않다', async () => {
    h.downgradeToFree.mockResolvedValueOnce({ outcome: 'rejected', error: '요청이 너무 많습니다.' })
    show()
    await downgrade()
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '취소' }))
    fireEvent.click(button('무료로 시작하기'))
    expect(within(confirmDialog()).queryByRole('alert')).toBeNull()
    expect(confirmButton().textContent).toBe('무료 플랜으로 변경')
  })
})

// 서버는 결제 한 번에 30일을 열고 자동결제가 없다. 요금제 바꾸기 규칙은 뒤에 들어온다 — 자주 묻는 질문·시작하기가 그와 어긋나는 약속을 하지 않는다(P2-43)
// 요금제 변경 규칙: 카드마다 누르면 일어나는 일을 서버 견적 그대로 보인다(금액·크레딧·시작일을 화면이 계산하지 않는다)
describe('Pricing 요금제 변경 (서버 견적)', () => {
  beforeEach(() => {
    h.user = { id: 'u1', email: 'a@b.c' }
  })

  it('Standard 사용자: 자기 카드는 "현재 플랜" 이름표와 "30일 연장", Pro는 "지금 업그레이드"(크레딧 차감 금액)', () => {
    h.plan = 'standard'
    show()
    expect(within(card('Standard 플랜')).getByText('현재 플랜')).toBeTruthy()
    expect(card('Standard 플랜').textContent).toMatch(/연장: ₩2,900, 지금 기간이 끝나는 \d+\/\d+부터 30일\./)
    expect(card('Pro 플랜').textContent).toContain('지금 업그레이드: ₩5,450 (남은 기간 크레딧 ₩1,450 차감), 오늘부터 30일.')
    expect(screen.queryByRole('button', { name: '현재 플랜' })).toBeNull()
    fireEvent.click(button('30일 연장'))
    expect(where()).toBe('/payment?plan=standard|')
  })

  it('Standard 사용자: "지금 업그레이드"는 Pro 결제 화면으로', () => {
    h.plan = 'standard'
    show()
    fireEvent.click(button('지금 업그레이드'))
    expect(where()).toBe('/payment?plan=pro|')
  })

  it('Pro 사용자: Standard는 "Standard 예약"(현재 기간이 끝난 뒤 시작), 자기 카드는 "30일 연장"', () => {
    h.plan = 'pro'
    show()
    expect(card('Standard 플랜').textContent).toMatch(/예약: ₩2,900, 현재 기간이 끝나는 \d+\/\d+부터 Standard 30일\./)
    expect(button('30일 연장').disabled).toBe(false)
    expect(screen.queryByTestId('pricing-scheduled')).toBeNull()
    fireEvent.click(button('Standard 예약'))
    expect(where()).toBe('/payment?plan=standard|')
  })

  it('예약이 이미 있으면: 예약 안내가 보이고, 연장·하위 예약·무료로 내리기는 꺼져 있으며 이유가 적힌다 — 업그레이드는 된다', () => {
    h.plan = 'standard'
    h.change = () => ({ status: 'ready', info: planChangeFixture('standard', { scheduled: FIXTURE_SCHEDULED }) })
    show()
    expect(screen.getByTestId('pricing-scheduled').textContent).toMatch(/예약된 이용권이 있습니다: Standard 플랜 · \d{4}\. \d+\. \d+\.부터 30일/)
    expect(screen.getByRole('link', { name: '예약 확인·취소' }).getAttribute('href')).toBe('/profile?tab=plan')
    expect(button('30일 연장').disabled).toBe(true)
    expect(card('Standard 플랜').textContent).toContain(SCHEDULED_EXISTS_REASON)
    expect(button('무료로 시작하기').disabled).toBe(true)
    expect(card('무료 플랜').textContent).toContain('예약된 이용권을 먼저 취소해야 무료 플랜으로 바꿀 수 있습니다.')
    fireEvent.click(button('무료로 시작하기'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button('지금 업그레이드').disabled).toBe(false)
    expect(card('Pro 플랜').textContent).toMatch(/예약된 이용권은 \d+\/\d+부터로 옮겨집니다\./)
  })

  it('견적을 받는 중이면 유료 사용자의 세 버튼이 꺼져 있다(무엇이 얼마에 일어나는지 모르는 채로 누르지 않게)', () => {
    h.plan = 'pro'
    h.change = () => ({ status: 'loading' })
    show()
    expect(screen.getAllByRole<HTMLButtonElement>('button').filter((b) => !b.disabled)).toEqual([])
    expect(card('Pro 플랜').textContent).toContain('요금제 변경 정보를 확인하는 중입니다.')
  })

  it('견적을 받지 못했으면 버튼이 꺼지고 안내와 "다시 시도"가 보인다', () => {
    const retry = vi.fn()
    h.plan = 'pro'
    h.change = () => ({ status: 'failed', retry })
    show()
    expect(button('무료로 시작하기').disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('요금제 변경 정보를 불러오지 못해 요금제를 바꿀 수 없습니다.')
    fireEvent.click(button('다시 시도'))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('서버가 견적을 모르면(예전 서버) #291 전과 같다: 자기 카드는 "현재 플랜"으로 꺼지고, 다른 유료 요금제는 결제 화면으로 — 다시 시도 안내 없음', () => {
    h.plan = 'standard'
    h.change = () => ({ status: 'unsupported' })
    show()
    expect(button('현재 플랜').disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull()
    expect(card('Pro 플랜').textContent).not.toContain('업그레이드')
    fireEvent.click(within(card('Pro 플랜')).getByRole('button'))
    expect(where()).toBe('/payment?plan=pro|')
  })

  it('무료 사용자는 견적과 상관없이 기본 버튼이다(받는 중이어도 켜져 있다)', () => {
    h.change = () => ({ status: 'loading' })
    show()
    for (const name of ['Standard 시작하기', 'Pro 시작하기']) expect(button(name).disabled).toBe(false)
    for (const name of ['무료 플랜', 'Standard 플랜', 'Pro 플랜']) expect(card(name).textContent).not.toMatch(/지금 업그레이드|연장:|예약:|확인하는 중/)
  })

  it('서버 DB가 새 규칙 전이면(replace): 가격표 금액으로 바로 바뀌고 남은 기간이 사라진다고 알린다', () => {
    h.plan = 'standard'
    const info = planChangeFixture('standard')
    info.quotes.pro = { ...info.quotes.pro, kind: 'replace', amount: 6900, credit: 0 }
    info.quotes.standard = { ...info.quotes.standard, available: false, reason: '이미 이용 중인 요금제입니다.' }
    h.change = () => ({ status: 'ready', info })
    show()
    expect(card('Pro 플랜').textContent).toContain('지금 변경: ₩6,900, 오늘부터 30일. 지금 이용권의 남은 기간은 사라집니다.')
    expect(button('Pro로 변경').disabled).toBe(false)
    expect(button('30일 연장').disabled).toBe(true)
    expect(card('Standard 플랜').textContent).toContain('이미 이용 중인 요금제입니다.')
  })

  it('자주 묻는 질문: 같은 요금제 연장은 현재 기간이 끝나는 때부터 이어진다고 말한다("다음 날"이 아니다)', () => {
    show()
    expect(document.body.textContent).toContain('현재 기간이 끝나는 때부터 30일이 이어집니다')
    expect(document.body.textContent).not.toContain('다음 날')
  })

  it('무료로 내린 뒤에는 견적을 다시 받는다', async () => {
    h.plan = 'pro'
    show()
    await downgrade()
    expect(h.refreshChange).toHaveBeenCalledTimes(1)
  })
})

describe('Pricing 문구 (서버가 하는 일만)', () => {
  it('자주 묻는 질문·시작하기는 자동결제 없음·30일 이용을 말하고, 변경 자유·데이터 보장을 약속하지 않는다', () => {
    show()
    const text = document.body.textContent ?? ''
    expect(text).toContain('자동으로 결제되나요?')
    expect(text).toContain('아니요. 자동결제(정기 결제)는 없습니다. 한 번 결제하면 30일 동안 이용할 수 있고, 계속 쓰려면 다시 결제하면 됩니다.')
    expect(screen.getByRole('heading', { name: '결제하고 30일 이용' })).toBeTruthy()
    for (const claim of ['자동결제됩니다', '매월', '/월', '다음 결제일', '환불 보장', '언제든', '데이터 보장', '데이터 유지', '데이터는 유지']) expect(text).not.toContain(claim)
  })
})

describe('Pricing 가격 (서버 가격표)', () => {
  it('카드의 가격은 서버 가격표 값이다', () => {
    show()
    // 무료 플랜은 기간이 없다 — "/ 30일"을 붙이지 않는다
    expect(within(card('무료 플랜')).getByText('₩0').parentElement?.textContent).toBe('₩0')
    expect(card('Standard 플랜').textContent).toContain('₩2,900 / 30일')
    expect(card('Pro 플랜').textContent).toContain('₩6,900 / 30일')
  })

  it('서버 가격이 바뀌면 화면도 그 값을 보인다(화면에 적어 둔 가격이 없다)', () => {
    h.prices = { status: 'ready', prices: { free: 0, standard: 3300, pro: 12000 } }
    show()
    expect(card('Standard 플랜').textContent).toContain('₩3,300 / 30일')
    expect(card('Pro 플랜').textContent).toContain('₩12,000 / 30일')
    expect(document.body.textContent).not.toContain('2,900')
  })

  it('받는 중에는 가격 자리가 줄표이고 버튼은 쓸 수 있다', () => {
    h.prices = { status: 'loading' }
    show()
    expect(card('Standard 플랜').textContent).toContain('— / 30일')
    expect(document.body.textContent).not.toContain('₩')
    expect(button('Standard 시작하기').disabled).toBe(false)
  })

  it('못 받으면 안내와 다시 시도가 보이고, 가격 자리는 줄표다', () => {
    const retry = vi.fn()
    h.prices = { status: 'failed', retry }
    show()
    expect(screen.getByRole('alert').textContent).toContain('요금제 가격을 불러오지 못했습니다.')
    expect(card('Pro 플랜').textContent).toContain('— / 30일')
    fireEvent.click(button('다시 시도'))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  // 안내가 카드 위에 끼어들면 받는 중 → 실패, 다시 시도 때마다 카드가 밀린다
  it('안내는 카드 셋 앞에 끼어들지 않는다(카드 자리가 밀리지 않는다)', () => {
    h.prices = { status: 'failed', retry: () => {} }
    show()
    const cards = card('무료 플랜').parentElement!
    const notice = screen.getByRole('alert')
    expect(cards.contains(notice)).toBe(false)
    expect(cards.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(cards.previousElementSibling?.getAttribute('data-testid')).toBe('pricing-notice')
  })
})
