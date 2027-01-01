/**
 * 네이티브 오디오 엔진 계약 타입(설계 문서 docs/overhaul/native-engine-design.md 4절).
 * 타입/필드를 바꾸려면 설계 문서부터 바꾼다. `src-tauri/src/contract_tests.rs`가 이 파일의 interface 필드를 Rust 구조체·설계 문서와 대조한다.
 * 커맨드 래퍼는 engineApi.ts에 있고, 그 파일이 이 타입을 다시 내보내므로 기존 `import type … from './engineApi'`는 그대로 쓴다.
 */

// ============================================================================
// 타입 (설계 4절)
// ============================================================================

export type DriverKind = 'asio' | 'wasapiShared' | 'wasapiExclusive'

export interface DeviceInfo {
  id: string
  name: string
  driver: DriverKind
  isInput: boolean
  isDefault: boolean
  channels: number
  sampleRates: number[]
}

export type FrameMs = 2.5 | 5 | 10
export type CodecKind = 'opus' | 'pcm16'
/** PCM16 설정에서 피어별 Opus 자동 전환 이유: 릴레이 대역 부하(P1-4c) / 상대가 보고한 수신 손실(P1-4e) */
export type TxCodecReason = 'relayLoad' | 'lossFeedback'

/**
 * 장치 레이트 ↔ 48kHz 리샘플러 품질(P2-17e). 장치가 48kHz면 리샘플러가 돌지 않아 영향이 없다.
 * - `auto`: 프리셋을 따른다 — 프레임 2.5ms(초저지연 프리셋)면 저지연, 아니면 고음질(엔진 `EngineConfig::resample_quality`)
 * - `lowLatency`: 다항식(필터 지연 0.1ms 안, 18kHz −1.5~2.4dB, 23kHz 에일리어싱 큼)
 * - `highQuality`: sinc 128탭(18kHz까지 평탄, 단계당 +1.3~1.5ms — 44.1k 입·출력 합 약 +2.8ms)
 */
export type ResampleQuality = 'auto' | 'lowLatency' | 'highQuality'

/**
 * 엔진 스레드(워커·네트워크 수신) 코어 배치 정책(P1-21, Windows 전용). 기본값: **`highQos` 켬, `preferPCores` 끔**
 * (P1-21 3단계 — 엔진도 필드·설정이 없으면 같은 기본값이다).
 * 엔진 시작 때 한 번 적용되므로 바꾸면 엔진을 다시 시작해야 한다. 환경변수 `BAND_THREAD_POLICY`
 * (`+`로 잇는 낱말 `highqos` · `pin`(=`pcores`) | `prefer` | `adaptive`, 또는 `off` · `both` — 정확히 그 조합)가 있으면 이 설정보다
 * 우선한다. 적용 결과는 `EngineStats.threadPolicy`.
 */
export interface ThreadPolicyConfig {
  /** 실행 속도 전원 조절(EcoQoS)을 끈다. 스케줄러는 여전히 코어를 자유롭게 고른다. 기본 켬 — 걸 수 없는 PC에서는 조용히 꺼진 것과 같다 */
  highQos: boolean
  /**
   * (실험 옵션, 기본 끔) 고성능(P) 코어 CPU set에 둔다. "선호"가 아니다 — 스레드는 그 집합 안에 머물러, P 코어가 바빠도 다른 코어로 넘어가지 않는다.
   * 하이브리드 CPU가 아니거나 물리 P 코어가 4개 미만이면 적용되지 않는다(`skipped`).
   * 옛 필드(2단계): `pCoreMode`가 없을 때만 본다 — `true` = `'pin'`. `pCoreMode`가 있으면 그것이 이긴다.
   */
  preferPCores: boolean
  /**
   * (실험 옵션) P 코어 정책(P1-21 3단계 ②). 없으면 `preferPCores`를 따른다. 클라이언트는 `'prefer'`·`'adaptive'`일 때만
   * 이 칸을 적고(그때 `preferPCores`는 false), 끔·고정은 옛 모양(`preferPCores`)으로 둔다 — `pCoreModeOf`/`withPCoreMode`로 읽고 쓴다.
   */
  pCoreMode?: PCoreMode | null
}

/**
 * 엔진 스레드를 고성능(P) 코어에 두는 방식(설계 문서 1.1절 "P 코어 정책"):
 * - `off`: 걸지 않는다(Windows가 고른다).
 * - `pin`: 고정 — P 코어 CPU set에 묶는다. P 코어가 바빠도 다른 코어로 넘어가지 않는다.
 * - `prefer`: 선호 힌트 — P 코어 하나를 선호 프로세서로 알린다. 스케줄러가 다른 코어로 옮길 수 있다.
 * - `adaptive`: 조건부 고정 — `pin`처럼 묶되 끊김·기상 지연이 늘면 풀고 안정되면 다시 묶는다.
 */
export type PCoreMode = 'off' | 'pin' | 'prefer' | 'adaptive'

export interface EngineConfig {
  inputDriver: DriverKind
  outputDriver: DriverKind
  /** DeviceInfo.id, null이면 기본 장치 */
  inputDevice: string | null
  outputDevice: string | null
  /** 32..1024, 장치 요청값 */
  bufferSize: number
  frameMs: FrameMs
  codec: CodecKind
  channels: 1 | 2
  /** 0-based 장치 입력 채널 */
  inputChannels: [number] | [number, number]
  opusBitrate?: number
  jitterMinMs?: number
  jitterMaxMs?: number
  /** 지터 버퍼 '저지연(0) ↔ 안정(1)' 프로필, 기본 0.5(균형). 실행 중 변경은 engineSetJitterProfile */
  jitterProfile?: number
  udpPort?: number
  /** 리샘플러 품질(P2-17e). 없으면 auto */
  resampleQuality?: ResampleQuality
  /** 엔진 스레드 코어 배치 정책(P1-21). 없으면 기본값 — HighQoS 켬·P 코어 정책 끔(위 `ThreadPolicyConfig`) */
  threadPolicy?: ThreadPolicyConfig
}

