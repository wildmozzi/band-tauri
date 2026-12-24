// @vitest-environment jsdom
// 가상음악: 화면의 조작이 업로드(musicApi)·변환(MusicXmlToMidi)·플레이어(MusicPlayer)·악보(ScoreDisplay)에 어떤 값으로 닿는지.
// 진짜 훅(useVirtualPlayer·useScoreUpload)과 진짜 화면(components/*)을 잇고, 바깥(서버·오디오·악보 엔진)만 가짜로 바꾼다.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakePlayer {
  progressCb: ((p: number, m: number) => void) | null
  play: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  loadMidi: ReturnType<typeof vi.fn>
  loadMidiFromObject: ReturnType<typeof vi.fn>
  setInstruments: ReturnType<typeof vi.fn>
  setTempo: ReturnType<typeof vi.fn>
}
const players = vi.hoisted(() => [] as FakePlayer[])
vi.mock('./MusicPlayer', () => ({
  MusicPlayer: class {
    progressCb: ((p: number, m: number) => void) | null = null
    play = vi.fn(async () => {})
    pause = vi.fn()
    stop = vi.fn()
    dispose = vi.fn()
    loadMidi = vi.fn(async () => {})
    loadMidiFromObject = vi.fn(async () => {})
    setInstruments = vi.fn()
    setTempo = vi.fn()
    onProgress(cb: (p: number, m: number) => void) {
      this.progressCb = cb
    }
    constructor() {
      players.push(this as unknown as FakePlayer)
    }
  },
}))

const api = vi.hoisted(() => ({ uploadMusicFile: vi.fn() }))
vi.mock('./musicApi', async (original) => ({ ...(await original<typeof import('./musicApi')>()), ...api }))

const MIDI = vi.hoisted(() => ({ name: 'converted-midi' }))
const convert = vi.hoisted(() => ({ convertMusicXmlToMidi: vi.fn(), midiToUrl: vi.fn() }))
vi.mock('./MusicXmlToMidi', () => convert)

// 악보 엔진(OSMD) 대신 받은 값을 그대로 보인다
const scoreErrors = vi.hoisted(() => [] as ((error: Error) => void)[])
vi.mock('./ScoreDisplay', () => ({
  ScoreDisplay: (props: { musicXmlUrl?: string; currentProgress?: number; currentMeasure?: number; onError?: (error: Error) => void }) => {
    if (props.onError) scoreErrors.push(props.onError)
    return <div data-testid="score" data-url={props.musicXmlUrl} data-progress={props.currentProgress} data-measure={props.currentMeasure} />
  },
}))

import { KaraokeVirtual } from './KaraokeVirtual'
import { getMusicFileUrl } from './musicApi'
import { noticeMessages, resetNotices } from '../../shared/ui/notify/testing'
import { PlayerDisposedError } from './toneAudio'

const player = () => players[players.length - 1]
const file = (name: string, size = 3) => new File([new Uint8Array(size)], name)
const pickFile = (f: File) => fireEvent.change(screen.getByLabelText('악보 파일'), { target: { files: [f] } })
const button = (name: string | RegExp) => screen.getByRole('button', { name })
/** 파일을 고르는 점선 칸 — 이름은 안의 두 줄(고르기 전: 안내·형식, 고른 뒤: 파일 이름·크기) */
const pickText = () => Array.from(screen.getByRole('button', { name: /파일 선택|MB$/ }).querySelectorAll('span')).map((el) => el.textContent)
const uploadButton = () => screen.getByRole('button', { name: /^업로드( 중\.\.\.)?$/ })
const disabledOf = (...names: string[]) => names.map((n) => (button(n) as HTMLButtonElement).disabled)

/** 파일을 올려 서버가 result로 답한 화면 */
async function uploaded(result: object, name = 'song.musicxml') {
  api.uploadMusicFile.mockResolvedValue({ success: true, ...result })
  render(<KaraokeVirtual />)
  pickFile(file(name))
  fireEvent.click(uploadButton())
  await screen.findByText('현재 파일:')
}

beforeEach(() => {
  convert.convertMusicXmlToMidi.mockResolvedValue(MIDI)
  convert.midiToUrl.mockReturnValue('blob:converted')
  resetNotices()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.restoreAllMocks()
  players.length = 0
  scoreErrors.length = 0
})

