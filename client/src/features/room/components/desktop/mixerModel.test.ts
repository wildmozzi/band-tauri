import { describe, expect, it } from 'vitest'
import type { PeerInstrument } from '../../state/roomHooks'
import { audioStatus, buildSeats, formatGainDb, formatPanSide, lossLevel, networkQuality, requestsLabel, tailPath } from './mixerModel'

const performer = (peerId: string, nickname: string): PeerInstrument => ({ peerId, nickname, instrument: 'guitar', isHost: false })

describe('buildSeats', () => {
  const others = { a: performer('a', '서연'), b: performer('b', '민재') }

  it('연주 중인 나는 맨 앞, 다른 연주자는 들어온 순서, 남는 자리는 빈자리', () => {
    const seats = buildSeats({ a: others.a, me: performer('me', '도윤'), b: others.b }, 'me', 6)
    expect(seats.map((s) => (s.kind === 'peer' ? s.peerId : s.kind))).toEqual(['me', 'a', 'b', 'empty', 'empty', 'empty'])
    expect(new Set(seats.filter((s) => s.kind === 'empty').map((s) => s.key)).size).toBe(3)
  })

  it('내가 연주자 목록에 없으면(관람 중·입장 전) 내 자리는 없다', () => {
    expect(buildSeats(others, 'me', 6).map((s) => s.kind)).toEqual(['peer', 'peer', 'empty', 'empty', 'empty', 'empty'])
    expect(buildSeats(others, null, 6).filter((s) => s.kind === 'peer')).toHaveLength(2)
  })

  it('정원이 다 차면 빈자리가 없다', () => {
    const full = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`p${i}`, performer(`p${i}`, `연주자${i}`)]))
    expect(buildSeats(full, 'p3', 6).map((s) => s.kind)).toEqual(['me', 'peer', 'peer', 'peer', 'peer', 'peer'])
  })
})

describe('음량·패닝 글자', () => {
  it('formatGainDb: 선형 배율을 dB로, 0은 −∞', () => {
    expect(formatGainDb(1)).toBe('0 dB')
    expect(formatGainDb(0.5)).toBe('−6 dB')
    expect(formatGainDb(0.708)).toBe('−3 dB')
    expect(formatGainDb(0.97)).toBe('0 dB') // −0.26dB는 반올림해 0 (−0으로 쓰지 않는다)
    expect(formatGainDb(2)).toBe('+6 dB')
    expect(formatGainDb(0)).toBe('−∞ dB')
    expect(formatGainDb(NaN)).toBe('−∞ dB')
  })

  it('formatPanSide: 가운데 / 왼 n / 오 n', () => {
    expect(formatPanSide(0)).toBe('가운데')
    expect(formatPanSide(0.004)).toBe('가운데')
    expect(formatPanSide(-0.2)).toBe('왼 20')
    expect(formatPanSide(0.3)).toBe('오 30')
    expect(formatPanSide(-1)).toBe('왼 100')
  })

  it('lossLevel / networkQuality 경계값', () => {
    expect([0.99, 1, 4.99, 5].map(lossLevel)).toEqual([null, 'warn', 'warn', 'bad'])
    expect((['excellent', 'good', 'fair', 'poor', 'unknown'] as const).map((q) => networkQuality(q).status)).toEqual([null, null, 'warn', 'bad', null])
    expect(networkQuality('poor').label).toBe('불량')
  })

  it('tailPath: 긴 경로는 끝의 두 마디만', () => {
    expect(tailPath('C:\\Users\\me\\Music\\Band Recordings')).toBe('…\\Music\\Band Recordings')
    expect(tailPath('/home/me/Music/Band Recordings')).toBe('…/Music/Band Recordings')
    expect(tailPath('D:\\Rec')).toBe('D:\\Rec')
  })

  it('requestsLabel: 요청 종류에 따라 버튼 이름', () => {
    expect(requestsLabel(2, 0)).toBe('참여 요청 2')
    expect(requestsLabel(0, 1)).toBe('악기 변경 요청 1')
    expect(requestsLabel(2, 1)).toBe('요청 3')
    expect(requestsLabel(0, 0)).toBe('참여 요청 0')
  })
})

describe('audioStatus', () => {
  const performing = { isPerforming: true, rtcStatus: 'live' as const, rtcError: null, relayError: null, peerStates: [], hasAnyPerformer: true }
  const viewing = { ...performing, isPerforming: false }

  it('연주 중: 가장 나쁜 것 하나 — 오류 > 엔진 재시작 > 연결 실패 > 재연결 > 연결 중 > 릴레이 설정 실패 > 정상', () => {
    expect(audioStatus(performing)).toEqual({ status: 'ok', text: '오디오 정상' })
    expect(audioStatus({ ...performing, relayError: '릴레이 설정 실패' })).toEqual({ status: 'warn', text: '릴레이 설정 실패' })
    expect(audioStatus({ ...performing, relayError: 'x', peerStates: ['connected', 'connecting'] }).text).toBe('연주자와 연결하는 중')
    expect(audioStatus({ ...performing, peerStates: ['connecting', 'reconnecting'] }).text).toBe('연주자와 다시 연결하는 중')
    expect(audioStatus({ ...performing, peerStates: ['reconnecting', 'failed'] })).toEqual({ status: 'bad', text: '연결되지 않은 연주자가 있어요' })
    expect(audioStatus({ ...performing, rtcStatus: 'connecting', peerStates: ['failed'] })).toEqual({ status: 'warn', text: '오디오 엔진을 다시 시작하는 중' })
    expect(audioStatus({ ...performing, rtcError: '장치를 열 수 없습니다', peerStates: ['failed'] })).toEqual({ status: 'bad', text: '장치를 열 수 없습니다' })
  })

  it('관람 중: 연주자가 없으면 점 없이 안내, 있으면 방송 수신 상태', () => {
    expect(audioStatus({ ...viewing, hasAnyPerformer: false, rtcStatus: 'idle' })).toEqual({ status: null, text: '연주가 시작되면 소리가 들려요' })
    expect(audioStatus(viewing)).toEqual({ status: 'ok', text: '합주 방송 수신 중' })
    expect(audioStatus({ ...viewing, rtcStatus: 'connecting' })).toEqual({ status: 'warn', text: '합주 방송에 연결하는 중' })
    expect(audioStatus({ ...viewing, rtcStatus: 'idle', rtcError: '방송 담당 연주자를 기다리는 중' })).toEqual({ status: 'warn', text: '방송 담당 연주자를 기다리는 중' })
    expect(audioStatus({ ...viewing, rtcStatus: 'error', rtcError: '방송을 받지 못했습니다' })).toEqual({ status: 'bad', text: '방송을 받지 못했습니다' })
    expect(audioStatus({ ...viewing, rtcStatus: 'error' }).text).toBe('합주 방송을 받지 못했습니다')
  })
})
