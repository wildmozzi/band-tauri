// @vitest-environment jsdom
// 합주실 에코 측정: 대화상자의 시작·취소·닫기와 상대 요청에 답하는 안내 줄이 엔진 호출로 이어지는지
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EchoReport, PeerStats } from '../../native/engineApi'
import { ECHO_REPORT } from './dev/previewState'

const h = vi.hoisted(() => ({
  engineMeasureEchoPeer: vi.fn(),
  engineCancelMeasure: vi.fn(async () => undefined),
  engineSetEchoMode: vi.fn(),
}))
vi.mock('../../native/engineApi', async (original) => ({ ...(await original<typeof import('../../native/engineApi')>()), ...h }))

import { EchoConsent, EchoMeasureDialog } from './EchoMeasure'

const peer = (over: Partial<PeerStats> = {}) => ({ state: 'connected', ...over }) as PeerStats
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const flush = () => act(async () => {})

let finish: { resolve: (report: EchoReport) => void; reject: (reason: string) => void }
beforeEach(() => {
  h.engineMeasureEchoPeer.mockImplementation(() => new Promise((resolve, reject) => (finish = { resolve, reject })))
  h.engineSetEchoMode.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('EchoMeasureDialog', () => {
  it('상대 이름이 붙은 대화상자이고, 연결돼 있지 않으면 시작할 수 없다', () => {
    render(<EchoMeasureDialog peerId="p1" peerName="도윤" stats={peer({ state: 'reconnecting' })} onClose={() => {}} />)
    expect(screen.getByRole('dialog', { name: '에코 측정 — 도윤' })).toBeTruthy()
    expect(button('측정 시작').disabled).toBe(true)
    cleanup()
    render(<EchoMeasureDialog peerId="p1" peerName="도윤" stats={undefined} onClose={() => {}} />)
    expect(button('측정 시작').disabled).toBe(true)
  })

  it('시작: 클릭 8개, 30초 대기로 재고, 상대가 허용하기 전후의 진행을 status로 알린 뒤 결과를 보인다', async () => {
    const { rerender } = render(<EchoMeasureDialog peerId="p1" peerName="도윤" stats={peer()} onClose={() => {}} />)
    fireEvent.click(button('측정 시작'))
    expect(h.engineMeasureEchoPeer.mock.calls).toEqual([['p1', 8, 30_000]])
    expect(button('측정 시작').disabled).toBe(true)
    expect(screen.getByRole('status').textContent).toBe('상대 확인 대기 중…')
    rerender(<EchoMeasureDialog peerId="p1" peerName="도윤" stats={peer({ peerEchoing: true })} onClose={() => {}} />)
    expect(screen.getByRole('status').textContent).toBe('측정 중…')
    await act(async () => finish.resolve(ECHO_REPORT))
    expect(screen.getByTestId('measure-verdict').textContent).toBe(`정상${ECHO_REPORT.message}`)
    expect(screen.getAllByRole('rowheader').length).toBeGreaterThan(3)
    expect(button('결과 복사')).toBeTruthy()
    expect(button('텍스트로 저장')).toBeTruthy()
    expect(button('측정 시작').disabled).toBe(false)
    expect(screen.queryByRole('button', { name: '취소' })).toBeNull()
  })

  it('취소는 engine_cancel_measure를 부르고, 실패는 alert로 보인다', async () => {
    render(<EchoMeasureDialog peerId="p1" peerName="도윤" stats={peer()} onClose={() => {}} />)
    fireEvent.click(button('측정 시작'))
    fireEvent.click(button('취소'))
    expect(h.engineCancelMeasure).toHaveBeenCalledTimes(1)
    await act(async () => finish.reject('상대가 허용하지 않았습니다'))
    expect(screen.getByRole('alert').textContent).toBe('상대가 허용하지 않았습니다')
    expect(screen.queryByTestId('measure-verdict')).toBeNull()
  })

  it('측정 중에 닫으면 측정을 취소하고 닫는다. 쉬는 중에는 그냥 닫는다', () => {
    const onClose = vi.fn()
    render(<EchoMeasureDialog peerId="p1" peerName="도윤" stats={peer()} onClose={onClose} />)
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' })[1])
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(h.engineCancelMeasure).not.toHaveBeenCalled()
    fireEvent.click(button('측정 시작'))
    fireEvent.click(screen.getAllByRole('button', { name: '닫기' })[0])
    expect(h.engineCancelMeasure).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

describe('EchoConsent', () => {
  it('요청이 없으면 아무것도 그리지 않는다', () => {
    const { container } = render(<EchoConsent peerId="p1" peerName="도윤" stats={peer()} />)
    expect(container.innerHTML).toBe('')
  })

  it('요청이 오면 alert로 묻고, 허용은 그 상대의 에코를 켠다', async () => {
    render(<EchoConsent peerId="p1" peerName="도윤" stats={peer({ echoRequested: true })} />)
    expect(screen.getByRole('alert').textContent).toContain('도윤님이 에코 측정을 요청했습니다.')
    fireEvent.click(button('허용'))
    await flush()
    expect(h.engineSetEchoMode.mock.calls).toEqual([['p1', true]])
  })

  it('허용이 실패하면 이유를 붙여 보인다', async () => {
    h.engineSetEchoMode.mockRejectedValue('엔진이 꺼져 있습니다')
    render(<EchoConsent peerId="p1" peerName="도윤" stats={peer({ echoRequested: true })} />)
    fireEvent.click(button('허용'))
    await flush()
    expect(screen.getByRole('alert').textContent).toContain('— 엔진이 꺼져 있습니다')
  })

  it('거절하면 사라지고 엔진은 부르지 않는다. 요청이 끝났다가 다시 오면 다시 묻는다', () => {
    const { rerender } = render(<EchoConsent peerId="p1" peerName="도윤" stats={peer({ echoRequested: true })} />)
    fireEvent.click(button('거절'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(h.engineSetEchoMode).not.toHaveBeenCalled()
    rerender(<EchoConsent peerId="p1" peerName="도윤" stats={peer({ echoRequested: false })} />)
    rerender(<EchoConsent peerId="p1" peerName="도윤" stats={peer({ echoRequested: true })} />)
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('응답 중이면 status로 알리고, 중지는 그 상대의 에코를 끈다', async () => {
    render(<EchoConsent peerId="p1" peerName="도윤" stats={peer({ echoActive: true })} />)
    expect(screen.getByRole('status').textContent).toContain('도윤님의 에코 측정에 응답 중')
    fireEvent.click(button('중지'))
    await flush()
    expect(h.engineSetEchoMode.mock.calls).toEqual([['p1', false]])
  })
})