export interface Candidate {
  kind: 'lan' | 'public'
  addr: string
}

export interface LocalDescriptor {
  ssrc: number
  key: string
  candidates: Candidate[]
}

export type PeerState = 'connecting' | 'connected' | 'reconnecting' | 'failed'
export type PeerPath = 'lan' | 'public' | 'relay'

/** 릴레이 등록 상태 (relay-design.md, P1-4b) */
export type RelayState = 'binding' | 'bound' | 'unreachable' | 'rejected' | 'expired'

export interface RelayStats {
  state: RelayState
  /** 해석된 릴레이 주소 ip:port */
  addr: string
  /** 이 엔진 ↔ 릴레이 왕복(ms) */
  rttMs: number | null
  /** 릴레이로 보내는 양(kbps, 최근 1초) */
  txKbps: number
  /** 릴레이 상한(2Mbps/2500pps)의 90% 초과: 릴레이가 패킷을 버리기 시작한다(PCM16 + 릴레이 피어 여럿) */
  overBudget: boolean
  /** 코덱이 PCM16인데 릴레이 대역(상한의 90%)에 닿아 릴레이 경로 피어에게 Opus로 자동 전환해 보내는 중(P1-4c) */
  autoOpus: boolean
}

/**
 * 오디오 UDP DSCP 마킹 상태(P1-3, 설계 3절 "QoS 마킹").
 * - 'ef': EF(46)를 OS에 지정함(비Windows IP_TOS, Windows는 걸린 플로 모두 qWAVE QOSSetFlow 성공 — 관리자 권한 필요).
 *   플로 추가에 실패한 목적지가 섞여 있으면 `failed`로 따로 알린다
 * - 'voice': Windows, 걸린 플로 중 DSCP 직접 지정에 실패한 것이 있음(보통 권한 부족 — 그 플로는 트래픽 유형 Voice, 표시값은 OS 정책)
 * - 'pending': 아직 송신 목적지 없음 / 'none': 표시 못 함(엔진은 그대로 동작)
 */
export type QosMarking = 'pending' | 'ef' | 'voice' | 'none'

export interface QosStats {
  marking: QosMarking
  /** IP_TOS=0xB8 setsockopt 성공(Windows는 성공해도 무시될 수 있다) */
  ipTos: boolean
  /** qWAVE 핸들을 얻음(Windows만) */
  qwave: boolean
  /** qWAVE 플로가 걸린 송신 목적지 수(직접 경로 피어 + 릴레이) */
  flows: number
  /** 그중 DSCP 46 지정에 성공한 수 */
  efFlows: number
  /** 플로 추가 실패 목적지 수(예: 루프백 목적지는 qWAVE가 거부) */
  failed: number
  /** 지금 남은 실패 사유(소켓·핸들 실패 또는 현재 목적지의 실패). 실패한 목적지가 빠지면 지워진다 */
  lastError: string | null
}

/**
 * 송신 큐 지연: 워커 패스 시작(입력 링을 비우기 직전) → 피어별 send_to 완료, 직전 2초 창(P1-3).
 * 같은 패스에서 나온 프레임은 앞 프레임의 인코딩·송신을 기다린 시간까지 포함한다(장치 버퍼 > 프레임일 때)
 */
export interface SendQueueStats {
  p50Ms: number
  p99Ms: number
  maxMs: number
  /** 창에서 잰 오디오 패킷 수(0이면 송신 없음 — 값 무시) */
  packets: number
}

/**
 * CPU 통계(P1-10), 직전 2초 창. %는 코어 1개 = 100.
 * 콜백 실행시간은 출력 콜백(믹스) 1회 기준이고, 사용률은 입력+출력 콜백 실행시간 합 / 창 길이다.
 */
export interface CpuStats {
  /** 워커 스레드 CPU(%, 스레드 사이클 / TSC). 앱 전체 CPU 아님. Windows x64가 아니거나 첫 창 전이면 null */
  workerPct: number | null
  /** 음원 스레드(`band-backing`, P2-38) CPU(%, 같은 방식). 스레드가 없거나 첫 창 전이면 null */
  backingPct: number | null
  callbackLoadPct: number
  callbackP50Us: number
  callbackP99Us: number
  callbackMaxUs: number
  /** 출력 콜백 p99 / 장치 출력 주기(%). 100에 가까우면 마감을 놓친다 */
  callbackP99PeriodPct: number
  inputCallbackMaxUs: number
  /** 창 안 출력 콜백 수(0이면 콜백 값 무시) */
  callbacks: number
  /** 창 길이(ms). 0이면 아직 첫 창 전 */
  windowMs: number
  /** 워커 수면 overshoot(요청보다 늦게 깬 양) 중앙값·p99·최대(µs, P2-17c) */
  workerWakeP50Us: number
  workerWakeP99Us: number
  workerWakeMaxUs: number
  /** 은닉 마감 여유(µs, 고정 1500). 대략 150µs + overshoot p99 + 워커 반복 시간을 덮어야 한다 */
  deadlineGuardUs: number
  /** 직전 창 워커 기다림 중 FINE_POLL 수면·마감 직전 돌기 비율(%, P2-17g). 나머지는 POLL */
  workerFineNapPct: number
  workerSpinPct: number
}

/**
 * engine_add_peer의 `pa`: 이 피어의 관객 PA(관람 방송 전용 믹스) 처음 값(P2-30). engine_set_pa_gain과 같은 뜻.
 * 방송 담당이 피어를 붙일 때 같이 넘기면 붙은 직후 기본값(0 dB)으로 관객에게 나가는 순간이 없다.
 */
export interface PeerPa {
  /** 0..4 (1 = 0 dB) */
  gain: number
  muted: boolean
  /** -1(왼쪽)..1(오른쪽), 생략하면 가운데 */
  pan?: number
}

