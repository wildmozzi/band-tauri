// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PieceBoundary } from './PieceBoundary'
import { PIECE_ERROR_MESSAGE } from './preloadable'

const h = { throws: true }
function Piece() {
  if (h.throws) throw new Error('조각 오류')
  return <p>조각</p>
}

let error: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  h.throws = true
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  error.mockRestore()
})

describe('PieceBoundary', () => {
  it('조각이 던지면 그 자리에 안내를 보이고 옆은 그대로다 — 다시 시도로 돌아온다', () => {
    render(
      <div>
        <p>옆 조각</p>
        <PieceBoundary name="시험 조각" className="spot">
          <Piece />
        </PieceBoundary>
      </div>,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(PIECE_ERROR_MESSAGE)
    expect(alert.className).toContain('spot')
    expect(screen.getByText('옆 조각')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '닫기' })).toBeNull()
    // 화면 안 조각의 안내는 포커스를 가져가지 않는다
    expect(document.activeElement).toBe(document.body)
    expect(error).toHaveBeenCalledWith('[PieceBoundary] 시험 조각 실행 오류:', expect.anything(), expect.anything())

    h.throws = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByText('조각')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('onClose를 주면 닫기 버튼이 생긴다(대화상자) — 뒤늦게 던져 안내가 뜨면 첫 버튼으로 포커스가 간다', () => {
    const onClose = vi.fn()
    h.throws = false
    const tree = () => (
      <PieceBoundary name="창" className="floating" onClose={onClose}>
        <Piece />
      </PieceBoundary>
    )
    const view = render(tree())
    h.throws = true
    view.rerender(tree())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByRole('alert').className).toContain('floating')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('fallback을 주면 그것을 그린다 — null이면 아무것도 그리지 않는다(조용한 조각)', () => {
    const { container, rerender } = render(
      <PieceBoundary name="조용한 조각" fallback={() => null}>
        <Piece />
      </PieceBoundary>,
    )
    expect(container.innerHTML).toBe('')
    rerender(
      <PieceBoundary key="b" name="좁은 조각" fallback={(retry) => <button onClick={retry}>다시</button>}>
        <Piece />
      </PieceBoundary>,
    )
    h.throws = false
    fireEvent.click(screen.getByRole('button', { name: '다시' }))
    expect(screen.getByText('조각')).toBeTruthy()
  })
})
