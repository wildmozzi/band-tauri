// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { BackingView } from '../../../../native/backingLogic'
import type { BackingStats } from '../../../../native/engineApi'
import { backingHistoryKey } from '../../backingHistoryApi'
import { PREVIEW_BACKING_HISTORY, previewBacking, type PreviewBacking } from '../../dev/previewBacking'

const room = vi.hoisted(() => ({
  view: null as unknown,
  stats: null as unknown,
  recording: false,
  performers: {} as Record<string, { peerId: string; nickname: string; instrument: string }>,
  commands: null as Record<string, ReturnType<typeof vi.fn>> | null,
}))
vi.mock('../../state/roomHooks', async () => {
  const { pickIsRecording } = await import('../../state/engineStatsPicks')
  return {
    useRoomBacking: () => ({ view: room.view, performerIds: Object.keys(room.performers).join(','), performers: room.performers, selfId: 'me', commands: () => room.commands }),
    // 음원 통계(위치·동기)와 "녹음 중인지"를 따로 구독한다
    useRoomEngineStats: (pick: unknown) => (pick === pickIsRecording ? room.recording : room.stats),
  }
})
vi.mock('../../../auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))

import { BackingSection } from './BackingSection'

const NAMES = { me: '도윤', seoyeon: '서연', minjae: '민재', harin: '하린', yuna: '유나' }

function show(kind: PreviewBacking, over: Partial<BackingView> = {}) {
  const fake = previewBacking(kind)
  room.view = { ...fake.view, ...over }
  room.stats = fake.stats as BackingStats | null
  const qc = new QueryClient()
  qc.setQueryData(backingHistoryKey('u1'), PREVIEW_BACKING_HISTORY)
  return render(
    <QueryClientProvider client={qc}>
      <BackingSection />
    </QueryClientProvider>,
  )
}
const section = () => screen.getByTestId('backing-section')
const expand = () => fireEvent.click(screen.getByRole('button', { name: '음원 자세히' }))

beforeEach(() => {
  room.performers = Object.fromEntries(Object.entries(NAMES).map(([peerId, nickname]) => [peerId, { peerId, nickname, instrument: 'guitar' }]))
  room.commands = Object.fromEntries(
    ['play', 'pause', 'seek', 'setStem', 'unload', 'uploadFile', 'cancelUpload', 'answerReduced', 'chooseHistory', 'retryLoad', 'setGain', 'clearError'].map((k) => [k, vi.fn(async () => true)]),
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  room.recording = false
})

describe('BackingSection (P2-38 C2)', () => {
  it('연주 중이 아니면(웹·관람) 아무것도 그리지 않는다', () => {
    room.view = null
    room.stats = null
    const { container } = render(<BackingSection />)
    expect(container.innerHTML).toBe('')
  })

  it('곡이 없으면 고르기 버튼만: 누르면 기록 목록이 뜨고, 고르면 그 기록으로 넣고 닫힌다', async () => {
    show('empty')
    expect(section().dataset.status).toBe('empty')
    fireEvent.click(screen.getByRole('button', { name: '음원 고르기' }))
    const dialog = screen.getByRole('dialog', { name: '음원 고르기' })
    expect(within(dialog).getByText(/헤드폰으로 들으세요/)).toBeTruthy()
    // 예전 WAV 기록은 고를 수 없다
    expect((within(dialog).getByRole('button', { name: /옛날 녹음/ }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /Sweet Home Chicago/ }))
    })
    expect(room.commands!.chooseHistory).toHaveBeenCalledWith('sep-1')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('곡이 걸려 있으면 바꾸기 전에 묻는다', async () => {
    show('ready')
    expand()
    fireEvent.click(screen.getByRole('button', { name: '바꾸기' }))
    const dialog = screen.getByRole('dialog', { name: '음원 고르기' })
    fireEvent.click(within(dialog).getByRole('button', { name: /금요일 셔플/ }))
    expect(room.commands!.chooseHistory).not.toHaveBeenCalled()
    const ask = within(dialog).getByRole('alertdialog', { name: '곡 바꾸기 확인' })
    expect(ask.textContent).toContain('지금 곡을 바꿉니다')
    await act(async () => {
      fireEvent.click(within(ask).getByRole('button', { name: '바꾸기' }))
    })
    expect(room.commands!.chooseHistory).toHaveBeenCalledWith('sep-2')
  })

  it('파일을 고르면 올리고, 변환 중에는 진행과 취소를 보인다', async () => {
    const view = show('empty')
    fireEvent.click(screen.getByRole('button', { name: '음원 고르기' }))
    fireEvent.click(screen.getByRole('tab', { name: '파일 올리기' }))
    const file = new File(['x'], 'my-song.mp3')
    room.commands!.uploadFile.mockResolvedValueOnce(false)
    await act(async () => {
      fireEvent.change(screen.getByTestId('backing-file'), { target: { files: [file] } })
    })
    expect(room.commands!.uploadFile).toHaveBeenCalledWith(file)
    expect(screen.getByRole('dialog')).toBeTruthy() // 올리지 못했으면 닫지 않는다
    view.unmount()

    show('converting')
    expect(section().dataset.status).toBe('converting')
    expect(section().textContent).toContain('변환 중 42%')
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(room.commands!.cancelUpload).toHaveBeenCalled()
  })

  it('품질 경고(HE-AAC)는 대화상자에서 묻고 답을 세션에 넘긴다', () => {
    show('confirm')
    fireEvent.click(screen.getByRole('button', { name: '확인' }))
    const ask = screen.getByRole('alertdialog', { name: '음질 확인' })
    expect(ask.textContent).toContain('HE-AAC')
    fireEvent.click(within(ask).getByRole('button', { name: '그대로 올리기' }))
    expect(room.commands!.answerReduced).toHaveBeenCalledWith(true)
    fireEvent.click(within(ask).getByRole('button', { name: '올리지 않기' }))
    expect(room.commands!.answerReduced).toHaveBeenLastCalledWith(false)
  })

  it('준비: 수와 아직인 사람, 5초 뒤에도 알리지 않은 연주자는 앱 업데이트 필요', () => {
    vi.useFakeTimers()
    show('ready')
    expand()
    expect(screen.getByTestId('backing-ready').textContent).toBe('준비 3/5 — 받는 중: 하린, 유나')
    act(() => void vi.advanceTimersByTime(5000))
    expect(screen.getByTestId('backing-ready').textContent).toBe('준비 3/5 — 받는 중: 하린 · 앱 업데이트 필요: 유나')
  })

  it('재생 중: 시간·누가 재생했는지, 누르면 일시정지·처음으로·내리기', () => {
    show('playing')
    expect(section().dataset.status).toBe('playing')
    expect(screen.getByTestId('backing-time').textContent).toBe('1:23 / 4:05')
    fireEvent.click(screen.getByRole('button', { name: '음원 일시정지 (모두에게)' }))
    expect(room.commands!.pause).toHaveBeenCalled()
    expand()
    expect(screen.getByTestId('backing-by').textContent).toBe('서연님이 재생함')
    fireEvent.click(screen.getByRole('button', { name: '처음으로' }))
    expect(room.commands!.seek).toHaveBeenCalledWith(0)
    fireEvent.click(screen.getByRole('button', { name: '내리기' }))
    expect(room.commands!.unload).toHaveBeenCalled()
  })

  it('녹음이 시작되면 펼친 칸을 접는다(녹음 칸이 보이게, #327 리뷰 L5) — 녹음 중에 다시 펼칠 수 있고, 녹음이 끝나도 그대로다', () => {
    const view = show('playing')
    const tree = () => (
      <QueryClientProvider client={new QueryClient()}>
        <BackingSection />
      </QueryClientProvider>
    )
    const toggle = () => screen.getByRole('button', { name: '음원 자세히' })
    expand()
    expect(screen.getByTestId('backing-panel')).toBeTruthy()

    room.recording = true
    view.rerender(tree())
    expect(screen.queryByTestId('backing-panel')).toBeNull()
    expect(toggle().getAttribute('aria-expanded')).toBe('false')

    // 녹음 중에도 다시 펼칠 수 있다 — 통계 틱(다시 그리기)이 와도 그대로
    expand()
    view.rerender(tree())
    expect(screen.getByTestId('backing-panel')).toBeTruthy()

    room.recording = false
    view.rerender(tree())
    expect(screen.getByTestId('backing-panel')).toBeTruthy()
  })

  it('위치 막대: 끄는 동안은 화면만, 놓으면 그 위치로 옮긴다', () => {
    show('playing')
    expand()
    const bar = screen.getByRole('slider', { name: '재생 위치 (모두에게)' })
    // Tab으로 막대에 들어오기만 한 것은 위치 이동이 아니다(#327 리뷰 H1)
    fireEvent.keyDown(bar, { key: 'Tab' })
    fireEvent.keyUp(bar, { key: 'Tab' })
    expect(room.commands!.seek).not.toHaveBeenCalled()
    fireEvent.pointerDown(bar)
    fireEvent.change(bar, { target: { value: '120' } })
    expect(room.commands!.seek).not.toHaveBeenCalled()
    expect(screen.getByTestId('backing-time').textContent).toBe('2:00 / 4:05')
    fireEvent.pointerUp(bar)
    expect(room.commands!.seek).toHaveBeenCalledWith(120 * 48000)
  })

  it('곡이 걸린 채 다른 파일을 넣는 중이면 지금 곡 아래에 진행·취소가, 품질 확인을 기다리면 확인 버튼이 보인다 (#327 리뷰 M1)', () => {
    const view = show('replacing')
    expect(section().dataset.status).toBe('playing')
    const adding = screen.getByTestId('backing-adding')
    expect(adding.textContent).toContain('바꿀 곡: shuffle-backing.m4a')
    expect(adding.textContent).toContain('변환 중 42%')
    fireEvent.click(within(adding).getByRole('button', { name: '취소' }))
    expect(room.commands!.cancelUpload).toHaveBeenCalled()
    view.unmount()

    // 대화상자를 닫은 뒤에 품질 경고가 왔다: 칸에서 확인을 누르면 대화상자가 열려 묻는다
    show('replacing', { upload: { phase: 'confirming', progress: null, name: 'shuffle-backing.m4a', warning: 'he-aac' } })
    expect(screen.getByTestId('backing-adding').textContent).toContain('확인 필요')
    fireEvent.click(within(screen.getByTestId('backing-adding')).getByRole('button', { name: '확인' }))
    expect(screen.getByRole('alertdialog', { name: '음질 확인' })).toBeTruthy()
  })

  it('마지막 조작 강조: 처음 받은 상태(늦게 들어옴)는 강조하지 않고, 그 뒤의 조작만 3초 강조한다 (#327 리뷰 L1)', () => {
    vi.useFakeTimers()
    const qc = new QueryClient()
    // 그릴 때마다 새 요소(같은 요소를 다시 주면 React가 다시 그리지 않는다)
    const tree = () => (
      <QueryClientProvider client={qc}>
        <BackingSection />
      </QueryClientProvider>
    )
    // 곡 상태가 오기 전에 화면이 먼저 뜬다
    room.view = previewBacking('empty').view
    room.stats = null
    const view = render(tree())
    const fake = previewBacking('playing')
    room.view = fake.view
    room.stats = fake.stats
    view.rerender(tree())
    expand()
    const fresh = () => screen.getByTestId('backing-by').className.includes('fresh')
    expect(fresh()).toBe(false)
    // 새 조작이 반영됨
    room.view = { ...fake.view, server: { ...fake.view.server!, seq: fake.view.server!.seq + 1 } }
    view.rerender(tree())
    expect(fresh()).toBe(true)
    act(() => void vi.advanceTimersByTime(3000))
    expect(fresh()).toBe(false)
  })

  it('내 음량·트랙: 음량은 나만(setGain), 트랙 켜기/끄기는 모두에게(setStem)', () => {
    show('ready')
    expand()
    fireEvent.change(screen.getByRole('slider', { name: '음원 크기 (나만)' }), { target: { value: '0.5' } })
    expect(room.commands!.setGain).toHaveBeenCalledWith({ gain: 0.5, muted: false, stems: {} })
    fireEvent.click(screen.getByRole('button', { name: '트랙' }))
    const vocals = screen.getByRole('switch', { name: '보컬' })
    expect((vocals as HTMLInputElement).checked).toBe(false)
    fireEvent.click(vocals)
    expect(room.commands!.setStem).toHaveBeenCalledWith('vocals', true)
    fireEvent.change(screen.getByRole('slider', { name: '드럼 크기 (나만)' }), { target: { value: '1.5' } })
    expect(room.commands!.setGain).toHaveBeenLastCalledWith({ gain: 1, muted: false, stems: { drums: 1.5 } })
  })

  it('맞추는 중: 오류가 아니라 안내로 보인다', () => {
    show('unsynced')
    expect(section().dataset.status).toBe('waiting-sync')
    expect(screen.getByTestId('backing-time').textContent).toBe('맞추는 중')
    expect(screen.getByTestId('backing-sync-hint').textContent).toContain('시계를 맞추는 중')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('받지 못함: 다시 받기, 조작이 전달되지 않음: 닫기', () => {
    const view = show('error')
    expect(section().dataset.status).toBe('error')
    expect(screen.getByRole('alert').textContent).toContain('내려받지 못했습니다')
    fireEvent.click(screen.getByRole('button', { name: '다시 받기' }))
    expect(room.commands!.retryLoad).toHaveBeenCalled()
    view.unmount()

    show('undelivered')
    expect(screen.getByRole('alert').textContent).toContain('조작이 전달되지 않았습니다')
    expect(screen.queryByRole('button', { name: '다시 받기' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(room.commands!.clearError).toHaveBeenCalled()
  })

  it('기준 연주자가 나가 멈췄으면 그 이유를 알린다', () => {
    show('left')
    expect(section().dataset.status).toBe('paused')
    expect(section().textContent).toContain('서연님이 연주를 멈추거나 나가서 음원이 일시정지되었습니다.')
  })
})
