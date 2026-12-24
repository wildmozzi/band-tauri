// @vitest-environment jsdom
// 앱 루트 배너 입구: 받은 배너가 그리다가 던져도 배너만 사라지고 앱의 나머지 트리는 그대로다(#343 재리뷰 L-b)
import { Component, type ReactNode } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpdateNotice } from './UpdateNoticeGate'

vi.mock('../../native/updaterGate', () => ({ isUpdaterAvailable: () => true }))
const banner = vi.hoisted(() => ({ throws: true }))
vi.mock('./UpdateNotice', () => ({
  UpdateNotice: () => {
    if (banner.throws) throw new Error('배너 오류')
    return <div role="status">업데이트 알림</div>
  },
}))

/** 앱 틀 경계 대역 — 여기까지 오면 창 전체가 안내로 바뀐다 */
class Frame extends Component<{ children: ReactNode }, { caught: boolean }> {
  state = { caught: false }
  static getDerivedStateFromError() {
    return { caught: true }
  }
  render() {
    return this.state.caught ? <p>앱 틀 경계가 잡음</p> : this.props.children
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  banner.throws = true
})

describe('UpdateNoticeGate — 배너 실행 오류', () => {
  it('배너가 그리다가 던지면 아무것도 그리지 않고 기록만 남긴다 — 형제 트리는 그대로, 바깥 경계는 조용하다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <Frame>
        <UpdateNotice />
        <p>합주실 화면</p>
      </Frame>,
    )
    await waitFor(() => expect(error).toHaveBeenCalledWith('[PieceBoundary] UpdateNotice 실행 오류:', expect.anything(), expect.anything()))
    expect(screen.getByText('합주실 화면')).toBeTruthy()
    expect(screen.queryByText('앱 틀 경계가 잡음')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('잠시 뒤(1분) 조용히 다시 그려 본다 — 일시적인 오류였으면 배너가 돌아온다 (#356 리뷰 L-4)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<UpdateNotice />)
    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(screen.queryByRole('status')).toBeNull()
    vi.useFakeTimers()
    // 지금 걸린 타이머는 진짜 시계의 것이다 — 가짜 시계에서 다시 걸리게 한 번 더 던지게 한 뒤 넘긴다
    cleanup()
    render(<UpdateNotice />)
    expect(screen.queryByRole('status')).toBeNull()
    banner.throws = false
    act(() => void vi.advanceTimersByTime(59_000))
    expect(screen.queryByRole('status')).toBeNull()
    act(() => void vi.advanceTimersByTime(1_000))
    expect(screen.getByRole('status').textContent).toBe('업데이트 알림')
  })
})
