import { describe, expect, it } from 'vitest'
import type { MetronomeView } from './metronomeLogic'
import {
  NO_RESTART,
  noteEngineStarted,
  forgetHostedMetronome,
  newDeviceRestartRun,
  noteStartFailure,
  startFailureOutcome,
  enterRestart,
  stopNoticeDue,
  stopNoticeSettled,
  type RestartState,
  type StartFailure,
  type StartFailureOutcome,
} from './restartLogic'

const hosted = (over: Partial<MetronomeView> = {}): MetronomeView => ({ running: true, bpm: 100, beatsPerBar: 4, leaderId: null, planId: 1, ...over })
const owing: RestartState = { hostedMetronome: null, owesStopNotice: true }
const remembering: RestartState = { hostedMetronome: { bpm: 90, beatsPerBar: 3 }, owesStopNotice: false }

describe('startFailureOutcome — 엔진 시작 실패 뒤의 처리(표)', () => {
  // [실패, 사용자 시작, 장치 재시작 중, 같은 방, 결과]
  const table: [StartFailure, boolean, boolean, boolean, StartFailureOutcome][] = [
    // 장치 재시작 중의 엔진 오류: 방과 무관하게 이어 간다 — 오류로 보이지 않는다(#208 리뷰 L-4)
    ['engine-error', false, true, true, 'keep-restarting'],
    ['engine-error', false, true, false, 'keep-restarting'],
    // 그 밖의 재시작(ssrc·key·새 clientId)의 엔진 오류: 멈추고 서버에 알려야 한다(#208 재리뷰 L-7)
    ['engine-error', false, false, true, 'idle-unannounced'],
    ['engine-error', false, false, false, 'idle-unannounced'],
    // 사용자 시작의 엔진 오류: 아직 연주자가 아니다 — 알릴 것이 없다
    ['engine-error', true, false, true, 'idle'],
    // 시작하는 동안 정지·퇴장·재연결: 장치 재시작 중이고 같은 방이면(새 clientId뿐) 다음 시도가 새 id로 연다
    ['superseded', false, true, true, 'keep-restarting'],
    ['superseded', false, true, false, 'idle'],
    ['superseded', false, false, true, 'idle'],
    ['superseded', false, false, false, 'idle'],
    ['superseded', true, false, true, 'idle'],
    ['superseded', true, false, false, 'idle'],
    // 엔진이 잘못된 연결 정보를 돌려줌
    ['invalid-descriptor', false, true, true, 'keep-restarting'],
    ['invalid-descriptor', false, true, false, 'idle-unannounced'],
    ['invalid-descriptor', false, false, true, 'idle-unannounced'],
    ['invalid-descriptor', true, false, true, 'idle'],
  ]
  it.each(table)('%s · 사용자 시작 %s · 장치 재시작 %s · 같은 방 %s → %s', (failure, userInitiated, deviceRestart, sameRoom, outcome) => {
    expect(startFailureOutcome(failure, { userInitiated, deviceRestart, sameRoom })).toBe(outcome)
  })
})

describe('밀린 연주 중단 알림(owesStopNotice)', () => {
  it("'idle-unannounced'로 멈췄을 때만 밀린다", () => {
    expect(noteStartFailure(NO_RESTART, 'idle-unannounced')).toEqual(owing)
    expect(noteStartFailure(NO_RESTART, 'idle')).toBe(NO_RESTART)
    expect(noteStartFailure(NO_RESTART, 'keep-restarting')).toBe(NO_RESTART)
    expect(noteStartFailure(owing, 'idle')).toBe(owing) // 겹친 재시작의 조용한 실패가 앞 실패의 밀린 알림을 지우지 않는다
  })

  it('기억한 메트로놈은 건드리지 않는다', () => {
    expect(noteStartFailure(remembering, 'idle-unannounced')).toEqual({ ...remembering, owesStopNotice: true })
    expect(noteEngineStarted({ ...remembering, owesStopNotice: true })).toEqual(remembering)
    expect(stopNoticeSettled({ ...remembering, owesStopNotice: true })).toEqual(remembering)
  })

  // [밀림, 다시 열었나, idle, 장치 재시작 중, 지금 보내나]
  const table: [boolean, boolean, boolean, boolean, boolean][] = [
    [true, false, true, false, true], // 다시 열지 못해 멈춘 채다 → 알린다
    [false, false, true, false, false], // 밀린 것이 없다(사용자가 멈춤·퇴장·재연결로 버려진 시작)
    [true, false, false, false, false], // 겹친 다른 재시작이 엔진을 여는 중·이미 띄움 → 그 재시작이 잇는다
    [true, false, true, true, false], // 장치 재시작이 이어받았다 → 그쪽이 끝을 알린다
    [true, true, true, false, false], // 이 재시작은 엔진을 띄웠다
  ]
  it.each(table)('밀림 %s · 다시 열림 %s · idle %s · 장치 재시작 %s → %s', (owes, restarted, idle, deviceRestart, due) => {
    expect(stopNoticeDue({ hostedMetronome: null, owesStopNotice: owes }, { restarted, idle, deviceRestart })).toBe(due)
  })

  it('알렸거나(서버가 먼저 내렸거나) 엔진이 다시 뜨면 지운다 — 한 번만 알린다', () => {
    expect(stopNoticeSettled(owing)).toEqual(NO_RESTART)
    expect(noteEngineStarted(owing)).toEqual(NO_RESTART)
    expect(stopNoticeSettled(NO_RESTART)).toBe(NO_RESTART)
    expect(noteEngineStarted(NO_RESTART)).toBe(NO_RESTART)
  })
})

