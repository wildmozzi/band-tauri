// @vitest-environment jsdom
// 앱 루트 배너 입구: 받은 배너가 그리다가 던져도 배너만 사라지고 앱의 나머지 트리는 그대로다(#343 재리뷰 L-b)
import { Component, type ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpdateNotice } from './UpdateNoticeGate'

vi.mock('../../native/updaterGate', () => ({ isUpdaterAvailable: () => true }))
vi.mock('./UpdateNotice', () => ({
  UpdateNotice: () => {
    throw new Error('배너 오류')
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

afterEach(() => vi.restoreAllMocks())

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
})
