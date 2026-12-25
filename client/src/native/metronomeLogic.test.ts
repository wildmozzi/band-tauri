import { describe, expect, it } from 'vitest'
import {
  COUNT_IN_RECORD_LEAD_MS,
  countInAlignBeat,
  countInSongStartSec,
  METRONOME_START_LEAD_MS,
  clampBars,
  clampBeatUnit,
  clampBeats,
  clampBpm,
  followConfig,
  countInRecordDelayMs,
  metronomeEndDelayMs,
  metronomeErrorFromCode,
  parseMetronomeSignal,
  stoppedConfig,
} from './metronomeLogic'
import { beatLevels, meterLabel } from './metronomeMeter'
import {
  DEFAULT_METRONOME_VOLUME,
  loadMetronomeGain,
  loadMetronomeSound,
  metronomeGainKey,
  metronomeSoundKey,
  saveMetronomeGain,
  saveMetronomeSound,
} from './metronomePrefs'

describe('metronomeLogic', () => {
  const state = { running: true, bpm: 90, beatsPerBar: 4, startUs: 12 }

  it('메시지 검증', () => {
    expect(parseMetronomeSignal({ type: 'metronome', from: 'h', state })).toEqual({ from: 'h', state })
    expect(parseMetronomeSignal({ type: 'metronome', state })).toBeNull()
    expect(parseMetronomeSignal({ type: 'metronome', from: 'h', state: { ...state, bpm: 301 } })).toBeNull()
    expect(parseMetronomeSignal({ type: 'metronome', from: 'h', state: { ...state, beatsPerBar: 2.5 } })).toBeNull()
    expect(parseMetronomeSignal({ type: 'metronome', from: 'h', state: { ...state, startUs: -1 } })).toBeNull()
    expect(parseMetronomeSignal({ type: 'metronome', from: 'h', state: [] })).toBeNull()
    expect(parseMetronomeSignal({ type: 'chat', from: 'h', state })).toBeNull()
  })

  it('범위 고정과 엔진 설정', () => {
    expect(clampBpm(10)).toBe(20)
    expect(clampBpm(Number.NaN)).toBe(120)
    expect(clampBpm(140.6)).toBe(141)
    expect(clampBeats(40)).toBe(16)
    expect(clampBeats(0)).toBe(1)
    expect(followConfig('h', state)).toEqual({ ...state, refPeerId: 'h' })
    expect(stoppedConfig(500, 3)).toEqual({ running: false, bpm: 300, beatsPerBar: 3 })
  })

  it('마디 수 제한(P2-29): bars는 선택 — 없으면 옛 모양 그대로, 범위 밖이면 버린다', () => {
    const limited = { ...state, bars: 2 }
    expect(parseMetronomeSignal({ type: 'metronome', from: 'h', state: limited })).toEqual({ from: 'h', state: limited })
    // 옛 방장·옛 서버: bars 없음(null 포함) → 결과에도 없다
    expect(parseMetronomeSignal({ type: 'metronome', from: 'h', state: { ...state, bars: null } })).toEqual({ from: 'h', state })
    for (const bars of [0, -1, 1.5, 1000, '2', true]) {
      expect(parseMetronomeSignal({ type: 'metronome', from: 'h', state: { ...state, bars } })).toBeNull()
    }
    expect(followConfig('h', limited)).toEqual({ ...limited, refPeerId: 'h' })
    expect('bars' in followConfig('h', state)).toBe(false)
    expect(clampBars(0)).toBe(1)
    expect(clampBars(5000)).toBe(999)
    expect(clampBars(Number.NaN)).toBe(1)
    expect(clampBars(2.4)).toBe(2)
  })

  it('끝 알림·카운트인 뒤 녹음 시작 시각(엔진 시작 여유 1초 기준)', () => {
    expect(METRONOME_START_LEAD_MS).toBe(1000)
    // 120BPM 4/4 2마디 = 8박(500ms 간격): 마지막 박(3500ms)에서 반 박 뒤
    expect(metronomeEndDelayMs(120, 4, 2)).toBe(1000 + 3500 + 250)
    // 카운트인 정렬(P2-29 후속): 파일은 카운트인 마지막 마디 첫 박에서 시작 — 녹음은 그 박보다 명령 여유(400ms)만큼 먼저
    expect(COUNT_IN_RECORD_LEAD_MS).toBe(400)
    expect(countInAlignBeat(4, 1)).toBe(0)
    expect(countInAlignBeat(3, 2)).toBe(3)
    expect(countInAlignBeat(7, 4)).toBe(21)
    expect(countInAlignBeat(4, 0)).toBe(0)
    expect(countInRecordDelayMs(120, 4, 1)).toBe(1000 - 400)
    expect(countInRecordDelayMs(120, 3, 2)).toBe(1000 + 3 * 500 - 400)
    expect(countInRecordDelayMs(300, 4, 4)).toBe(1000 + 12 * 200 - 400)
    // 노래 첫 박 = 파일 첫 샘플에서 한 마디 뒤
    expect(countInSongStartSec(120, 4)).toBe(2)
    expect(countInSongStartSec(90, 3)).toBe(2)
    // 범위 밖 값은 고정해서 쓴다
    expect(metronomeEndDelayMs(120, 4, 0)).toBe(metronomeEndDelayMs(120, 4, 1))
  })

  it('에러 코드', () => {
    expect(metronomeErrorFromCode('metronome-host-only')).toContain('방장')
    expect(metronomeErrorFromCode('metronome-invalid', '서버 문구')).toBe('서버 문구')
    expect(metronomeErrorFromCode('other')).toBeNull()
  })
})

