// @vitest-environment jsdom
// 녹음 목록의 "내려받음" 표시 (P2-34 ③): 로그아웃 확인은 이 표시가 없는 녹음만 센다
import { act } from 'react'
import { describe, expect, it } from 'vitest'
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
