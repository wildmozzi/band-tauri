// @vitest-environment jsdom
// 포커스 가두기: 브라우저가 Tab으로 건너뛰는 요소(Safari의 링크)가 끝에 있어도 포커스가 대화상자 밖으로 나가지 않는다 (e2e/ui-modal의 webkit 실패)
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Dialog } from './Dialog'

afterEach(cleanup)

const show = () =>
  render(
    <>
      <Dialog title="오디오 설정" onClose={() => {}}>
        <button>가운데 버튼</button>
        <a href="/download">앱 다운로드</a>
      </Dialog>
      <button>뒤 화면 버튼</button>
    </>,
  )
const outside = () => screen.getByRole('button', { name: '뒤 화면 버튼' })

describe('Dialog 포커스 가두기', () => {
  it('Tab이 옮긴 포커스가 대화상자 밖이면 안으로 되돌린다 — 앞으로 가던 중이면 처음, 뒤로 가던 중이면 끝', () => {
    show()
    const middle = screen.getByRole('button', { name: '가운데 버튼' })
    // Safari: 가운데 버튼에서 Tab을 누르면 끝의 링크를 건너뛰고 뒤 화면으로 나간다
    middle.focus()
    fireEvent.keyDown(middle, { key: 'Tab' })
    outside().focus()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '닫기' }))

    middle.focus()
    fireEvent.keyDown(middle, { key: 'Tab', shiftKey: true })
    outside().focus()
    expect(document.activeElement).toBe(screen.getByRole('link', { name: '앱 다운로드' }))
  })

  it('Tab이 아닌 이유로 밖으로 간 포커스(누르기·코드)는 빼앗지 않는다', async () => {
    show()
    outside().focus()
    expect(document.activeElement).toBe(outside())
    // Tab을 누른 뒤 한참 지나 옮겨진 포커스도 그대로 둔다
    const middle = screen.getByRole('button', { name: '가운데 버튼' })
    middle.focus()
    fireEvent.keyDown(middle, { key: 'Tab' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    outside().focus()
    expect(document.activeElement).toBe(outside())
  })
})