/** 연주자 하나의 레벨 — engine_subscribe_mix의 `onLevels` 묶음 원소(P2-32) */
export interface MixLevel {
  /** 피어 ID. 내 입력이면 null */
  peerId: string | null
  /** 관객 PA 뒤 레벨(관객이 듣는 크기): 지난 약 100 ms 창의 0..1 선형 RMS × PA 게인 × PA 전체 음량 */
  level: number
}

/** engine_subscribe_mix의 `onLevels` 채널로 100 ms마다 오는 연주자별 레벨 묶음(P2-32). 지금 섞이는 연주자만 실린다 */
export interface MixLevels {
  /** 구독마다 0부터 1씩 는다(엔진이 다시 열려 다시 구독해도 0부터) */
  seq: number
  levels: MixLevel[]
}

/** engine_set_relay 인자: 서버 relay-token 메시지의 addr/token/expiresIn */
export interface RelayConfig {
  /** 릴레이 host:port */
  addr: string
  /** base64url 토큰 (engine_start가 만든 ssrc에 묶임) */
  token: string
  /** 토큰 남은 수명(초, 서버 발급 시각 기준). 엔진은 받은 시각 + 이 값으로 만료를 판단한다(시계 오차 무관) */
  expiresInSec?: number
  /** 토큰별 Bind MAC 키(base64url 32B, relay-design 2.1.1). 있으면 RelayBind에 MAC을 붙인다 — 경로상 등록 가로채기 방지 */
  bindKey?: string
}

export interface PeerStats {
  peerId: string
  state: PeerState
  /** 'relay' = UDP 릴레이(서버 경유 — 지연 증가). 직접 경로가 열리면 엔진이 자동으로 승격한다 */
  path: PeerPath | null
  rttMs: number | null
  jitterMs: number
  bufferMs: number
  /** 지터 버퍼 목표 깊이(ms): 지터 추정 + 은닉 마감 여유 + 언더런 여유 + 프로필 여유 */
  targetMs: number
  /** 최근 5초 은닉 비율(%, 손실 + 늦은 패킷 + 언더런) */
  concealPct: number
  /** 최근 5초 중 깊이 보정(샘플 버림·삽입) 모드였던 패킷 비율(%) */
  corrTimePct: number
  /** 깊이 보정의 최대 국소 피치 편차(센트, 재생 시작 이후). 상한 약 4.3센트 */
  maxCorrCents: number
  lossPct: number
  late: number
  concealed: number
  level: number
  /** 실제 재생 지연(ms): 벽시계로 잰 버퍼 지연(소스 링 포함) + 장치 출력 버퍼. bufferMs와 크게 벌어지면 숨은 지연 누적 */
  playoutMs: number
  /** 이 피어가 나에게 에코 측정을 요청 중(동의를 물어야 함) */
  echoRequested: boolean
  /** 내가 이 피어의 소리를 되돌려 보내는 중(동의함) */
  echoActive: boolean
  /** 이 피어가 내 소리를 되돌려 보내는 중(내 에코 측정 진행 중) */
  peerEchoing: boolean
  /** 이 피어에게 마지막으로 보낸 내 소리의 코덱(아직 안 보냈으면 null) */
  txCodec: CodecKind | null
  /** txCodec이 PCM16 설정에서 자동 전환한 Opus다(이유는 txCodecReason) */
  txCodecAuto: boolean
  /** 자동 전환 이유(txCodecAuto일 때) */
  txCodecReason: TxCodecReason | null
  /** 이 피어가 알려 온 내 소리의 수신 손실률·은닉률(%, 그쪽 최근 5초). 보고가 3초 넘게 없으면 null(그쪽이 옛 앱이거나 재생 전) */
  remoteLossPct: number | null
  remoteConcealPct: number | null
  /** engine_add_peer → 이 피어와 처음 Connected(ms, P1-20). 아직이면 null. 재연결·경로 전환으로 다시 재지 않는다 */
  connectMs: number | null
  /** engine_add_peer → 이 피어의 실제 소리가 처음 재생된 순간(ms, P1-20). 아직이면 null. 리셋 규칙은 connectMs와 같다 */
  firstAudioMs: number | null
  /** 상대 송신 프레임(ms, P2-8b): 이 피어에게서 받은 Audio 헤더 값(2.5 | 5 | 10). 아직 못 받았으면 null */
  remoteFrameMs: number | null
  /**
   * 상대 입력 단계 지연(ms, P2-8b): 이 피어가 Ping으로 알려 온 그쪽 실측 입력 콜백 크기 + 입력 리샘플러 지연(그쪽 장치가 48kHz면 0).
   * 그쪽이 옛 앱이거나 보고가 3초 넘게 없으면 null
   */
  remoteInputBufferMs: number | null
  /**
   * `remoteInputBufferMs`가 입력 단계 전체(장치 버퍼 + 입력 리샘플러)인가. 표식을 싣지 않는 옛 앱이 알려 온 값이면 false —
   * 그쪽 입력 장치가 48kHz가 아니면 리샘플러 몫(44.1kHz 고음질 약 1.44ms)이 빠진 하한값이다. 값이 없으면 false
   */
  remoteInputIncludesResampler: boolean
  /** 상대 코덱 지연(ms): 이 피어에게서 마지막으로 받은 Audio가 Opus면 인코더 lookahead(2.5), PCM16이면 0. 아직 못 받았으면 null */
  remoteCodecDelayMs: number | null
  /** net 재전송 창에서 버린 이 피어의 수신 패킷(누적, 이 피어 항목 동안). Dup = 이미 받은 seq의 사본·재전송(망 중복·경로 전환 중 두 경로 수신·재생 공격), Stale = Audio seq 창(1024패킷)보다 옛 패킷. 수신 큐 전에 버려 late·lossPct에 없다. */
  rxDupDropped: number
  rxStaleDropped: number
  /** 손실 모양·은닉 방식·도착 여유(P2-17h, 이 피어 항목 동안 누적). FEC/중복 전송 결정용 측정. */
  lossShape: LossShapeStats
}