describe('클릭 볼륨·뮤트 영속 (PR #36 L5)', () => {
  const memStorage = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
  }

  it('사용자별로 저장하고 다시 읽는다', () => {
    const s = memStorage()
    expect(loadMetronomeGain(s, 'u1')).toEqual({ volume: DEFAULT_METRONOME_VOLUME, muted: false })
    expect(saveMetronomeGain(s, 'u1', { volume: 0.3, muted: true })).toBe(true)
    expect(loadMetronomeGain(s, 'u1')).toEqual({ volume: 0.3, muted: true })
    expect(loadMetronomeGain(s, 'u2')).toEqual({ volume: DEFAULT_METRONOME_VOLUME, muted: false })
    saveMetronomeGain(s, null, { volume: 0.5, muted: false })
    expect(s.m.has(metronomeGainKey(null))).toBe(true)
    expect(metronomeGainKey(undefined)).toBe(metronomeGainKey(null))
  })

  it('범위 밖·깨진 값은 기본값/범위로 고친다', () => {
    const s = memStorage()
    s.setItem(metronomeGainKey('u'), JSON.stringify({ volume: 7, muted: 'yes' }))
    expect(loadMetronomeGain(s, 'u')).toEqual({ volume: 1, muted: false })
    s.setItem(metronomeGainKey('u'), '{not json')
    expect(loadMetronomeGain(s, 'u')).toEqual({ volume: DEFAULT_METRONOME_VOLUME, muted: false })
    s.setItem(metronomeGainKey('u'), JSON.stringify([1]))
    expect(loadMetronomeGain(s, 'u').volume).toBe(DEFAULT_METRONOME_VOLUME)
    saveMetronomeGain(s, 'u', { volume: -1, muted: false })
    expect(loadMetronomeGain(s, 'u').volume).toBe(0)
  })

  it('저장소가 없거나 막혀도 동작한다', () => {
    expect(loadMetronomeGain(null, 'u')).toEqual({ volume: DEFAULT_METRONOME_VOLUME, muted: false })
    expect(saveMetronomeGain(null, 'u', { volume: 0.2, muted: false })).toBe(false)
    const broken = {
      getItem: () => { throw new Error('SecurityError') },
      setItem: () => { throw new Error('QuotaExceededError') },
    }
    expect(loadMetronomeGain(broken, 'u')).toEqual({ volume: DEFAULT_METRONOME_VOLUME, muted: false })
    expect(saveMetronomeGain(broken, 'u', { volume: 0.2, muted: false })).toBe(false)
  })
})

describe('박자표·클릭 소리 (P2-31)', () => {
  const memStorage = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
  }
  const signal = (state: Record<string, unknown>) =>
    parseMetronomeSignal({ type: 'metronome', from: 'H', state: { running: true, bpm: 120, beatsPerBar: 6, startUs: 1, ...state } })

  it('beatUnit: 8만 싣고, 없음·null·4는 4, 그 밖은 버린다(서버와 같다)', () => {
    expect(signal({ beatUnit: 8 })?.state.beatUnit).toBe(8)
    for (const u of [undefined, null, 4]) expect(signal({ beatUnit: u })?.state).not.toHaveProperty('beatUnit')
    for (const u of [2, 16, '8', 8.5]) expect(signal({ beatUnit: u })).toBeNull()
    expect(followConfig('H', { running: true, bpm: 120, beatsPerBar: 6, startUs: 1, beatUnit: 8 })).toEqual({
      running: true,
      bpm: 120,
      beatsPerBar: 6,
      startUs: 1,
      refPeerId: 'H',
      beatUnit: 8,
    })
    expect(followConfig('H', { running: true, bpm: 120, beatsPerBar: 4, startUs: 1 })).not.toHaveProperty('beatUnit')
    expect(clampBeatUnit(8)).toBe(8)
    expect(clampBeatUnit(3)).toBe(4)
    expect(meterLabel(12, 8)).toBe('12/8')
    expect(meterLabel(3, undefined)).toBe('3/4')
  })

  it('박마다 강조(엔진 click_level과 같은 규칙)', () => {
    const p = (b: number, u: 4 | 8) => beatLevels(b, u).join('')
    expect(p(4, 4)).toBe('2000')
    expect(p(6, 4)).toBe('200000')
    expect(p(6, 8)).toBe('200100')
    expect(p(12, 8)).toBe('200100100100')
    expect(p(9, 8)).toBe('200100100')
    expect(p(7, 8)).toBe('2010100')
    expect(p(5, 8)).toBe('20100')
    expect(p(2, 8)).toBe('20')
    expect(p(1, 8)).toBe('2')
  })

  it('클릭 소리·첫 박 강조는 사용자별로 저장하고, 깨진 값은 기본(삐, 강조 켬)', () => {
    const s = memStorage()
    expect(loadMetronomeSound(s, 'u1')).toEqual({ sound: 'beep', accent: true })
    expect(saveMetronomeSound(s, 'u1', { sound: 'rim', accent: false })).toBe(true)
    expect(loadMetronomeSound(s, 'u1')).toEqual({ sound: 'rim', accent: false })
    expect(loadMetronomeSound(s, 'u2')).toEqual({ sound: 'beep', accent: true })
    s.m.set(metronomeSoundKey('u3'), JSON.stringify({ sound: 'gong', accent: 'no' }))
    expect(loadMetronomeSound(s, 'u3')).toEqual({ sound: 'beep', accent: true })
    s.m.set(metronomeSoundKey('u4'), '{')
    expect(loadMetronomeSound(s, 'u4')).toEqual({ sound: 'beep', accent: true })
    expect(loadMetronomeSound(null, 'u1')).toEqual({ sound: 'beep', accent: true })
    expect(saveMetronomeSound(null, 'u1', { sound: 'wood', accent: true })).toBe(false)
  })
})
