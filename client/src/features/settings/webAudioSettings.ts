/**
 * 웹(데스크톱 앱이 아닌 곳)의 오디오 설정 값 — 고정값이다. 연주·장치 설정은 데스크톱 앱 전용이라 웹은 설정 본체
 * (AudioSettingsContext.tsx: 계정 설정 읽기·저장, 장치 목록, 테스트 모니터)를 그리지 않는다 — 본체와 엔진 설정 규칙(native/engineConfig)이
 * 웹 첫 화면 묶음에서 빠진다(e2e/bundle-budget). 값은 본체가 웹에서 내던 것과 같다: 앱이 아니고, 장치·테스트·저장이 없다.
 * 웹 설정 화면은 "데스크톱 앱 전용" 안내만 그리고(components/AudioSettingsView), 합주실은 웹에서 연주를 시작하지 않는다(RoomProvider).
 */
import { DEFAULT_ENGINE_CONFIG, DEFAULT_THREAD_POLICY } from '../../native/engineConfigDefaults'
import type { EngineConfig, ThreadPolicyConfig } from '../../native/engineApi'
import type { AudioSettingsContextType } from './audioSettingsHook'
import { TestStatsStore } from './testStatsStore'

/** 실행 중에는 얼리되 선언 형식은 그대로 둔다(EngineConfig의 배열·객체 필드는 readonly가 아니다 — 쓰는 쪽 형식을 바꾸지 않으려고) */
function frozen<T extends object>(value: T): T {
  return Object.freeze(value) as T
}

/** 웹 고정값의 설정 — 모든 탭이 같이 쓰는 값이라 깊게 얼린 사본을 둔다(DEFAULT_ENGINE_CONFIG를 바꾸지 못하게) */
const WEB_CONFIG = frozen<EngineConfig>({
  ...DEFAULT_ENGINE_CONFIG,
  // 펼친 배열은 number[]로 넓어진다 — 기본값과 같은 튜플 형식으로 되돌린다
  inputChannels: frozen([...DEFAULT_ENGINE_CONFIG.inputChannels] as EngineConfig['inputChannels']),
  threadPolicy: frozen<ThreadPolicyConfig>({ ...DEFAULT_THREAD_POLICY }),
})

const noop = () => {}
const noopAsync = async () => {}

export const WEB_AUDIO_SETTINGS: AudioSettingsContextType = {
  isNativeMode: false,
  devices: [],
  inputDevices: [],
  outputDevices: [],
  selectedInputDevice: null,
  config: WEB_CONFIG,
  issues: [],
  selectedPreset: null,
  updateConfig: () => false,
  applyPreset: noop,
  refreshDevices: noopAsync,
  isLoading: false,
  error: null,
  isSaving: false,
  migrated: false,
  supportedDrivers: null,
  fallbackNotice: null,
  missingDevices: { input: null, output: null },
  prepareRunConfig: async () => ({ config: WEB_CONFIG, notice: null, issues: [] }),
  engineThreadPolicy: null,
  isTesting: false,
  testStats: new TestStatsStore(),
  testError: null,
  startTest: noopAsync,
  stopTest: noopAsync,
  engineInUse: false,
  setEngineInUse: noop,
}
