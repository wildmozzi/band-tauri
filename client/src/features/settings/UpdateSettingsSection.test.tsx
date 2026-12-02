// @vitest-environment jsdom
// 앱 업데이트: 설정 화면의 절과 화면 아래 알림의 버튼이 업데이터 동작으로 이어지는지, 상태마다 무엇을 보이는지
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../native/updater'

const h = vi.hoisted(() => ({
  status: { kind: 'idle' } as UpdateStatus,
  available: true,
  checkForUpdate: vi.fn(async () => {}),
  installUpdate: vi.fn(async () => {}),
  dismiss: vi.fn(),
  getVersion: vi.fn(async () => '0.8.2'),
}))
vi.mock('../../native/updater', () => ({
  isUpdaterAvailable: () => h.available,
  appUpdater: { checkForUpdate: h.checkForUpdate, installUpdate: h.installUpdate, dismiss: h.dismiss },
  useUpdateStatus: () => h.status,
}))
vi.mock('@tauri-apps/api/app', () => ({ getVersion: h.getVersion }))

import { UpdateNotice } from './UpdateNotice'
import { UpdateSettingsSection } from './UpdateSettingsSection'

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const show = async (status: UpdateStatus, ui = <UpdateSettingsSection />) => {
  cleanup()
  h.status = status
  render(ui)
  await act(async () => {})
}

beforeEach(() => {
  h.status = { kind: 'idle' }
  h.available = true
  h.getVersion.mockResolvedValue('0.8.2')
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('설정 화면의 앱 업데이트 절', () => {
  it('데스크톱 앱이 아니면 그리지 않고 버전도 묻지 않는다', async () => {
    h.available = false
    const { container } = render(<UpdateSettingsSection />)
    await act(async () => {})
    expect(container.innerHTML).toBe('')
    expect(h.getVersion).not.toHaveBeenCalled()
  })

  it('지금 버전을 보이고(읽지 못하면 "알 수 없음"), 확인 버튼은 조용하지 않은 확인을 부른다', async () => {
    await show({ kind: 'idle' })
    expect(screen.getByRole('region', { name: '앱 업데이트' })).toBeTruthy()
    expect(screen.getByText('현재 버전 0.8.2')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('')
    fireEvent.click(button('업데이트 확인'))
    expect(h.checkForUpdate.mock.calls).toEqual([[]])
    expect(screen.queryByRole('button', { name: /설치|업데이트$|다시 시도/ })).toBeNull()
    h.getVersion.mockRejectedValue(new Error('no'))
    await show({ kind: 'idle' })
    expect(screen.getByText('현재 버전 알 수 없음')).toBeTruthy()
  })

  it('확인·내려받기·설치 중에는 확인 버튼이 꺼지고 상태를 status로 알린다', async () => {
    for (const status of [{ kind: 'checking' }, { kind: 'downloading', version: '0.9.0', downloaded: 1, total: null }, { kind: 'installing', version: '0.9.0' }] satisfies UpdateStatus[]) {
      await show(status)
      expect(button('업데이트 확인').disabled).toBe(true)
      expect(screen.getByRole('status').textContent).not.toBe('')
    }
    await show({ kind: 'upToDate' })
    expect(button('업데이트 확인').disabled).toBe(false)
    expect(screen.getByRole('status').textContent).toBe('최신 버전입니다.')
  })

  it('새 버전이 있으면 설치 버튼이 뜨고(이름은 내려받았는지·미뤘는지에 따라) installUpdate를 부른다', async () => {
    await show({ kind: 'available', version: '0.9.0', ready: false })
    fireEvent.click(button('지금 업데이트'))
    await show({ kind: 'available', version: '0.9.0', ready: true })
    fireEvent.click(button('지금 설치'))
    await show({ kind: 'deferred', version: '0.9.0', ready: true })
    fireEvent.click(button('다시 시도'))
    expect(h.installUpdate).toHaveBeenCalledTimes(3)
    expect(screen.getByText(/연주 중이라 설치를 미뤘습니다/).getAttribute('data-tone')).toBe('warn')
  })

  it('실패는 실패 색으로 알린다', async () => {
    await show({ kind: 'error', message: '서버에 연결할 수 없습니다' })
    expect(screen.getByRole('status').firstElementChild?.getAttribute('data-tone')).toBe('bad')
    expect(screen.getByRole('status').textContent).toContain('서버에 연결할 수 없습니다')
  })
})

describe('화면 아래 알림', () => {
  const notice = <UpdateNotice />

  it('앱이 켜질 때 조용히 한 번 확인한다 — 개발 실행과 웹에서는 하지 않는다', async () => {
    await show({ kind: 'idle' }, notice) // 테스트 실행은 개발 모드다
    expect(h.checkForUpdate).not.toHaveBeenCalled()
    vi.stubEnv('DEV', false)
    try {
      await show({ kind: 'idle' }, notice)
      expect(h.checkForUpdate.mock.calls).toEqual([[{ silent: true }]])
      h.available = false
      await show({ kind: 'idle' }, notice)
      expect(h.checkForUpdate).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('새 버전이 있으면 알림(status)에 설치와 "나중에"가 있고 저마다 installUpdate / dismiss를 부른다', async () => {
    await show({ kind: 'available', version: '0.9.0', ready: false }, notice)
    expect(screen.getByRole('status').textContent).toContain('새 버전 0.9.0이(가) 있습니다.')
    expect(screen.getByTestId('update-notice').getAttribute('data-kind')).toBe('available')
    fireEvent.click(button('지금 업데이트'))
    expect(h.installUpdate).toHaveBeenCalledTimes(1)
    fireEvent.click(button('나중에'))
    expect(h.dismiss).toHaveBeenCalledTimes(1)
  })

  it('미룬 상태에서는 "다시 시도"와 "나중에", 내려받는·설치하는 중에는 버튼이 없다', async () => {
    await show({ kind: 'deferred', version: '0.9.0', ready: false }, notice)
    expect(button('다시 시도')).toBeTruthy()
    expect(button('나중에')).toBeTruthy()
    for (const status of [{ kind: 'downloading', version: '0.9.0', downloaded: 1, total: 2 }, { kind: 'installing', version: '0.9.0' }] satisfies UpdateStatus[]) {
      await show(status, notice)
      expect(screen.getByRole('status')).toBeTruthy()
      expect(screen.queryByRole('button')).toBeNull()
    }
  })

  it('알릴 것이 없는 상태(대기·확인 중·최신·실패)와 웹에서는 뜨지 않는다', async () => {
    for (const status of [{ kind: 'idle' }, { kind: 'checking' }, { kind: 'upToDate' }, { kind: 'error', message: 'x' }] satisfies UpdateStatus[]) {
      await show(status, notice)
      expect(screen.queryByRole('status')).toBeNull()
    }
    h.available = false
    await show({ kind: 'available', version: '0.9.0', ready: false }, notice)
    expect(screen.queryByRole('status')).toBeNull()
  })
})
