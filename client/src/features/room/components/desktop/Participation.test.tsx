// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const room = vi.hoisted(() => ({
  performStarting: false,
  rtcError: null as string | null,
  myRequestStatus: 'none' as 'none' | 'pending' | 'approved' | 'rejected',
  myRequestInstrument: null as string | null,
  myRejectReason: null as string | null,
  hostOnline: null as boolean | null,
  cancelRequest: vi.fn(),
  dismissRejection: vi.fn(),
  myInstrumentChangeStatus: 'none' as 'none' | 'pending' | 'approved' | 'rejected',
  myNewInstrument: null as string | null,
  cancelInstrumentChangeRequest: vi.fn(),
  hostActionError: null as string | null,
  dismissHostActionError: vi.fn(),
}))
vi.mock('../../state/roomHooks', () => ({ useRoomPerform: () => room, useRoomMixer: () => room, useRoomRequests: () => room }))

import { ParticipationControl, ParticipationNotices } from './Participation'

const handlers = { onBecomePerformer: vi.fn(), onBecomeViewer: vi.fn(), onStartAfterApproval: vi.fn(), onOpenInstrumentChange: vi.fn() }
const control = (over: Partial<Parameters<typeof ParticipationControl>[0]> = {}) =>
  render(<ParticipationControl isPerformer={false} isHost={false} roomFull={false} performBusy={false} {...handlers} {...over} />)

