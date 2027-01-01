// @vitest-environment jsdom
// 음악재생 방: 화면의 조작 하나하나가 서버 호출(musicApi)·플레이어(MultiTrackPlayer)·내려받기(stemAudio)에 어떤 값으로 닿는지.
// 진짜 훅(useMusicRoom·useStemPlayer·stemQueries)과 진짜 화면(components/*)을 잇고, 바깥(서버·오디오·로그인)만 가짜로 바꾼다.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryWrapper } from '../../shared/test/queryWrapper'
import type { StemSeparation } from './musicApi'

interface FakePlayer {
  progressCb: ((p: number, t: number) => void) | null
  enabled: Record<string, boolean>
  play: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  loadStems: ReturnType<typeof vi.fn>
  toggleStem: ReturnType<typeof vi.fn>
  setStemVolume: ReturnType<typeof vi.fn>
  setMasterVolume: ReturnType<typeof vi.fn>
  setTempo: ReturnType<typeof vi.fn>
  setPitch: ReturnType<typeof vi.fn>
  seekToProgress: ReturnType<typeof vi.fn>
}
const players = vi.hoisted(() => [] as FakePlayer[])
/** 다음 loadStems가 돌려줄 것(없으면 바로 끝난다) */
const loading = vi.hoisted(() => ({ next: null as null | (() => Promise<void>) }))
vi.mock('./MultiTrackPlayer', () => ({
  MultiTrackPlayer: class {
    progressCb: ((p: number, t: number) => void) | null = null
    enabled: Record<string, boolean> = {}
    play = vi.fn(async () => {})
    pause = vi.fn()
    stop = vi.fn()
    dispose = vi.fn()
    loadStems = vi.fn(() => (loading.next ? loading.next() : Promise.resolve()))
    toggleStem = vi.fn((name: string) => {
      this.enabled[name] = this.enabled[name] === false
    })
    setStemVolume = vi.fn()
    setMasterVolume = vi.fn()
    setTempo = vi.fn()
    setPitch = vi.fn()
    seekToProgress = vi.fn()
    getState = () => ({ duration: 200 })
    onProgress(cb: (p: number, t: number) => void) {
      this.progressCb = cb
    }
    isStemEnabled(name: string) {
      return this.enabled[name] !== false
    }
    constructor() {
      players.push(this as unknown as FakePlayer)
    }
  },
}))

const api = vi.hoisted(() => ({ separateAudioStems: vi.fn(), fetchStemHistory: vi.fn(), deleteStemSeparation: vi.fn() }))
vi.mock('./musicApi', async (original) => ({ ...(await original<typeof import('./musicApi')>()), ...api }))

const download = vi.hoisted(() => ({ fetchStemForDownload: vi.fn(), saveBlob: vi.fn() }))
vi.mock('./stemAudio', async (original) => ({ ...(await original<typeof import('./stemAudio')>()), ...download }))

// 오디오 컨텍스트를 깨우는 호출과 미리 받기만 지켜본다(나머지는 진짜)
const audio = vi.hoisted(() => ({ startInGesture: vi.fn(() => true), preload: vi.fn() }))
vi.mock('./toneAudio', async (original) => ({ ...(await original<typeof import('./toneAudio')>()), startAudioInGesture: audio.startInGesture, preloadTone: audio.preload }))

const auth = vi.hoisted(() => ({ user: null as { id: string } | null }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: auth.user }) }))

import { MusicRoom } from './MusicRoom'
import { noticeMessages, resetNotices, stubConfirm } from '../../shared/ui/notify/testing'
import { PlayerDisposedError } from './toneAudio'

// jsdom에는 PointerEvent가 없다 — fireEvent.pointer*가 clientX·button 없는 Event를 만든다. 재생 위치 막대는 포인터 이벤트로 끌므로 MouseEvent로 대신한다
if (typeof window.PointerEvent === 'undefined') {
  class FakePointerEvent extends MouseEvent {
    readonly pointerId: number
    readonly pointerType: string
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 1
      this.pointerType = init.pointerType ?? 'mouse'
    }
  }
  Object.defineProperty(window, 'PointerEvent', { configurable: true, value: FakePointerEvent })
}

const STORAGE = 'https://storage.test/stems'
const STEMS = { vocals: `${STORAGE}/vocals.ogg`, drums: `${STORAGE}/drums.ogg`, bass: `${STORAGE}/bass.ogg` }
const mp3 = (name = '봄날.mp3') => new File(['x'], name, { type: 'audio/mpeg' })
const separation = (over: Partial<StemSeparation> = {}): StemSeparation => ({
  id: 's1',
  user_id: 'u1',
  original_filename: '봄날.mp3',
  original_file_size: 1,
  vocals_url: `${STORAGE}/h/vocals.ogg`,
  drums_url: null,
  bass_url: null,
  piano_url: null,
  guitar_url: `${STORAGE}/h/guitar.ogg`,
  other_url: null,
  storage_folder: 'u1/s1',
  status: 'completed',
  created_at: '2026-11-01T08:00:00.000Z',
  expires_at: '2999-01-01T00:00:00.000Z',
  ...over,
})

