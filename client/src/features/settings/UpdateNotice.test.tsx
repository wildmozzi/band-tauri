// @vitest-environment jsdom
// 업데이트 배너는 떠 있는 동안 차지한 높이를 --ui-bottom-notice에 적는다 — 미니 플레이어·데스크톱 앱 합주실이 그만큼 비켜 겹치지 않는다
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

const h = vi.hoisted(() => ({
  status: { kind: 'idle' } as { kind: string; version?: string },
  listeners: new Set<() => void>(),
  available: true,
  observed: [] as Element[],
  resize: null as null | (() => void),
}))
vi.mock('../../native/updater', async () => {
  const { useSyncExternalStore } = await import('react')
  return {
    isUpdaterAvailable: () => h.available,
    appUpdater: { checkForUpdate: vi.fn(async () => {}), dismiss: vi.fn() },
    useUpdateStatus: () =>
      useSyncExternalStore(
        (notify: () => void) => {
          h.listeners.add(notify)
          return () => h.listeners.delete(notify)
        },
        () => h.status,
      ),
  }
})
vi.mock('./components/UpdateInstallButton', () => ({ UpdateInstallButton: () => null }))
vi.mock('./updateStatusText', async (original) => ({
  ...(await original<typeof import('./updateStatusText')>()),
  statusText: (s: { kind: string }) => `상태: ${s.kind}`,
}))

import { UpdateNotice } from './UpdateNotice'

const setStatus = (kind: string) =>
  act(() => {
    h.status = { kind, version: '1.2.3' }
    h.listeners.forEach((notify) => notify())
  })
const reserved = () => document.documentElement.style.getPropertyValue('--ui-bottom-notice')
/** jsdom에는 배치가 없다 — 배너 높이를 정해 준다 */
const setHeight = (px: number) => Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => px })

beforeEach(() => {
  h.status = { kind: 'idle' }
  h.available = true
  h.observed = []
  setHeight(48)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        h.resize = callback
      }
      observe(el: Element) {
        h.observed.push(el)
      }
      disconnect() {
        h.observed = []
      }
    },
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('UpdateNotice — 화면 아래 자리 알리기', () => {
  it('배너가 없으면 값을 적지 않는다', () => {
    render(<UpdateNotice />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(reserved()).toBe('')
  })

  it('배너가 뜨면 높이 + 아래 여백(24) + 간격(8)을 적고, 높이가 바뀌면 고쳐 적고, 사라지면 지운다', () => {
    render(<UpdateNotice />)
    setStatus('available')
    expect(screen.getByRole('status').textContent).toContain('상태: available')
    expect(reserved()).toBe('80px')
    expect(h.observed).toEqual([screen.getByRole('status')])

    // 글이 길어져 두 줄이 됐다
    setHeight(70)
    act(() => h.resize!())
    expect(reserved()).toBe('102px')

    setStatus('idle')
    expect(screen.queryByRole('status')).toBeNull()
    expect(reserved()).toBe('')
    expect(h.observed).toEqual([])
  })

  it('떠 있는 채로 화면에서 빠져도(언마운트) 값을 지운다. 업데이터가 없는 곳(웹)에서는 적지 않는다', () => {
    h.status = { kind: 'downloading' }
    const { unmount } = render(<UpdateNotice />)
    expect(reserved()).toBe('80px')
    unmount()
    expect(reserved()).toBe('')

    h.available = false
    render(<UpdateNotice />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(reserved()).toBe('')
  })
})
