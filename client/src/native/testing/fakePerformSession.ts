/**
 * 시험용 가짜 연주 세션(PerformSessionApi). 합주실 Provider 시험들(RoomProvider·reconnect·reconnectUx)이 같이 쓴다.
 * 형식이 PerformSessionApi를 그대로 만족해야 하므로, 세션 API가 바뀌면 여기서 컴파일 오류가 난다(시험마다 손으로 복사하고
 * `as unknown as`로 검사를 피하던 것을 대신함, #308 M6).
 *
 * 모든 명령은 아무것도 하지 않는다(연주 시작은 false, 메트로놈 설정은 성공). 상태는 `set(patch)`로 바꾸고 구독자에게 알린다.
 * 시험 파일의 vi.hoisted 안에서 동적 import로 불러 쓰므로 실행 시점 import 없이 형식만 가져온다.
 */
import type { PerformSessionApi } from '../idleSession'
import type { PerformState } from '../performSession'

/**
 * `set`에 넘기는 상태 조각. 키 이름은 PerformState로 검사하고(오타·사라진 필드는 컴파일 오류), 값은 시험이 필요한 필드만
 * 채운 통계(`stats: { peers, inputLevel }` 등)를 넣을 수 있게 느슨하게 둔다.
 */
export type FakePerformStatePatch = { [K in keyof PerformState]?: unknown }

export type FakePerformSession = PerformSessionApi & {
  /** 상태를 바꾸고 구독자에게 알린다 */
  set(patch: FakePerformStatePatch): void
}

export const FAKE_PERFORM_IDLE_STATE: PerformState = {
  phase: 'idle', instrument: null, sessionId: null, error: null, stats: null, inputMuted: false, relayError: null, metronome: null,
}

export function createFakePerformSession(initial: Partial<PerformState> = {}): FakePerformSession {
  const listeners = new Set<(s: PerformState) => void>()
  let state: PerformState = { ...FAKE_PERFORM_IDLE_STATE, ...initial }
  return {
    backing: null,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(patch) {
      state = { ...state, ...(patch as Partial<PerformState>) }
      listeners.forEach((l) => l(state))
    },
    start: async () => false,
    stop: async () => {},
    updateInstrument: () => {},
    clearError: () => {},
    handleSignal: () => false,
    performerAppeared: () => {},
    peerGone: () => {},
    connectionLost: () => {},
    welcome: async () => {},
    setPeerGain: () => {},
    setInputMuted: () => {},
    setMonitor: () => {},
    setMasterGain: () => {},
    setHostMetronome: async () => true,
    setHostMetronomePlan: async () => ({ planId: null, sinceIssuedMs: 0, startUs: null }),
    pollStats: async () => {},
    dispose: () => {},
  }
}