const renderRoom = () => render(<MusicRoom />, { wrapper: createQueryWrapper().wrapper })
const player = () => players[players.length - 1]
const pickFile = (file: File) => fireEvent.change(screen.getByLabelText('MP3 파일'), { target: { files: [file] } })
const separateButton = () => screen.getByRole('button', { name: /업로드 및 분리|분리 중/ })
const slide = (name: string, value: number) => fireEvent.change(screen.getByRole('slider', { name }), { target: { value: String(value) } })

/** 파일을 골라 분리를 끝낸 화면(스템 셋) */
async function separated() {
  api.separateAudioStems.mockResolvedValue({ success: true, stems: STEMS, availableStems: Object.keys(STEMS) })
  renderRoom()
  pickFile(mp3())
  fireEvent.click(separateButton())
  await screen.findByRole('region', { name: '세션 선택' })
}

beforeEach(() => {
  auth.user = null
  api.fetchStemHistory.mockResolvedValue([])
  resetNotices()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // 소리를 낼 수 있는 브라우저(jsdom에는 Web Audio가 없다) — 없는 경우는 그 시험이 지운다
  vi.stubGlobal('AudioContext', class {})
})
afterEach(() => {
  resetNotices()
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  players.length = 0
  loading.next = null
})

describe('업로드와 분리', () => {
  it('파일을 고르기 전에는 분리가 꺼져 있고, 고르면 이름이 보인다. 세션 선택·플레이어는 아직 없다', () => {
    renderRoom()
    expect(separateButton()).toHaveProperty('disabled', true)
    expect(screen.getByTestId('stem-upload-file').textContent).toBe('선택한 파일이 없습니다')
    expect(screen.getByLabelText('MP3 파일').getAttribute('accept')).toBe('.mp3')
    pickFile(mp3('연습곡.mp3'))
    expect(screen.getByTestId('stem-upload-file').textContent).toBe('연습곡.mp3')
    expect(separateButton()).toHaveProperty('disabled', false)
    expect(screen.queryByRole('region', { name: '세션 선택' })).toBeNull()
    expect(screen.queryByRole('region', { name: '플레이어' })).toBeNull()
  })

  it('업로드 및 분리 → 고른 파일로 분리를 요청하고, 받은 스템을 플레이어에 올린 뒤 세션마다 켜진 스위치를 보인다', async () => {
    let finish!: (value: unknown) => void
    api.separateAudioStems.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderRoom()
    const file = mp3()
    pickFile(file)
    fireEvent.click(separateButton())

    // 분리 중: 진행 안내, 버튼·파일 고르기가 꺼진다
    expect((await screen.findByRole('status')).textContent).toBe('음원 분리 중... (시간이 걸릴 수 있습니다)')
    expect(separateButton().textContent).toBe('분리 중...')
    expect(separateButton()).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: '파일 선택' })).toHaveProperty('disabled', true)
    expect(api.separateAudioStems).toHaveBeenCalledTimes(1)
    expect(api.separateAudioStems.mock.calls[0][0]).toBe(file)

    await act(async () => finish({ success: true, stems: STEMS, availableStems: ['vocals', 'drums', 'bass'] }))
    expect(player().loadStems).toHaveBeenCalledWith(STEMS)
    expect((await screen.findByRole('status')).textContent).toBe('음원 분리 완료!')
    const mixer = screen.getByRole('region', { name: '세션 선택' })
    expect(within(mixer).getAllByRole('switch').map((s) => [s.closest('label')!.textContent, (s as HTMLInputElement).checked])).toEqual([
      ['보컬', true],
      ['드럼', true],
      ['베이스', true],
    ])
    // 끝나면 고른 파일을 비운다
    expect(screen.getByTestId('stem-upload-file').textContent).toBe('선택한 파일이 없습니다')
    expect(separateButton()).toHaveProperty('disabled', true)
  })

  it('서버가 거절하면(요금제 한도 등) 서버가 준 이유를 그대로 실패 안내에 보이고(알림 줄로 한 번 더 읽지 않는다), 고른 파일은 남는다', async () => {
    api.separateAudioStems.mockResolvedValue({ success: false, error: '이번 달 음원 분리 횟수를 모두 사용했습니다.' })
    renderRoom()
    pickFile(mp3())
    fireEvent.click(separateButton())
    expect((await screen.findByRole('alert')).textContent).toBe('오류: 이번 달 음원 분리 횟수를 모두 사용했습니다.')
    expect(noticeMessages()).toEqual([])
    expect(screen.queryByRole('region', { name: '세션 선택' })).toBeNull()
    expect(screen.getByTestId('stem-upload-file').textContent).toBe('봄날.mp3')
    expect(separateButton()).toHaveProperty('disabled', false)
  })

  it('스템이 하나도 없는 응답은 실패로 본다', async () => {
    api.separateAudioStems.mockResolvedValue({ success: true, stems: {} })
    renderRoom()
    pickFile(mp3())
    fireEvent.click(separateButton())
    expect((await screen.findByRole('alert')).textContent).toBe('오류: 분리된 스템이 없습니다. 서버 로그를 확인하세요.')
  })

  it('만료되지 않은 같은 이름(브라우저가 붙인 번호는 무시)의 기록이 있으면 묻고, 취소하면 분리하지 않는다', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation()])
    const confirm = stubConfirm(false)
    renderRoom()
    pickFile(mp3('봄날 (1).mp3'))
    fireEvent.click(separateButton())
    await waitFor(() => expect(confirm.requests.map(r => r.title)).toEqual(['같은 이름의 분리 기록이 있습니다']))
    expect(api.separateAudioStems).not.toHaveBeenCalled()

    confirm.answer = true
    api.separateAudioStems.mockResolvedValue({ success: true, stems: STEMS })
    fireEvent.click(separateButton())
    await waitFor(() => expect(api.separateAudioStems).toHaveBeenCalledTimes(1))
  })

  it('Web Audio가 없는 브라우저면 분리하기 전에 "내려받기만 된다"고 묻는다 — 취소하면 분리하지 않고(이용 횟수를 쓰지 않는다), 받아들이면 분리한다 (#358 리뷰 L5)', async () => {
    vi.unstubAllGlobals()
    const confirm = stubConfirm(false)
    renderRoom()
    pickFile(mp3())
    fireEvent.click(separateButton())
    await waitFor(() => expect(confirm.requests.map((r) => r.title)).toEqual(['이 브라우저에서는 재생할 수 없습니다']))
    expect(api.separateAudioStems).not.toHaveBeenCalled()
    expect(api.fetchStemHistory).not.toHaveBeenCalled()

    confirm.answer = true
    api.separateAudioStems.mockResolvedValue({ success: true, stems: STEMS })
    fireEvent.click(separateButton())
    await waitFor(() => expect(api.separateAudioStems).toHaveBeenCalledTimes(1))
  })

  it('파일을 고르면 소리 엔진을 미리 받고, 분리를 누른 그 순간(무엇도 기다리기 전)에 오디오 컨텍스트를 깨운다 (#358 리뷰 M1)', async () => {
    api.separateAudioStems.mockResolvedValue({ success: true, stems: STEMS })
    renderRoom()
    expect(audio.preload).not.toHaveBeenCalled()
    pickFile(mp3())
    expect(audio.preload).toHaveBeenCalledTimes(1)
    expect(audio.startInGesture).not.toHaveBeenCalled()
    fireEvent.click(separateButton())
    // 누르기가 끝난 바로 그 자리 — 기록 조회·분리 요청보다 먼저다
    expect(audio.startInGesture).toHaveBeenCalledTimes(1)
    expect(api.separateAudioStems).not.toHaveBeenCalled()
    await screen.findByRole('region', { name: '세션 선택' })
  })

  it('만료된 기록뿐이면 묻지 않는다', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation({ expires_at: '2020-01-01T00:00:00.000Z' })])
    const confirm = stubConfirm(false)
    api.separateAudioStems.mockResolvedValue({ success: true, stems: STEMS })
    renderRoom()
    pickFile(mp3())
    fireEvent.click(separateButton())
    await waitFor(() => expect(api.separateAudioStems).toHaveBeenCalledTimes(1))
    expect(confirm.requests).toEqual([])
  })
})

