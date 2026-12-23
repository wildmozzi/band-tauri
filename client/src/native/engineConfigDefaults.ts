/**
 * EngineConfig 기본값 — engineConfig의 작은 조각. 웹 첫 화면의 오디오 설정 고정값(features/settings/webAudioSettings)이 값으로 쓴다.
 * 프리셋·검증·저장값 변환(engineConfig)은 설정 화면·엔진 시작 때만 받는 지연 묶음이라, 첫 화면 코드는 기본값을 여기서 가져간다.
 */
import type { EngineConfig, ThreadPolicyConfig } from './engineApi'

/** 지터 버퍼 프로필 기본값(균형). 0 = 저지연, 1 = 안정 */
export const JITTER_PROFILE_DEFAULT = 0.5

/**
 * 엔진 스레드 정책 기본값(P1-21 3단계, 사용자 결정 2026-11-21): 절전 끄기(HighQoS) 켬, P 코어 묶기 끔.
 * 엔진(`ThreadPolicyConfig::default()`)과 같은 값이다. 저장값이 없는 PC·옛 설정이 이 값으로 시작한다.
 */
export const DEFAULT_THREAD_POLICY: Readonly<ThreadPolicyConfig> = Object.freeze({ highQos: true, preferPCores: false })

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  inputDriver: 'wasapiShared',
  outputDriver: 'wasapiShared',
  inputDevice: null,
  outputDevice: null,
  bufferSize: 128,
  frameMs: 5,
  codec: 'opus',
  channels: 1,
  inputChannels: [0],
  jitterMinMs: 0,
  jitterMaxMs: 80,
  jitterProfile: JITTER_PROFILE_DEFAULT,
  resampleQuality: 'auto',
  threadPolicy: { ...DEFAULT_THREAD_POLICY },
}
