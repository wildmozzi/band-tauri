// @vitest-environment jsdom
// 겹친 대화상자를 한 번에 닫으면 포커스가 바깥을 연 자리로 돌아간다 — body로 빠지지 않는다 (#397 리뷰 M1)
// useLayoutEffect 정리는 DOM을 떼기 전에 돈다: 돌려주기를 거기서 하면 안쪽(바깥의 자식)이 곧 사라질 바깥 버튼으로 포커스를 옮긴다
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { StrictMode, useState, type ReactNode } from 'react'
import { Dialog } from './Dialog'

afterEach(cleanup)

function Nested({ layout }: { layout: 'child' | 'sibling' }) {
  const [outer, setOuter] = useState(false)
  const [inner, setInner] = useState(false)
  const closeAll = () => {
    setInner(false)
    setOuter(false)
  }
  const innerDialog = inner && (
    <Dialog title="안쪽" onClose={() => setInner(false)}>
      <button onClick={closeAll}>모두 닫기</button>
    </Dialog>
  )
  return (
    <>
      <button onClick={() => setOuter(true)}>바깥 열기</button>
      {outer && (
        <Dialog title="바깥" onClose={() => setOuter(false)}>
          <button onClick={() => setInner(true)}>안쪽 열기</button>
          {layout === 'child' && innerDialog}
        </Dialog>
      )}
      {layout === 'sibling' && innerDialog}
    </>
  )
}

const cases: [string, 'child' | 'sibling', boolean][] = [
  ['안쪽이 바깥의 자식', 'child', false],
  ['안쪽이 바깥의 자식 · StrictMode', 'child', true],
  ['안쪽이 바깥의 형제', 'sibling', false],
  ['안쪽이 바깥의 형제 · StrictMode', 'sibling', true],
]

describe('겹친 대화상자를 한 번에 닫기', () => {
  it.each(cases)('%s: 포커스는 바깥을 연 버튼으로 돌아간다', (_, layout, strict) => {
    const wrap = (node: ReactNode) => (strict ? <StrictMode>{node}</StrictMode> : node)
    render(wrap(<Nested layout={layout} />))
    const opener = screen.getByRole('button', { name: '바깥 열기' })
    opener.focus()
    fireEvent.click(opener)
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: '바깥' }))
    const openInner = screen.getByRole('button', { name: '안쪽 열기' })
    openInner.focus()
    fireEvent.click(openInner)
    expect(document.activeElement).toBe(screen.getByRole('dialog', { name: '안쪽' }))

    fireEvent.click(screen.getByRole('button', { name: '모두 닫기' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it.each(cases)('%s: 안쪽만 닫으면 안쪽을 연 버튼으로, 이어 바깥을 닫으면 바깥을 연 버튼으로', (_, layout, strict) => {
    const wrap = (node: ReactNode) => (strict ? <StrictMode>{node}</StrictMode> : node)
    render(wrap(<Nested layout={layout} />))
    const opener = screen.getByRole('button', { name: '바깥 열기' })
    opener.focus()
    fireEvent.click(opener)
    const openInner = screen.getByRole('button', { name: '안쪽 열기' })
    openInner.focus()
    fireEvent.click(openInner)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '안쪽' })).toBeNull()
    expect(document.activeElement).toBe(openInner)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})