describe('세션 선택 (스템 켜기/끄기·볼륨·내려받기)', () => {
  it('스위치 → toggleStem(이름), 끈 세션의 볼륨은 꺼지고 다시 켜면 돌아온다', async () => {
    await separated()
    const drums = screen.getByRole('switch', { name: '드럼' })
    fireEvent.click(drums)
    expect(player().toggleStem).toHaveBeenCalledWith('drums')
    expect((drums as HTMLInputElement).checked).toBe(false)
    expect(screen.getByRole('slider', { name: '드럼 볼륨' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('slider', { name: '보컬 볼륨' })).toHaveProperty('disabled', false)
    fireEvent.click(drums)
    expect(player().toggleStem).toHaveBeenCalledTimes(2)
    expect((drums as HTMLInputElement).checked).toBe(true)
    expect(screen.getByRole('slider', { name: '드럼 볼륨' })).toHaveProperty('disabled', false)
  })

  it('세션 볼륨 → setStemVolume(이름, 0~1), 옆의 값이 바뀐다', async () => {
    await separated()
    slide('베이스 볼륨', 40)
    expect(player().setStemVolume).toHaveBeenCalledWith('bass', 0.4)
    expect(screen.getByRole('slider', { name: '베이스 볼륨' }).getAttribute('aria-valuetext')).toBe('40%')
    expect(within(screen.getByTestId('stem-bass')).getByText('40%')).toBeTruthy()
    expect(within(screen.getByTestId('stem-vocals')).getByText('100%')).toBeTruthy()
  })

  it('세션 내려받기 → 그 스템의 주소와 이름으로 받아 저장한다. 실패하면 실패 안내', async () => {
    await separated()
    const blob = new Blob(['a'])
    download.fetchStemForDownload.mockResolvedValueOnce({ blob, fileName: 'drums.ogg' })
    fireEvent.click(screen.getByRole('button', { name: '드럼 다운로드' }))
    expect(download.fetchStemForDownload).toHaveBeenCalledWith(STEMS.drums, 'drums')
    await waitFor(() => expect(download.saveBlob).toHaveBeenCalledWith(blob, 'drums.ogg'))

    download.fetchStemForDownload.mockRejectedValueOnce(new Error('403'))
    fireEvent.click(screen.getByRole('button', { name: '보컬 다운로드' }))
    expect((await screen.findByRole('alert')).textContent).toBe('스템 다운로드에 실패했습니다.')
  })

  it('모든 트랙 다운로드 → 세션마다 0.3초 간격으로 차례로 받는다', async () => {
    await separated()
    download.fetchStemForDownload.mockResolvedValue({ blob: new Blob(['a']), fileName: 'x.ogg' })
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: '모든 트랙 다운로드' }))
    const names = () => download.fetchStemForDownload.mock.calls.map((c) => c[1])
    vi.advanceTimersByTime(0)
    expect(names()).toEqual(['vocals'])
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['vocals', 'drums'])
    vi.advanceTimersByTime(300)
    expect(names()).toEqual(['vocals', 'drums', 'bass'])
    expect(download.fetchStemForDownload.mock.calls.map((c) => c[0])).toEqual(Object.values(STEMS))
  })
})

