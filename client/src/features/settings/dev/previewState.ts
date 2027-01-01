// 오디오 설정 미리보기와 화면 테스트가 같이 쓰는 가짜 값 — 엔진 없이 상태마다의 모양을 그린다. 운영 빌드에는 들어가지 않는다.
import type { DeviceInfo, EchoReport, EngineStats, LoopbackReport } from '../../../native/engineApi'
import { DEFAULT_ENGINE_CONFIG, ENGINE_PRESETS } from '../../../native/engineConfig'
import { echoText, loopbackText } from '../../../native/measureFormat'
import type { UpdateStatus } from '../../../native/updater'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { measureFileName } from '../audioSettingsView'
import type { AudioSettingsViewProps } from '../components/AudioSettingsView'
import type { EchoMeasure } from '../hooks/useEchoMeasure'
import type { LoopbackMeasure } from '../hooks/useLoopbackMeasure'
import { TestStatsStore } from '../testStatsStore'
import type { DiagnosticsExportControl } from '../useDiagnosticsExport'
import { engineStatsFixture } from '../../../native/testing/engineStats'

export const AUDIO_STATES = ['ready', 'web', 'loading', 'error', 'device-missing', 'testing', 'measuring', 'measured', 'unstable', 'in-room'] as const
export type AudioPreviewState = (typeof AUDIO_STATES)[number]

export const UPDATE_STATES = ['none', 'up-to-date', 'available', 'ready', 'deferred', 'downloading', 'installing', 'error'] as const
export type UpdatePreviewState = (typeof UPDATE_STATES)[number]

export const ECHO_STATES = ['idle', 'waiting', 'measured', 'error'] as const
export type EchoPreviewState = (typeof ECHO_STATES)[number]

const MEASURED_AT = '2026-11-10T12:00:00.000Z'
const nothing = () => {}
const done = () => Promise.resolve()

const device = (id: string, name: string, isInput: boolean, isDefault: boolean, channels = 2): DeviceInfo => ({
  id,
  name,
  driver: 'wasapiShared',
  isInput,
  isDefault,
  channels,
  sampleRates: [44100, 48000],
})

const INPUTS = [device('in-scarlett', 'Scarlett Solo USB', true, true), device('in-mic', '마이크 배열 (Realtek Audio)', true, false)]
const OUTPUTS = [device('out-scarlett', 'Scarlett Solo USB', false, true), device('out-speaker', '스피커 (Realtek Audio)', false, false)]

const ENGINE_STATS: EngineStats = engineStatsFixture({
  running: true,
  sampleRate: 48000,
  deviceBuffer: 128,
  inputLevel: 0.62,
  outputLevel: 0.95,
  paLevel: 0,
  paMonitor: false,
  mixTap: null,
  xruns: 0,
  estLatencyMs: 10.3,
  resampler: null,
  threadPolicy: { worker: { highQos: 'applied', pCores: 'off' }, netRecv: null, pCoreMode: 'off', adaptive: null },
  peers: [],
})

const LIVE_PEERS = [
  { peerId: 'a1b2c3d4-peer-one', bufferMs: 12.4, targetMs: 10, concealPct: 0.3, corrTimePct: 2 },
  { peerId: 'e5f6a7b8-peer-two', bufferMs: 21.9, targetMs: 20, concealPct: 1.8, corrTimePct: 6 },
]

export const LOOPBACK_REPORT: LoopbackReport = {
  verdict: 'ok',
  message: '8회 중 8회 검출, 흩어짐 0.21ms.',
  runs: [],
  detectedRuns: 8,
  roundTripMs: 9.85,
  minMs: 9.75,
  maxMs: 9.96,
  stdDevMs: 0.07,
  sampleRate: 48000,
  inputBufferFrames: 128,
  outputBufferFrames: 128,
  bufferRoundTripMs: 5.33,
  driverInputLatencyMs: 3.1,
  driverOutputLatencyMs: 4.2,
  driverRoundTripMs: 7.3,
  estLatencyMs: 10.33,
  offsetMs: 4.52,
  driverErrorMs: 2.55,
  correctedEstLatencyMs: 14.85,
  backend: 'wasapiExclusive',
}

