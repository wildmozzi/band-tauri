/**
 * 네이티브 오디오 엔진 Tauri 커맨드 래퍼.
 * 계약: docs/overhaul/native-engine-design.md 4절. 타입/커맨드 이름을 바꾸려면 설계 문서부터 바꾼다.
 * 계약 타입은 engineTypes.ts에 있고 여기서 다시 내보낸다(기존 import 경로 유지).
 *
 * 웹(비Tauri) 빌드에서도 이 파일은 import만으로 에러가 나지 않는다.
 * `@tauri-apps/api/core`는 import 시점에 Tauri 전역을 건드리지 않고,
 * 모든 커맨드는 `isNativeApp()` 가드 뒤에서만 invoke 한다.
 */
import { Channel, invoke as tauriInvoke } from '@tauri-apps/api/core'
import type { ResolvedTheme, ThemePreference } from '../shared/lib/theme'
import { isNativeApp } from './engineEnv'
import type {
  DeviceInfo,
  DriverKind,
  EchoReport,
  EngineConfig,
  EngineStats,
  LocalDescriptor,
  LoopbackReport,
  MixLevels,
  MetronomeClickSound,
  MetronomeConfig,
  MetronomePlan,
  RecordFolderPick,
  PeerPa,
  RecordOptions,
  RecordStats,
  RecordSummary,
  RelayConfig,
} from './engineTypes'

export type * from './engineTypes'

// ============================================================================
// 환경 감지
// ============================================================================

// isNativeApp·engineErrorMessage·상수는 웹 첫 화면 묶음용 engineEnv.ts에 있다(여기서 다시 내보낸다)
export { engineErrorMessage, ENGINE_SAMPLE_RATE, isNativeApp, MAX_PAYLOAD_BYTES, MAX_PERFORMERS, MIX_CHUNK_MS } from './engineEnv'

/** 커맨드 호출(이름은 글자 그대로 넘긴다 — `contract_tests.rs`가 소스에서 찾아 대조한다). native 안의 래퍼 모듈만 쓴다 */
export async function invoke<T>(cmd: string, args?: Record<string, unknown> | Uint8Array, options?: { headers: Record<string, string> }): Promise<T> {
  if (!isNativeApp()) {
    throw new Error(`네이티브 엔진은 데스크톱 앱에서만 사용할 수 있습니다 (${cmd})`)
  }
  // `Uint8Array`는 raw 본문으로 간다(음원 스템·PCM 조각 — raw가 막혔을 때의 대체는 backingEngine). 머리글은 raw 본문 커맨드만 쓴다
  return options ? tauriInvoke<T>(cmd, args, options) : tauriInvoke<T>(cmd, args)
}

// ============================================================================
// 커맨드 (설계 4절 표)
// ============================================================================

export function engineListDevices(): Promise<DeviceInfo[]> {
  return invoke<DeviceInfo[]>('engine_list_devices')
}

const DRIVER_KINDS: readonly DriverKind[] = ['asio', 'wasapiShared', 'wasapiExclusive']

/**
 * 이 빌드가 지원하는 드라이버(P2-7, 설계 4절 `engine_supported_drivers`).
 * 옛 엔진(커맨드 없음)·실패·형식이 이상한 응답이면 null — 호출자는 "모두 지원"으로 본다.
 */
export async function engineSupportedDrivers(): Promise<DriverKind[] | null> {
  try {
    const list = await invoke<unknown>('engine_supported_drivers')
    if (!Array.isArray(list)) return null
    const known = list.filter((d): d is DriverKind => DRIVER_KINDS.includes(d as DriverKind))
    return known.length > 0 ? known : null
  } catch {
    return null
  }
}

export function engineStart(config: EngineConfig, peerId: string): Promise<LocalDescriptor> {
  return invoke<LocalDescriptor>('engine_start', { config, peerId })
}

export function engineStop(): Promise<null> {
  return invoke<null>('engine_stop')
}

export function engineTestStart(config: EngineConfig): Promise<null> {
  return invoke<null>('engine_test_start', { config })
}

