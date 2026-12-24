// @vitest-environment jsdom
// 머리글 오디오 설정 창의 진짜 설정(app/routeScreen)을 본다(#343 재리뷰 L-d): 창이 그리다가 던져도 그 자리 안내(다시 시도·닫기)로 끝나고
// 바깥 경계(앱 틀 → 합주 세션)까지 올라가지 않는다. 누가 이 조각에 runtimeErrors: 'propagate'를 달면 이 시험이 실패한다
import { Component, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PIECE_ERROR_MESSAGE } from '../shared/lib/preloadable'

const h = vi.hoisted(() => ({ throws: true }))
vi.mock('../features/settings', () => ({
  loadAudioSettings: async () => ({
    AudioSettings: () => {
      if (h.throws) throw new Error('설정 창 오류')
      return <div role="dialog" aria-label="오디오 설정" />
    },
  }),
}))

import { AudioSettingsModal } from './routeScreen'

/** 바깥 경계 대역(앱 틀 경계 자리) — 여기까지 오면 안 된다 */
class Outer extends Component<{ children: ReactNode }, { caught: boolean }> {
  state = { caught: false }
  static getDerivedStateFromError() {
    return { caught: true }
  }
  render() {
    return this.state.caught ? <p>바깥 경계가 잡음</p> : this.props.children
  }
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

describe('AudioSettingsModal (머리글의 오디오 설정 창)', () => {
  it('그리다가 던지면 그 자리 안내만 뜬다 — 옆 화면은 그대로, 바깥 경계는 조용하다. 닫기는 창의 onClose', async () => {
    const onClose = vi.fn()
    render(
      <Outer>
        <p>합주실 화면</p>
        <AudioSettingsModal isModal onClose={onClose} />
      </Outer>,
    )
    expect((await screen.findByRole('alert')).textContent).toContain(PIECE_ERROR_MESSAGE)
    expect(screen.getByText('합주실 화면')).toBeTruthy()
    expect(screen.queryByText('바깥 경계가 잡음')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('다시 시도하면 창이 다시 그려진다', async () => {
    render(
      <Outer>
        <AudioSettingsModal isModal onClose={() => {}} />
      </Outer>,
    )
    await screen.findByRole('alert')
    h.throws = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByRole('dialog', { name: '오디오 설정' })).toBeTruthy()
    expect(screen.queryByText('바깥 경계가 잡음')).toBeNull()
  })
})
