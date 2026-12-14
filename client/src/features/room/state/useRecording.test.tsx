// @vitest-environment jsdom
// 녹음 목록의 "내려받음" 표시 (P2-34 ③): 로그아웃 확인은 이 표시가 없는 녹음만 센다
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { initialRoomState, RoomSessionStore } from './roomSessionStore'
import { useRecording, type Recording } from './useRecording'

const rec = (id: string): Recording => ({ id, blob: new Blob(), url: `blob:${id}`, timestamp: 0, duration: 1, mimeType: 'audio/webm' })

describe('useRecording.markDownloaded', () => {
  it('그 녹음에만 표시를 붙이고, 이미 붙었거나 없는 id면 목록을 바꾸지 않는다', () => {
    const store = new RoomSessionStore(initialRoomState())
    store.patch('recording', { recordings: [rec('a'), rec('b')] })
    const { result } = renderHook(() => useRecording(async () => null, store))
    act(() => result.current.markDownloaded('a'))
    const after = store.getSnapshot().recording.recordings
    expect(after.map((r) => !!r.downloaded)).toEqual([true, false])
    act(() => result.current.markDownloaded('a'))
    act(() => result.current.markDownloaded('zz'))
    expect(store.getSnapshot().recording.recordings).toBe(after)
  })
})

/** 가짜 MediaRecorder — stop()의 onstop은 실제처럼 나중에 온다 */
class FakeRecorder {
  static last: FakeRecorder | null = null
  static isTypeSupported = () => true
  state: 'recording' | 'inactive' = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  constructor() { FakeRecorder.last = this }
  start() { this.state = 'recording' }
  stop() { this.state = 'inactive' }
  /** 브라우저가 늦게 보내는 마지막 데이터와 stop 이벤트 */
  finish() {
    this.ondataavailable?.({ data: new Blob(['x']) })
    this.onstop?.()
  }
}

describe('useRecording.discardAll (로그아웃·계정 전환, #293 리뷰 M-1·L-1)', () => {
  const original = { MediaRecorder: globalThis.MediaRecorder, create: URL.createObjectURL, revoke: URL.revokeObjectURL }
  afterEach(() => {
    globalThis.MediaRecorder = original.MediaRecorder
    URL.createObjectURL = original.create
    URL.revokeObjectURL = original.revoke
  })

  it('목록을 비우고 URL을 놓으며, 녹음 중이면 멈추고 소스를 놓고 늦게 온 그 녹음은 버린다', async () => {
    globalThis.MediaRecorder = FakeRecorder as unknown as typeof MediaRecorder
    URL.createObjectURL = vi.fn(() => 'blob:new')
    const revoke = vi.fn()
    URL.revokeObjectURL = revoke
    const release = vi.fn()
    const stream = { getAudioTracks: () => [{}] } as unknown as MediaStream
    const store = new RoomSessionStore(initialRoomState())
    store.patch('recording', { recordings: [rec('a')] })
    const { result } = renderHook(() => useRecording(async () => ({ stream, release }), store))
    await act(() => result.current.startRecording())
    expect(store.getSnapshot().recording.isRecording).toBe(true)
    const recorder = FakeRecorder.last!

    act(() => result.current.discardAll())
    expect(recorder.state).toBe('inactive')
    expect(store.getSnapshot().recording).toMatchObject({ isRecording: false, recordings: [] })
    expect(revoke).toHaveBeenCalledWith('blob:a')
    act(() => recorder.finish())
    expect(release).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot().recording.recordings).toEqual([])

    // 그 뒤의 새 녹음은 평소대로 목록에 들어간다
    await act(() => result.current.startRecording())
    act(() => result.current.stopRecording())
    act(() => FakeRecorder.last!.finish())
    expect(store.getSnapshot().recording.recordings.map((r) => r.url)).toEqual(['blob:new'])
  })
})