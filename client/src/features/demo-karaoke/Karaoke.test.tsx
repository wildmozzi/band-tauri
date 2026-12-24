// @vitest-environment jsdom
// 노래방의 탭: 한 번에 한 탭만 살아 있다 — 탭을 옮기거나 화면을 떠나면 앞 탭의 플레이어를 멈추고 정리한다
// (가려 두기만 하면 안 보이는 탭에서 소리가 계속 난다). #285 리뷰 L-1
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryWrapper } from '../../shared/test/queryWrapper'

interface FakePlayer {
  kind: 'stems' | 'midi'
  stop: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
}
const players = vi.hoisted(() => [] as FakePlayer[])
/** 켜면 음악재생 방의 플레이어를 만들 때 오류가 난다 */
const broken = vi.hoisted(() => ({ stems: false }))
vi.mock('./MultiTrackPlayer', () => ({
  MultiTrackPlayer: class {
    kind = 'stems'
    stop = vi.fn()
    dispose = vi.fn()
    onProgress() {}
    constructor() {
      if (broken.stems) throw new Error('param must be an AudioParam')
      players.push(this as unknown as FakePlayer)
    }
  },
}))
vi.mock('./MusicPlayer', () => ({
  MusicPlayer: class {
    kind = 'midi'
    stop = vi.fn()
    dispose = vi.fn()
    onProgress() {}
    constructor() {
      players.push(this as unknown as FakePlayer)
    }
  },
}))
vi.mock('./ScoreDisplay', () => ({ ScoreDisplay: () => null }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: null }) }))

import { TAB_ERROR_MESSAGE } from './components/TabErrorBoundary'
import { Karaoke } from './Karaoke'
import { AUDIO_UNSUPPORTED_MESSAGE } from './toneAudio'

const tab = (name: string) => screen.getByRole('tab', { name })
const alive = () => players.filter((p) => p.dispose.mock.calls.length === 0).map((p) => p.kind)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  players.length = 0
  broken.stems = false
})

describe('Karaoke', () => {
  it('처음에는 음악재생 방만 살아 있다(가상음악의 플레이어는 만들지 않는다)', () => {
    render(<Karaoke />, { wrapper: createQueryWrapper().wrapper })
    expect(players.map((p) => p.kind)).toEqual(['stems'])
    expect(screen.getByRole('region', { name: 'MP3 파일 업로드' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: '악보 및 플레이어' })).toBeNull()
  })

  it('탭을 옮기면 앞 탭의 화면이 사라지고 그 플레이어가 정리된다. 돌아오면 새 플레이어다', () => {
    render(<Karaoke />, { wrapper: createQueryWrapper().wrapper })
    const [stems] = players

    fireEvent.click(tab('가상음악'))
    expect(stems.dispose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('region', { name: 'MP3 파일 업로드' })).toBeNull()
    expect(screen.getByRole('region', { name: '악보 및 플레이어' })).toBeTruthy()
    expect(alive()).toEqual(['midi'])
    const midi = players[1]

    fireEvent.click(tab('음악재생 방'))
    expect(midi.dispose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('region', { name: '악보 및 플레이어' })).toBeNull()
    expect(screen.getByRole('region', { name: 'MP3 파일 업로드' })).toBeTruthy()
    expect(alive()).toEqual(['stems'])
    expect(players).toHaveLength(3)
    expect(players[2]).not.toBe(stems)
  })

  it('Web Audio가 없는 브라우저면 소리를 낼 수 없다고 먼저 알리고 화면은 그대로 그린다. 있으면 알리지 않는다', () => {
    const view = render(<Karaoke />, { wrapper: createQueryWrapper().wrapper })
    expect(screen.getByRole('status').textContent).toBe(AUDIO_UNSUPPORTED_MESSAGE)
    expect(screen.getByRole('region', { name: 'MP3 파일 업로드' })).toBeTruthy()
    view.unmount()

    vi.stubGlobal('AudioContext', class {})
    render(<Karaoke />, { wrapper: createQueryWrapper().wrapper })
    expect(screen.queryByText(AUDIO_UNSUPPORTED_MESSAGE)).toBeNull()
  })

  it('탭의 플레이어가 오류를 내도 제목·탭은 남고 그 자리에 안내한다 — 다른 탭으로 옮길 수 있고, 다시 시도하면 돌아온다 (P2-41 ①)', () => {
    broken.stems = true
    render(<Karaoke />, { wrapper: createQueryWrapper().wrapper })
    expect(screen.getByRole('heading', { level: 1, name: '노래방 (데모)' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain(TAB_ERROR_MESSAGE)
    expect(screen.queryByRole('region', { name: 'MP3 파일 업로드' })).toBeNull()

    // 다른 탭은 그대로 뜬다
    fireEvent.click(tab('가상음악'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('region', { name: '악보 및 플레이어' })).toBeTruthy()

    // 돌아오면 또 실패하고, 원인이 풀린 뒤 다시 시도하면 화면이 뜬다
    fireEvent.click(tab('음악재생 방'))
    expect(screen.getByRole('alert').textContent).toContain(TAB_ERROR_MESSAGE)
    broken.stems = false
    // 또 실패하면 누른 버튼이 새 안내로 바뀐다 — 포커스는 새 안내의 다시 시도로(body로 빠지지 않는다, #358 리뷰 L4)
    broken.stems = true
    screen.getByRole('button', { name: '다시 시도' }).focus()
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.getByRole('alert').textContent).toContain(TAB_ERROR_MESSAGE)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 시도' }))

    broken.stems = false
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }))
    expect(screen.queryByRole('alert')).toBeNull()
    const upload = screen.getByRole('region', { name: 'MP3 파일 업로드' })
    // 다시 뜬 탭 화면의 첫 조작으로 포커스가 간다
    expect(document.activeElement).not.toBe(document.body)
    expect(upload.contains(document.activeElement)).toBe(true)
  })

  it('화면을 떠나면 살아 있던 플레이어를 정리한다', () => {
    const view = render(<Karaoke />, { wrapper: createQueryWrapper().wrapper })
    fireEvent.click(tab('가상음악'))
    view.unmount()
    expect(alive()).toEqual([])
  })
})
