import { PA_RATE_LIMITED_NOTICE } from '../../../../native/paView'
import { describe, expect, it } from 'vitest'
import { PA_MASTER } from '../../../../native/paLogic'
import type { PeerInstrument } from '../../state/roomHooks'
import {
  PA_DISCONNECTED_TEXT,
  PA_MASTER_TARGET,
  PA_MISSING_TEXT,
  PA_OTHER_TEXT,
  buildPaSeats,
  hideListenNotice,
  listenNoticeHidden,
  paMeterScale,
  paMismatch,
  paAwayNotice,
  paFaderMax,
  paNotice,
  paSessionNotice,
  mixerPanelId,
  mixerTabId,
} from './paMixerModel'

const performer = (peerId: string, nickname: string): PeerInstrument => ({ peerId, nickname, instrument: 'guitar', isHost: false })
const ch = (gain = 1) => ({ gain, pan: 0, muted: false })

describe('buildPaSeats', () => {
  const roster = { a: performer('a', '서연'), me: performer('me', '도윤'), b: performer('b', '민재') }

  it('개인 믹서와 같은 순서(나 → 들어온 순서 → 빈자리)이고, 내 입력도 채널 하나다', () => {
    const seats = buildPaSeats(roster, 'me', { me: ch(0.5), a: ch(), b: ch() }, 6)
    expect(seats.map((s) => (s.kind === 'channel' ? s.peerId : 'empty'))).toEqual(['me', 'a', 'b', 'empty', 'empty', 'empty'])
    expect(seats[0]).toMatchObject({ kind: 'channel', isMe: true, channel: { gain: 0.5 } })
    expect(seats[1]).toMatchObject({ kind: 'channel', isMe: false })
  })

  it('서버가 아직 채널을 주지 않은 연주자는 값 없이 자리만 갖고, 연주자 목록에 없는 채널은 그리지 않는다', () => {
    const seats = buildPaSeats({ a: roster.a }, 'me', { gone: ch() }, 2)
    expect(seats).toEqual([{ kind: 'channel', peerId: 'a', info: roster.a, isMe: false, channel: null }, { kind: 'empty', key: 'empty-1' }])
  })
})

describe('paMismatch', () => {
  it('연주자가 없으면 어긋남이 아니다(방송 담당도 없다)', () => {
    expect(paMismatch({ performerCount: 0, broadcaster: null, expected: null })).toBe('none')
  })
  it('연주자가 있는데 값을 받는 앱이 없으면 missing(옛 앱·구독 거부)', () => {
    expect(paMismatch({ performerCount: 2, broadcaster: null, expected: 'a' })).toBe('missing')
  })
  it('값을 받는 앱이 내가 계산한 방송 담당과 같으면 none, 다르면 other', () => {
    expect(paMismatch({ performerCount: 2, broadcaster: 'a', expected: 'a' })).toBe('none')
    expect(paMismatch({ performerCount: 2, broadcaster: 'b', expected: 'a' })).toBe('other')
    // 내 계산이 아직 없으면(끊긴 동안 등) 다르다고 하지 않는다
    expect(paMismatch({ performerCount: 2, broadcaster: 'b', expected: null })).toBe('none')
  })
})

describe('paNotice', () => {
  it('없으면 null', () => {
    expect(paNotice({ connected: true, notice: null, mismatch: 'none' })).toBeNull()
  })
  it('가장 급한 것 하나: 끊김 > 내 조작 안내 > 방송 담당 어긋남', () => {
    expect(paNotice({ connected: false, notice: '전달 안 됨', mismatch: 'other' })).toMatchObject({ text: PA_DISCONNECTED_TEXT, dismissable: false })
    expect(paNotice({ connected: true, notice: '전달 안 됨', mismatch: 'other' })).toEqual({ tone: 'bad', text: '전달 안 됨', dismissable: true })
    expect(paNotice({ connected: true, notice: null, mismatch: 'other' })).toMatchObject({ tone: 'warn', text: PA_OTHER_TEXT })
    expect(paNotice({ connected: true, notice: null, mismatch: 'missing' })).toMatchObject({ tone: 'warn', text: PA_MISSING_TEXT, dismissable: false })
  })
})

describe('paMeterScale', () => {
  it('소스 레벨에 PA 게인을 곱한다 — 음소거면 0', () => {
    expect(paMeterScale({ gain: 0.5, pan: 0, muted: false })).toBe(0.5)
    expect(paMeterScale({ gain: 0.5, pan: 0, muted: true })).toBe(0)
  })
})

describe('전체 음량 대상', () => {
  it('세션의 열쇠(PA_MASTER)와 같은 값이다', () => {
    expect(PA_MASTER_TARGET).toBe(PA_MASTER)
  })
})

describe('듣기 전 안내 다시 보지 않기', () => {
  it('이 기기에 남는다 — 저장소가 없거나 막혀 있으면 늘 안내한다', () => {
    const data = new Map<string, string>()
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }
    expect(listenNoticeHidden(store)).toBe(false)
    hideListenNotice(store)
    expect(listenNoticeHidden(store)).toBe(true)
    expect(listenNoticeHidden(null)).toBe(false)
    const broken = {
      getItem: (): string => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(() => hideListenNotice(broken)).not.toThrow()
    expect(listenNoticeHidden(broken)).toBe(false)
  })
})

describe('세션 안내의 종류와 페이더 범위 (리뷰 L1·L5·L7)', () => {
  it('늦게 전달됨만 알림(warn), 그 밖의 세션 안내는 오류(bad)', () => {
    expect(paNotice({ connected: true, notice: PA_RATE_LIMITED_NOTICE, mismatch: 'none' })).toEqual({ tone: 'warn', text: PA_RATE_LIMITED_NOTICE, dismissable: true })
    expect(paSessionNotice('관객 PA 변경이 전달되지 않았습니다.').tone).toBe('bad')
  })
  it('내 모니터 탭의 안내: 권한을 잃은 이유는 알림, 권한자에게는 세션 안내 그대로, 없으면 null', () => {
    expect(paAwayNotice({ canControl: false, notice: null })).toBeNull()
    expect(paAwayNotice({ canControl: true, notice: null })).toBeNull()
    expect(paAwayNotice({ canControl: false, notice: '닫았습니다' })).toEqual({ tone: 'warn', text: '닫았습니다', dismissable: true })
    expect(paAwayNotice({ canControl: true, notice: '전달 안 됨' })?.tone).toBe('bad')
    expect(paAwayNotice({ canControl: true, notice: PA_RATE_LIMITED_NOTICE })?.tone).toBe('warn')
  })
  it('페이더 범위의 위 끝: 평소 1(0 dB), 1보다 큰 값이 와 있으면 그 값', () => {
    expect([paFaderMax(0), paFaderMax(1), paFaderMax(2.5)]).toEqual([1, 1, 2.5])
  })
  it('탭과 영역의 id는 kit Tabs와 같은 모양이다', () => {
    expect([mixerTabId('pa'), mixerPanelId('pa')]).toEqual(['mixer-tab-pa', 'mixer-panel-pa'])
  })
})