describe('파일 업로드', () => {
  it('처음: 받는 형식, 업로드는 꺼져 있고, 악보 자리에는 안내, 재생은 꺼져 있다', () => {
    render(<KaraokeVirtual />)
    expect(screen.getByLabelText('악보 파일').getAttribute('accept')).toBe('.xml,.musicxml,.midi,.mid,.pdf')
    expect(pickText()).toEqual(['클릭하여 파일 선택', 'MusicXML, MIDI, PDF'])
    expect(screen.getByText('준비 중').closest('p')?.textContent).toBe('MP3 → MIDI 자동 변환 준비 중')
    expect(uploadButton()).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: '취소' })).toBeNull()
    expect(screen.getByText('MusicXML 파일을 업로드하면 악보가 여기에 표시됩니다')).toBeTruthy()
    expect(screen.queryByTestId('score')).toBeNull()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(disabledOf('재생', '일시정지', '정지')).toEqual([true, true, true])
  })

  it('파일을 고르면 이름과 크기(MB)가 보이고, 취소하면 비운다', () => {
    render(<KaraokeVirtual />)
    pickFile(file('긴_악보.musicxml', 1_572_864))
    expect(pickText()).toEqual(['긴_악보.musicxml', '1.50 MB'])
    expect(uploadButton()).toHaveProperty('disabled', false)
    fireEvent.click(button('취소'))
    expect(pickText()).toEqual(['클릭하여 파일 선택', 'MusicXML, MIDI, PDF'])
    expect(uploadButton()).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: '취소' })).toBeNull()
  })

  it('MP3를 고르면 올리지 않고 "준비 중"을 알린다 (가짜 변환 결과 없음, #307 6번)', () => {
    render(<KaraokeVirtual />)
    pickFile(file('노래.MP3'))
    expect(screen.getByText('MP3 → MIDI 변환은 준비 중이에요.')).toBeTruthy()
    expect(pickText()).toEqual(['클릭하여 파일 선택', 'MusicXML, MIDI, PDF'])
    expect(uploadButton()).toHaveProperty('disabled', true)
    expect(api.uploadMusicFile).not.toHaveBeenCalled()
  })

  it('업로드 → 고른 파일을 올리고, 올리는 동안 버튼이 꺼지고 진행 안내가 보인다. 끝나면 서버가 준 말을 보인다', async () => {
    let finish!: (value: unknown) => void
    api.uploadMusicFile.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    render(<KaraokeVirtual />)
    const picked = file('song.mid')
    pickFile(picked)
    fireEvent.click(uploadButton())
    expect(api.uploadMusicFile).toHaveBeenCalledTimes(1)
    expect(api.uploadMusicFile.mock.calls[0][0]).toBe(picked)
    expect(screen.getByRole('status').textContent).toBe('파일 업로드 중...')
    expect(uploadButton().textContent).toBe('업로드 중...')
    expect(uploadButton()).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: '취소' })).toBeNull()

    await act(async () => finish({ success: true, fileType: 'midi', fileName: 'a.mid', originalName: 'song.mid', message: 'MIDI 파일을 올렸습니다.' }))
    expect(screen.getByRole('status').textContent).toBe('MIDI 파일을 올렸습니다.')
    expect(screen.getByText('현재 파일:').parentElement!.textContent).toBe('현재 파일:song.mid')
    expect(uploadButton()).toHaveProperty('disabled', true) // 고른 파일을 비웠다
  })

  it('서버가 거절하면 이유를 실패 안내와 알림창에 보이고, 고른 파일은 남는다', async () => {
    api.uploadMusicFile.mockResolvedValue({ success: false, error: '지원하지 않는 파일 형식입니다.' })
    render(<KaraokeVirtual />)
    pickFile(file('song.txt'))
    fireEvent.click(uploadButton())
    expect((await screen.findByRole('alert')).textContent).toBe('오류: 지원하지 않는 파일 형식입니다.')
    expect(noticeMessages()).toContainEqual('파일을 올리지 못했습니다: 지원하지 않는 파일 형식입니다.')
    expect(uploadButton()).toHaveProperty('disabled', false)
    expect(screen.queryByText('현재 파일:')).toBeNull()
  })
})

