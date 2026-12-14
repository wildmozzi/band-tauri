// @vitest-environment jsdom
// 녹음 데모: 가짜 마이크·MediaRecorder로 녹음 시작·정지·다시 녹음, 미리듣기·테이크 보관함, 실패 문구, 상대 시간
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Recording } from './Recording'
import { formatRelativeTime, MAX_TAKES } from './recordingLogic'

class FakeRecorder {
  state: 'inactive' | 'recording' = 'inactive'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start() {
    this.state = 'recording'
  }
  stop() {
    if (this.state !== 'recording') return
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['x']) })
    this.onstop?.()
  }
}

const stopTrack = vi.fn()
let urls = 0

beforeEach(() => {
  urls = 0
  stopTrack.mockClear()
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })) },
  })
  URL.createObjectURL = vi.fn(() => `blob:take-${++urls}`)
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'mediaDevices')
})

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const board = () => screen.getByRole('region', { name: '테이크 보관함' })
const record = async () => {
  await act(async () => fireEvent.click(button('녹음 시작')))
  await act(async () => fireEvent.click(button('정지')))
}

describe('녹음 데모', () => {
  it('처음: 대기, 녹음 시작만 켜짐, 레벨·팁·빈 보관함', () => {
    render(<Recording />)
    expect(screen.getByRole('heading', { level: 1, name: '개인 레코딩 스튜디오' })).toBeTruthy()
    expect(screen.getByText('대기')).toBeTruthy()
    expect(within(screen.getByRole('status')).getByRole('heading', { name: '대기 중' })).toBeTruthy()
    expect(screen.getByText('마이크 입력을 준비하세요.')).toBeTruthy()
    expect([button('녹음 시작').disabled, button('정지').disabled, button('다시 녹음').disabled]).toEqual([false, true, true])
    expect(screen.getByRole('meter', { name: '입력 레벨' })).toBeTruthy()
    expect(screen.getByText('12 dBFS')).toBeTruthy()
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '마이크 입력을 -12 dBFS 안쪽으로 유지',
      '녹음 전 메트로놈 · 토크백 체크',
      '테이크 메모를 남겨 협업자에게 공유',
    ])
    expect(within(board()).getByText(`0/${MAX_TAKES}`)).toBeTruthy()
    expect(within(board()).getByText('첫 테이크를 기록하면 바로 공유 목록에 추가됩니다.')).toBeTruthy()
    expect(screen.queryByRole('region', { name: '녹음 미리듣기' })).toBeNull()
  })

  it('녹음 시작 → REC, 정지 → 미리듣기와 테이크, 다시 녹음 → 대기(테이크는 남는다)', async () => {
    render(<Recording />)
    await act(async () => fireEvent.click(button('녹음 시작')))
    expect(screen.getByText('REC · 실시간 입력 중')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'REC 진행 중' })).toBeTruthy()
    expect([button('녹음 시작').disabled, button('정지').disabled]).toEqual([true, false])

    await act(async () => fireEvent.click(button('정지')))
    expect(stopTrack).toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: '미리듣기' })).toBeTruthy()
    expect(screen.getByText('대기')).toBeTruthy() // 머리의 표시는 녹음 중이 아니면 "대기"(옛 화면 그대로)
    const preview = screen.getByRole('region', { name: '녹음 미리듣기' })
    expect(within(preview).getByLabelText('녹음 미리듣기').getAttribute('src')).toBe('blob:take-1')
    const save = within(preview).getByRole('link', { name: '로컬 저장' })
    expect([save.getAttribute('href'), save.getAttribute('download')]).toEqual(['blob:take-1', 'indigomuse-sketch.webm'])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    fireEvent.click(within(preview).getByRole('button', { name: '클라우드 저장' }))
    expect(log).toHaveBeenCalledWith('Saving to cloud...')

    expect(within(board()).getByText(`1/${MAX_TAKES}`)).toBeTruthy()
    const take = within(board()).getByRole('listitem')
    expect(within(take).getByText('Take 01')).toBeTruthy()
    expect(within(take).getByText(/^방금 전 · \d+초$/)).toBeTruthy()
    const download = within(take).getByRole('link', { name: 'Take 01 다운로드' })
    expect([download.getAttribute('href'), download.getAttribute('download')]).toEqual(['blob:take-2', 'Take 01.webm'])
    fireEvent.click(within(take).getByRole('button', { name: 'Take 01 공유' }))
    expect(log).toHaveBeenCalledWith('Sharing take...')
    log.mockRestore()

    fireEvent.click(button('다시 녹음'))
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:take-1')
    expect(screen.getByRole('heading', { name: '대기 중' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '녹음 미리듣기' })).toBeNull()
    expect(button('다시 녹음').disabled).toBe(true)
    expect(within(board()).getByText('Take 01')).toBeTruthy()
  })

  it(`테이크는 새 것부터 ${MAX_TAKES}개까지`, async () => {
    render(<Recording />)
    for (let i = 0; i < MAX_TAKES + 1; i++) await record()
    expect(within(board()).getAllByRole('listitem').map((li) => within(li).getByText(/^Take/).textContent)).toEqual(['Take 05', 'Take 04', 'Take 03', 'Take 02'])
    expect(within(board()).getByText(`${MAX_TAKES}/${MAX_TAKES}`)).toBeTruthy()
  })

  it('마이크 권한 거절·MediaRecorder 없음·mediaDevices 없음은 알림 문구', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new Error('denied')
    })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
    const { unmount } = render(<Recording />)
    await act(async () => fireEvent.click(button('녹음 시작')))
    expect(screen.getByRole('alert').textContent).toBe('마이크 권한이 필요합니다.')
    expect(screen.getByRole('heading', { name: '대기 중' })).toBeTruthy()
    unmount()

    vi.stubGlobal('MediaRecorder', undefined)
    render(<Recording />)
    await act(async () => fireEvent.click(button('녹음 시작')))
    expect(screen.getByRole('alert').textContent).toBe('MediaRecorder API를 사용할 수 없습니다.')
    cleanup()

    Reflect.deleteProperty(navigator, 'mediaDevices')
    render(<Recording />)
    await act(async () => fireEvent.click(button('녹음 시작')))
    expect(screen.getByRole('alert').textContent).toBe('이 브라우저는 오디오 녹음을 지원하지 않습니다.')
  })
})

describe('formatRelativeTime', () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  it('방금 전·분·시간·일', () => {
    expect([ago(0), ago(5), ago(3 * 60), ago(2 * 24 * 60)].map(formatRelativeTime)).toEqual(['방금 전', '5분 전', '3시간 전', '2일 전'])
  })
})