/** 손실 모양 통계(P2-17h, 설계 1.2절 "손실 모양 통계") */
export interface LossShapeStats {
  /** 현재 수신 패킷 프레임(ms). 연속 길이(패킷) × 이 값 ≈ ms */
  frameMs: number
  /** 끝내 안 온 seq의 연속 길이 히스토그램(버킷 1, 2, 3–4, 5–8, 9–16, 17+ 패킷 — peerDiagFormat LOSS_RUN_BUCKETS). 최근 256패킷 안의 손실은 아직 확정 전이라 없다 */
  lossRuns: number[]
  /** lossRuns 17+ 버킷 연속들의 패킷 수 합(긴 버스트 손실 수를 정확히). */
  lossLongPkts: number
  /** 도착했지만 재생 마감을 놓친 seq의 연속 길이 히스토그램(같은 버킷) */
  lateRuns: number[]
  /** 도착 여유 = 직접 잰 "은닉 마감 − 도착"(ms, 버킷 <0, 0–0.5, 0.5–1, 1–2, 2–2.5, 2.5–3, 3–5, 5–7.5, 7.5–10, ≥10 — ARRIVAL_MARGIN_BUCKETS) 히스토그램. 꺼낸 패킷마다(제때 재생 ≥ 0) + 마감 놓친 패킷마다(< 0). ≥ F 비율 = 1프레임 늦은 복사본/FEC가 마감 안에 드는 비율 */
  arrivalMargin: number[]
  /** 은닉 방식별 프레임 수(합 = concealed): Opus FEC 디코드 / Opus PLC / PCM 페이드·무음 */
  concealFec: number
  concealPlc: number
  concealPcm: number
  /** 은닉 프레임 중 언더런 은닉(seq 유지) 수(방식과 겹침) */
  concealUnderrun: number
}

// ============================================================================
// 지연 측정 (P1-1, 설계 문서 4절)
// ============================================================================

/** ok: 정상, noSignal: 신호 미검출, clipped: 입력 클리핑, unstable: 검출 부족·흩어짐 큼 */
export type MeasureVerdict = 'ok' | 'noSignal' | 'clipped' | 'unstable'

export interface LoopbackRun {
  roundTripMs: number | null
  peakRatio: number
  correlation: number
  clipped: boolean
  inverted: boolean
  inputPeak: number
}

/** `engine_measure_loopback` 결과(하드웨어 루프백 왕복) */
export interface LoopbackReport {
  verdict: MeasureVerdict
  message: string
  runs: LoopbackRun[]
  detectedRuns: number
  /** 실측 왕복(아날로그 출력 → 입력, 소프트웨어 패스스루 기준) 중앙값·최소·최대·표준편차 */
  roundTripMs: number | null
  minMs: number | null
  maxMs: number | null
  stdDevMs: number | null
  sampleRate: number
  inputBufferFrames: number
  outputBufferFrames: number
  /** 입력 버퍼 + 출력 버퍼 */
  bufferRoundTripMs: number
  /** 드라이버 보고(ASIO ASIOGetLatencies, 자체 WASAPI GetStreamLatency). 모르면 null */
  driverInputLatencyMs: number | null
  driverOutputLatencyMs: number | null
  driverRoundTripMs: number | null
  estLatencyMs: number
  /** 보정값 = 실측 − (입력 버퍼 + 출력 버퍼): estLatencyMs에 없는 숨은 지연 */
  offsetMs: number | null
  /** 실측 − 드라이버 보고 */
  driverErrorMs: number | null
  /** estLatencyMs + 보정값 */
  correctedEstLatencyMs: number | null
  backend: string
}

/** `engine_measure_echo_peer` 결과(네트워크 포함 왕복) */
export interface EchoReport {
  verdict: MeasureVerdict
  message: string
  peerId: string
  runs: (number | null)[]
  detectedRuns: number
  /** 통계·판정에 쓴 클릭 수(= 검출 − 제외) */
  usedRuns: number
  /** 단일 이상치(한 번 튄 클릭)로 뺀 수, 0 또는 1 */
  excludedRuns: number
  /** 뺀 클릭의 runs 인덱스 */
  outlierIndex: number | null
  /** 프레임 + 망 왕복 + 상대 되돌리기 + 내 지터 버퍼. 중앙값·최소·최대·표준편차는 뺀 클릭 제외 */
  roundTripMs: number | null
  minMs: number | null
  maxMs: number | null
  stdDevMs: number | null
  /** 판정에 쓴 흩어짐(최대 − 최소). 5ms 넘으면 unstable */
  spreadMs: number | null
  /** 상대가 보고한 로컬 처리 지연(되돌리기) */
  peerEchoDelayMs: number
  /** (왕복 − 상대 처리) / 2 */
  oneWayMs: number | null
  networkRttMs: number | null
  jitterBufferMs: number
  frameMs: number
  localLatencyMs: number
  inputBufferMs: number
  outputBufferMs: number
  /** 입→귀 추정 = 왕복 − 상대 처리 − 핑/2 + 입력 버퍼 + 출력 버퍼 */
  mouthToEarMs: number | null
  /** 왕복 − (프레임 + 핑 + 상대 처리 + 지터 버퍼): 0에 가까우면 통계가 맞음 */
  residualMs: number | null
  path: PeerPath | null
}

/**
 * 실제로 열린 오디오 백엔드. 입·출력이 다르면 `입력/출력`(예: `wasapiExclusive/wasapiShared3`).
 * - `wasapiExclusive`: 자체 WASAPI 독점(이벤트 구동, 장치 최소 주기)
 * - `wasapiShared3`: 자체 WASAPI IAudioClient3 저지연 공유
 * - `cpalWasapi`: cpal 공유 모드(≈10ms, 자체 백엔드를 못 열었을 때의 폴백)
 * - `cpalAsio`, `fake`(테스트)
 */
export type AudioBackendKind = 'wasapiExclusive' | 'wasapiShared3' | 'cpalWasapi' | 'cpalAsio' | 'fake'

