/**
 * 시험·미리보기용 엔진 통계(모든 필드를 채운 값). 엔진은 출력 필드를 늘 보내므로(#308 L7 — `engineTypes.ts`의 `?`는 엔진이 실제로
 * 빼는 필드에만 있다) 시험이 만드는 통계도 모든 필드가 있어야 한다. 시험은 필요한 칸만 `over`로 바꾼다.
 * 값은 "정지 직후의 평범한 엔진"(0·빈 값·null)이고, 형식이 바뀌면 여기서 컴파일 오류가 난다.
 */
import type { CpuStats, EngineStats, LossShapeStats, MetronomeStats, PeerStats, RelayStats, ThreadPolicyStats } from '../engineTypes'

export function lossShapeFixture(over: Partial<LossShapeStats> = {}): LossShapeStats {
  return {
    frameMs: 2.5,
    lossRuns: [0, 0, 0, 0, 0, 0],
    lossLongPkts: 0,
    lateRuns: [0, 0, 0, 0, 0, 0],
    arrivalMargin: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    concealFec: 0,
    concealPlc: 0,
    concealPcm: 0,
    concealUnderrun: 0,
    ...over,
  }
}

export function peerStatsFixture(over: Partial<PeerStats> = {}): PeerStats {
  return {
    peerId: 'p1',
    state: 'connected',
    path: 'lan',
    rttMs: 10,
    jitterMs: 0.5,
    bufferMs: 6,
    targetMs: 6,
    concealPct: 0,
    corrTimePct: 0,
    maxCorrCents: 0,
    lossPct: 0,
    late: 0,
    concealed: 0,
    level: 0,
    playoutMs: 0,
    echoRequested: false,
    echoActive: false,
    peerEchoing: false,
    txCodec: null,
    txCodecAuto: false,
    txCodecReason: null,
    remoteLossPct: null,
    remoteConcealPct: null,
    connectMs: null,
    firstAudioMs: null,
    remoteFrameMs: null,
    remoteInputBufferMs: null,
    // 시험은 대개 지금 버전끼리의 값을 본다 — 입력 값을 넣으면 그 값은 입력 단계 전체다(엔진은 값이 없을 때 false를 준다)
    remoteInputIncludesResampler: true,
    remoteCodecDelayMs: null,
    rxDupDropped: 0,
    rxStaleDropped: 0,
    lossShape: lossShapeFixture(),
    ...over,
  }
}

export function cpuStatsFixture(over: Partial<CpuStats> = {}): CpuStats {
  return {
    workerPct: null,
    backingPct: null,
    callbackLoadPct: 0,
    callbackP50Us: 0,
    callbackP99Us: 0,
    callbackMaxUs: 0,
    callbackP99PeriodPct: 0,
    inputCallbackMaxUs: 0,
    callbacks: 0,
    windowMs: 0,
    workerWakeP50Us: 0,
    workerWakeP99Us: 0,
    workerWakeMaxUs: 0,
    deadlineGuardUs: 0,
    workerFineNapPct: 0,
    workerSpinPct: 0,
    ...over,
  }
}

export function relayStatsFixture(over: Partial<RelayStats> = {}): RelayStats {
  return { state: 'bound', addr: '203.0.113.1:3478', rttMs: null, txKbps: 0, overBudget: false, autoOpus: false, ...over }
}

export function threadPolicyStatsFixture(over: Partial<ThreadPolicyStats> = {}): ThreadPolicyStats {
  return { worker: { highQos: 'applied', pCores: 'off' }, netRecv: null, pCoreMode: 'off', adaptive: null, ...over }
}

export function metronomeStatsFixture(over: Partial<MetronomeStats> = {}): MetronomeStats {
  return {
    running: false,
    bpm: 120,
    beatsPerBar: 4,
    startUs: 0,
    refPeerId: null,
    bars: null,
    beatUnit: 4,
    finished: false,
    synced: false,
    clockOffsetMs: null,
    clockRttMs: null,
    driftPpm: null,
    beat: null,
    clicks: 0,
    lateClicks: 0,
    skippedClicks: 0,
    shiftedClicks: 0,
    outputLatencyMs: null,
    outputLatencySource: null,
    refClockUnsupported: false,
    clockExtrapolationMs: null,
    ...over,
  }
}

export function engineStatsFixture(over: Partial<EngineStats> = {}): EngineStats {
  return {
    running: true,
    sampleRate: 48000,
    deviceBuffer: 128,
    inputLevel: 0,
    outputLevel: 0,
    paLevel: 0,
    paMonitor: false,
    mixTap: null,
    xruns: 0,
    estLatencyMs: 0,
    txFrameMs: 2.5,
    monitorLatencyMs: 0,
    streamErrors: 0,
    deviceLost: false,
    deviceReset: false,
    streamFailed: false,
    streamRestarts: 0,
    inputDiscontinuities: 0,
    inputSilentPackets: 0,
    devicePeriodMs: 2.67,
    resampler: null,
    backend: 'wasapi',
    threadPriority: { worker: 'mmcss', netRecv: 'mmcss', audio: 'mmcss', timer1ms: true },
    corePlacement: null,
    threadPolicy: null,
    peers: [],
    relay: null,
    qos: null,
    sendQueue: null,
    metronome: metronomeStatsFixture(),
    cpu: cpuStatsFixture(),
    recording: null,
    backing: null,
    ...over,
  }
}
