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
vi.mock('./MultiTrackPlayer', () => ({
  MultiTrackPlayer: class {
    kind = 'stems'
    stop = vi.fn()
    dispose = vi.fn()
    onProgress() {}
    constructor() {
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

import { Karaoke } from './Karaoke'

const tab = (name: string) => screen.getByRole('tab', { name })
const alive = () => players.filter((p) => p.dispose.mock.calls.length === 0).map((p) => p.kind)

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  players.length = 0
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

  it('화면을 떠나면 살아 있던 플레이어를 정리한다', () => {
    const view = render(<Karaoke />, { wrapper: createQueryWrapper().wrapper })
    fireEvent.click(tab('가상음악'))
    view.unmount()
    expect(alive()).toEqual([])
  })
})
