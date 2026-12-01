// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const room = vi.hoisted(() => ({
  pendingRequests: [] as { oderId: string; nickname: string; instrument: string; timestamp: number }[],
  requestNotice: null as { oderId: string; nickname: string; instrument: string; timestamp: number } | null,
  pendingInstrumentChanges: [] as { oderId: string; nickname: string; currentInstrument: string; newInstrument: string; timestamp: number }[],
  dismissRequestNotice: vi.fn(),
  approveRequest: vi.fn(),
  rejectRequest: vi.fn(),
  approveInstrumentChange: vi.fn(),
  rejectInstrumentChange: vi.fn(),
}))
vi.mock('../../state/roomHooks', () => ({ useRoomRequests: () => room }))

import { RequestsPopover } from './RequestsPopover'

const jiho = { oderId: 'jiho', nickname: '지호', instrument: 'vocal', timestamp: 1 }
const seoyeon = { oderId: 'seoyeon', nickname: '서연', currentInstrument: 'bass', newInstrument: 'keyboard', timestamp: 2 }

const open = (name: string) => {
  const trigger = screen.getByRole('button', { name })
  trigger.focus()
  fireEvent.click(trigger)
  return within(screen.getByRole('dialog', { name: '참여 요청' }))
}

beforeEach(() => {
  Object.assign(room, { pendingRequests: [], requestNotice: null, pendingInstrumentChanges: [] })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('RequestsPopover', () => {
  it('요청이 없으면 버튼이 없고, 새 요청은 화면 낭독기에 알린다', () => {
    const { rerender } = render(<RequestsPopover />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('')
    Object.assign(room, { pendingRequests: [jiho], requestNotice: jiho })
    rerender(<RequestsPopover />)
    expect(screen.getByRole('status').textContent).toBe('지호님이 보컬 연주를 요청했습니다')
    expect(screen.getByRole('button', { name: '참여 요청 1' })).toBeTruthy()
  })

  it('팝업을 열면 알림을 지운다', () => {
    Object.assign(room, { pendingRequests: [jiho], requestNotice: jiho })
    render(<RequestsPopover />)
    expect(room.dismissRequestNotice).not.toHaveBeenCalled()
    open('참여 요청 1')
    expect(room.dismissRequestNotice).toHaveBeenCalledTimes(1)
  })

  it('참여 요청: 받기는 승인, 거절은 사유를 고른 뒤에 거절을 보낸다', () => {
    room.pendingRequests = [jiho]
    render(<RequestsPopover />)
    const popup = open('참여 요청 1')
    fireEvent.click(popup.getByRole('button', { name: '받기' }))
    expect(room.approveRequest).toHaveBeenCalledWith('jiho')
    expect(room.rejectRequest).not.toHaveBeenCalled()

    fireEvent.click(popup.getByRole('button', { name: '거절' }))
    expect(room.rejectRequest).not.toHaveBeenCalled()
    fireEvent.change(popup.getByRole('textbox', { name: '거절 사유' }), { target: { value: '다음 곡부터요' } })
    fireEvent.click(popup.getByRole('button', { name: '거절' }))
    expect(room.rejectRequest).toHaveBeenCalledWith('jiho', '다음 곡부터요')
    expect(room.approveRequest).toHaveBeenCalledTimes(1)
  })

  it('악기 변경 요청: 받기는 승인, 거절은 거절을 그 연주자에게 보낸다', () => {
    room.pendingInstrumentChanges = [seoyeon]
    render(<RequestsPopover />)
    const popup = open('악기 변경 요청 1')
    expect(popup.getByText('베이스 → 건반')).toBeTruthy()
    fireEvent.click(popup.getByRole('button', { name: '받기' }))
    expect(room.approveInstrumentChange).toHaveBeenCalledWith('seoyeon')
    expect(room.rejectInstrumentChange).not.toHaveBeenCalled()
    fireEvent.click(popup.getByRole('button', { name: '거절' }))
    expect(room.rejectInstrumentChange).toHaveBeenCalledWith('seoyeon')
    expect(room.approveInstrumentChange).toHaveBeenCalledTimes(1)
    // 참여 요청 쪽 명령은 부르지 않는다
    expect(room.approveRequest).not.toHaveBeenCalled()
    expect(room.rejectRequest).not.toHaveBeenCalled()
  })

  it('마지막 요청을 처리하고 닫아도 포커스가 머무는 동안은 버튼이 남고, 포커스가 떠나면 사라진다', () => {
    room.pendingRequests = [jiho]
    const { rerender } = render(
      <>
        <RequestsPopover />
        <button>방 정보</button>
      </>,
    )
    open('참여 요청 1')
    room.pendingRequests = []
    rerender(
      <>
        <RequestsPopover />
        <button>방 정보</button>
      </>,
    )
    expect(screen.getByRole('dialog', { name: '참여 요청' }).textContent).toContain('대기 중인 요청이 없습니다')
    fireEvent.keyDown(screen.getByRole('dialog', { name: '참여 요청' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    const trigger = screen.getByRole('button', { name: '참여 요청 0' })
    expect(document.activeElement).toBe(trigger)
    // 다른 곳으로 옮기면 빈 버튼은 사라진다
    const next = screen.getByRole('button', { name: '방 정보' })
    fireEvent.blur(trigger, { relatedTarget: next })
    expect(screen.queryByRole('button', { name: '참여 요청 0' })).toBeNull()
  })
})