const UNSTABLE_REPORT: LoopbackReport = {
  ...LOOPBACK_REPORT,
  verdict: 'unstable',
  message: '측정마다 값이 크게 다릅니다(흩어짐 7.4ms). 직접 모니터가 꺼져 있는지 확인하세요.',
  minMs: 8.1,
  maxMs: 15.5,
  stdDevMs: 2.6,
}

export const ECHO_REPORT: EchoReport = {
  verdict: 'ok',
  message: '8회 중 8회 검출, 흩어짐 1.9ms.',
  peerId: 'a1b2c3d4-peer-one',
  runs: [41.2, 40.8, 42.1, 41.5, 40.2, 41.9, 41.1, 40.9],
  detectedRuns: 8,
  usedRuns: 8,
  excludedRuns: 0,
  outlierIndex: null,
  roundTripMs: 41.15,
  minMs: 40.2,
  maxMs: 42.1,
  stdDevMs: 0.6,
  spreadMs: 1.9,
  peerEchoDelayMs: 5.3,
  oneWayMs: 17.9,
  networkRttMs: 14.2,
  jitterBufferMs: 12,
  frameMs: 5,
  localLatencyMs: 10.3,
  inputBufferMs: 2.67,
  outputBufferMs: 2.67,
  mouthToEarMs: 34.1,
  residualMs: 4.6,
  path: 'public',
}

function loopbackMeasure(report: LoopbackReport | null, over: Partial<LoopbackMeasure> = {}): LoopbackMeasure {
  return {
    runs: 8,
    setRuns: nothing,
    busy: false,
    error: null,
    result: report && {
      report,
      text: loopbackText(report, { at: MEASURED_AT, device: 'Scarlett Solo USB (wasapiExclusive), 버퍼 128, 프레임 5ms' }),
      fileName: measureFileName('loopback', MEASURED_AT),
      usedOffset: report.verdict === 'ok' ? report.offsetMs : null,
      stored: report.verdict === 'ok',
      cleared: false,
    },
    run: nothing,
    cancel: nothing,
    clearOffset: nothing,
    ...over,
  }
}

/** 가짜 설정 값(장치 둘씩, 기본 설정 = "균형" 프리셋). `over`로 상태를 덮는다 */
export function fakeSettings(over: Partial<AudioSettingsContextType> = {}): AudioSettingsContextType {
  return {
    isNativeMode: true,
    devices: [...INPUTS, ...OUTPUTS],
    inputDevices: INPUTS,
    outputDevices: OUTPUTS,
    selectedInputDevice: INPUTS[0],
    config: { ...DEFAULT_ENGINE_CONFIG, ...ENGINE_PRESETS.balanced.fields },
    issues: [],
    selectedPreset: 'balanced',
    updateConfig: () => true,
    applyPreset: nothing,
    refreshDevices: done,
    isLoading: false,
    error: null,
    isSaving: false,
    migrated: false,
    supportedDrivers: ['wasapiShared', 'wasapiExclusive'],
    fallbackNotice: null,
    missingDevices: { input: null, output: null },
    prepareRunConfig: () => Promise.reject(new Error('미리보기에는 엔진이 없습니다')),
    engineThreadPolicy: null,
    isTesting: false,
    testStats: new TestStatsStore(),
    testError: null,
    startTest: done,
    stopTest: done,
    engineInUse: false,
    setEngineInUse: nothing,
    ...over,
  }
}

export const fakeDiagnostics = (over: Partial<DiagnosticsExportControl> = {}): DiagnosticsExportControl => ({ kind: 'idle', busy: false, text: null, run: nothing, ...over })

type ViewState = Pick<AudioSettingsViewProps, 'settings' | 'liveStats' | 'measure' | 'diagnostics' | 'applyJitterProfile'>