describe('올린 파일 → 악보와 플레이어', () => {
  it('MusicXML: 그 파일 주소로 악보를 그리고, MIDI로 바꿔 플레이어에 올린다. 플레이어의 진행·마디가 악보와 진행 막대로 간다', async () => {
    await uploaded({ fileType: 'xml', fileName: 'stored.musicxml', originalName: 'song.musicxml' })
    const url = getMusicFileUrl('stored.musicxml')
    expect(convert.convertMusicXmlToMidi).toHaveBeenCalledWith(url)
    await waitFor(() => expect(player().loadMidiFromObject).toHaveBeenCalledWith(MIDI))
    expect(player().loadMidi).not.toHaveBeenCalled()
    const score = screen.getByTestId('score')
    expect(score.dataset.url).toBe(url)
    expect(screen.queryByText('MusicXML 파일을 업로드하면 악보가 여기에 표시됩니다')).toBeNull()

    act(() => player().progressCb!(0.5, 7))
    expect(screen.getByTestId('score').dataset).toMatchObject({ progress: '0.5', measure: '7' })
    const bar = screen.getByRole('progressbar', { name: '재생 진행' })
    expect(bar.getAttribute('aria-valuenow')).toBe('50')
    expect(bar.style.getPropertyValue('--ui-karaoke-progress')).toBe('0.5')
    await waitFor(() => expect(disabledOf('재생')).toEqual([false]))
  })

  it('PDF도 악보로 다룬다(서버가 MusicXML로 바꿔 준다)', async () => {
    await uploaded({ fileType: 'pdf', fileName: 'converted.musicxml', originalName: 'score.pdf', warnings: ['일부 마디를 읽지 못했습니다'] }, 'score.pdf')
    expect(screen.getByTestId('score').dataset.url).toBe(getMusicFileUrl('converted.musicxml'))
    expect(convert.convertMusicXmlToMidi).toHaveBeenCalledWith(getMusicFileUrl('converted.musicxml'))
  })

  it('MusicXML 변환이 실패하면 알림창 — 악보는 보이고 재생은 꺼진 채다', async () => {
    convert.convertMusicXmlToMidi.mockRejectedValue(new Error('parse'))
    await uploaded({ fileType: 'xml', fileName: 'stored.musicxml', originalName: 'song.musicxml' })
    await waitFor(() => expect(noticeMessages()).toContainEqual('MusicXML을 변환하지 못했습니다: parse'))
    expect(screen.getByTestId('score')).toBeTruthy()
    expect(disabledOf('재생')).toEqual([true])
  })

  it('받는 동안 플레이어가 정리되면(탭·화면을 떠남) 실패로 알리지 않는다 — MusicXML·MIDI 모두 (#358 리뷰 L1)', async () => {
    const leaving = vi.spyOn(console, 'error')
    api.uploadMusicFile.mockResolvedValue({ success: true, fileType: 'xml', fileName: 'stored.musicxml', originalName: 'song.musicxml' })
    const view = render(<KaraokeVirtual />)
    player().loadMidiFromObject.mockRejectedValue(new PlayerDisposedError())
    player().loadMidi.mockRejectedValue(new PlayerDisposedError())
    pickFile(file('song.musicxml'))
    fireEvent.click(uploadButton())
    await screen.findByText('현재 파일:')
    await waitFor(() => expect(player().loadMidiFromObject).toHaveBeenCalled())

    api.uploadMusicFile.mockResolvedValue({ success: true, fileType: 'midi', fileName: 'stored.mid', originalName: 'song.mid' })
    pickFile(file('song.mid'))
    fireEvent.click(uploadButton())
    await waitFor(() => expect(player().loadMidi).toHaveBeenCalled())
    await act(async () => {})
    expect(noticeMessages()).toEqual([])
    expect(leaving).not.toHaveBeenCalled()
    view.unmount()
  })

  it('MIDI: 그 파일 주소를 플레이어에 올리고, 악보 자리에는 지원하지 않는다는 안내', async () => {
    await uploaded({ fileType: 'midi', fileName: 'stored.mid', originalName: 'song.mid' }, 'song.mid')
    expect(player().loadMidi).toHaveBeenCalledWith(getMusicFileUrl('stored.mid'))
    expect(convert.convertMusicXmlToMidi).not.toHaveBeenCalled()
    expect(screen.getByText('MIDI 파일은 악보 표시를 지원하지 않습니다')).toBeTruthy()
    expect(screen.queryByTestId('score')).toBeNull()
    expect(screen.getByRole('progressbar', { name: '재생 진행' })).toBeTruthy()
  })

  it('악보가 그리다 실패하면 알림창(악보에 넘기는 함수는 다시 그려도 같은 것이다)', async () => {
    await uploaded({ fileType: 'xml', fileName: 'stored.musicxml', originalName: 'song.musicxml' })
    act(() => player().progressCb!(0.1, 1)) // 다시 그린다
    expect(new Set(scoreErrors).size).toBe(1)
    scoreErrors[0](new Error('bad xml'))
    expect(noticeMessages()).toContainEqual('악보를 표시하지 못했습니다: bad xml')
  })
})

