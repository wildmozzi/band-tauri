/**
 * 오디오 설정 컨텍스트의 모양과 읽는 훅 — 첫 화면 묶음에 실리는 작은 조각이다(웹 첫 화면 JS 예산, e2e/bundle-budget).
 * 상태·저장·테스트 모니터를 맡는 본체(AudioSettingsContext.tsx의 AudioSettingsProvider)와 엔진 설정 규칙(native/engineConfig)은
 * 지연 묶음이다: 데스크톱 앱은 첫 그리기 전에 받아 두고, 웹은 받지 않는다(AudioSettingsGate).
 * 이 파일은 엔진 설정 규칙을 값으로 import하지 않는다(타입만) — 값으로 끌어오면 그 묶음째 첫 화면에 다시 실린다.
 */
import { createContext, useContext } from 'react'
import type { DeviceInfo, DriverKind, EngineConfig, ThreadPolicyConfig } from '../../native/engineApi'
import type { ConfigIssue, EnginePresetId } from '../../native/engineConfig'
import type { TestStatsStore } from './testStatsStore'

/** 엔진 시작 직전에 쓸 이번 실행 설정(P2-27) */
export interface PreparedRun {
  /** 엔진에 넘길 설정(저장값에 폴백을 적용한 사본) */
  config: EngineConfig
  /**
   * 폴백 알림(없으면 null). 몇 번 보일지는 부르는 쪽이 정한다 — 합주실은 입장(세션)마다 한 번,
   * 테스트 모니터는 앱 실행마다 한 번(#251 리뷰 Low-5: 둘이 같은 "한 번"을 나눠 쓰지 않는다)
   */
  notice: string | null
  /** 시작을 막는 문제(첫 항목을 보인다). 빈 배열이면 시작 가능 */
  issues: ConfigIssue[]
}

export interface AudioSettingsContextType {
  isNativeMode: boolean
  devices: DeviceInfo[]
  inputDevices: DeviceInfo[]
  outputDevices: DeviceInfo[]
  selectedInputDevice: DeviceInfo | null
  config: EngineConfig
  issues: ConfigIssue[]
  selectedPreset: EnginePresetId | null
  /** 적용하면 패킷 1200B를 넘는 변경은 거부하고 false */
  updateConfig: (patch: Partial<EngineConfig>) => boolean
  applyPreset: (preset: EnginePresetId) => void
  refreshDevices: () => Promise<void>
  isLoading: boolean
  error: string | null
  isSaving: boolean
  /** 구형 설정을 변환했으면 true (안내 표시용) */
  migrated: boolean
  /** 이 빌드가 지원하는 드라이버. null = 엔진이 알려 주지 않음(옛 엔진, 모두 표시) — P2-7 */
  supportedDrivers: DriverKind[] | null
  /** 저장된 드라이버·장치를 이 PC에서 쓸 수 없어 이번 실행은 기본 장치로 시작한다는 안내(저장값은 그대로). 없으면 null */
  fallbackNotice: string | null
  /** 저장된 장치 id가 지금 장치 목록에 없는 방향(설정 화면 선택지 표시용) */
  missingDevices: { input: string | null; output: string | null }
  /**
   * 엔진 시작 직전에 부른다: 저장된 장치가 목록에 없으면 목록을 새로 받아 보고, 그래도 없으면 이번 실행만 기본 장치로.
   * 저장값(`config`)·계정·로컬 캐시는 바꾸지 않는다.
   */
  prepareRunConfig: () => Promise<PreparedRun>
  /** 지금(마지막으로) 시작한 엔진에 넘긴 스레드 정책 — 환경변수가 덮었는지 판단용(#249 리뷰 Low-1). 모르면 null */
  engineThreadPolicy: ThreadPolicyConfig | null

  // 테스트 모니터 (engine_test_start/stop)
  isTesting: boolean
  /** 테스트 모니터의 엔진 통계(0.1초마다). 자주 바뀌므로 컨텍스트 값이 아니라 구독하는 저장소로 준다(hooks/useTestStats) */
  testStats: TestStatsStore
  testError: string | null
  startTest: () => Promise<void>
  stopTest: () => Promise<void>

  /** 합주실에서 엔진 사용 중(테스트 불가) — RoomProvider가 설정 */
  engineInUse: boolean
  setEngineInUse: (inUse: boolean) => void
}

/**
 * 미리보기(dev/SettingsPreview)는 엔진 없이 이 컨텍스트에 가짜 값을 넣는다 — 그 밖에서는 AudioSettingsProvider(AudioSettingsGate)만 넣는다.
 */
export const AudioSettingsContext = createContext<AudioSettingsContextType | null>(null)

export function useAudioSettings() {
  const context = useContext(AudioSettingsContext)
  if (!context) throw new Error('useAudioSettings must be used within AudioSettingsProvider')
  return context
}
