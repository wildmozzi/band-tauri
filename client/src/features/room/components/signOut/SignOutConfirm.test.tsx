// @vitest-environment jsdom
// 로그아웃 확인 창(P2-34 ③): 남은(내려받지 않은) 녹음 수, 녹음 목록 보기 → 내려받기 → 돌아오면 다시 센다, 취소·로그아웃
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { Recording } from '../../state/roomHooks'

const model = vi.hoisted(() => ({ downloadRecording: vi.fn() }))
vi.mock('../../roomDetailModel', async (original) => ({ ...(await original<object>()), downloadRecording: model.downloadRecording }))

const rec = (id: string, downloaded = false): Recording => ({
  id, blob: new Blob(), url: `blob:${id}`, timestamp: new Date(2026, 0, 2, 21, Number(id.slice(1))).getTime(), duration: 60, mimeType: 'audio/webm', downloaded,
})
const state = vi.hoisted(() => ({ initial: [] as unknown[], isRecording: false, stopRecording: (() => {}) as () => void }))
vi.mock('./useSignOutRecordings', () => ({
  // 스토어 대신 지역 상태 — markRecordingDownloaded가 목록을 바꾸면 다시 센다
  useSignOutRecordings: () => {
    const [recordings, setRecordings] = useState(state.initial as Recording[])
    return {
      recordings,
      isRecording: state.isRecording,
      stopRecording: () => state.stopRecording(),
      deleteRecording: (id: string) => setRecordings((p) => p.filter((r) => r.id !== id)),
      markRecordingDownloaded: (id: string) => setRecordings((p) => p.map((r) => (r.id === id ? { ...r, downloaded: true } : r))),
    }
  },
}))

import { SignOutConfirm } from './SignOutConfirm'

afterEach(() => {
  cleanup()
  state.isRecording = false
})

const show = (recordings: Recording[]) => {
  state.initial = recordings
  const spies = { onConfirm: vi.fn(), onCancel: vi.fn() }
  render(<SignOutConfirm {...spies} />)
  return spies
}
const confirmDialog = () => screen.getByRole('dialog', { name: '로그아웃할까요?' })

describe('SignOutConfirm', () => {
  it('내려받지 않은 녹음 수를 알리고, 취소·로그아웃을 부른다', () => {
    const spies = show([rec('r1'), rec('r2'), rec('r3', true)])
    expect(confirmDialog().textContent).toContain('내려받지 않은 녹음 2개가 있습니다. 로그아웃하면 사라집니다.')
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '취소' }))
    expect(spies.onCancel).toHaveBeenCalledTimes(1)
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '로그아웃' }))
    expect(spies.onConfirm).toHaveBeenCalledTimes(1)
  })

  it('녹음 목록에서 내려받고 돌아오면 남은 수를 다시 센다', () => {
    const spies = show([rec('r1'), rec('r2')])
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '녹음 목록 보기' }))
    const list = screen.getByRole('dialog', { name: '녹음 목록' })
    fireEvent.click(within(list).getByRole('button', { name: '21:01 녹음 내려받기' }))
    expect(model.downloadRecording).toHaveBeenCalledTimes(1)
    fireEvent.click(within(list).getByRole('button', { name: '닫기' }))
    expect(confirmDialog().textContent).toContain('내려받지 않은 녹음 1개')

    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '녹음 목록 보기' }))
    fireEvent.click(screen.getByRole('button', { name: '21:02 녹음 내려받기' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '녹음 목록' })).getByRole('button', { name: '닫기' }))
    expect(confirmDialog().textContent).toContain('녹음을 모두 내려받았습니다')
    expect(spies.onConfirm).not.toHaveBeenCalled()
    expect(spies.onCancel).not.toHaveBeenCalled()
  })

  it('녹음 중인 것도 세고, 로그아웃을 고르면 먼저 녹음을 멈춘다 (#293 리뷰 L-1)', () => {
    const order: string[] = []
    state.isRecording = true
    state.stopRecording = () => order.push('stop')
    const spies = show([rec('r1')])
    spies.onConfirm.mockImplementation(() => order.push('sign-out'))
    expect(confirmDialog().textContent).toContain('내려받지 않은 녹음 2개(녹음 중인 것 포함)가 있습니다. 로그아웃하면 사라집니다.')
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '로그아웃' }))
    expect(order).toEqual(['stop', 'sign-out'])
  })

  it('녹음 중이 아니면 멈추지 않는다', () => {
    const stop = vi.fn()
    state.stopRecording = stop
    const spies = show([rec('r1')])
    fireEvent.click(within(confirmDialog()).getByRole('button', { name: '로그아웃' }))
    expect(spies.onConfirm).toHaveBeenCalledTimes(1)
    expect(stop).not.toHaveBeenCalled()
  })
})