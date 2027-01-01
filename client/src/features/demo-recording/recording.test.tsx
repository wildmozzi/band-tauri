// @vitest-environment jsdom
// 녹음 데모: 가짜 마이크·MediaRecorder로 녹음 시작·정지·다시 녹음, 미리듣기·테이크 보관함, 실패 문구, 상대 시간
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Recording } from './Recording'
import { formatRelativeTime, levelDbfs, levelFill, levelText, MAX_TAKES } from './recordingLogic'
import { CLOUD_NOT_READY } from './useRecordingStudio'
import { noticeMessages, resetNotices } from '../../shared/ui/notify/testing'

/** 만든 녹음기 — 스스로 멈추는 경우를 흉내 낼 때 쓴다 */
const recorders: FakeRecorder[] = []
class FakeRecorder {
  constructor() {
    recorders.push(this)
  }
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

/** 가짜 Web Audio: 분석기가 돌려주는 표본은 level(진폭 0~1)의 사각파 */
const audio = { level: 0.5, contexts: 0, closed: 0, resumed: 0, startState: 'running' as AudioContextState, sourceThrows: false }
class FakeAudioContext {
  state: AudioContextState
  constructor() {
    audio.contexts++
    this.state = audio.startState
  }
  resume() {
    audio.resumed++
    return Promise.resolve()
  }
  createAnalyser() {
    return {
      fftSize: 2048,
      getFloatTimeDomainData: (out: Float32Array) => out.forEach((_, i) => (out[i] = i % 2 ? audio.level : -audio.level)),
    }
  }
  createMediaStreamSource() {
    if (audio.sourceThrows) throw new Error('NotSupportedError')
    return { connect: () => {} }
  }
  close() {
    audio.closed++
    return Promise.resolve()
  }
}

beforeEach(() => {
  urls = 0
  resetNotices()
  Object.assign(audio, { level: 0.5, contexts: 0, closed: 0, resumed: 0, startState: 'running', sourceThrows: false })
  recorders.length = 0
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
    // 녹음 전에는 마이크가 꺼져 있다 — 가짜로 흔들리는 양수 dBFS가 아니라 바닥과 줄표(P2-41 ④)
    expect(screen.getByRole('meter', { name: '입력 레벨' }).getAttribute('aria-valuenow')).toBe('0')
    expect(screen.getByText('— dBFS')).toBeTruthy()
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
    // 아직 없는 기능은 콘솔에만 남기지 않고 준비 중이라고 알린다(P2-41 ④)
    fireEvent.click(within(preview).getByRole('button', { name: '클라우드 저장' }))
    expect(noticeMessages()).toContain(CLOUD_NOT_READY)

    expect(within(board()).getByText(`1/${MAX_TAKES}`)).toBeTruthy()
    const take = within(board()).getByRole('listitem')
    expect(within(take).getByText('Take 01')).toBeTruthy()
    expect(within(take).getByText(/^방금 전 · \d+초$/)).toBeTruthy()
    const download = within(take).getByRole('link', { name: 'Take 01 다운로드' })
    expect([download.getAttribute('href'), download.getAttribute('download')]).toEqual(['blob:take-2', 'Take 01.webm'])
    fireEvent.click(within(take).getByRole('button', { name: 'Take 01 공유' }))
    expect(noticeMessages().some((m) => m.startsWith('Take 01 공유는 준비 중'))).toBe(true)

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
    // 번호는 빠진 테이크 뒤로도 이어진다 — 넘친 뒤에 "Take 05"가 되풀이되지 않는다(P2-41 ④)
    await record()
    expect(within(board()).getAllByRole('listitem').map((li) => within(li).getByText(/^Take/).textContent)).toEqual(['Take 06', 'Take 05', 'Take 04', 'Take 03'])
  })

  it('보관함에서 빠진 테이크와 화면을 떠날 때 남은 녹음의 주소를 놓는다', async () => {
    const { unmount } = render(<Recording />)
    for (let i = 0; i < MAX_TAKES + 1; i++) await record()
    // 녹음마다 주소 둘(미리듣기·테이크): Take 01의 테이크 주소는 blob:take-2
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:take-2')
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith('blob:take-4')
    unmount()
    const revoked = vi.mocked(URL.revokeObjectURL).mock.calls.map(([u]) => u)
    for (const url of ['blob:take-4', 'blob:take-6', 'blob:take-8', 'blob:take-10', 'blob:take-9']) expect(revoked).toContain(url)
  })

  it('테이크 길이는 실제로 녹음한 시간이다(무작위가 아니다)', async () => {
    let now = 1_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    render(<Recording />)
    await act(async () => fireEvent.click(button('녹음 시작')))
    now += 7_400
    await act(async () => fireEvent.click(button('정지')))
    expect(within(board()).getByText('방금 전 · 7초')).toBeTruthy()
    vi.restoreAllMocks()
  })

