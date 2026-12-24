// @vitest-environment jsdom
/** 창 묶음(NoticeDialogs) 받기가 실패하지도 끝나지도 않을 때(멈춘 연결) — 묻는 쪽이 끝없이 기다리지 않는다(#353 재리뷰 L-b) */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { NoticeHost } from './NoticeHost'
import { askConfirm, showCopyText } from './noticeStore'
import { noticeMessages, removeTestHost, resetNotices } from './testing'

// 받기가 끝나지 않는다
vi.mock('./NoticeDialogs', () => new Promise(() => {}))

beforeEach(() => {
  vi.useFakeTimers()
  resetNotices()
  removeTestHost()
})
afterEach(() => {
  cleanup()
  resetNotices()
  vi.useRealTimers()
})

describe('창 묶음이 오지 않으면 3초 뒤 첫 화면 부품으로 대신한다', () => {
  it('확인: 3초 전에는 아무것도 없고, 3초 뒤 대신 창이 뜬다. 답하면 끝난다', async () => {
    render(<NoticeHost />)
    let answer: Promise<boolean> = Promise.resolve(false)
    act(() => {
      answer = askConfirm({ title: '삭제할까요?', confirmLabel: '삭제', danger: true })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2900)
    })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    const prompt = screen.getByRole('alertdialog', { name: '삭제할까요?' })
    fireEvent.click(within(prompt).getByRole('button', { name: '삭제' }))
    await expect(answer).resolves.toBe(true)
  })

  it('복사: 3초 뒤 글을 실패 알림으로 보여 준다', async () => {
    render(<NoticeHost />)
    act(() => showCopyText('방 코드', 'ABC123'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100)
    })
    expect(noticeMessages()).toEqual(['방 코드를 직접 복사하세요: ABC123'])
  })
})