describe('enterRestart — 재시작 앞 정지와 방장 메트로놈', () => {
  it('내가 켠 메트로놈: 정지를 알리고 같은 BPM·박자·박 단위를 기억한다(PR #36 M1, P2-31)', () => {
    expect(enterRestart(NO_RESTART, hosted({ bpm: 96, beatsPerBar: 3 }))).toEqual({
      state: { hostedMetronome: { bpm: 96, beatsPerBar: 3, beatUnit: undefined }, owesStopNotice: false },
      metronomeToStop: { bpm: 96, beatsPerBar: 3, beatUnit: undefined },
    })
    expect(enterRestart(NO_RESTART, hosted({ beatUnit: 8 })).state.hostedMetronome).toEqual({ bpm: 100, beatsPerBar: 4, beatUnit: 8 })
  })

  it('정한 마디만 울리던 계획(카운트인): 그 계획(startUs·마디 수·정지 시각)을 알면 기억하고, 모르면 정지만 알린다(P2-29 후속)', () => {
    const r = enterRestart(NO_RESTART, hosted({ bars: 2 }))
    expect(r.metronomeToStop).toMatchObject({ bpm: 100, beatsPerBar: 4 })
    expect(r.state).toBe(NO_RESTART)
    const limited = { bars: 2, startUs: 9_000_000, endsAtMs: 5_000 }
    const k = enterRestart(NO_RESTART, hosted({ bars: 2, beatUnit: 8 }), limited)
    expect(k.metronomeToStop).toEqual({ bpm: 100, beatsPerBar: 4, beatUnit: 8 })
    expect(k.state.hostedMetronome).toEqual({ bpm: 100, beatsPerBar: 4, beatUnit: 8, limited })
    // 다른 계획의 기억(마디 수가 다름)은 쓰지 않는다
    expect(enterRestart(NO_RESTART, hosted({ bars: 3 }), limited).state).toBe(NO_RESTART)
    // 계속 울리는 계획에는 붙이지 않는다
    expect(enterRestart(NO_RESTART, hosted(), limited).state.hostedMetronome).toEqual({ bpm: 100, beatsPerBar: 4, beatUnit: undefined })
  })

  it('따르는 중·꺼짐·없음: 알리지도 기억하지도 않고, 앞서 기억한 것은 그대로 둔다', () => {
    for (const m of [hosted({ leaderId: 'host' }), hosted({ running: false }), null, undefined]) {
      expect(enterRestart(NO_RESTART, m)).toEqual({ state: NO_RESTART, metronomeToStop: null })
      expect(enterRestart(remembering, m).state).toBe(remembering)
    }
  })

  it('밀린 알림은 건드리지 않는다', () => {
    expect(enterRestart(owing, hosted()).state.owesStopNotice).toBe(true)
  })

  it('forgetHostedMetronome: 기억만 버린다(#208 리뷰 L-2)', () => {
    expect(forgetHostedMetronome(remembering)).toEqual(NO_RESTART)
    expect(forgetHostedMetronome({ ...remembering, owesStopNotice: true })).toEqual(owing)
    expect(forgetHostedMetronome(NO_RESTART)).toBe(NO_RESTART)
  })
})

describe('DeviceRestartRun — 장치 재시작 한 번', () => {
  it('재시작마다 새 객체이고 실패 사유는 비어서 시작한다(옛 사유가 넘어가지 않는다)', () => {
    const a = newDeviceRestartRun('device-reset')
    a.lastError = '열리지 않음'
    const b = newDeviceRestartRun('device-reset')
    expect(b).toEqual({ reason: 'device-reset', lastError: null })
    expect(b).not.toBe(a)
    expect(newDeviceRestartRun('device-lost').reason).toBe('device-lost')
  })
})