describe('플레이어 (재생·위치·템포·음정·볼륨)', () => {
  const button = (name: string) => within(screen.getByRole('region', { name: '플레이어' })).getByRole('button', { name })

  it('재생 → play(), 일시정지 → pause(), 정지 → stop(). 버튼의 켜짐·꺼짐이 상태를 따른다', async () => {
    await separated()
    expect([button('재생'), button('일시정지'), button('정지')].map((b) => (b as HTMLButtonElement).disabled)).toEqual([false, true, true])

    fireEvent.click(button('재생'))
    await waitFor(() => expect(button('재생')).toHaveProperty('disabled', true))
    expect(player().play).toHaveBeenCalledTimes(1)
    expect([button('일시정지'), button('정지')].map((b) => (b as HTMLButtonElement).disabled)).toEqual([false, false])

    fireEvent.click(button('일시정지'))
    expect(player().pause).toHaveBeenCalledTimes(1)
    expect([button('재생'), button('일시정지'), button('정지')].map((b) => (b as HTMLButtonElement).disabled)).toEqual([false, true, false])

    fireEvent.click(button('정지'))
    expect(player().stop).toHaveBeenCalledTimes(1)
    expect([button('재생'), button('일시정지'), button('정지')].map((b) => (b as HTMLButtonElement).disabled)).toEqual([false, true, true])
  })

  it('재생이 실패하면 알림창을 띄우고 재생 중이 되지 않는다', async () => {
    await separated()
    player().play.mockRejectedValueOnce(new Error('audio'))
    fireEvent.click(button('재생'))
    await waitFor(() => expect(noticeMessages()).toContainEqual('재생하지 못했습니다.'))
    expect(button('일시정지')).toHaveProperty('disabled', true)
  })

  it('플레이어가 알리는 진행이 재생 위치 막대와 시간에 보인다(길이는 스템을 올릴 때 읽은 값)', async () => {
    await separated()
    const seek = screen.getByRole('slider', { name: '재생 위치' })
    expect(seek.getAttribute('aria-valuetext')).toBe('0:00 / 3:20')
    act(() => player().progressCb!(0.25, 50))
    expect(seek.getAttribute('aria-valuenow')).toBe('25')
    expect(seek.getAttribute('aria-valuetext')).toBe('0:50 / 3:20')
    expect(seek.style.getPropertyValue('--ui-karaoke-progress')).toBe('0.25')
  })

  it('재생 위치 막대를 누르고 끌다 놓으면 놓은 자리로 seekToProgress(0~1) — 끄는 동안에는 플레이어의 진행을 받지 않는다', async () => {
    await separated()
    const seek = screen.getByRole('slider', { name: '재생 위치' })
    vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 200 } as DOMRect)

    fireEvent.pointerDown(seek, { clientX: 150 })
    expect(seek.getAttribute('aria-valuenow')).toBe('25')
    expect(player().seekToProgress).not.toHaveBeenCalled()
    act(() => player().progressCb!(0.9, 180)) // 끄는 중 — 무시
    expect(seek.getAttribute('aria-valuenow')).toBe('25')

    fireEvent.pointerMove(window, { clientX: 200 })
    expect(seek.getAttribute('aria-valuenow')).toBe('50')
    expect(seek.getAttribute('aria-valuetext')).toBe('1:40 / 3:20')
    fireEvent.pointerUp(window, { clientX: 250 })
    expect(player().seekToProgress).toHaveBeenCalledTimes(1)
    expect(player().seekToProgress).toHaveBeenCalledWith(0.75)

    // 놓은 뒤에는 다시 플레이어의 진행을 따른다. 막대 밖으로 끌면 끝(1)에서 멈춘다
    act(() => player().progressCb!(0.8, 160))
    expect(seek.getAttribute('aria-valuenow')).toBe('80')
    fireEvent.pointerDown(seek, { clientX: 150 })
    fireEvent.pointerUp(window, { clientX: 999 })
    expect(player().seekToProgress).toHaveBeenLastCalledWith(1)
  })

  it('재생 위치는 키보드로도 옮긴다(P2-41 ⑤) — 슬라이더로 Tab에 멈추고, ←↓/→↑ 5초, PageDown/Up 10%, Home/End 처음·끝', async () => {
    await separated()
    const seek = screen.getByRole('slider', { name: '재생 위치' })
    expect(seek.tabIndex).toBe(0)
    act(() => player().progressCb!(0.25, 50))
    /** 한 번 눌렀다 뗀다 — 처리한 키는 기본 동작(스크롤)을 막는다 */
    const tap = (key: string) => {
      expect(fireEvent.keyDown(seek, { key }), `${key}: preventDefault`).toBe(false)
      fireEvent.keyUp(seek, { key })
      return player().seekToProgress.mock.lastCall![0] as number
    }
    expect(tap('ArrowRight')).toBeCloseTo(0.275) // 55초 / 200초
    expect(seek.getAttribute('aria-valuetext')).toBe('0:55 / 3:20')
    expect(tap('ArrowLeft')).toBeCloseTo(0.25)
    expect(tap('ArrowUp')).toBeCloseTo(0.275)
    expect(tap('ArrowDown')).toBeCloseTo(0.25)
    expect(tap('PageUp')).toBeCloseTo(0.35)
    expect(tap('PageDown')).toBeCloseTo(0.25)
    expect(tap('End')).toBe(1)
    expect(tap('ArrowRight')).toBe(1) // 끝에서 더 가지 않는다
    expect(tap('Home')).toBe(0)
    expect(seek.getAttribute('aria-valuenow')).toBe('0')
    const calls = player().seekToProgress.mock.calls.length
    expect(fireEvent.keyDown(seek, { key: 'a' })).toBe(true) // 다른 키는 그대로
    // Alt+←(뒤로 가기)·Ctrl·Meta 조합은 브라우저에 둔다
    expect(fireEvent.keyDown(seek, { key: 'ArrowLeft', altKey: true })).toBe(true)
    expect(fireEvent.keyDown(seek, { key: 'End', ctrlKey: true })).toBe(true)
    expect(fireEvent.keyDown(seek, { key: 'End', metaKey: true })).toBe(true)
    fireEvent.keyUp(seek, { key: 'End' })
    expect(player().seekToProgress).toHaveBeenCalledTimes(calls)
    expect(seek.getAttribute('aria-valuenow')).toBe('0')
  })

  it('키를 누르고 있으면 막대만 따라가고 플레이어는 뗄 때 한 번 옮긴다(키 반복마다 다시 시작하지 않는다, #397 리뷰 M2)', async () => {
    await separated()
    const seek = screen.getByRole('slider', { name: '재생 위치' })
    act(() => player().progressCb!(0.25, 50))
    vi.useFakeTimers()
    try {
      fireEvent.keyDown(seek, { key: 'ArrowRight' })
      for (let i = 0; i < 5; i++) {
        act(() => vi.advanceTimersByTime(30))
        fireEvent.keyDown(seek, { key: 'ArrowRight', repeat: true })
      }
      expect(seek.getAttribute('aria-valuenow')).toBe('40') // 50초 + 6 × 5초 = 80초
      expect(player().seekToProgress).not.toHaveBeenCalled()
      act(() => player().progressCb!(0.26, 52)) // 옮기는 중 — 플레이어의 진행은 무시
      expect(seek.getAttribute('aria-valuenow')).toBe('40')
      fireEvent.keyUp(seek, { key: 'ArrowRight' })
      expect(player().seekToProgress).toHaveBeenCalledTimes(1)
      expect(player().seekToProgress.mock.lastCall![0]).toBeCloseTo(0.4)

      // 떼지 않아도(포커스를 잃음 등) 잠깐 멈추면 한 번 옮긴다
      fireEvent.keyDown(seek, { key: 'Home' })
      act(() => vi.advanceTimersByTime(149))
      expect(player().seekToProgress).toHaveBeenCalledTimes(1)
      act(() => vi.advanceTimersByTime(1))
      expect(player().seekToProgress).toHaveBeenCalledTimes(2)
      expect(player().seekToProgress).toHaveBeenLastCalledWith(0)
      fireEvent.keyUp(seek, { key: 'Home' }) // 이미 건 자리를 다시 걸지 않는다
      expect(player().seekToProgress).toHaveBeenCalledTimes(2)
      // 옮긴 뒤에는 다시 플레이어의 진행을 따른다
      act(() => player().progressCb!(0.05, 10))
      expect(seek.getAttribute('aria-valuenow')).toBe('5')
    } finally {
      vi.useRealTimers()
    }
  })

  it('끄는 동안에는 키를 받지 않고, 다른 손가락의 떼기·취소는 끌기를 끝내지 않는다', async () => {
    await separated()
    const seek = screen.getByRole('slider', { name: '재생 위치' })
    vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 200 } as DOMRect)
    fireEvent.pointerDown(seek, { clientX: 150, pointerId: 1 })
    fireEvent.keyDown(seek, { key: 'End' })
    fireEvent.keyUp(seek, { key: 'End' })
    expect(seek.getAttribute('aria-valuenow')).toBe('25')
    fireEvent.pointerUp(window, { clientX: 300, pointerId: 2 })
    fireEvent.pointerCancel(window, { pointerId: 2 })
    fireEvent.pointerMove(window, { clientX: 200, pointerId: 1 })
    expect(seek.getAttribute('aria-valuenow')).toBe('50')
    expect(player().seekToProgress).not.toHaveBeenCalled()
    fireEvent.pointerUp(window, { clientX: 200, pointerId: 1 })
    expect(player().seekToProgress).toHaveBeenCalledTimes(1)
    expect(player().seekToProgress).toHaveBeenLastCalledWith(0.5)
  })

  it('터치로 끌다 취소되면(스크롤로 넘어감) 옮기지 않고 누르기 전 자리로 돌아간다. 오른쪽 단추는 끌기가 아니다', async () => {
    await separated()
    const seek = screen.getByRole('slider', { name: '재생 위치' })
    vi.spyOn(seek, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 200 } as DOMRect)
    act(() => player().progressCb!(0.1, 20))
    fireEvent.pointerDown(seek, { clientX: 250, pointerType: 'touch' })
    expect(seek.getAttribute('aria-valuenow')).toBe('75')
    fireEvent.pointerCancel(window)
    expect(seek.getAttribute('aria-valuenow')).toBe('10')
    expect(player().seekToProgress).not.toHaveBeenCalled()
    // 취소 뒤에는 다시 플레이어의 진행을 따른다
    act(() => player().progressCb!(0.2, 40))
    expect(seek.getAttribute('aria-valuenow')).toBe('20')

    fireEvent.pointerDown(seek, { clientX: 250, button: 2 })
    expect(seek.getAttribute('aria-valuenow')).toBe('20')
  })

  it('템포 → setTempo(배속), 음정 → setPitch(반음), 볼륨 → setMasterVolume(0~1). 값이 이름 옆에 보인다', async () => {
    await separated()
    const range = (name: string) => screen.getByRole('slider', { name }) as HTMLInputElement
    expect([range('템포').min, range('템포').max, range('템포').step]).toEqual(['0.5', '2', '0.05'])
    expect([range('음정').min, range('음정').max, range('음정').step]).toEqual(['-12', '12', '1'])
    expect([range('볼륨').min, range('볼륨').max, range('볼륨').step]).toEqual(['0', '100', '1'])
    expect([range('템포'), range('음정'), range('볼륨')].map((r) => r.getAttribute('aria-valuetext'))).toEqual(['1.00x', '0 반음', '100%'])

    slide('템포', 1.25)
    expect(player().setTempo).toHaveBeenCalledWith(1.25)
    expect(range('템포').getAttribute('aria-valuetext')).toBe('1.25x')

    slide('음정', -3)
    expect(player().setPitch).toHaveBeenCalledWith(-3)
    expect(range('음정').getAttribute('aria-valuetext')).toBe('-3 반음')
    slide('음정', 2)
    expect(player().setPitch).toHaveBeenLastCalledWith(2)
    expect(range('음정').getAttribute('aria-valuetext')).toBe('+2 반음')

    slide('볼륨', 40)
    expect(player().setMasterVolume).toHaveBeenCalledWith(0.4)
    expect(range('볼륨').getAttribute('aria-valuetext')).toBe('40%')
  })
})

