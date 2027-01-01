// @vitest-environment jsdom
// kit 대화상자가 이벤트 밖(받기가 끝난 약속·타이머 뒤의 갱신)에서 열려도, 화면에 나온 그 순간에 포커스·키 듣기가 이미 걸려 있다 (P3-flake4 ①)
// notify의 대신 확인 창(#371)과 같은 틈: React는 그리기와 뒤따르는 효과(useEffect)를 따로 돌릴 수 있고, 느린 기계에서는 그 사이가 벌어진다
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { Dialog } from './Dialog'

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

/** 약속이 풀린 뒤(이벤트 밖)에 대화상자를 연다 — 지연 조각을 받은 뒤 여는 화면과 같다 */
function OpensLater({ ready, onClose }: { ready: Promise<void>; onClose: () => void }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    void ready.then(() => setOpen(true))
  }, [ready])
  return (
    <>
      <button>연 자리</button>
      {open && (
        <Dialog title="늦게 열리는 창" onClose={onClose}>
          <p>내용</p>
        </Dialog>
      )}
    </>
  )
}

describe('Dialog가 이벤트 밖에서 열릴 때', () => {
  it('창이 DOM에 들어간 그 순간에 포커스가 창 안에 있다 — 뒤따르는 효과를 기다리지 않는다', async () => {
    let resolve!: () => void
    const ready = new Promise<void>((r) => (resolve = r))
    render(<OpensLater ready={ready} onClose={() => {}} />)
    screen.getByRole('button', { name: '연 자리' }).focus()
    // 파일의 첫 시험이어야 한다: jsdom에서는 fireEvent 뒤에 window.event가 남아 React가 뒤의 갱신을 급한 것으로 보고 효과까지 한 번에 돌린다
    expect(window.event).toBeUndefined()
    // 시계를 빨리 가게 해 그리기와 효과 사이(시간 조각 5 ms)가 늘 벌어지게 한다
    let clock = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => (clock += 10))
    let focusedAtInsert: Element | null | undefined
    const observer = new MutationObserver(() => {
      if (focusedAtInsert === undefined && document.querySelector('[role="dialog"]')) focusedAtInsert = document.activeElement
    })
    observer.observe(document.body, { childList: true, subtree: true })
    // act 밖에서 연다 — act는 끝에서 효과까지 한 번에 비워 그 사이를 없앤다(실제 앱의 약속 뒤 갱신은 act가 없다)
    resolve()
    const dialog = await screen.findByRole('dialog', { name: '늦게 열리는 창' })
    observer.disconnect()
    expect(focusedAtInsert).toBe(dialog)
  })
})
