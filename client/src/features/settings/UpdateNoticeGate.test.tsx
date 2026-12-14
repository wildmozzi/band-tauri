// @vitest-environment jsdom
// 앱 루트 배너 입구: 배너 묶음 import가 거절돼도 앱의 나머지 트리는 그대로 그려진다(#266 리뷰 M-1)
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpdateNotice } from './UpdateNoticeGate'

const gate = vi.hoisted(() => ({ desktop: true }))
vi.mock('../../native/updaterGate', () => ({ isUpdaterAvailable: () => gate.desktop }))
vi.mock('./UpdateNotice', () => {
  throw new Error('청크를 불러오지 못함')
})

afterEach(() => {
  vi.restoreAllMocks()
  gate.desktop = true
})

describe('UpdateNoticeGate', () => {
  // 맨 먼저 돈다 — 배너 묶음 import는 한 번만 시도되므로, 아래 시험보다 뒤에 오면 시도했는지 알 수 없다
  it('웹에서는 아무것도 그리지 않고 배너 묶음을 받으려 하지도 않는다', async () => {
    gate.desktop = false
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = render(<UpdateNotice />)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(container.innerHTML).toBe('')
    expect(error).not.toHaveBeenCalled()
  })

  it('배너 묶음 import가 거절되면 null을 그리고 에러를 남기며, 형제 트리는 그대로 그려진다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <div>
        <UpdateNotice />
        <p>합주실 화면</p>
      </div>,
    )
    await waitFor(() => expect(error).toHaveBeenCalledWith('[UpdateNotice] 불러오기 실패:', expect.anything()))
    expect(screen.getByText('합주실 화면')).toBeTruthy()
    expect(screen.queryByTestId('update-notice')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })
})