  it('녹음 중에는 실제 마이크 레벨(dBFS, 0 이하)을 재고, 멈추면 바닥으로 돌아가며 Web Audio를 닫는다', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('AudioContext', FakeAudioContext)
    try {
      render(<Recording />)
      await act(async () => fireEvent.click(button('녹음 시작')))
      expect(audio.contexts).toBe(1)
      await act(async () => vi.advanceTimersByTime(150))
      expect(screen.getByText('-6 dBFS')).toBeTruthy() // 진폭 0.5 → 20·log10(0.5) ≈ -6
      expect(screen.getByRole('meter', { name: '입력 레벨' }).getAttribute('aria-valuenow')).toBe('90')
      // 낭독기는 %가 아니라 화면과 같은 dBFS를 읽는다
      expect(screen.getByRole('meter', { name: '입력 레벨' }).getAttribute('aria-valuetext')).toBe('-6 dBFS')
      audio.level = 0.1
      await act(async () => vi.advanceTimersByTime(100))
      expect(screen.getByText('-20 dBFS')).toBeTruthy()
      await act(async () => fireEvent.click(button('정지')))
      expect(audio.closed).toBe(1)
      expect(screen.getByText('— dBFS')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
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

describe('녹음 데모 — 정리 (#397 리뷰 M3·L1·L2·L5)', () => {
  const withMeter = async (run: () => Promise<void>) => {
    vi.useFakeTimers()
    vi.stubGlobal('AudioContext', FakeAudioContext)
    try {
      await run()
    } finally {
      vi.useRealTimers()
    }
  }

  it('마이크 허용 창을 기다리는 동안 화면을 떠나면, 허용된 뒤 잡힌 마이크를 바로 놓고 녹음·레벨 재기를 시작하지 않는다', () =>
    withMeter(async () => {
      let allow!: () => void
      const getUserMedia = vi.fn(() => new Promise((resolve) => (allow = () => resolve({ getTracks: () => [{ stop: stopTrack }] }))))
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
      const { unmount } = render(<Recording />)
      await act(async () => fireEvent.click(button('녹음 시작')))
      unmount()
      await act(async () => allow())
      expect(stopTrack).toHaveBeenCalled()
      expect(recorders).toHaveLength(0)
      expect(audio.contexts).toBe(0)
    }))

  it('녹음 중에 화면을 떠나면 레벨 재기를 닫고 마이크를 놓고, 떠난 뒤의 onstop으로 테이크를 만들지 않는다', () =>
    withMeter(async () => {
      const { unmount } = render(<Recording />)
      await act(async () => fireEvent.click(button('녹음 시작')))
      expect(audio.contexts).toBe(1)
      const recorder = recorders[recorders.length - 1]
      unmount()
      expect(audio.closed).toBe(1)
      expect(stopTrack).toHaveBeenCalled()
      expect(recorder.state).toBe('inactive')
      expect(recorder.onstop).toBeNull()
      expect(URL.createObjectURL).not.toHaveBeenCalled()
    }))

  it('녹음이 스스로 멈추면(마이크를 뽑음) 레벨 재기를 닫고 마이크를 놓는다 — 다음 녹음이 앞 컨텍스트를 남기지 않는다', () =>
    withMeter(async () => {
      render(<Recording />)
      await act(async () => fireEvent.click(button('녹음 시작')))
      await act(async () => vi.advanceTimersByTime(150))
      expect(screen.getByText('-6 dBFS')).toBeTruthy()
      await act(async () => recorders[recorders.length - 1].stop())
      expect(audio.closed).toBe(1)
      expect(stopTrack).toHaveBeenCalled()
      expect(screen.getByText('— dBFS')).toBeTruthy()
      await act(async () => fireEvent.click(button('녹음 시작')))
      await act(async () => fireEvent.click(button('정지')))
      expect([audio.contexts, audio.closed]).toEqual([2, 2])
    }))

  it('멈춰 둔(suspended) 컨텍스트는 깨우고, 돌기 전에는 -60이 아니라 줄표다', () =>
    withMeter(async () => {
      audio.startState = 'suspended'
      render(<Recording />)
      await act(async () => fireEvent.click(button('녹음 시작')))
      expect(audio.resumed).toBe(1)
      await act(async () => vi.advanceTimersByTime(300))
      expect(screen.getByText('— dBFS')).toBeTruthy()
    }))

  it('마이크 소스를 만들지 못하면 만든 컨텍스트를 닫고 레벨 없이 녹음한다', () =>
    withMeter(async () => {
      audio.sourceThrows = true
      render(<Recording />)
      await act(async () => fireEvent.click(button('녹음 시작')))
      expect(audio.closed).toBe(1)
      expect(screen.getByRole('heading', { name: 'REC 진행 중' })).toBeTruthy()
      await act(async () => vi.advanceTimersByTime(300))
      expect(screen.getByText('— dBFS')).toBeTruthy()
    }))
})

describe('레벨 계산', () => {
  it('RMS를 dBFS로: 0 이하, 바닥 -60, 막대 채움은 바닥 0 ~ 0 dBFS 1', () => {
    expect(levelDbfs([1, -1, 1, -1])).toBe(0)
    expect(levelDbfs([0.5, -0.5])).toBeCloseTo(-6.02, 1)
    expect(levelDbfs([0, 0, 0])).toBe(-60)
    expect(levelDbfs([])).toBe(-60)
    expect(levelDbfs([2, -2])).toBe(0) // 넘쳐도 양수가 아니다
    expect([levelFill(null), levelFill(-60), levelFill(-30), levelFill(0)]).toEqual([0, 0, 0.5, 1])
    expect([levelText(null), levelText(-14.4), levelText(0)]).toEqual(['— dBFS', '-14 dBFS', '0 dBFS'])
  })
})

describe('formatRelativeTime', () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  it('방금 전·분·시간·일', () => {
    expect([ago(0), ago(5), ago(3 * 60), ago(2 * 24 * 60)].map(formatRelativeTime)).toEqual(['방금 전', '5분 전', '3시간 전', '2일 전'])
  })
})
