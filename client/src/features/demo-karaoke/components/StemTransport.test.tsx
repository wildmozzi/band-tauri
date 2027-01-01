// @vitest-environment jsdom
// 플레이어의 재생 위치 막대: 길이를 모르면(스템을 올리기 전·읽기 실패) Tab에 멈추지 않고 꺼져 있다, 알면 슬라이더로 Tab에 멈춘다
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { StemTransport } from './StemTransport'
import type { MusicRoomState } from '../useMusicRoom'

afterEach(cleanup)

const nothing = () => {}
const transport = (duration: number): MusicRoomState['transport'] => ({
  progressBarRef: createRef<HTMLDivElement>(),
  isPlaying: false,
  isPaused: false,
  isDragging: false,
  progress: 0,
  currentTime: 0,
  duration,
  tempo: 1,
  pitch: 0,
  masterVolume: 100,
  onPlay: async () => {},
  onPause: nothing,
  onStop: nothing,
  onSeekStart: nothing,
  onSeekKey: nothing,
  onSeekKeyEnd: nothing,
  onTempoChange: nothing,
  onPitchChange: nothing,
  onMasterVolumeChange: nothing,
})

describe('StemTransport 재생 위치', () => {
  it('길이 0: Tab에 멈추지 않고 aria-disabled', () => {
    render(<StemTransport transport={transport(0)} />)
    const seek = screen.getByRole('slider', { name: '재생 위치' })
    expect(seek.tabIndex).toBe(-1)
    expect(seek.getAttribute('aria-disabled')).toBe('true')
  })

  it('길이가 있으면 Tab에 멈추고 꺼져 있지 않다', () => {
    render(<StemTransport transport={transport(200)} />)
    const seek = screen.getByRole('slider', { name: '재생 위치' })
    expect(seek.tabIndex).toBe(0)
    expect(seek.hasAttribute('aria-disabled')).toBe(false)
  })
})
