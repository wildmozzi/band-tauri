// @vitest-environment jsdom
/** 창 묶음(NoticeDialogs)을 받지 못할 때 — 조각을 못 받는 상황의 "새로고침"도 물을 수 있어야 한다(#353 리뷰 H-1) */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Dialog } from '../kit/Dialog'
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
  it('창이 화면에 나온 그 순간에 포커스가 이미 취소에 있다 — 뒤따르는 효과를 기다리지 않는다', async () => {
    render(
      <>
        <button>새로고침</button>
        <NoticeHost />
      </>,
    )
    screen.getByRole('button', { name: '새로고침' }).focus()
    // React는 그리기와 뒤따르는 효과(useEffect)를 따로 돌리고, 시간 조각(5 ms)이 남으면 붙여서 돌린다 — CI처럼 느린 기계에서는 그 사이가 벌어진다.
    // 시계를 빨리 가게 해 늘 벌어지게 하고, 창이 DOM에 들어간 직후(그 사이)의 포커스를 본다.
    // 이 시험은 파일의 첫 시험이어야 한다: jsdom에서는 fireEvent 뒤에 window.event가 남아 React가 그 뒤의 갱신을 급한 것으로 보고
    // 효과까지 한 번에 돌린다(사이가 없어져 이 시험이 아무것도 못 본다). 아래 확인이 그 전제를 지킨다
    expect(window.event).toBeUndefined()
    let clock = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 10))
    let focusedAtInsert: Element | null | undefined
    const observer = new MutationObserver(() => {
      if (focusedAtInsert === undefined && document.querySelector('[role="alertdialog"]')) focusedAtInsert = document.activeElement
    })
    observer.observe(document.body, { childList: true, subtree: true })
    act(() => {
      void askConfirm({ title: '새로고침할까요?', confirmLabel: '새로고침' })
    })
    const prompt = await screen.findByRole('alertdialog', { name: '새로고침할까요?' })
    observer.disconnect()
    vi.restoreAllMocks()
    expect(focusedAtInsert).toBe(within(prompt).getByRole('button', { name: '취소' }))
  })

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

  it('이미 열린 kit 대화상자 위에 떠도 Tab·Esc는 이 창이 받는다 — 아래 대화상자로 포커스가 새거나 같이 닫히지 않는다 (#353 재리뷰 N-2)', async () => {
    const onClose = vi.fn()
    render(
      <>
        <Dialog title="내 합주실" onClose={onClose}>
          <button>방 삭제</button>
        </Dialog>
        <NoticeHost />
      </>,
    )
    const below = screen.getByRole('dialog', { name: '내 합주실' })
    within(below).getByRole('button', { name: '방 삭제' }).focus()
    let answer: Promise<boolean> = Promise.resolve(true)
    act(() => {
      answer = askConfirm({ title: '이 합주실을 삭제할까요?', confirmLabel: '삭제', danger: true })
    })
    const prompt = await screen.findByRole('alertdialog', { name: '이 합주실을 삭제할까요?' })
    const cancel = within(prompt).getByRole('button', { name: '취소' })
    const confirm = within(prompt).getByRole('button', { name: '삭제' })
    expect(document.activeElement).toBe(cancel)
    // 키는 포커스된 요소에서 출발한다(실제 브라우저처럼) — 아래 대화상자의 document 듣기도 같이 걸려 있다
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(confirm)
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(cancel)
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(confirm)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await expect(answer).resolves.toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '내 합주실' })).toBeTruthy()
    // 창이 닫히면 포커스는 아래 대화상자의 연 자리로 돌아가고, 그 뒤 Esc는 아래 대화상자가 받는다
    expect(document.activeElement).toBe(within(below).getByRole('button', { name: '방 삭제' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('복사: 창 대신 글을 실패 알림(닫을 때까지 남음)으로 보여 준다', async () => {
    render(<NoticeHost />)
    act(() => showCopyText('방 코드', 'ABC123'))
    await waitFor(() => expect(noticeMessages()).toEqual(['방 코드를 직접 복사하세요: ABC123']))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})