/** 리샘플러 상태(P2-17e). 필터 지연은 estLatencyMs·monitorLatencyMs에 들어 있다 */
export interface ResamplerStats {
  /** 실제로 쓰는 품질(auto를 푼 값) */
  quality: Exclude<ResampleQuality, 'auto'>
  /** 입력 단계(장치 → 48k) 필터 지연(ms). 입력 장치가 48kHz면 0 */
  inDelayMs: number
  /** 출력 단계(48k → 장치) 필터 지연(ms). 출력 장치가 48kHz면 0 */
  outDelayMs: number
}

/** `EngineStats.mixTap`: 엔진 시작부터 누적(다시 구독해도 이어진다). 설계 4절 "믹스 탭 넘침" */
export interface MixTapStats {
  /** 지금 구독 중(`engine_subscribe_mix`) — 넘침은 구독 중에만 센다 */
  subscribed: boolean
  /** 엔진의 지금 구독 번호(`engine_subscribe_mix`의 `subscriptionId`), 없으면 0. 구독의 답이 오기 전부터 그 번호다 */
  subscriptionId: number
  /** 탭 스레드가 늦어 버린 프레임 수(장치 레이트). 관람 방송에서만 빠진다 — 연주자가 듣는 소리와 무관. 관람자가 잃은 소리의 하한(몰려 나간 옛 소리는 mixRing이 버린다) */
  droppedFrames: number
  /** 버리기 시작한 횟수 */
  overflows: number
  /** 보내기 하나(믹스 청크·레벨 묶음)가 탭 스레드를 붙잡은 가장 긴 시간(ms) — 호출 앞뒤의 벽시계, 엔진 시작부터의 최대 */
  sendMaxMs: number
  /** 100 ms를 넘긴(초과) 보내기 수 */
  slowSends: number
  /** 구독을 끝낼 때 250 ms 안에 끝나지 않아(보내기가 붙잡힘) 떼어 둔 탭 스레드 수 */
  detached: number
  /** 그 가운데 아직 끝나지 않은 수 — 0으로 돌아오지 않으면 스레드가 새고 있다 */
  detachedNow: number
}

export interface EngineStats {
  /** 오디오 장치를 잃으면(콜백 정지) false */
  running: boolean
  sampleRate: number
  deviceBuffer: number
  inputLevel: number
  outputLevel: number
  /** 관객 PA 믹스(관람 방송으로 나가는 소리) 레벨, 0..1 선형 RMS(P2-30). 정지 상태면 0 */
  paLevel: number
  /** "관객 소리 듣기"(`engine_set_pa_monitor`)가 켜져 있다 — 장치 출력이 관객 PA 믹스다(P2-30). 엔진 재시작 간 유지 */
  paMonitor: boolean
  /** 믹스 탭(관람 방송용 믹스를 내보내는 쪽) 넘침·보내기 시간(P3-22b). 정지 상태면 null */
  mixTap: MixTapStats | null
  xruns: number
  /** 로컬 처리 지연(GOAL 1절 정의: 입력 버퍼+프레임+출력 링+출력 버퍼). 콜백 구동 믹스라 출력 링은 0 */
  estLatencyMs: number
  /** 내 소리의 송신 프레임(ms, 설정 frameMs — 모든 피어에게 같다. 코덱은 피어별 txCodec). 정지 상태면 0 */
  txFrameMs: number
  /** 모니터 경로(내 입력 → 내 출력) 지연 */
  monitorLatencyMs: number
  /** 오디오 스트림 에러 누적(비치명 포함) */
  streamErrors: number
  /** 장치를 잃음(콜백 1초 정지, 장치 분리·무효화, 기본 장치 변경). true면 running=false */
  deviceLost: boolean
  /** 드라이버가 리셋을 요청했다(ASIO kAsioResetRequest — 제어판에서 버퍼 크기·샘플레이트 변경 등, P1-11). 엔진이 디바운스한 뒤 켜고 엔진이 끝날 때까지 유지. true면 deviceLost도 true */
  deviceReset: boolean
  /** 스트림이 복구되지 않는 오류로 멈춤(치명 오류, 재시작 반복 실패). 장치는 남아 있을 수 있다. true면 running=false */
  streamFailed: boolean
  /** 일시 오류 반복으로 자체 WASAPI 스트림을 재시작한 횟수 */
  streamRestarts: number
  /** 캡처 DATA_DISCONTINUITY 횟수(입력 오버런, xruns에도 포함). 자체 WASAPI만 센다 */
  inputDiscontinuities: number
  /** 장치가 SILENT로 표시한 캡처 패킷 수(자체 WASAPI) */
  inputSilentPackets: number
  /** 실제 출력 장치 주기(ms). 자체 WASAPI는 장치에 설정된 주기, cpal은 실측 콜백 크기 */
  devicePeriodMs: number
  /** 리샘플러(P2-17e). 입·출력 장치가 모두 48kHz(리샘플 없음)거나 정지 상태면 null */
  resampler: ResamplerStats | null
  /** 실제로 열린 오디오 백엔드(`AudioBackendKind`, 입·출력이 다르면 `입력/출력`). 정지 상태면 빈 문자열 */
  backend: string
  /** 스레드 우선순위 설정 결과(MMCSS 등록 여부, 1ms 타이머) */
  threadPriority: ThreadPriorityStats
  /** 하이브리드 CPU 코어 배치(P1-21): 워커·수신 스레드가 P/E/LP-E 코어에서 돈 비율(시작부터 누적). 비Windows는 null */
  corePlacement: CorePlacementStats | null
  /** 워커·수신 스레드에 적용한 코어 배치 정책과 결과(P1-21 2단계, 기본은 둘 다 off). 비Windows·정지 상태는 null */
  threadPolicy: ThreadPolicyStats | null
  peers: PeerStats[]
  /** 릴레이 등록 상태. 릴레이를 설정하지 않았으면 null/undefined */
  relay: RelayStats | null
  /** 오디오 UDP DSCP 마킹 상태. 네트워크 미시작이면 null */
  qos: QosStats | null
  /** 송신 큐 지연(직전 2초 창). 네트워크 미시작이면 null */
  sendQueue: SendQueueStats | null
  /** 공유 메트로놈 상태(P2-3) */
  metronome: MetronomeStats
  /** 워커 CPU·RT 콜백 실행시간(P1-10) */
  cpu: CpuStats
  /** 합주 녹음 상태(P2-4). 녹음 중이 아니면 null */
  recording: RecordStats | null
  /** 음원 함께 재생 상태(P2-38). 곡이 없으면 null. 엔진이 꺼져 있어도 적재된 곡이 있으면 나온다 */
  backing: BackingStats | null
}

