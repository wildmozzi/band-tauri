// @vitest-environment jsdom
/** 창 묶음(NoticeDialogs)을 받지 못할 때 — 조각을 못 받는 상황의 "새로고침"도 물을 수 있어야 한다(#353 리뷰 H-1) */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NoticeHost } from './NoticeHost'
import { askConfirm, showCopyText } from './noticeStore'
import { noticeMessages, removeTestHost, resetNotices } from './testing'

vi.mock('./NoticeDialogs', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

beforeEach(() => {
  resetNotices()
  removeTestHost()
})
afterEach(() => {
  cleanup()
  resetNotices()
})

describe('창 묶음을 받지 못하면 첫 화면 부품으로 대신한다', () => {
  it('확인: alertdialog, 처음 포커스는 취소, 하겠다는 true, Esc는 false, 닫으면 연 자리로', async () => {
    render(
      <>
        <button>새로고침</button>
        <NoticeHost />
      </>,
    )
    const opener = screen.getByRole('button', { name: '새로고침' })
    opener.focus()
    let answer: Promise<boolean> = Promise.resolve(false)
    act(() => {
      answer = askConfirm({ title: '새로고침할까요?', message: '합주실 연결이 끊깁니다.', confirmLabel: '새로고침', danger: true })
    })
    const prompt = await screen.findByRole('alertdialog', { name: '새로고침할까요?' })
    expect(prompt.getAttribute('aria-modal')).toBe('true')
    expect(within(prompt).getByText('합주실 연결이 끊깁니다.')).toBeTruthy()
    expect(document.activeElement).toBe(within(prompt).getByRole('button', { name: '취소' }))
    fireEvent.click(within(prompt).getByRole('button', { name: '새로고침' }))
    await expect(answer).resolves.toBe(true)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(opener)

    act(() => {
      answer = askConfirm({ title: '다시', confirmLabel: '예' })
    })
    await screen.findByRole('alertdialog', { name: '다시' })
    fireEvent.keyDown(document, { key: 'Escape' })
    await expect(answer).resolves.toBe(false)
  })

  it('복사: 창 대신 글을 실패 알림(닫을 때까지 남음)으로 보여 준다', async () => {
    render(<NoticeHost />)
    act(() => showCopyText('방 코드', 'ABC123'))
    await waitFor(() => expect(noticeMessages()).toEqual(['방 코드를 직접 복사하세요: ABC123']))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})
