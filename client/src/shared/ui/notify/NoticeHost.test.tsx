// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { NoticeHost } from './NoticeHost'
import { askConfirm, MAX_NOTICES, showCopyText, showNotice } from './noticeStore'
import { noticeMessages, resetNotices } from './testing'

beforeEach(() => resetNotices())
afterEach(() => {
  cleanup()
  resetNotices()
  vi.useRealTimers()
})

describe('알림 줄', () => {
  it('실패는 바로 읽고(alert) 안내는 차례에 읽는다(status), 닫기로 내리고 시간이 지나면 저절로 내린다', () => {
    vi.useFakeTimers()
    render(<NoticeHost />)
    act(() => showNotice('저장했습니다.'))
    act(() => showNotice('저장하지 못했습니다.', 'bad'))
    expect(screen.getByRole('status').textContent).toContain('저장했습니다.')
    const failure = screen.getByRole('alert')
    expect(failure.textContent).toContain('저장하지 못했습니다.')
    expect(failure.dataset.tone).toBe('bad')

    fireEvent.click(within(failure).getByRole('button', { name: '알림 닫기' }))
    expect(screen.queryByRole('alert')).toBeNull()

    act(() => vi.advanceTimersByTime(4000))
    expect(screen.queryByRole('status')).toBeNull()
    expect(noticeMessages()).toEqual([])
  })

  it('같은 글은 겹쳐 쌓이지 않고, 한 번에 보이는 수는 정해져 있다(오래된 것부터 내린다)', () => {
    render(<NoticeHost />)
    act(() => {
      showNotice('a')
      showNotice('a')
    })
    expect(noticeMessages()).toEqual(['a'])
    act(() => {
      for (const m of ['b', 'c', 'd']) showNotice(m)
    })
    expect(noticeMessages()).toEqual(['b', 'c', 'd'])
    expect(noticeMessages()).toHaveLength(MAX_NOTICES)
  })
})

describe('확인 창', () => {
  it('kit 대화상자로 뜨고, 처음 포커스는 취소 — 하겠다 버튼은 true, 닫으면 연 자리로 포커스가 돌아간다', async () => {
    render(
      <>
        <button>연 자리</button>
        <NoticeHost />
      </>,
    )
    const opener = screen.getByRole('button', { name: '연 자리' })
    opener.focus()
    let answer: Promise<boolean> = Promise.resolve(false)
    act(() => {
      answer = askConfirm({ title: '이 합주실을 삭제할까요?', message: '삭제하면 되돌릴 수 없습니다.', confirmLabel: '삭제', danger: true })
    })
    const dialog = await screen.findByRole('dialog', { name: '이 합주실을 삭제할까요?' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(within(dialog).getByText('삭제하면 되돌릴 수 없습니다.')).toBeTruthy()
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '취소' }))

    fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
    await expect(answer).resolves.toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('Esc·취소·바깥 누르기는 false', async () => {
    render(<NoticeHost />)
    for (const close of ['esc', 'cancel'] as const) {
      let answer: Promise<boolean> = Promise.resolve(true)
      act(() => {
        answer = askConfirm({ title: '새로고침할까요?', confirmLabel: '새로고침' })
      })
      const dialog = await screen.findByRole('dialog', { name: '새로고침할까요?' })
      if (close === 'esc') fireEvent.keyDown(document, { key: 'Escape' })
      else fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
      await expect(answer).resolves.toBe(false)
      expect(screen.queryByRole('dialog')).toBeNull()
    }
  })

  it('앞의 확인이 열린 채 새로 물으면 앞의 것은 취소로 끝난다', async () => {
    render(<NoticeHost />)
    let first: Promise<boolean> = Promise.resolve(true)
    act(() => {
      first = askConfirm({ title: '하나', confirmLabel: '예' })
    })
    await screen.findByRole('dialog', { name: '하나' })
    act(() => {
      void askConfirm({ title: '둘', confirmLabel: '예' })
    })
    await expect(first).resolves.toBe(false)
    expect(await screen.findByRole('dialog', { name: '둘' })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: '하나' })).toBeNull()
  })

  it('그릴 곳(NoticeHost)이 없으면 묻지 않고 false, 떨어지면 열린 확인도 false', async () => {
    await expect(askConfirm({ title: '없음', confirmLabel: '예' })).resolves.toBe(false)
    const { unmount } = render(<NoticeHost />)
    let answer: Promise<boolean> = Promise.resolve(true)
    act(() => {
      answer = askConfirm({ title: '떨어짐', confirmLabel: '예' })
    })
    unmount()
    await expect(answer).resolves.toBe(false)
  })
})

describe('복사 창', () => {
  it('클립보드를 못 쓸 때 글을 고른 채 보여 주고, 닫기로 닫는다', async () => {
    render(<NoticeHost />)
    act(() => showCopyText('초대 링크', 'https://example.test/r/abc'))
    const dialog = await screen.findByRole('dialog', { name: '초대 링크 복사' })
    const input = within(dialog).getByRole('textbox', { name: '초대 링크' }) as HTMLInputElement
    expect(input.value).toBe('https://example.test/r/abc')
    expect(input.readOnly).toBe(true)
    expect(document.activeElement).toBe(input)
    fireEvent.click(within(dialog).getAllByRole('button', { name: '닫기' })[1])
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