// ── 음원 함께 재생(P2-38, 설계 1.6절) ──

/** 스템 이름(고정 목록). 분리 전 원곡은 `mix` */
export type BackingStemName = 'vocals' | 'drums' | 'bass' | 'piano' | 'guitar' | 'other' | 'mix'

/** `engine_backing_begin`에 넘기는 스템 하나: 이름과 파일 크기(바이트) */
export interface BackingStemInfo {
  name: BackingStemName
  bytes: number
}

/**
 * 적용할 계획: "기준 시계 `startUs`(µs)에 트랙 프레임(48 kHz) `posFrames`가 귀에 닿는다". `refPeerId` = 그 시계의 주인
 * 엔진 peerId(나면 null). 서버가 돌려준 `backing-state`의 값을 그대로 넣는다(내가 기준이면 `refPeerId`만 null로).
 * 이미 지난 `startUs`면 지금 위치에 합류한다. 재생인데 `startUs`를 비우면 내 시계로 지금 + 1초다.
 */
export interface BackingTransport {
  playing: boolean
  posFrames: number
  startUs?: number | null
  refPeerId?: string | null
}

/** 엔진이 적용한 계획: 받은 그대로(`posFrames`는 곡 길이로 자르고, 비운 `startUs`는 엔진이 정한 값). 서버 상태와 비교할 수 있다 */
export interface BackingPlan {
  playing: boolean
  posFrames: number
  startUs: number | null
  refPeerId: string | null
}

/** `engine_plan_backing_transport`의 조작 */
export type BackingAction = 'play' | 'pause' | 'seek'

/** `engine_plan_backing_transport` 결과: `backing-control`(op `transport`)에 실을 값. `startUs`는 정수 µs, 멈춤이면 null */
export interface BackingControl {
  playing: boolean
  posFrames: number
  startUs: number | null
}

/**
 * 올릴 파일 변환의 품질 경고(`engine_backing_convert_open`): 고음이 줄어든 소리로 변환된다. `he-aac`(SBR — 코어만 푼다),
 * `he-aac-v2`(+ PS — 모노), `low-rate`(24 kHz 이하 AAC — implicit HE-AAC일 수 있음)
 */
export type BackingConvertWarning = 'he-aac' | 'he-aac-v2' | 'low-rate'

/** `engine_backing_convert_open` 결과: 연 파일의 모양. `sampleRate`·`channels`는 해독기가 내는 값(HE-AAC는 코어) */
export interface BackingConvertProbe {
  container: string
  codec: string
  sampleRate: number
  channels: number
  /** 머리로 어림한 길이(48 kHz 프레임). 없으면 null — 끝은 해독이 정한다 */
  durationFrames: number | null
  warning: BackingConvertWarning | null
}

/** `engine_backing_convert_status` 결과. `finished`면 성공이든 실패든 `engine_backing_convert_finish`가 결과나 에러를 준다 */
export interface BackingConvertStatus {
  state: 'receiving' | 'ready' | 'running' | 'finished'
  /** 0..1(받는 중이면 받은 비율, 변환 중이면 해독한 비율) */
  progress: number
  /** 지금까지 인코딩한 48 kHz 프레임 */
  frames: number
}

/** `engine_backing_commit` 결과 */
export interface BackingInfo {
  trackId: string
  /** 적재한 스템 이름(고정 목록 순서) */
  stems: string[]
  /** 곡 길이(48 kHz 프레임) = 가장 긴 스템 */
  durationFrames: number
  /** 압축 파일 + 색인 + 디코더 버퍼(바이트) */
  memoryBytes: number
}

/**
 * `EngineStats.backing`. 두 종류가 섞여 있다:
 * - **계획 값**(`BackingPlan`에서 온 `posFrames`·`startUs`·`refPeerId`): 적용한 계획 그대로. 재생 중에도, 곡이 끝나도 바뀌지 않는다.
 * - **지금 상태**(`state`·`playing`·`playPosFrames`·`synced` 등): `playing`은 계획의 값이 아니라 `state === 'playing'`이다
 *   (시작 전 1초와 동기를 기다리는 동안 포함, 곡 끝이면 false). 진행 막대는 `playPosFrames`를 쓴다.
 */
export interface BackingStats extends BackingPlan {
  trackId: string
  state: 'ready' | 'playing' | 'paused' | 'ended'
  /** 지금 들리는 위치(트랙 프레임): 재생 중이면 나아가고, 멈춰 있으면 멈춘 위치, 곡 끝이면 곡 길이 */
  playPosFrames: number
  /** 곡 길이 = 엔진이 파일에서 잰 값(막대·이동 한도는 이 값으로) */
  durationFrames: number
  /** 기준 시계에 맞춰졌다. false면 재생 계획이어도 아직 소리를 내지 않는다(맞춰지면 지금 위치로 합류) */
  synced: boolean
  /** 기준 피어가 시계를 싣지 않는 옛 앱이다 — 이 계획으로는 `synced`가 영원히 false */
  refClockUnsupported: boolean
  /** 계획 대비 위치 오차(ms, 양수 = 뒤처짐). 소리를 내는 중이 아니면 null */
  syncErrorMs: number | null
  /** 명목 대비 재생 속도(ppm). 소리를 내는 중이 아니면 null */
  speedPpm: number | null
  /** 속도 한도에 닿은 블록(장치 256프레임) 수. 아래 셋과 함께 이 곡을 적재한 뒤 누적 */
  speedLimited: number
  /** 다시 맞춘 횟수(오차 20 ms, 장치 공백이면 4 ms 초과 등). 한 번에 앞서 채운 양(80~250 ms)만큼 무음 */
  resyncs: number
  /** 링이 비어 무음을 낸 프레임 누적 */
  underrunFrames: number
  /** 제때 못 넣어 버린 프레임 누적 */
  lateFrames: number
  memoryBytes: number
}