export function engineTestStop(): Promise<null> {
  return invoke<null>('engine_test_stop')
}

/**
 * 피어 추가. `entryLeadMs`(선택): 내 입장(연주 시작) → 이 호출까지(ms) — 내가 시작할 때 이미 있던 연주자에만 주고, 뒤에 온 연주자·재추가는
 * null(모름, 0과 다르다). 엔진은 진단 타임라인에만 남긴다(결과표 GOAL 3-3 "입장 후 3초 이내 소리" = entryLeadMs + firstAudioMs). 이 호출은 엔진
 * `blocking` 큐에 들어가기 전에 재므로, 큐 대기(보통 수 ms)는 합에 없다(#250 L5). 옛 엔진은 모르는 인자를 무시한다.
 */
export function engineAddPeer(peerId: string, descriptor: LocalDescriptor, entryLeadMs?: number | null, pa?: PeerPa | null): Promise<null> {
  return invoke<null>('engine_add_peer', { peerId, descriptor, entryLeadMs: entryLeadMs ?? null, pa: pa ?? null })
}

/**
 * 릴레이 설정/토큰 갱신(서버 relay-token을 받을 때마다), null이면 해제.
 * 토큰은 engine_start가 만든 ssrc에 묶이므로 시작 인자가 아니라 별도 커맨드다(설계 4절).
 */
export function engineSetRelay(relay: RelayConfig | null): Promise<null> {
  return invoke<null>('engine_set_relay', { relay })
}

export function engineRemovePeer(peerId: string): Promise<null> {
  return invoke<null>('engine_remove_peer', { peerId })
}

/** pan: -1(왼쪽)..1(오른쪽), equal-power. 생략하면 엔진 기본(0) */
export function engineSetPeerGain(peerId: string, gain: number, muted: boolean, pan?: number): Promise<null> {
  return invoke<null>('engine_set_peer_gain', pan === undefined ? { peerId, gain, muted } : { peerId, gain, muted, pan })
}

// ── 관객 PA(관람 방송 전용 믹스, P2-30 — 설계 1.1절·4절). 개인 믹서(`engineSetPeerGain`·모니터)와 따로 둔 값이고,
//    관람 방송(`engineSubscribeMix`)과 "관객 소리 듣기"에만 쓰인다. 녹음 믹스 트랙은 개인 믹스 그대로다. ──

/**
 * 연주자 한 명의 관객 PA 값. `peerId: null` = 내 입력(엔진이 꺼져 있어도 된다, 엔진 재시작 간 유지).
 * 피어는 실행 중인 합주 엔진에서만 — 모르는 피어면 `engine-peer-unknown`(피어가 붙을 때 다시 적용한다).
 * gain 0..4(1 = 0 dB), pan -1..1(생략하면 0).
 */
export function engineSetPaGain(peerId: string | null, gain: number, muted: boolean, pan?: number): Promise<null> {
  return invoke<null>('engine_set_pa_gain', pan === undefined ? { peerId, gain, muted } : { peerId, gain, muted, pan })
}

/** 관객 PA 전체 음량(0..4, 기본 1). 엔진 재시작 간 유지 */
export function engineSetPaMaster(gain: number): Promise<null> {
  return invoke<null>('engine_set_pa_master', { gain })
}

/**
 * "관객 소리 듣기": 켜면 내 장치 출력이 관객 PA 믹스가 된다(개인 믹스·메트로놈·음원은 그동안 장치로 나가지 않는다 — 위치는 계속 진행).
 * 모니터링을 꺼 둔 사람에게도 자기 입력이 들린다(PA 믹스에 들어 있다). 전환은 짧은 크로스페이드. 관람 방송·녹음에는 영향 없음.
 */
export function engineSetPaMonitor(enabled: boolean): Promise<null> {
  return invoke<null>('engine_set_pa_monitor', { enabled })
}

