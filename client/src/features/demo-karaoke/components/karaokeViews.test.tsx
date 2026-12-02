// @vitest-environment jsdom
// 노래방 화면의 모양 조각: 탭, 진행 안내의 읽히는 방식, 악보 페이지 넘기기
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KaraokeView } from './KaraokeView'
import { ScorePager } from './ScorePager'
import { StatusLine } from './StatusLine'

afterEach(cleanup)

describe('KaraokeView', () => {
  it('제목과 탭 둘 — 고른 탭의 화면만 그리고, 다른 탭을 누르면 알린다', () => {
    const onTabChange = vi.fn()
    render(
      <KaraokeView tab="music-room" onTabChange={onTabChange}>
        <p>음악재생 방 화면</p>
      </KaraokeView>,
    )
    expect(screen.getByRole('heading', { level: 1, name: '노래방 (데모)' })).toBeTruthy()
    expect(screen.getAllByRole('tab').map((t) => [t.textContent, t.getAttribute('aria-selected')])).toEqual([
      ['음악재생 방', 'true'],
      ['가상음악', 'false'],
    ])
    expect(screen.getByRole('tabpanel', { name: '음악재생 방' }).textContent).toBe('음악재생 방 화면')
    fireEvent.click(screen.getByRole('tab', { name: '가상음악' }))
    expect(onTabChange).toHaveBeenCalledWith('virtual')
  })
})

describe('StatusLine', () => {
  it('처리 중·끝남은 차례에 읽고(status), 실패는 바로 읽는다(alert)', () => {
    const view = render(<StatusLine status={{ kind: 'busy', text: '분리 중' }} />)
    expect(screen.getByRole('status').dataset.status).toBe('busy')
    view.rerender(<StatusLine status={{ kind: 'done', text: '완료' }} />)
    expect(screen.getByRole('status').dataset.status).toBe('done')
    view.rerender(<StatusLine status={{ kind: 'error', text: '오류: 실패' }} />)
    expect(screen.getByRole('alert').textContent).toBe('오류: 실패')
  })
})

describe('ScorePager', () => {
  const pager = (page: number, onPrev = vi.fn(), onNext = vi.fn()) => {
    render(<ScorePager page={page} totalPages={3} onPrev={onPrev} onNext={onNext} />)
    return { onPrev, onNext, prev: screen.getByRole('button', { name: '이전' }) as HTMLButtonElement, next: screen.getByRole('button', { name: '다음' }) as HTMLButtonElement }
  }

  it('"지금 / 전체"를 보이고, 첫 페이지에서는 이전이, 끝 페이지에서는 다음이 꺼진다', () => {
    const first = pager(0)
    expect(screen.getByRole('group', { name: '악보 페이지' }).textContent).toBe('이전1 / 3다음')
    expect([first.prev.disabled, first.next.disabled]).toEqual([true, false])
    cleanup()
    const last = pager(2)
    expect(screen.getByRole('group', { name: '악보 페이지' }).textContent).toBe('이전3 / 3다음')
    expect([last.prev.disabled, last.next.disabled]).toEqual([false, true])
  })

  it('이전·다음을 누르면 알린다', () => {
    const { onPrev, onNext, prev, next } = pager(1)
    fireEvent.click(next)
    fireEvent.click(prev)
    expect([onPrev.mock.calls.length, onNext.mock.calls.length]).toEqual([1, 1])
  })
})
