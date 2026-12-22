import { describe, expect, it } from 'vitest'
import { backingHistoryOf } from './backingHistoryApi'

const row = (over: Record<string, unknown>) => ({
  id: 's1',
  original_filename: 'song.mp3',
  status: 'completed',
  created_at: '2026-12-20T10:00:00Z',
  expires_at: '2027-01-20T10:00:00Z',
  vocals_url: 'https://x/v.ogg?token=1',
  drums_url: 'https://x/d.ogg',
  bass_url: null,
  ...over,
})
const NOW = Date.parse('2026-12-23T00:00:00Z')

describe('backingHistoryOf', () => {
  it('끝난 기록만, 이름·날짜·트랙 수로', () => {
    expect(backingHistoryOf([row({}), row({ id: 's2', status: 'processing' }), row({ id: 's3', expires_at: '2026-12-01T00:00:00Z' })], NOW)).toEqual([
      { id: 's1', title: 'song.mp3', createdAt: '2026-12-20T10:00:00Z', stems: 2, usable: true },
    ])
  })

  it('예전 WAV 기록·트랙 없는 기록은 고를 수 없다고 표시한다', () => {
    const [wav, none] = backingHistoryOf([row({ vocals_url: 'https://x/v.wav?token=1' }), row({ id: 's4', vocals_url: null, drums_url: null })], NOW)
    expect(wav.usable).toBe(false)
    expect(none).toMatchObject({ stems: 0, usable: false })
  })

  it('모양이 다른 응답은 빈 목록', () => {
    expect(backingHistoryOf(undefined)).toEqual([])
    expect(backingHistoryOf([null, { id: 1 }])).toEqual([])
  })
})