/** 관객 PA 값을 모두 기본값으로(전원 0 dB·가운데·음소거 해제, 전체 0 dB)하고 "관객 소리 듣기"를 끈다. 엔진이 꺼져 있어도 된다 */
export function engineResetPa(): Promise<null> {
  return invoke<null>('engine_reset_pa')
}

/** 내 입력을 송신/모니터/믹스 구독에서 무음 처리 (레벨 미터는 계속 표시) */
export function engineSetInputMuted(muted: boolean): Promise<null> {
  return invoke<null>('engine_set_input_muted', { muted })
}

/**
 * 피어와의 안전 번호("12345 67890 ..."). 두 연주자가 같은 숫자를 보면 시그널링 서버가
 * 암호 키를 바꿔치기하지 않은 것이다(키 확인용, 표시 UI는 별도 작업).
 */
export function engineSafetyCode(peerId: string): Promise<string> {
  return invoke<string>('engine_safety_code', { peerId })
}

export function engineSetMonitor(enabled: boolean, gain: number): Promise<null> {
  return invoke<null>('engine_set_monitor', { enabled, gain })
}

/** 지터 버퍼 프로필(0 저지연 ↔ 1 안정)을 실행 중에 바꾼다. 다음 시작에는 EngineConfig.jitterProfile을 쓴다 */
export function engineSetJitterProfile(profile: number): Promise<null> {
  return invoke<null>('engine_set_jitter_profile', { profile })
}

export function engineSetMasterGain(gain: number): Promise<null> {
  return invoke<null>('engine_set_master_gain', { gain })
}

/** 공유 메트로놈 계획 적용(P2-3). 적용된 계획을 돌려준다 */
export function engineSetMetronome(metronome: MetronomeConfig): Promise<MetronomePlan> {
  return invoke<MetronomePlan>('engine_set_metronome', { metronome })
}

/** 메트로놈 클릭 볼륨(0..4)·뮤트. 로컬 전용(내 귀에만), 엔진 재시작 간 유지 */
export function engineSetMetronomeGain(gain: number, muted: boolean): Promise<null> {
  return invoke<null>('engine_set_metronome_gain', { gain, muted })
}

/** 메트로놈 클릭 소리·첫 박 강조(P2-31, 로컬 전용, 엔진 재시작 간 유지). 옛 엔진은 커맨드가 없어 실패한다(부른 쪽이 무시) */
export function engineSetMetronomeSound(sound: MetronomeClickSound, accent: boolean): Promise<null> {
  return invoke<null>('engine_set_metronome_sound', { sound, accent })
}

/**
 * 메트로놈 숨은 출력 지연 보정용 루프백 보정값(`LoopbackReport.offsetMs`, -50..200). null이면 해제.
 * 루프백 측정이 정상 판정이면 엔진이 자동으로 기억해 같은 장치 구성의 합주 엔진에도 쓴다.
 * 앱 재시작 뒤 저장해 둔 값을 다시 넣을 때 부른다. 드라이버가 출력 지연을 보고하는 장치에서는 드라이버 값이 우선이다.
 * - 엔진이 실행 중일 때(`engine_test_start`/`engine_start` 뒤)만 부를 수 있다. 엔진이 없으면 오류다.
 * - 엔진은 기억 슬롯 1개(마지막 장치 구성 + 값)만 둔다. 장치 구성 키 = 드라이버·실제 백엔드·실제로 연 장치(기본 장치면
 *   그때 고른 장치)·버퍼 크기·레이트. 앱이 저장할 때도 이 구성(장치·버퍼·레이트)별로 저장해야 한다.
 * - null은 키와 무관하게 슬롯 전체를 지운다.
 * - 다시 재서 실패(`unstable` 등)하거나 범위 밖이면 이전 값이 그대로 남는다.
 */
export function engineSetLoopbackOffset(offsetMs: number | null): Promise<null> {
  return invoke<null>('engine_set_loopback_offset', { offsetMs })
}

/** 진행 중인 `engine_stats` 호출(모든 호출자가 나눠 쓴다). */
let statsInFlight: Promise<EngineStats> | null = null

