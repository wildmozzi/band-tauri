// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { useRef, useState } from 'react'
import { useAskConfirm, useNoticeAnchor } from './hooks'
import { NoticeHost } from './NoticeHost'
import { ANCHORED_MAX, askConfirm, MAX_NOTICES, NOTICE_MS, showCopyText, showNotice } from './noticeStore'
import { noticeMessages, removeTestHost, resetNotices } from './testing'

const stack = () => screen.getByTestId('app-notices')
const group = (g: 'bad' | 'calm') => stack().querySelector<HTMLElement>(`[data-tone-group="${g}"]`)!

beforeEach(() => {
  resetNotices()
  // 진짜 NoticeHost를 그린다 — 시험용 그릴 곳은 뗀다
  removeTestHost()
})
afterEach(() => {
  cleanup()
  resetNotices()
  vi.useRealTimers()
})

describe('알림 줄', () => {
  it('늘 있는 두 읽기 영역에 넣는다 — 실패는 assertive, 안내·주의는 polite(영역에 role은 없다)', () => {
    render(<NoticeHost />)
    expect(group('bad').getAttribute('aria-live')).toBe('assertive')
    expect(group('calm').getAttribute('aria-live')).toBe('polite')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    act(() => showNotice('저장했습니다.'))
    act(() => showNotice('저장하지 못했습니다.', 'bad'))
    expect(group('calm').textContent).toContain('저장했습니다.')
    expect(group('bad').textContent).toContain('저장하지 못했습니다.')
  })

  it('안내·주의는 시간이 지나면 내리고, 실패는 닫기를 누를 때까지 남는다', () => {
    vi.useFakeTimers()
    render(<NoticeHost />)
    act(() => {
      showNotice('안내')
      showNotice('주의', 'warn')
      showNotice('실패', 'bad')
    })
    act(() => vi.advanceTimersByTime(NOTICE_MS.info))
    expect(noticeMessages()).toEqual(['주의', '실패'])
    act(() => vi.advanceTimersByTime(NOTICE_MS.warn))
    expect(noticeMessages()).toEqual(['실패'])
    act(() => vi.advanceTimersByTime(60_000))
    expect(noticeMessages()).toEqual(['실패'])
    fireEvent.click(within(group('bad')).getByRole('button', { name: '알림 닫기' }))
    expect(noticeMessages()).toEqual([])
  })

  it('마우스가 올라가 있거나 포커스가 안에 있는 동안은 내리지 않는다', () => {
    vi.useFakeTimers()
    render(<NoticeHost />)
    act(() => showNotice('읽는 중'))
    fireEvent.mouseEnter(stack())
    act(() => vi.advanceTimersByTime(NOTICE_MS.info * 3))
    expect(noticeMessages()).toEqual(['읽는 중'])
    fireEvent.mouseLeave(stack())
    act(() => vi.advanceTimersByTime(NOTICE_MS.info))
    expect(noticeMessages()).toEqual([])

    act(() => showNotice('포커스'))
    act(() => within(stack()).getByRole('button', { name: '알림 닫기' }).focus())
    act(() => vi.advanceTimersByTime(NOTICE_MS.info * 3))
    expect(noticeMessages()).toEqual(['포커스'])
  })

  it('닫기에 포커스가 있던 알림이 닫히면 포커스는 남은 알림, 없으면 들어오기 전 자리로 간다(body로 빠지지 않는다)', () => {
    render(
      <>
        <button>앞 자리</button>
        <NoticeHost />
      </>,
    )
    act(() => {
      showNotice('하나', 'bad')
      showNotice('둘', 'bad')
    })
    const before = screen.getByRole('button', { name: '앞 자리' })
    before.focus()
    const [first] = within(stack()).getAllByRole('button', { name: '알림 닫기' })
    act(() => first.focus())
    fireEvent.click(first)
    expect(noticeMessages()).toEqual(['둘'])
    expect(document.activeElement).toBe(within(stack()).getByRole('button', { name: '알림 닫기' }))
    fireEvent.click(document.activeElement!)
    expect(noticeMessages()).toEqual([])
    expect(document.activeElement).toBe(before)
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

  it('넘쳐도 실패 알림은 안내에 밀려나지 않는다 — 안내부터 내리고, 모두 실패면 오래된 실패부터 (#353 재리뷰 L-a)', () => {
    render(<NoticeHost />)
    act(() => {
      showNotice('저장 실패', 'bad')
      for (const m of ['b', 'c', 'd', 'e']) showNotice(m)
    })
    expect(noticeMessages()).toEqual(['저장 실패', 'd', 'e'])
    act(() => {
      showNotice('업로드 실패', 'bad')
      showNotice('전송 실패', 'bad')
    })
    expect(noticeMessages()).toEqual(['저장 실패', '업로드 실패', '전송 실패'])
    act(() => showNotice('f'))
    expect(noticeMessages()).toEqual(['업로드 실패', '전송 실패', 'f'])
  })

  it('그릴 곳이 없으면 쌓아 두지 않는다 — 나중에 붙은 자리에 지난 알림이 뜨지 않는다', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    showNotice('아무도 못 봄', 'bad')
    expect(noticeMessages()).toEqual([])
    expect(warn).toHaveBeenCalled()
    render(<NoticeHost />)
    expect(stack().textContent).toBe('')
  })

  it('화면이 자리를 주면(useNoticeAnchor) 그 요소 위쪽 안에 놓이고, 좁은 자리라 더 적게 보인다. 화면이 내려가면 아래 가운데로', () => {
    function Room() {
      const ref = useRef<HTMLElement>(null)
      useNoticeAnchor(ref)
      return <aside ref={ref}>채팅</aside>
    }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 40, left: 720, width: 240, height: 560, right: 960, bottom: 600, x: 720, y: 40, toJSON: () => ({}) })
    function Page() {
      const [inRoom, setInRoom] = useState(true)
      return (
        <>
          {inRoom && <Room />}
          <button onClick={() => setInRoom(false)}>나가기</button>
          <NoticeHost />
        </>
      )
    }
    render(<Page />)
    expect(stack().style.top).toBe('48px')
    expect(stack().style.left).toBe('728px')
    expect(stack().style.width).toBe('224px')
    act(() => {
      for (const m of ['1', '2', '3']) showNotice(m)
    })
    expect(stack().textContent).toBe('23')
    expect(ANCHORED_MAX).toBe(2)
    fireEvent.click(screen.getByRole('button', { name: '나가기' }))
    expect(stack().style.top).toBe('')
    expect(stack().textContent).toBe('123')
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

  it('Esc·취소는 false', async () => {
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

  it('물어본 화면이 내려가면(useAskConfirm) 열린 확인은 취소로 닫힌다 — 다른 화면이 물은 것은 그대로', async () => {
    render(<NoticeHost />)
    const screenA = renderHook(() => useAskConfirm())
    let answer: Promise<boolean> = Promise.resolve(true)
    act(() => {
      answer = screenA.result.current({ title: '이 합주실을 삭제할까요?', confirmLabel: '삭제', danger: true })
    })
    await screen.findByRole('dialog', { name: '이 합주실을 삭제할까요?' })
    screenA.unmount()
    await expect(answer).resolves.toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    // 내려간 뒤에 부른 것은 묻지 않는다
    await expect(screenA.result.current({ title: '늦음', confirmLabel: '예' })).resolves.toBe(false)

    const screenB = renderHook(() => useAskConfirm())
    act(() => {
      answer = screenB.result.current({ title: '다른 화면', confirmLabel: '예' })
    })
    await screen.findByRole('dialog', { name: '다른 화면' })
    renderHook(() => useAskConfirm()).unmount()
    expect(screen.getByRole('dialog', { name: '다른 화면' })).toBeTruthy()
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