/** 녹음 파일 형식: WAV 24비트 정수 PCM(기본) | WAV 32비트 float | FLAC 24비트 무손실(P2-4a, `.flac`) */
export type RecordFormat = 'wav24' | 'wavF32' | 'flac'

/** `engine_record_start` 옵션(설계 1.5절). 모두 선택 */
export interface RecordOptions {
  format?: RecordFormat
  /** 믹스 트랙(내가 들은 피어 게인·팬 + 내 입력, 클릭 없음)도 저장 */
  includeMix?: boolean
  /** 세션 폴더 이름(파일 이름에 못 쓰는 문자는 `_`). 없으면 `band-rec-<UTC 시각>` */
  name?: string
  /** 내 입력 트랙 이름(기본 "me") */
  localName?: string
  /** 피어별 트랙 이름(engine peerId → 표시 이름). 없으면 peerId 가명(id-xxxxxxxx) */
  trackNames?: Record<string, string>
  /**
   * 카운트인 정렬(P2-29 후속, 설계 1.5절): 모든 트랙 파일의 첫 샘플 = 이 계획(startUs)의 박 `beat` 클릭이 시작한 장치 프레임.
   * 계획이 다르면 엔진이 정렬 없이 녹음한다(`RecordSummary.alignedBeat` = null)
   */
  align?: { startUs: number; beat: number }
}

export interface RecordStats {
  /** 세션 폴더(절대 경로) */
  folder: string
  format: RecordFormat
  /** 파일 샘플레이트 = 출력 장치 레이트 */
  sampleRate: number
  durationSec: number
  /** 지금까지 쓴 오디오 바이트(모든 트랙) */
  bytes: number
  tracks: number
  /** 녹음 링이 모자라 버린 프레임(그 자리는 무음, 녹음 품질 지표) */
  droppedFrames: number
  /** 쓰기 실패(디스크 가득 등). 있으면 그 뒤로는 저장되지 않는다 */
  error: string | null
}

export interface RecordTrack {
  kind: 'local' | 'peer' | 'mix'
  name: string
  /** 세션 폴더 안 파일 이름 */
  file: string
  /** 피어 id 가명(id-xxxxxxxx, 진단 내보내기와 같은 값 — 원문 아님). 내 입력·믹스는 null */
  peerId: string | null
}

/** `engine_record_stop` 반환(세션 폴더 `session.json`과 같은 내용) */
export interface RecordSummary {
  folder: string
  format: RecordFormat
  sampleRate: number
  channels: number
  durationSec: number
  bytes: number
  droppedFrames: number
  startedAtMs: number
  tracks: RecordTrack[]
  error: string | null
  /** 은닉·버림·언더런 구간 수(모든 트랙 합, P2-4a) */
  markers: number
  /** 마커 사이드카 파일 이름(세션 폴더 안, `markers.json`). 쓰지 못했으면 null */
  markersFile: string | null
  /** 카운트인 정렬이 됐으면 파일 첫 샘플의 메트로놈 박 번호. 정렬하지 않았거나 못 했으면 null(옛 엔진은 없음) */
  alignedBeat: number | null
}

/** `markers.json`의 구간 하나(P2-4a). 위치는 녹음 시작 기준 프레임 = 트랙 파일 샘플 위치 */
export interface RecordMarker {
  kind: 'conceal' | 'drop' | 'underrun'
  start: number
  /** 끝(제외). `drop`은 길이 없는 지점이라 start와 같다 */
  end: number
  startSec: number
  endSec: number
  /** 은닉·0 채움·버린 오디오 양(프레임) */
  frames: number
  /** 합친 이벤트 수 */
  events: number
}

/** `markers.json`(P2-4a) */
export interface RecordMarkersFile {
  sampleRate: number
  mergeGapFrames: number
  accuracyFrames: number
  lostEvents: number
  /** 트랙·종류별 구간 상한(1만)을 넘어 세기만 한 이벤트 수. */
  overflowEvents: number
  tracks:{ file: string; name: string; kind: RecordTrack['kind']; peerId: string | null; markers: RecordMarker[] }[]
}

/** `engine_record_pick_folder` 결과. saveError: 고른 폴더를 앱 설정에 남기지 못함(이번 실행만 그 폴더, 다음 실행은 이전 폴더·기본) */
export interface RecordFolderPick {
  folder: string
  saveError: string | null
}

/**
 * 공유 메트로놈 계획(P2-3, 설계 1.4절). 방장은 refPeerId 없이 부르고(startUs를 비우면 지금 + 1초),
 * 다른 연주자는 방장 엔진 peerId와 방장이 알린 startUs로 부른다. startUs는 기준 엔진 시계(µs).
 */
export interface MetronomeConfig {
  running: boolean
  /** 20..300 */
  bpm: number
  /** 1..16 */
  beatsPerBar: number
  startUs?: number | null
  refPeerId?: string | null
  /** 울릴 마디 수(1..999, P2-29). 박 0부터 그 마디만 울리고 멈춘다. 없으면 계속 울린다 */
  bars?: number | null
  /** 박 단위(박자표 분모 4 또는 8, P2-31). 없으면 4. BPM은 클릭(박 단위 음표) 하나의 빠르기이고, /8은 묶음 첫 박을 둘째 세기로 울린다 */
  beatUnit?: MetronomeBeatUnit | null
}

/** 박자표 분모(P2-31) */
export type MetronomeBeatUnit = 4 | 8

/** 클릭 소리(P2-31, 로컬 설정 `engine_set_metronome_sound`). 엔진이 합성한다 */
export type MetronomeClickSound = 'beep' | 'wood' | 'rim'

