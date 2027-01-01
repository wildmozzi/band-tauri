/**
 * 관람자 브릿지 (설계 6절).
 *
 * 방송 담당 연주자의 앱만:
 *   engine_subscribe_mix (20ms, 48kHz stereo f32 인터리브)
 *     → AudioWorklet 링버퍼 → MediaStreamAudioDestinationNode
 *     → 관람자별 RTCPeerConnection(sendonly)
 *   engine_subscribe_mix의 onLevels (100ms, 연주자별 레벨 — P2-32)
 *     → levelFrameSender(틀 만들기) → MixBroadcaster.pushLevels → 관람자별 데이터 채널 'levels'
 *
 * - createMixRing: 링버퍼 로직(순수). 워크릿 안에 그대로 넣어 쓰고, 테스트에서도 같은 코드를 쓴다.
 * - MixSource: 믹스 구독 + 오디오 그래프. acquire()가 주는 lease로 참조를 센다(방송과 녹음이 공유).
 *   엔진이 정지하면 invalidate()로 구독을 끊고, 다음 acquire에서 새로 구독한다.
 * - MixBroadcaster: 관람자 PC 관리. offer는 방송 담당만 보낸다(Glare 없음).
 */
// 세 부분은 서로 독립이라 파일을 나눴다(#308 L5): 링버퍼·워크릿(mixRing) → 믹스 소스(mixSource) → 관람자 PC(mixBroadcaster).
// 이 파일은 다시 내보내기만 한다(지연 묶음 nativeRuntime과 시험의 import 경로).
export {
  buildWorkletSource,
  createMixRing,
  RING_CAPACITY_FRAMES,
  RING_DRIFT_FRAMES,
  RING_HIGH_WATER_FRAMES,
  RING_PREBUFFER_FRAMES,
  type MixRing,
} from './mixRing'
export {
  defaultMixSourceDeps,
  MixSource,
  MixSourceReleasedError,
  MixSubscribeError,
  RECONCILE_AFTER_MISMATCHES,
  RESUBSCRIBE_BACKOFF_MAX_MS,
  RESUBSCRIBE_BACKOFF_MS,
  SUBSCRIBE_TIMEOUT_MS,
  UNSUBSCRIBE_TIMEOUT_MS,
  type MixGraph,
  type MixLease,
  type MixSourceDeps,
  type MixTapView,
} from './mixSource'
export { levelFrameSender, LEVELS_HINT_MS, LEVELS_MAX_BUFFERED_BYTES, MixBroadcaster, type MixBroadcasterOptions, type PeerConnectionLike } from './mixBroadcaster'
