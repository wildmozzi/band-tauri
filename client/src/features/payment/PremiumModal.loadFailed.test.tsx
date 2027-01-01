// @vitest-environment jsdom
// 프리미엄 안내 대화상자 조각(열 때 받는다)을 받지 못했을 때: 빈 화면이 아니라 안내(다시 시도 · 닫기)가 뜨고, 닫기는 onClose, 다시 시도는 대화상자를 연다 (P2-41 ⑥)
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const h = vi.hoisted(() => ({ fail: true, loads: 0 }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('./planPrices', async (original) => ({
  ...(await original<typeof import('./planPrices')>()),
  usePlanPrices: () => ({ status: 'ready', prices: { free: 0, standard: 2900, pro: 6900 } }),
}))
vi.mock('./PremiumDialog', async (original) => {
  h.loads++
  if (h.fail) throw new TypeError('Failed to fetch dynamically imported module')
  return original<typeof import('./PremiumDialog')>()
})

import { PremiumModal } from './PremiumModal'

afterEach(cleanup)

describe('PremiumModal — 대화상자 조각을 받지 못하면', () => {
  it('안내를 띄우고(닫기 = onClose), 다시 시도가 받으면 대화상자가 열린다', async () => {
    const onClose = vi.fn()
    render(
      <MemoryRouter>
        <PremiumModal isOpen onClose={onClose} feature="녹음 클라우드 저장" requiredPlan="standard" />
      </MemoryRouter>,
    )
    const notice = await screen.findByRole('alert', {}, { timeout: 5_000 })
    expect(notice.textContent).toContain('프리미엄 안내를 불러오지 못했습니다.')
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    h.fail = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('dialog', { name: '프리미엄 기능입니다' }, { timeout: 5_000 })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(h.loads).toBeGreaterThanOrEqual(2)
  })
})
