import { describe, expect, it } from 'vitest'
import type { BackingStats } from './engineApi'
import { backingStatusOf, engineTransportOf, followsServerPlan, parseBackingState, type BackingServerState, type BackingView } from './backingLogic'

const wire = (over: Record<string, unknown> = {}) => ({
  type: 'backing-state',
  seq: 3,
  track: { trackId: 't1', title: '곡', source: 'stems', stems: ['vocals', 'drums'], durationFrames: 1000 },
  transport: { playing: true, posFrames: 10, startUs: 5_000_000, refPeerId: 'A' },
  stemsOn: { vocals: true, drums: false },
  by: { clientId: 'A', nickname: '가', action: 'play', at: 1 },
  ready: { A: 'ready', B: 'loading', C: 'weird' },
  ...over,
})
const stats = (over: Partial<BackingStats> = {}): BackingStats => ({
  trackId: 't1', state: 'playing', playing: true, posFrames: 10, startUs: 5_000_000, refPeerId: 'A', playPosFrames: 50, durationFrames: 1000,
  synced: true, refClockUnsupported: false, syncErrorMs: 0, speedPpm: 0, speedLimited: 0, resyncs: 0, underrunFrames: 0, lateFrames: 0, memoryBytes: 1, ...over,
})

describe('parseBackingState', () => {
  it('서버 모양을 읽고 모르는 준비 값은 버린다', () => {
    expect(parseBackingState(wire())).toMatchObject({ seq: 3, track: { trackId: 't1' }, stemsOn: { vocals: true, drums: false }, ready: { A: 'ready', B: 'loading' } })
    expect(parseBackingState(wire({ track: null, transport: { playing: false, posFrames: 0, startUs: null, refPeerId: null } }))?.track).toBeNull()
  })

  it.each([
    ['seq 없음', { seq: undefined }],
    ['소수 위치', { transport: { playing: false, posFrames: 1.5 } }],
    ['기준 없는 재생', { transport: { playing: true, posFrames: 0, startUs: 1, refPeerId: null } }],
    ['시작 시각 없는 재생', { transport: { playing: true, posFrames: 0, startUs: null, refPeerId: 'A' } }],
    ['곡 길이 없음', { track: { trackId: 't', stems: [] } }],
  ])('틀린 상태는 null: %s', (_name, over) => {
    expect(parseBackingState(wire(over))).toBeNull()
  })
})

describe('엔진 계획과 비교', () => {
  const state = parseBackingState(wire()) as BackingServerState

  it('기준이 나면 엔진에는 null로 넘긴다', () => {
    expect(engineTransportOf(state.transport, 'A').refPeerId).toBeNull()
    expect(engineTransportOf(state.transport, 'B')).toEqual({ playing: true, posFrames: 10, startUs: 5_000_000, refPeerId: 'A' })
  })

  it('N1: 통계의 playing은 지금 상태라 비교하지 않는다 — 곡 끝이어도 같은 계획이다', () => {
    expect(followsServerPlan(stats({ state: 'ended', playing: false }), state, 'B')).toBe(true)
    expect(followsServerPlan(stats({ refPeerId: null }), state, 'A')).toBe(true)
    expect(followsServerPlan(stats({ startUs: 4 }), state, 'B')).toBe(false)
    expect(followsServerPlan(stats({ trackId: 'old' }), state, 'B')).toBe(false)
  })

  it('엔진이 곡 길이로 자른 위치도 같은 계획이다', () => {
    const paused = parseBackingState(wire({ transport: { playing: false, posFrames: 1000, startUs: null, refPeerId: null } })) as BackingServerState
    expect(followsServerPlan(stats({ durationFrames: 990, posFrames: 990, startUs: null, refPeerId: null }), paused, 'B')).toBe(true)
  })
})

describe('backingStatusOf', () => {
  const view = (over: Partial<BackingView> = {}): BackingView => ({
    server: parseBackingState(wire()), load: { status: 'ready', progress: 1, durationFrames: 1000 }, pending: null, upload: null, gain: { gain: 1, muted: false, stems: {} }, error: null, ...over,
  })
  const cases: [string, BackingView | null, BackingStats | null][] = [
    ['empty', null, null],
    ['empty', view({ server: null }), null],
    ['converting', view({ server: null, upload: { phase: 'converting', progress: 0.5 } }), null],
    ['uploading', view({ server: null, upload: { phase: 'uploading', progress: null } }), null],
    ['downloading', view({ load: { status: 'loading', progress: 0.2, durationFrames: null } }), null],
    ['error', view({ load: { status: 'error', progress: 0, durationFrames: null } }), null],
    ['waiting-sync', view(), stats({ synced: false })],
    ['playing', view(), stats()],
    ['ended', view(), stats({ state: 'ended', playing: false })],
    ['downloading', view(), stats({ trackId: 'old' })],
  ]
  it.each(cases)('%s', (want, v, s) => {
    expect(backingStatusOf(v, s)).toBe(want)
  })
})
