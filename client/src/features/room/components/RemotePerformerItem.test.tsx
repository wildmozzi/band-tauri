// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RemotePerformerItem } from './RemotePerformerItem'

describe('RemotePerformerItem 관람자로 내리기 (P2-9)', () => {
  afterEach(() => cleanup())

  function renderWithDemote(onDemote?: () => void) {
    return render(
      <RemotePerformerItem
        oderId="bob"
        peerInfo={{ peerId: 'bob', instrument: 'bass', nickname: '밥', isHost: false }}
        isBroadcaster={false}
        onDemote={onDemote}
        rowRef={() => {}}
      />,
    )
  }

  it('방장 화면(onDemote 있음)에만 버튼, 확인 단계를 거쳐야 보낸다', () => {
    const onDemote = vi.fn()
    renderWithDemote(onDemote)
    fireEvent.click(screen.getByRole('button', { name: '관람자로 내리기' }))
    expect(onDemote).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog').textContent).toContain('밥님의 연주를 멈추고 관람자로 내릴까요?')
    fireEvent.click(screen.getByRole('button', { name: '내리기' }))
    expect(onDemote).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('취소하면 보내지 않고 버튼으로 돌아간다', () => {
    const onDemote = vi.fn()
    renderWithDemote(onDemote)
    fireEvent.click(screen.getByRole('button', { name: '관람자로 내리기' }))
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(onDemote).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '관람자로 내리기' })).toBeTruthy()
  })

  it('방장이 아니면(onDemote 없음) 버튼이 없다', () => {
    renderWithDemote(undefined)
    expect(screen.queryByRole('button', { name: '관람자로 내리기' })).toBeNull()
  })
})