/**
 * 엔진 통계. 앞선 호출이 아직 끝나지 않았으면 새로 보내지 않고 그 응답을 함께 기다린다(#214 리뷰 L4): 커맨드는 Rust
 * blocking 풀에서 엔진 슬롯 락을 기다리므로(피어 추가·탭 join 중), 폴러 여럿(연주 세션 500ms·피어 통계 1초·테스트 모드)이
 * 응답보다 빨리 보내면 블로킹 스레드가 쌓였다. 폴러는 각자 진행 중이면 그 틱을 건너뛴다(같은 표본을 두 번 세지 않게).
 */
export function engineStats(): Promise<EngineStats> {
  if (statsInFlight) return statsInFlight
  const p = invoke<EngineStats>('engine_stats')
    .then((stats) => {
      for (const watcher of statsWatchers) watcher(stats)
      return stats
    })
    .finally(() => {
      if (statsInFlight === p) statsInFlight = null
    })
  statsInFlight = p
  return p
}

const statsWatchers = new Set<(stats: EngineStats) => void>()

/**
 * 누가 부른 것이든 `engineStats()`의 답이 올 때마다 부른다 — 따로 폴링하지 않고 이미 도는 폴링(연주 세션 500 ms 등)에 얹는다.
 * 믹스 소스가 제 구독이 엔진에 그대로 있는지 맞춰 보는 데 쓴다(mixSource). 돌려준 함수로 그만 본다. 받는 쪽은 던지지 않아야 한다
 */
export function watchEngineStats(watcher: (stats: EngineStats) => void): () => void {
  statsWatchers.add(watcher)
  return () => {
    statsWatchers.delete(watcher)
  }
}

/**
 * 믹스 구독. 엔진이 20ms마다 48kHz stereo f32 인터리브 청크를 보낸다.
 * Rust가 raw 바이트로 보내면 ArrayBuffer, JSON 배열로 보내면 number[]가 오므로 둘 다 Float32Array로 맞춘다.
 */
/**
 * 하드웨어 루프백 지연 측정. 엔진이 실행 중이어야 한다(보통 테스트 모드). 측정 동안 출력은 처프만 낸다.
 * 반복당 약 0.7초 걸린다.
 */
export function engineMeasureLoopback(runs?: number): Promise<LoopbackReport> {
  return invoke<LoopbackReport>('engine_measure_loopback', runs === undefined ? {} : { runs })
}

/** 에코 모드 동의/해제(에코하는 쪽). 그 피어가 요청 중일 때만 켤 수 있다 */
export function engineSetEchoMode(peerId: string, enabled: boolean): Promise<null> {
  return invoke<null>('engine_set_echo_mode', { peerId, enabled })
}

/** 에코 피어 측정(측정하는 쪽). 상대 동의를 waitMs(기본 30초)까지 기다린다 */
export function engineMeasureEchoPeer(peerId: string, runs?: number, waitMs?: number): Promise<EchoReport> {
  const args: Record<string, unknown> = { peerId }
  if (runs !== undefined) args.runs = runs
  if (waitMs !== undefined) args.waitMs = waitMs
  return invoke<EchoReport>('engine_measure_echo_peer', args)
}

/** 진행 중인 측정 취소 */
export function engineCancelMeasure(): Promise<null> {
  return invoke<null>('engine_cancel_measure')
}

/**
 * 믹스 구독. `onLevels`(P2-32)를 주면 연주자별 관객 PA 뒤 레벨 묶음도 100 ms마다 받는다(없으면 엔진이 레벨을 계산하지 않는다).
 * `subscriptionId`: 부르는 쪽이 정하는 이 구독의 번호(0이 아닌 정수). 같은 번호의 구독 해제(`engineUnsubscribeMix`)에서 둘 다 끝나고,
 * `EngineStats.mixTap.subscriptionId`가 엔진의 지금 구독을 이 번호로 보인다
 */