describe('플레이어 (재생·악기·템포)', () => {
  it('재생 → play(), 일시정지 → pause(), 정지 → stop()(진행을 처음으로). 버튼의 켜짐·꺼짐이 상태를 따른다', async () => {
    await uploaded({ fileType: 'midi', fileName: 'stored.mid', originalName: 'song.mid' }, 'song.mid')
    expect(disabledOf('재생', '일시정지', '정지')).toEqual([false, true, true])

    fireEvent.click(button('재생'))
    await waitFor(() => expect(disabledOf('재생', '일시정지', '정지')).toEqual([true, false, false]))
    expect(player().play).toHaveBeenCalledTimes(1)
    act(() => player().progressCb!(0.4, 3))

    fireEvent.click(button('일시정지'))
    expect(player().pause).toHaveBeenCalledTimes(1)
    expect(disabledOf('재생', '일시정지', '정지')).toEqual([false, true, false])

    fireEvent.click(button('정지'))
    expect(player().stop).toHaveBeenCalledTimes(1)
    expect(disabledOf('재생', '일시정지', '정지')).toEqual([false, true, true])
    expect(screen.getByRole('progressbar', { name: '재생 진행' }).getAttribute('aria-valuenow')).toBe('0')
  })

  it('아직 플레이어에 올라오지 않았는데(소리 엔진·파일을 받는 중) 재생을 누르면 "재생 중"이 되지 않고 준비 중이라고 알린다 (#358 리뷰 L2)', async () => {
    await uploaded({ fileType: 'midi', fileName: 'stored.mid', originalName: 'song.mid' }, 'song.mid')
    player().play.mockResolvedValueOnce(false)
    fireEvent.click(button('재생'))
    await waitFor(() => expect(noticeMessages()).toContainEqual('아직 재생을 준비하고 있습니다. 잠시 뒤 다시 눌러 주세요.'))
    expect(disabledOf('재생', '일시정지', '정지')).toEqual([false, true, true])

    // 다 올라온 뒤에는 재생된다
    fireEvent.click(button('재생'))
    await waitFor(() => expect(disabledOf('재생', '일시정지', '정지')).toEqual([true, false, false]))
  })

  it('재생이 실패하면 이유를 알림창에', async () => {
    await uploaded({ fileType: 'midi', fileName: 'stored.mid', originalName: 'song.mid' }, 'song.mid')
    player().play.mockRejectedValueOnce(new Error('audio blocked'))
    fireEvent.click(button('재생'))
    await waitFor(() => expect(noticeMessages()).toContainEqual('재생하지 못했습니다: audio blocked'))
    expect(disabledOf('일시정지')).toEqual([true])
  })

  it('악기(여럿) → setInstruments(고른 목록). 마지막 하나를 끄면 피아노로 돌아간다', () => {
    render(<KaraokeVirtual />)
    const group = screen.getByRole('group', { name: '악기 선택 (복수 선택 가능)' })
    const box = (name: string) => within(group).getByRole('checkbox', { name }) as HTMLInputElement
    expect([box('피아노').checked, box('기타').checked, box('드럼').checked]).toEqual([true, false, false])

    fireEvent.click(box('기타'))
    expect(player().setInstruments).toHaveBeenLastCalledWith(['piano', 'guitar'])
    fireEvent.click(box('드럼'))
    expect(player().setInstruments).toHaveBeenLastCalledWith(['piano', 'guitar', 'drum'])
    fireEvent.click(box('피아노'))
    expect(player().setInstruments).toHaveBeenLastCalledWith(['guitar', 'drum'])
    fireEvent.click(box('기타'))
    fireEvent.click(box('드럼'))
    expect(player().setInstruments).toHaveBeenLastCalledWith(['piano'])
    expect([box('피아노').checked, box('기타').checked, box('드럼').checked]).toEqual([true, false, false])
  })

  it('템포 → setTempo(BPM), 60~200', () => {
    render(<KaraokeVirtual />)
    const tempo = screen.getByRole('slider', { name: '템포' }) as HTMLInputElement
    expect([tempo.min, tempo.max, tempo.step, tempo.value]).toEqual(['60', '200', '1', '120'])
    expect(tempo.getAttribute('aria-valuetext')).toBe('120 BPM')
    fireEvent.change(tempo, { target: { value: '150' } })
    expect(player().setTempo).toHaveBeenCalledWith(150)
    expect(tempo.getAttribute('aria-valuetext')).toBe('150 BPM')
  })

  it('화면을 떠나면 플레이어를 정리한다', () => {
    const view = render(<KaraokeVirtual />)
    const mounted = player()
    view.unmount()
    expect(mounted.dispose).toHaveBeenCalled()
  })
})