beforeEach(() => {
  Object.assign(room, {
    performStarting: false, rtcError: null, myRequestStatus: 'none', myRequestInstrument: null, myRejectReason: null, hostOnline: null,
    myInstrumentChangeStatus: 'none', myNewInstrument: null, hostActionError: null,
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ParticipationControl', () => {
  it('관람 중: 연주 참여하기. 연주자가 가득 차면 누를 수 없다', () => {
    control()
    fireEvent.click(screen.getByRole('button', { name: '연주 참여하기' }))
    expect(handlers.onBecomePerformer).toHaveBeenCalledTimes(1)
    cleanup()
    control({ roomFull: true })
    expect((screen.getByRole('button', { name: '연주자 가득 참 (6명)' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('엔진을 시작하는 동안에는 버튼 대신 진행 안내', () => {
    control({ performBusy: true })
    expect(screen.getByRole('status').textContent).toBe('오디오 엔진 시작 중…')
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    room.performStarting = true
    control()
    expect(screen.getByRole('status').textContent).toBe('오디오 엔진 시작 중…')
  })

  it('승인 방: 대기 중이면 취소, 승인되면 연주 시작하기, 거절되면 다시 요청하기', () => {
    Object.assign(room, { myRequestStatus: 'pending', myRequestInstrument: 'bass' })
    control()
    expect(screen.getByRole('status').textContent).toBe('방장 승인 대기 중 · 베이스')
    fireEvent.click(screen.getByRole('button', { name: '요청 취소' }))
    expect(room.cancelRequest).toHaveBeenCalledTimes(1)
    cleanup()
    room.myRequestStatus = 'approved'
    control()
    fireEvent.click(screen.getByRole('button', { name: '연주 시작하기' }))
    expect(handlers.onStartAfterApproval).toHaveBeenCalledTimes(1)
    cleanup()
    room.myRequestStatus = 'rejected'
    control()
    expect(screen.getByRole('status').textContent).toBe('요청이 거절되었습니다')
    fireEvent.click(screen.getByRole('button', { name: '다시 요청하기' }))
    expect(room.dismissRejection).toHaveBeenCalledTimes(1)
  })

  it('연주 중: 관람자로 전환, 방장이 아니면 악기 변경 요청과 그 진행 상태', () => {
    control({ isPerformer: true })
    fireEvent.click(screen.getByRole('button', { name: '악기 변경' }))
    expect(handlers.onOpenInstrumentChange).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '관람자로 전환' }))
    expect(handlers.onBecomeViewer).toHaveBeenCalledTimes(1)
    cleanup()
    Object.assign(room, { myInstrumentChangeStatus: 'pending', myNewInstrument: 'drums' })
    control({ isPerformer: true })
    expect(screen.getByRole('status').textContent).toBe('악기 변경 요청 중: 드럼')
    expect(screen.queryByRole('button', { name: '악기 변경' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(room.cancelInstrumentChangeRequest).toHaveBeenCalledTimes(1)
    cleanup()
    room.myInstrumentChangeStatus = 'approved'
    control({ isPerformer: true })
    expect(screen.getByRole('status').textContent).toBe('악기 변경 승인됨')
    cleanup()
    // 방장은 악기 변경 요청이 없다(바로 바꾼다)
    room.myInstrumentChangeStatus = 'none'
    control({ isPerformer: true, isHost: true })
    expect(screen.queryByRole('button', { name: '악기 변경' })).toBeNull()
    expect(screen.getByRole('button', { name: '관람자로 전환' })).toBeTruthy()
  })
})

describe('ParticipationNotices', () => {
  const notices = (over: Partial<Parameters<typeof ParticipationNotices>[0]> = {}) => render(<ParticipationNotices isPerformer={false} isHost={false} freeJoin {...over} />)

  it('해당하는 안내가 없으면 아무것도 그리지 않는다', () => {
    const { container } = notices()
    expect(container.textContent).toBe('')
  })

  it('승인이 필요한 방이면 알리고(방장·요청 중에는 아님), 연주를 시작하지 못한 이유는 바로 읽어 준다', () => {
    notices({ freeJoin: false })
    expect(screen.getByText('이 방은 방장 승인이 필요합니다')).toBeTruthy()
    cleanup()
    notices({ freeJoin: false, isHost: true })
    expect(screen.queryByText('이 방은 방장 승인이 필요합니다')).toBeNull()
    cleanup()
    room.rtcError = '방장이 나를 관람자로 전환했습니다.'
    notices()
    expect(screen.getByRole('alert').textContent).toBe('방장이 나를 관람자로 전환했습니다.')
    cleanup()
    // 연주 중에는 그 안내를 여기에 띄우지 않는다(상태 줄이 보인다)
    notices({ isPerformer: true })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('승인 대기: 방장이 없으면 그 사실을, 있으면 자동 시작을 알린다. 승인 뒤 자동 시작에 실패하면 할 일을 덧붙인다', () => {
    Object.assign(room, { myRequestStatus: 'pending', hostOnline: false })
    notices({ freeJoin: false })
    expect(screen.getByText('방장이 지금 접속해 있지 않습니다. 방장이 들어오면 요청이 전달됩니다.')).toBeTruthy()
    expect(screen.queryByText('이 방은 방장 승인이 필요합니다')).toBeNull()
    cleanup()
    room.hostOnline = true
    notices({ freeJoin: false })
    expect(screen.getByText('승인되면 오디오 엔진이 자동으로 시작됩니다.')).toBeTruthy()
    cleanup()
    Object.assign(room, { myRequestStatus: 'approved', rtcError: '장치를 열 수 없습니다.' })
    notices({ freeJoin: false })
    expect(screen.getByRole('alert').textContent).toBe('장치를 열 수 없습니다. 엔진을 자동으로 시작하지 못했습니다. 설정을 확인한 뒤 다시 시도하세요.')
  })

  it('거절 사유가 있으면 보이고, 방장의 내리기 거절 안내는 닫을 수 있다', () => {
    Object.assign(room, { myRequestStatus: 'rejected', myRejectReason: '곡 진행 중입니다' })
    notices()
    expect(screen.getByText('사유: 곡 진행 중입니다')).toBeTruthy()
    cleanup()
    Object.assign(room, { myRequestStatus: 'none', hostActionError: '관람자로 내리지 못했습니다' })
    notices({ isHost: true, isPerformer: true })
    expect(screen.getByRole('alert').textContent).toContain('관람자로 내리지 못했습니다')
    fireEvent.click(screen.getByRole('button', { name: '안내 닫기' }))
    expect(room.dismissHostActionError).toHaveBeenCalledTimes(1)
  })
})