export async function engineSubscribeMix(subscriptionId: number, onChunk: (samples: Float32Array) => void, onLevels?: (levels: MixLevels) => void): Promise<void> {
  const channel = new Channel<ArrayBuffer | number[]>()
  channel.onmessage = (data) => {
    const samples = toFloat32(data)
    if (samples) onChunk(samples)
  }
  if (!onLevels) {
    await invoke<null>('engine_subscribe_mix', { subscriptionId, onChunk: channel })
    return
  }
  const levels = new Channel<MixLevels>()
  levels.onmessage = onLevels
  await invoke<null>('engine_subscribe_mix', { subscriptionId, onChunk: channel, onLevels: levels })
}

/** 그 번호의 구독이 엔진의 지금 구독일 때만 끝낸다. 이미 끝났거나 다른 구독으로 바뀌었으면 아무 일도 없다(성공으로 답한다) */
export function engineUnsubscribeMix(subscriptionId: number): Promise<null> {
  return invoke<null>('engine_unsubscribe_mix', { subscriptionId })
}

/**
 * 진단 내보내기(P2-5): 저장 대화상자를 열고 진단 zip(엔진 통계 타임라인·설정·장치·앱/OS 정보·마스킹된 로그)을 쓴다.
 * 저장한 경로, 취소하면 null.
 */
export function diagExport(): Promise<string | null> {
  return invoke<string | null>('diag_export')
}

/**
 * 테마 고르기를 앱에 알린다(P2-42 ⑥, 설계 4절 `app_set_theme`): 창 바탕색을 지금 그리는 테마(resolved)로 바꾸고, 고른 값(preference)을
 * 남겨 다음 시작 때 창을 그 색으로 만든다
 */
export function appSetTheme(preference: ThemePreference, resolved: ResolvedTheme): Promise<null> {
  return invoke<null>('app_set_theme', { preference, resolved })
}

/** 현재 녹음 저장 폴더(고르지 않았으면 기본: 음악 폴더/Band Recordings) */
export function engineRecordFolder(): Promise<string> {
  return invoke<string>('engine_record_folder')
}

/** 녹음 저장 폴더 고르기(폴더 대화상자, 선택은 앱 설정에 남는다). 취소하면 null */
export function engineRecordPickFolder(): Promise<RecordFolderPick | null> {
  return invoke<RecordFolderPick | null>('engine_record_pick_folder')
}

/** 녹음 시작(P2-4): 저장 폴더 아래 세션 폴더에 트랙별 WAV(내 입력, 피어별, 선택: 믹스) */
export function engineRecordStart(options?: RecordOptions): Promise<RecordStats> {
  return invoke<RecordStats>('engine_record_start', { options: options ?? null })
}

// 음원 함께 재생(P2-38)의 커맨드 래퍼는 데스크톱 지연 묶음에만 싣으려고 backingEngine.ts에 있다(타입은 위 "음원 함께 재생" 절)

/** 녹음 중 피어 트랙 이름 추가(peerId → 표시 이름). 녹음 중에 들어온 연주자도 닉네임 트랙이 된다 */
export function engineRecordSetTrackNames(trackNames: Record<string, string>): Promise<void> {
  return invoke<void>('engine_record_set_track_names', { trackNames })
}

/** 녹음 정지: 파일을 마무리하고 요약을 돌려준다 */
export function engineRecordStop(): Promise<RecordSummary> {
  return invoke<RecordSummary>('engine_record_stop')
}

function toFloat32(data: unknown): Float32Array | null {
  if (data instanceof ArrayBuffer) {
    return data.byteLength % 4 === 0 ? new Float32Array(data) : null
  }
  if (ArrayBuffer.isView(data)) {
    const view = data as ArrayBufferView
    if (view.byteLength % 4 !== 0) return null
    // 정렬되지 않은 뷰일 수 있으므로 복사
    return new Float32Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength))
  }
  if (Array.isArray(data)) {
    // Vec<u8> 직렬화(바이트 배열)
    const bytes = Uint8Array.from(data as number[])
    return bytes.byteLength % 4 === 0 ? new Float32Array(bytes.buffer) : null
  }
  return null
}