/** 돌고 있는 테스트 모니터(레벨이 차 있는 저장소) */
function testing(): Pick<AudioSettingsContextType, 'isTesting' | 'testStats' | 'engineThreadPolicy'> {
  const store = new TestStatsStore()
  store.set(ENGINE_STATS)
  return { isTesting: true, testStats: store, engineThreadPolicy: DEFAULT_ENGINE_CONFIG.threadPolicy ?? null }
}

/** 미리보기 상태 하나의 화면 인자 */
export function audioPreview(state: AudioPreviewState): ViewState {
  const view = (settings: Partial<AudioSettingsContextType> = {}, rest: Partial<ViewState> = {}): ViewState => {
    const all = fakeSettings(settings)
    return { settings: all, liveStats: null, measure: loopbackMeasure(null), diagnostics: fakeDiagnostics(), applyJitterProfile: nothing, ...rest }
  }
  switch (state) {
    case 'ready':
      return view()
    case 'web':
      return view({ isNativeMode: false })
    case 'loading':
      return view({ isLoading: true })
    case 'error':
      return view({ error: '오디오 장치를 열 수 없습니다: 다른 앱이 장치를 독점하고 있습니다.' })
    case 'device-missing':
      return view({
        config: { ...DEFAULT_ENGINE_CONFIG, ...ENGINE_PRESETS.balanced.fields, inputDevice: 'wasapi:in:Focusrite USB Audio' },
        missingDevices: { input: 'wasapi:in:Focusrite USB Audio', output: null },
        fallbackNotice: '저장된 입력 장치를 이 PC에서 찾을 수 없어 이번에는 기본 장치로 시작합니다. 저장된 설정은 그대로입니다.',
        migrated: true,
      })
    case 'testing':
      return view(testing())
    case 'measuring':
      return view(testing(), { measure: loopbackMeasure(null, { busy: true }) })
    case 'measured':
      return view(testing(), { measure: loopbackMeasure(LOOPBACK_REPORT) })
    case 'unstable':
      return view(testing(), { measure: loopbackMeasure(UNSTABLE_REPORT) })
    case 'in-room':
      return view({ engineInUse: true, engineThreadPolicy: DEFAULT_ENGINE_CONFIG.threadPolicy ?? null }, { liveStats: { peers: LIVE_PEERS, threadPolicy: ENGINE_STATS.threadPolicy } })
  }
}

/** 앱 업데이트 상태(없으면 null — 업데이트 절과 배너를 그리지 않는다) */
export function updatePreview(state: UpdatePreviewState): UpdateStatus | null {
  switch (state) {
    case 'none':
      return null
    case 'up-to-date':
      return { kind: 'upToDate' }
    case 'available':
      return { kind: 'available', version: '0.9.0', ready: false }
    case 'ready':
      return { kind: 'available', version: '0.9.0', ready: true }
    case 'deferred':
      return { kind: 'deferred', version: '0.9.0', ready: true }
    case 'downloading':
      return { kind: 'downloading', version: '0.9.0', downloaded: 12_400_000, total: 31_000_000 }
    case 'installing':
      return { kind: 'installing', version: '0.9.0' }
    case 'error':
      return { kind: 'error', message: '업데이트 서버에 연결할 수 없습니다.' }
  }
}

/** 에코 측정 대화상자 상태 */
export function echoPreview(state: EchoPreviewState): EchoMeasure {
  const base: EchoMeasure = { busy: false, error: null, result: null, run: nothing, cancel: nothing }
  switch (state) {
    case 'idle':
      return base
    case 'waiting':
      return { ...base, busy: true }
    case 'measured':
      return { ...base, result: { report: ECHO_REPORT, text: echoText(ECHO_REPORT, { at: MEASURED_AT, peerName: '도윤' }), fileName: measureFileName('echo', MEASURED_AT) } }
    case 'error':
      return { ...base, error: '상대가 30초 안에 허용하지 않았습니다.' }
  }
}
