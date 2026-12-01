import { describe, expect, it } from 'vitest'
import {
  formatDuration,
  formatPan,
  instrumentInfo,
  instrumentUsage,
  levelClass,
  performerName,
  recordingExtension,
  recordingFilename,
  recordingFormatLabel,
  recordingTimeLabel,
} from './roomDetailModel'
import { bubblePositionFor } from './hooks/useBubblePositions'
import { startsWithoutApproval } from './hooks/usePerformControls'
import { settingsSaveErrorMessage } from './hooks/useRoomSettingsForm'

describe('roomDetailModel', () => {
  it('levelClass / formatPan 경계값', () => {
    expect([50, 51, 80, 81].map(levelClass)).toEqual(['', 'mid', 'mid', 'high'])
    expect(formatPan(-0.5)).toBe('L50')
    expect(formatPan(0.3)).toBe('R30')
    expect(formatPan(0)).toBe('C')
  })

  it('녹음 표시: 시간, 형식, 확장자, 파일명', () => {
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(0)).toBe('0:00')
    const ts = new Date(2026, 0, 2, 3, 4).getTime()
    expect(recordingTimeLabel(ts)).toBe('03:04')
    expect(recordingFormatLabel('audio/webm;codecs=opus')).toBe('WebM')
    expect(recordingFormatLabel('audio/mp4')).toBe('M4A')
    expect(recordingFormatLabel('audio/wav')).toBe('Audio')
    expect(recordingExtension('audio/mpeg')).toBe('mp3')
    expect(recordingExtension('audio/wav')).toBe('wav')
    expect(recordingExtension('audio/webm')).toBe('webm')
    expect(recordingFilename(ts, 'audio/ogg')).toBe('recording_20260102_0304.ogg')
  })

  it('instrumentUsage / instrumentInfo / performerName', () => {
    const peers = { a: { instrument: 'guitar' }, b: { instrument: 'guitar' }, c: { instrument: 'drums' } }
    expect(instrumentUsage(peers, 'guitar')).toBe(2)
    expect(instrumentUsage(peers, 'vocal')).toBe(0)
    expect(instrumentInfo('drums')).toEqual({ icon: '🥁', name: '드럼' })
    expect(instrumentInfo('kazoo')).toEqual({ icon: '🎵', name: 'kazoo' })
    expect(performerName('', 'abcdef')).toBe('연주자 abcd')
    expect(performerName('닉', 'abcdef')).toBe('닉')
  })

  it('훅의 순수 부분: 말풍선 위치, 승인 필요 여부, 저장 실패 문구', () => {
    expect(bubblePositionFor({ top: 100, height: 40, right: 300 })).toEqual({ top: 120, left: 308 })
    expect(startsWithoutApproval(true, false)).toBe(true)
    expect(startsWithoutApproval(false, true)).toBe(true)
    expect(startsWithoutApproval(false, false)).toBe(false)
    expect(startsWithoutApproval(undefined, false)).toBe(false)
    expect(settingsSaveErrorMessage(new Error('x'))).toBe('설정 저장에 실패했습니다: x')
    expect(settingsSaveErrorMessage('?')).toBe('설정 저장에 실패했습니다.')
  })
})