/** `engine_set_metronome`이 적용한 계획. 방장은 이 값을 방에 알린다. */
export interface MetronomePlan {
  running: boolean
  bpm: number
  beatsPerBar: number
  startUs: number
  refPeerId: string | null
  /** 울릴 마디 수. 제한이 없으면 계획에는 없고(옛 모양 그대로) 통계에는 null */
  bars?: number | null
  /** 박 단위. 계획에는 8일 때만 있고(옛 모양 그대로) 통계에는 늘 있다. 옛 엔진이면 없음(= 4) */
  beatUnit?: MetronomeBeatUnit
}

export interface MetronomeStats extends MetronomePlan {
  /** 울릴 마디 수. 계속 울리면 null(통계에는 늘 있다 — 계획의 `bars?`를 좁힘) */
  bars: number | null
  /** 박 단위(통계에는 늘 있다 — 계획의 `beatUnit?`을 좁힘) */
  beatUnit: MetronomeBeatUnit
  /** 마디 수 제한이 있는 계획의 박을 다 울렸다(늦게 받아 남은 박이 없을 때도) */
  finished: boolean
  /** 시간축이 잡힘(방장이거나 기준 피어 시계 표본 있음). false면 클릭을 내지 않는다 */
  synced: boolean
  /** 기준 피어 시계 − 내 시계(ms). 방장이면 0 */
  clockOffsetMs: number | null
  clockRttMs: number | null
  driftPpm: number | null
  /** 마지막으로 예약한 박 번호(0부터) */
  beat: number | null
  clicks: number
  lateClicks: number
  /** 뺀 박 수: 새 자리가 20ms 넘게 지났거나(콜백 공백·시계 점프·계획 변경) 마지막 클릭과 100ms 안(이중 클릭 방지) */
  skippedClicks: number
  /** 새 자리에서 1ms 넘게 어긋나게(최대 약 20ms) 울리기로 한 클릭 수(시계 점프·계획 변경·콜백 공백) */
  shiftedClicks: number
  /** 클릭 시각에 반영한 숨은 출력 지연(ms). null = 드라이버 보고도 루프백 보정값도 없어 보정 안 됨(루프백 측정 안내) */
  outputLatencyMs: number | null
  /** `outputLatencyMs`의 출처: 드라이버 보고 / 루프백 측정 보정값. null = 보정 안 됨 */
  outputLatencySource: MetronomeLatencySource | null
  /** 기준 피어(방장)가 시계를 싣지 않는 옛 엔진이라 동기화할 수 없음(이 계획으로는 synced가 계속 false) */
  refClockUnsupported: boolean
  /** 시계 추정 직선 무게중심에서 지금까지의 외삽 거리(ms, 진단용) */
  clockExtrapolationMs: number | null
}

/** 메트로놈 숨은 출력 지연 보정의 출처 */
export type MetronomeLatencySource = 'driver' | 'loopback'

/** 엔진 스레드 우선순위 설정 결과(설계 문서 4절 `threadPriority`) */
export type ThreadPriority = 'unmanaged' | 'mmcss' | 'elevated' | 'failed' | 'disabled' | 'unsupported'

export interface ThreadPriorityStats {
  worker: ThreadPriority
  netRecv: ThreadPriority
  /** 오디오 I/O 스레드. 자체 WASAPI만 등록하고 cpal·ASIO는 unmanaged(백엔드가 관리) */
  audio: ThreadPriority
  timer1ms: boolean
}

/**
 * 스레드 하나의 코어 배치(설계 문서 4절 `corePlacement`). 엔진 시작부터 누적, 비율은 %(합 100).
 * 표본은 깨어남 가중(워커 반복·수신 패킷마다)이라 실행 시간 비율이 아니다. 구간 값은 진단 타임라인(`[P, E, LP-E]` 구간 수)에 있다.
 */
export interface ThreadPlacement {
  samples: number
  pPct: number
  ePct: number
  lpEPct: number
}

export interface CorePlacementStats {
  worker: ThreadPlacement
  /** 네트워크 없이 시작한 엔진은 null */
  netRecv: ThreadPlacement | null
}

/**
 * 스레드 정책 한 항목의 적용 결과(설계 문서 4절 `threadPolicy`): `pending` 스레드가 아직 적용 전(시작 직후 잠깐) ·
 * `off` 옵션 꺼짐 · `applied` OS 호출 성공 · `failed` 실패(무시하고 기본 스케줄링) ·
 * `skipped` P 코어 정책만 — 걸 코어가 없어 걸지 않음(하이브리드 아님, 물리 P 코어 4개 미만) ·
 * `released` 조건부 고정만 — 지금은 풀려 있다(끊김·지연이 늘어 풀었고 안정되면 다시 `applied`).
 */
export type ThreadPolicyResult = 'pending' | 'off' | 'applied' | 'failed' | 'skipped' | 'released'

/** 스레드 하나에 건 정책의 결과: HighQoS(EcoQoS 끄기)와 P 코어 정책(방식은 `ThreadPolicyStats.pCoreMode`) */
export interface ThreadPolicy {
  highQos: ThreadPolicyResult
  pCores: ThreadPolicyResult
}

export interface ThreadPolicyStats {
  worker: ThreadPolicy
  /** 네트워크 없이 시작한 엔진은 null */
  netRecv: ThreadPolicy | null
  /** 이 엔진이 고른 P 코어 정책(설정 또는 환경변수) */
  pCoreMode: PCoreMode
  /** 조건부 고정(`adaptive`)의 상태. 다른 정책은 null */
  adaptive: AdaptivePinStats | null
}

/** 조건부 고정의 지금 상태와 누적 횟수(엔진 시작부터) */
export interface AdaptivePinStats {
  /** 지금 풀려 있다 */
  released: boolean
  releases: number
  rebinds: number
  /** 마지막 1초 창의 P 코어 바쁨 추정(%). 못 재면 null */
  pBusyPct: number | null
}