describe('분리 기록', () => {
  const toggle = () => screen.getByRole('button', { name: /이전 분리 결과 보기|히스토리 닫기|불러오는 중/ })
  const panel = () => screen.findByRole('region', { name: '분리 히스토리' })
  const rows = async () => within(await panel()).findAllByRole('listitem')

  it('로그인하지 않으면 기록 버튼이 없고 조회하지 않는다', () => {
    renderRoom()
    expect(screen.queryByRole('button', { name: '이전 분리 결과 보기' })).toBeNull()
    expect(api.fetchStemHistory).not.toHaveBeenCalled()
  })

  it('열면 내 기록을 조회해 이름·날짜·만료일을 보이고, 닫으면 사라진다', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation(), separation({ id: 's2', original_filename: '봄날 (1).mp3', expires_at: '2026-12-28T08:00:00.000Z' })])
    renderRoom()
    expect(api.fetchStemHistory).not.toHaveBeenCalled() // 열기 전에는 조회하지 않는다
    fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    const items = await rows()
    expect(api.fetchStemHistory).toHaveBeenCalledTimes(1)
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^봄날\.mp32026년 11월 1일만료: 2999년 1월 1일/),
      expect.stringMatching(/^봄날 \(1\)\.mp32026년 11월 1일만료: 2026년 12월 28일/),
    ])
    fireEvent.click(screen.getByRole('button', { name: '히스토리 닫기' }))
    expect(screen.queryByRole('region', { name: '분리 히스토리' })).toBeNull()
  })

  it('조회 중·실패(빈 목록이 아니라 오류)·빈 목록, 새로고침은 다시 조회한다', async () => {
    auth.user = { id: 'u1' }
    let fail!: (reason: Error) => void
    api.fetchStemHistory.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    renderRoom()
    fireEvent.click(toggle())
    const history = await panel()
    expect(within(history).getByRole('status').textContent).toBe('분리 기록을 불러오는 중...')
    expect(within(history).getByRole('button', { name: '새로고침' })).toHaveProperty('disabled', true)

    await act(async () => fail(new Error('net')))
    expect((await within(history).findByRole('alert')).textContent).toBe('분리 기록을 불러오지 못했습니다. 인터넷 연결을 확인하고 [새로고침]을 눌러 주세요.')
    expect(within(history).queryByText('저장된 분리 결과가 없습니다.')).toBeNull()

    api.fetchStemHistory.mockResolvedValueOnce([])
    fireEvent.click(within(history).getByRole('button', { name: '새로고침' }))
    expect(await within(history).findByText('저장된 분리 결과가 없습니다.')).toBeTruthy()
    expect(api.fetchStemHistory).toHaveBeenCalledTimes(2)
  })

  it('불러오기 → 플레이어를 새로 만들고 그 기록의 스템 주소(없는 세션은 빼고)를 올린다. 기록은 닫히고, 다시 열면 불러온 줄이 표시된다', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation(), separation({ id: 's2', original_filename: '다른곡.mp3' })])
    renderRoom()
    fireEvent.click(toggle())
    const first = players[0]
    fireEvent.click(within((await rows())[0]).getByRole('button', { name: '불러오기' }))

    await screen.findByRole('region', { name: '세션 선택' })
    expect(first.stop).toHaveBeenCalled()
    expect(first.dispose).toHaveBeenCalled()
    expect(players).toHaveLength(2)
    expect(player().loadStems).toHaveBeenCalledTimes(1)
    // 주소가 없는 세션은 키째로 빠진다(toStrictEqual — undefined 값도 다르게 본다)
    expect(player().loadStems.mock.calls[0][0]).toStrictEqual({ vocals: `${STORAGE}/h/vocals.ogg`, guitar: `${STORAGE}/h/guitar.ogg` })
    expect(screen.getAllByRole('switch').map((s) => s.closest('label')!.textContent)).toEqual(['보컬', '기타'])
    expect(screen.getByRole('status').textContent).toBe('"봄날.mp3" 불러오기 완료')
    expect(screen.queryByRole('region', { name: '분리 히스토리' })).toBeNull()

    fireEvent.click(toggle())
    const items = await rows()
    expect(items.map((li) => li.getAttribute('aria-current'))).toEqual(['true', null])
    expect(within(items[0]).getByText('불러옴')).toBeTruthy()
  })

  it('고른 줄의 기록을 불러온다 — 첫 줄이 아닌 줄(버튼·줄 누르기 모두)이면 그 줄의 스템 주소만 올린다 (#285 리뷰 M-2)', async () => {
    auth.user = { id: 'u1' }
    const second = separation({ id: 's2', original_filename: '다른곡.mp3', vocals_url: null, guitar_url: null, drums_url: `${STORAGE}/s2/drums.ogg`, piano_url: `${STORAGE}/s2/piano.ogg` })
    const third = separation({ id: 's3', original_filename: '셋째곡.mp3', vocals_url: null, guitar_url: null, bass_url: `${STORAGE}/s3/bass.ogg` })
    api.fetchStemHistory.mockResolvedValue([separation(), second, third])
    renderRoom()
    fireEvent.click(toggle())
    fireEvent.click(within((await rows())[1]).getByRole('button', { name: '불러오기' }))
    await screen.findByRole('region', { name: '세션 선택' })
    expect(player().loadStems.mock.calls).toStrictEqual([[{ drums: `${STORAGE}/s2/drums.ogg`, piano: `${STORAGE}/s2/piano.ogg` }]])
    expect(screen.getAllByRole('switch').map((s) => s.closest('label')!.textContent)).toEqual(['드럼', '피아노'])
    expect(screen.getByRole('status').textContent).toBe('"다른곡.mp3" 불러오기 완료')

    fireEvent.click(toggle())
    expect((await rows()).map((li) => li.getAttribute('aria-current'))).toEqual([null, 'true', null])
    fireEvent.click((await rows())[2]) // 줄 누르기
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('"셋째곡.mp3" 불러오기 완료'))
    expect(player().loadStems.mock.calls).toStrictEqual([[{ bass: `${STORAGE}/s3/bass.ogg` }]])
    fireEvent.click(toggle())
    expect((await rows()).map((li) => li.getAttribute('aria-current'))).toEqual([null, null, 'true'])
  })

  it('줄의 빈 곳을 눌러도 불러오고, 줄 안의 버튼은 한 번만 센다', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation()])
    renderRoom()
    fireEvent.click(toggle())
    fireEvent.click((await rows())[0])
    await screen.findByRole('region', { name: '세션 선택' })
    expect(player().loadStems).toHaveBeenCalledTimes(1)

    fireEvent.click(toggle())
    fireEvent.click(within((await rows())[0]).getByRole('button', { name: '불러오기' }))
    await waitFor(() => expect(players).toHaveLength(3))
    await waitFor(() => expect(player().loadStems).toHaveBeenCalledTimes(1)) // 버튼 + 줄로 두 번 불러오지 않는다
  })

  it('불러오기를 누른 그 순간(무엇도 기다리기 전)에 오디오 컨텍스트를 깨우고 스템 올리기를 시작한다 — Safari는 누르기 밖의 재개를 끝내지 않는다 (#358 리뷰 M1)', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation()])
    loading.next = () => new Promise(() => {})
    renderRoom()
    fireEvent.click(toggle())
    // 기록을 열면 소리 엔진을 미리 받는다
    expect(audio.preload).toHaveBeenCalledTimes(1)
    const load = within((await rows())[0]).getByRole('button', { name: '불러오기' })
    expect(audio.startInGesture).not.toHaveBeenCalled()

    fireEvent.click(load)
    // await 없이 본다: 둘 다 누르기 안에서 불렸고, 깨우기가 먼저다
    expect(audio.startInGesture).toHaveBeenCalledTimes(1)
    expect(player().loadStems).toHaveBeenCalledTimes(1)
    expect(audio.startInGesture.mock.invocationCallOrder[0]).toBeLessThan(player().loadStems.mock.invocationCallOrder[0])
    await screen.findByRole('status')
  })

  it('받는 동안 플레이어가 정리되면(화면·탭을 떠남) 실패로 알리지 않고 조용히 끝낸다 (#358 리뷰 L1)', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation()])
    let leave!: (reason: Error) => void
    loading.next = () => new Promise((_, reject) => (leave = reject))
    renderRoom()
    fireEvent.click(toggle())
    fireEvent.click(within((await rows())[0]).getByRole('button', { name: '불러오기' }))
    await screen.findByRole('status')

    await act(async () => leave(new PlayerDisposedError()))
    await waitFor(() => expect(toggle()).toHaveProperty('disabled', false))
    expect(noticeMessages()).toEqual([])
    expect(screen.queryByRole('region', { name: '세션 선택' })).toBeNull()
  })

  it('불러오는 동안 기록 버튼·파일 고르기가 꺼지고, 실패하면 알림창을 띄우고 진행 안내를 지운다', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation()])
    let fail!: (reason: Error) => void
    loading.next = () => new Promise((_, reject) => (fail = reject))
    renderRoom()
    fireEvent.click(toggle())
    fireEvent.click(within((await rows())[0]).getByRole('button', { name: '불러오기' }))

    expect((await screen.findByRole('status')).textContent).toBe('"봄날.mp3" 불러오는 중...')
    expect(toggle().textContent).toBe('불러오는 중...')
    expect(toggle()).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: '파일 선택' })).toHaveProperty('disabled', true)

    await act(async () => fail(new Error('decode')))
    await waitFor(() => expect(noticeMessages()).toContainEqual('분리 결과를 불러오지 못했습니다.'))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('region', { name: '세션 선택' })).toBeNull()
    expect(toggle().textContent).toBe('이전 분리 결과 보기')
    expect(toggle()).toHaveProperty('disabled', false)
  })

  it('삭제 → 묻고(취소하면 그대로), 확인하면 그 기록 id로 삭제하고 목록에서 뺀다. 실패하면 알림창', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation(), separation({ id: 's2', original_filename: '다른곡.mp3' })])
    const confirm = stubConfirm(false)
    renderRoom()
    fireEvent.click(toggle())
    const remove = async (index: number) => fireEvent.click(within((await rows())[index]).getByRole('button', { name: '삭제' }))

    await remove(0)
    await waitFor(() => expect(confirm.requests.map(r => r.title)).toEqual(['이 분리 결과를 삭제할까요?']))
    expect(confirm.requests[0].danger).toBe(true)
    expect(api.deleteStemSeparation).not.toHaveBeenCalled()

    confirm.answer = true
    api.deleteStemSeparation.mockResolvedValueOnce(false)
    await remove(0)
    await waitFor(() => expect(noticeMessages()).toContainEqual('분리 결과를 삭제하지 못했습니다.'))
    expect(await rows()).toHaveLength(2)

    api.deleteStemSeparation.mockResolvedValueOnce(true)
    await remove(0)
    await waitFor(async () => expect(await rows()).toHaveLength(1))
    expect(api.deleteStemSeparation).toHaveBeenLastCalledWith('s1')
    expect((await rows())[0].textContent).toContain('다른곡.mp3')
    // 삭제는 줄 누르기(불러오기)로 세어지지 않는다
    expect(players).toHaveLength(1)
  })

  it('로그아웃하면 기록을 닫고 버튼을 없앤다', async () => {
    auth.user = { id: 'u1' }
    api.fetchStemHistory.mockResolvedValue([separation()])
    const view = renderRoom()
    fireEvent.click(toggle())
    await rows()
    auth.user = null
    view.rerender(<MusicRoom />)
    expect(screen.queryByRole('region', { name: '분리 히스토리' })).toBeNull()
    expect(screen.queryByRole('button', { name: '이전 분리 결과 보기' })).toBeNull()
  })
})
