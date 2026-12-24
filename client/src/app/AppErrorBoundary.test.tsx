// @vitest-environment jsdom
// 화면 실행 오류 경계 (P2-39 ②): 앱이 빈 화면이 되지 않고, 다시 시도·홈으로로 빠져나간다
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppErrorBoundary, SCREEN_ERROR_MESSAGE, SCREEN_ERROR_TITLE } from './AppErrorBoundary'

let broken = false
/** broken이면 그리기 오류(React가 한 번 더 그려 보므로 횟수가 아니라 켜고 끈다) */
function Flaky() {
  if (broken) throw new Error('그리기 오류')
  return <p>회복한 화면</p>
}

function Screens() {
  const { pathname } = useLocation()
  return (
    <>
      <header>머리글</header>
      <AppErrorBoundary variant="screen" resetKey={pathname}>
        <Routes>
          <Route path="/" element={<p>홈 화면</p>} />
          <Route path="/broken" element={<Flaky />} />
        </Routes>
      </AppErrorBoundary>
    </>
  )
}

describe('AppErrorBoundary', () => {
  let error: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    cleanup()
    error.mockRestore()
    broken = false
  })

  it('화면 자리: 앱 틀은 남기고 안내를 보인다. 다시 시도하면 새로 그린다', () => {
    broken = true
    render(
      <MemoryRouter initialEntries={['/broken']}>
        <Screens />
      </MemoryRouter>,
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain(SCREEN_ERROR_TITLE)
    expect(alert.textContent).toContain(SCREEN_ERROR_MESSAGE)
    expect(alert.textContent).not.toContain('불러오지 못했습니다')
    expect(screen.getByText('머리글')).toBeTruthy()
    expect(error.mock.calls.some((args: unknown[]) => String(args[0]).startsWith('[AppErrorBoundary] screen'))).toBe(true)
    broken = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByText('회복한 화면')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('화면 자리: 홈으로를 누르면 경로가 바뀌어 홈 화면이 뜬다', () => {
    broken = true
    render(
      <MemoryRouter initialEntries={['/broken']}>
        <Screens />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('link', { name: '홈으로' }))
    expect(screen.getByText('홈 화면')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('앱 전체: 라우터 없이도 안내를 그리고, 홈으로는 문서를 새로 연다', () => {
    function Crash(): never {
      throw new Error('Provider 오류')
    }
    function Toggle() {
      const [on] = useState(true)
      return on ? <Crash /> : null
    }
    render(
      <AppErrorBoundary variant="app">
        <Toggle />
      </AppErrorBoundary>,
    )
    expect(screen.getByRole('heading', { level: 1, name: SCREEN_ERROR_TITLE })).toBeTruthy()
    expect(screen.getByRole('link', { name: '홈으로' }).getAttribute('href')).toBe('/')
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy()
  })
})
