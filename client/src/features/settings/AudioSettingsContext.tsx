/**
 * 네이티브 엔진 오디오 설정 (EngineConfig) 상태.
 * - 저장: profiles.audio_settings = { version: 2, engine: EngineConfig } (+ localStorage 캐시)
 * - 기기별 값은 계정에 올리지 않고 이 PC에만 둔다(deviceLocalSettings): 스레드 정책 `threadPolicy`(#245 재리뷰 L4),
 *   장치 쪽 값 — 드라이버·장치 id·입력 채널·버퍼 크기(P2-27 후속, 사용자 결정 2026-11-21). 코덱·프레임·모노/스테레오·지터는 계정.
 *   장치 쪽 값은 이 PC에 저장값이 없을 때만 한 번 계정(이 변경 전에 저장된 옛 장치 값)에서 초기값을 가져오고, 그 뒤로는
 *   계정 값으로 덮어쓰지 않는다. 같은 PC에서 계정을 바꿔 로그인해도 장치 설정은 그대로다(PC의 것).
 * - 구형 형식(lib/tauri.ts 시절)은 읽을 때 감지해서 새 형식으로 변환하고 다시 저장한다.
 * - 웹(비Tauri)에서는 장치 조회/테스트를 하지 않는다(연주는 앱 전용).
 * - 이 본체는 지연 묶음이다: 데스크톱 앱은 첫 그리기 전에 받아 두고(main.tsx), 웹은 이 본체를 그리지 않고 고정값을 쓴다(AudioSettingsGate).
 * - 저장된 장치·드라이버가 이 PC에 없으면 엔진 시작 직전(`prepareRunConfig`)에 이번 실행만 기본 장치로 넘어간다(P2-27).
 *   `config`(저장값)는 고치지 않는다 — 원래 PC로 돌아가면 그대로 동작해야 하고, 사용자가 직접 바꿀 때만 저장된다.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Json } from '../../shared/lib/database.types'
import { isSupabaseConfigured } from '../../shared/lib/supabaseClient'
import { profileApi, useAudioSettingsQuery, useAuth } from '../auth'
import {
  engineErrorMessage,
  engineListDevices,
  engineSupportedDrivers,
  isNativeApp,
  type DeviceInfo,
  type DriverKind,
  type EngineConfig,
  type ThreadPolicyConfig,
} from '../../native/engineApi'
import {
  DEFAULT_ENGINE_CONFIG,
  applyPreset as applyPresetToConfig,
  isPayloadAllowed,
  matchPreset,
  normalizeInputChannels,
  parseStoredSettings,
  accountDeviceSettings,
  pickDeviceSettings,
  toAccountStored,
  withDeviceLocal,
  withDeviceSettings,
  type DeviceSettings,
  validateEngineConfig,
  type EnginePresetId,
} from '../../native/engineConfig'
import { SettingsSaveGate } from '../../native/settingsSync'
import type { RunConfig } from '../../native/deviceFallback'
import {
  hasDeviceSettings,
  loadDeviceSettings,
  loadDeviceThreadPolicy,
  saveDeviceSettings,
  saveDeviceThreadPolicy,
} from './deviceLocalSettings'
import { TestMonitorController } from './testMonitorController'
import { AudioSettingsContext, type AudioSettingsContextType, type PreparedRun } from './audioSettingsHook'

// 컨텍스트·훅·모양은 첫 화면 묶음의 audioSettingsHook에 있다 — 이 파일(본체)은 지연 묶음이다(AudioSettingsGate). 예전 경로로도 읽게 다시 내보낸다
// eslint-disable-next-line react-refresh/only-export-components
export { AudioSettingsContext, useAudioSettings, type AudioSettingsContextType, type PreparedRun } from './audioSettingsHook'

/** 폴백 판단은 데스크톱 앱에서만 쓴다 — 웹 첫 화면 묶음에 싣지 않는다(bundle-budget e2e) */
const loadDeviceFallback = () => import('../../native/deviceFallback')

const STORAGE_KEY = 'band_engine_config_v2'
const SAVE_DEBOUNCE_MS = 600

/**
 * 로컬 캐시(계정 설정 사본) + 이 기기의 값. 옛 캐시에 들어 있던 `threadPolicy`는 쓰지 않는다(deviceLocalSettings 참고).
 * 이 PC에 장치 저장값이 아직 없으면(이 변경 전 설정) 옛 캐시에 남은 장치 값을 쓴다 — 이 PC에서 마지막으로 쓰던 값이다.
 * 저장은 계정을 읽을 때(이행 — 계정의 옛 장치 값보다 이 캐시 값이 먼저) 또는 사용자가 바꿀 때 한다.
 */
function loadLocal(): EngineConfig {
  let config: EngineConfig = { ...DEFAULT_ENGINE_CONFIG }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) config = parseStoredSettings(JSON.parse(raw)).config
  } catch {
    // 저장소 접근 불가/손상
  }
  const device = loadDeviceSettings() ?? loadCachedDevice()
  if (device) config = withDeviceSettings(config, device)
  return withDeviceLocal(config, loadDeviceThreadPolicy())
}

/**
 * 옛 로컬 캐시(`band_engine_config_v2`, 이 변경 전 형식)에 남은 장치 값. 없으면 null.
 * 옛 앱은 이 PC에서 계정을 읽거나 편집할 때마다 캐시를 다시 썼으므로 이 PC에서 마지막으로 쓴 장치다 —
 * 마지막으로 저장한 PC(다른 PC일 수 있다)의 값인 계정 쪽 옛 장치 값보다 이 PC에 맞을 가능성이 높다(#256 리뷰 M1).
 * `saveLocal`이 한 번 돌면 캐시에서 장치 필드가 빠지지만, 그때는 이 PC 저장값이 함께 써져 그쪽이 먼저다.
 */
function loadCachedDevice(): DeviceSettings | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? accountDeviceSettings(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

/** 이름 없는 장치는 쓰지 않는다 */
function usableDevices(list: DeviceInfo[]): DeviceInfo[] {
  return list.filter((d) => d.name && d.name.trim() !== '')
}

function saveLocal(config: EngineConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(toAccountStored(config)))
  } catch {
    // 무시
  }
  saveDeviceSettings(config)
  saveDeviceThreadPolicy(config.threadPolicy)
}

export function AudioSettingsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const [isNativeMode] = useState(isNativeApp)
  const [devices, setDevices] = useState<DeviceInfo[]>([])
  /** 장치 목록을 한 번이라도 받았는지(못 받았으면 폴백 판단을 하지 않는다 — 엔진이 직접 찾게 둔다) */
  const [devicesKnown, setDevicesKnown] = useState(false)
  const [config, setConfig] = useState<EngineConfig>(loadLocal)
  const [isLoading, setIsLoading] = useState(isNativeMode)
  const [error, setError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [migrated, setMigrated] = useState(false)
  const [supportedDrivers, setSupportedDrivers] = useState<DriverKind[] | null>(null)
  const [engineThreadPolicy, setEngineThreadPolicy] = useState<ThreadPolicyConfig | null>(null)
  const [engineInUse, setEngineInUse] = useState(false)

  // 저장 게이트: 사용자 전환 시 초기화, 그 사용자의 DB 값을 읽기 전에는 저장하지 않음 (M7, L1)
  const gateRef = useRef(new SettingsSaveGate())
  const localDirtyRef = useRef(false)
  const configRef = useRef(config)
  configRef.current = config

  // --- DB 로드 (로그인 사용자, features/auth의 useAudioSettingsQuery) ---
  const userId = user?.id ?? null
  const stored = useAudioSettingsQuery(userId)
  const storedReady = stored.isSuccess
  const storedData = stored.data
  const storedError = stored.error
  useEffect(() => {
    if (storedError) console.warn('[AudioSettings] DB 설정 로드 실패:', storedError)
  }, [storedError])
  useEffect(() => {
    const gate = gateRef.current
    gate.setUser(userId)
    // 읽기 실패(행 없음 포함)면 loaded로 표시하지 않는다 → 그 사용자 동안 DB 저장 안 함
    if (!userId || !isSupabaseConfigured() || !gate.shouldLoad(userId) || !storedReady) return
    let cancelled = false
    void (async () => {
      try {
        if (storedData) {
          const parsed = parseStoredSettings(storedData)
          // 장치 쪽 값은 이 PC의 것을 쓴다. 이 PC에 저장값이 없을 때만(이 변경 전 설정·새 PC) 한 번 초기값을 정한다:
          // ① 옛 로컬 캐시의 장치 값(이 PC에서 마지막으로 쓴 값, #256 리뷰 M1) ② 캐시도 없으면(새로 설치한 PC) 계정에 남은
          // 옛 장치 값 — 그 장치가 이 PC에 없으면 엔진 시작 때 이번 실행만 기본 장치로 넘어간다(P2-27) ③ 둘 다 없으면 지금 값.
          // 정한 값은 saveLocal로 이 PC 값으로 굳는다.
          const device =
            loadDeviceSettings() ??
            loadCachedDevice() ??
            accountDeviceSettings(storedData) ??
            pickDeviceSettings(configRef.current)
          // 계정 값에 옛 threadPolicy가 있어도 쓰지 않고 이 기기의 값을 유지한다(#245 재리뷰 L4)
          const next = withDeviceLocal(
            withDeviceSettings(parsed.config, device),
            configRef.current.threadPolicy ?? loadDeviceThreadPolicy(),
          )
          setConfig(next)
          saveLocal(next)
          if (parsed.migrated) {
            setMigrated(true)
            // 변환 저장 실패는 무시한다(다음 변경 때 다시 저장됨 — 기존 동작)
            await profileApi.saveAudioSettings(userId, toAccountStored(parsed.config) as unknown as Json).catch(() => {})
            console.log('[AudioSettings] 구형 오디오 설정을 새 형식으로 변환했습니다')
          }
        } else if (!hasDeviceSettings()) {
          // 계정에 설정이 없다(새 계정) → 지금 장치 값을 이 PC 값으로 굳힌다(이후 다른 계정의 옛 장치 값으로 바뀌지 않게)
          saveDeviceSettings(configRef.current)
        }
        // 취소된 로드(StrictMode 이중 effect, 사용자 전환)는 loaded로 표시하지 않는다 → 다음 effect가 다시 적용
        if (!cancelled) gate.markLoaded(userId)
      } catch (err) {
        console.warn('[AudioSettings] DB 설정 로드 실패:', err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [userId, storedReady, storedData])

  // --- 저장 (변경 시 디바운스) ---
  useEffect(() => {
    if (localDirtyRef.current) saveLocal(config)
    const gate = gateRef.current
    gate.setUser(userId)
    if (!userId || !isSupabaseConfigured() || !gate.shouldSave(userId)) return
    const timer = setTimeout(async () => {
      if (!gate.shouldSave(userId)) return
      setIsSaving(true)
      try {
        await profileApi.saveAudioSettings(userId, toAccountStored(config) as unknown as Json)
      } catch (err) {
        console.warn('[AudioSettings] DB 저장 실패:', err)
      } finally {
        setIsSaving(false)
      }
    }, SAVE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [config, userId])

  // --- 장치 ---
  const refreshDevices = useCallback(async () => {
    if (!isNativeMode) return
    setIsLoading(true)
    setError(null)
    try {
      const list = await engineListDevices()
      setDevices(usableDevices(list))
      setDevicesKnown(true)
    } catch (err) {
      setError(engineErrorMessage(err))
    } finally {
      setIsLoading(false)
    }
  }, [isNativeMode])

  useEffect(() => {
    void refreshDevices()
  }, [refreshDevices])

  // --- 지원 드라이버 (P2-7): 빌드마다 고정이라 한 번만 묻는다 ---
  // 엔진 시작 직전에 아직 응답 전이면 같은 요청을 기다린다(prepareRunConfig)
  const supportedPromiseRef = useRef<Promise<DriverKind[] | null> | null>(null)
  useEffect(() => {
    if (!isNativeMode) return
    let cancelled = false
    supportedPromiseRef.current ??= engineSupportedDrivers()
    void supportedPromiseRef.current.then((list) => {
      if (!cancelled) setSupportedDrivers(list)
    })
    return () => {
      cancelled = true
    }
  }, [isNativeMode])

  // 저장된 드라이버를 이 배포본이 지원하지 않거나 저장된 장치가 이 PC에 없으면 이번 실행만 기본 장치로(P2-27).
  // 예전(P2-7)에는 여기서 config(저장값)를 지원 드라이버로 바꿔 다음 편집 때 계정에 저장됐다 — 다른 PC의 ASIO 설정을 지웠다.
  // 이제는 저장값을 두고 안내만 한다(설정 화면은 시작 전 안내, 엔진 시작 때는 prepareRunConfig가 고친 사본을 넘긴다).
  const knownDevices = devicesKnown ? devices : null
  const [previewNotice, setPreviewNotice] = useState<string | null>(null)
  useEffect(() => {
    if (!isNativeMode) return
    let cancelled = false
    loadDeviceFallback().then(
      (m) => {
        if (cancelled) return
        const run = m.resolveRunConfig(config, knownDevices, supportedDrivers)
        setPreviewNotice(m.fallbackNotice(run.fallbacks, 'future'))
      },
      (err: unknown) => console.warn('[AudioSettings] 장치 폴백 모듈을 불러오지 못했습니다:', err),
    )
    return () => {
      cancelled = true
    }
  }, [isNativeMode, config, knownDevices, supportedDrivers])

  const inputDevices = useMemo(
    () => devices.filter((d) => d.isInput && d.driver === config.inputDriver),
    [devices, config.inputDriver],
  )
  const outputDevices = useMemo(
    () => devices.filter((d) => !d.isInput && d.driver === config.outputDriver),
    [devices, config.outputDriver],
  )
  // 저장된 장치 id가 지금(저장된 드라이버의) 장치 목록에 없는 방향 — 설정 화면이 "(이 PC에 없음) 이름" 선택지로 그대로 보인다.
  // 드라이버를 이 배포본에서 쓸 수 없는 경우(ASIO 저장 + ASIO 없는 빌드)도 포함한다(#251 리뷰 Low-3). 목록을 모르면 null
  const missingDevices = useMemo(() => {
    if (!devicesKnown) return { input: null, output: null }
    const miss = (id: string | null, list: DeviceInfo[]) => (id && !list.some((d) => d.id === id) ? id : null)
    return { input: miss(config.inputDevice, inputDevices), output: miss(config.outputDevice, outputDevices) }
  }, [devicesKnown, config.inputDevice, config.outputDevice, inputDevices, outputDevices])
  const selectedInputDevice = useMemo(() => {
    if (config.inputDevice) return inputDevices.find((d) => d.id === config.inputDevice) ?? null
    return inputDevices.find((d) => d.isDefault) ?? null
  }, [inputDevices, config.inputDevice])

  const issues = useMemo(() => validateEngineConfig(config, selectedInputDevice), [config, selectedInputDevice])
  const selectedPreset = useMemo(() => matchPreset(config), [config])

  // --- 엔진 시작 직전: 이번 실행 설정 (P2-27) ---
  const devicesRef = useRef<DeviceInfo[] | null>(knownDevices)
  devicesRef.current = knownDevices
  const selectedInputDeviceRef = useRef(selectedInputDevice)
  selectedInputDeviceRef.current = selectedInputDevice
  const prepareRunConfig = useCallback(async (): Promise<PreparedRun> => {
    const saved = configRef.current
    let fallback: typeof import('../../native/deviceFallback')
    try {
      fallback = await loadDeviceFallback()
    } catch (err) {
      // 폴백 모듈을 못 불러와도(청크 로드 실패 등) 시작은 막지 않는다 — 저장된 설정 그대로(폴백 전 동작, #251 리뷰 Low-1)
      console.warn('[AudioSettings] 장치 폴백 모듈을 불러오지 못해 저장된 설정 그대로 시작합니다:', err)
      const issues = validateEngineConfig(saved, selectedInputDeviceRef.current)
      if (issues.length === 0) setEngineThreadPolicy(saved.threadPolicy ?? null)
      return { config: saved, notice: null, issues }
    }
    const { needsDeviceRecheck, noDeviceMessage, resolveRunConfig, runInputDevice } = fallback
    const supported = supportedPromiseRef.current ? await supportedPromiseRef.current : null
    let list = devicesRef.current
    // 저장된 장치가 목록에 없으면 시작 전에 한 번 새로 받아 본다(앱을 켠 뒤 인터페이스를 꽂은 경우). 있으면 바로 시작.
    // 드라이버 폴백을 먼저 적용해 판단하므로 ASIO 저장 + ASIO 없는 빌드라도 매번 다시 받지 않는다(#251 리뷰 Low-2)
    if (list && needsDeviceRecheck(saved, list, supported)) {
      try {
        list = usableDevices(await engineListDevices())
        setDevices(list)
      } catch {
        // 목록을 다시 못 받으면 마지막 목록으로 판단한다
      }
    }
    const run: RunConfig = resolveRunConfig(saved, list, supported)
    const issues = validateEngineConfig(run.config, runInputDevice(run.config, list))
    const noDevice = noDeviceMessage(run.noDevices, run.config)
    if (noDevice) issues.unshift({ field: run.noDevices[0] === 'input' ? 'inputDevice' : 'outputDevice', message: noDevice })
    if (issues.length === 0) setEngineThreadPolicy(run.config.threadPolicy ?? null)
    return { config: run.config, notice: issues.length === 0 ? run.notice : null, issues }
  }, [])

  // --- 테스트 모니터 (React 밖 컨트롤러 — testMonitorController) ---
  const engineInUseRef = useRef(engineInUse)
  engineInUseRef.current = engineInUse
  const [testMonitor] = useState(
    () =>
      new TestMonitorController({
        isNativeMode,
        isEngineInUse: () => engineInUseRef.current,
        prepareRunConfig,
        savedConfig: () => configRef.current,
      }),
  )
  useEffect(() => () => testMonitor.dispose(), [testMonitor])
  const { isTesting, testError, testNotice, testResetNotice } = useSyncExternalStore(testMonitor.subscribe, testMonitor.getState)
  const testStats = testMonitor.stats
  const startTest = testMonitor.start
  const stopTest = testMonitor.stop

  // 합주 엔진이 시작되면 테스트 중지
  useEffect(() => {
    if (engineInUse) void stopTest()
  }, [engineInUse, stopTest])

  // --- 설정 변경 ---
  const commit = useCallback((next: EngineConfig) => {
    localDirtyRef.current = true
    gateRef.current.markEdited()
    setConfig(next)
    // 테스트 중 설정이 바뀌면 이전 설정의 테스트는 중지(드라이버 리셋으로 다시 여는 대기 중에도 — #263 리뷰 L-2)
    testMonitor.configChanged()
  }, [testMonitor])

  const updateConfig = useCallback((patch: Partial<EngineConfig>): boolean => {
    const next: EngineConfig = { ...config, ...patch }

    // 드라이버가 바뀌면 다른 드라이버의 장치 id는 무효
    if (patch.inputDriver && patch.inputDriver !== config.inputDriver && patch.inputDevice === undefined) {
      next.inputDevice = null
    }
    if (patch.outputDriver && patch.outputDriver !== config.outputDriver && patch.outputDevice === undefined) {
      next.outputDevice = null
    }
    // 채널 수/입력 장치 변경 시 입력 채널 정리
    if (patch.channels !== undefined || patch.inputDevice !== undefined || patch.inputDriver !== undefined || patch.inputChannels !== undefined) {
      const device = next.inputDevice
        ? devices.find((d) => d.id === next.inputDevice)
        : devices.find((d) => d.isInput && d.isDefault && d.driver === next.inputDriver)
      next.inputChannels = normalizeInputChannels(next.channels, next.inputChannels, device?.channels)
    }
    if (!isPayloadAllowed(next.codec, next.channels, next.frameMs, next.opusBitrate)) {
      return false
    }
    commit(next)
    return true
  }, [config, devices, commit])

  const applyPreset = useCallback((preset: EnginePresetId) => {
    commit(applyPresetToConfig(config, preset, selectedInputDevice))
  }, [config, selectedInputDevice, commit])

  const fallbackNotice = (isTesting ? (testResetNotice ?? testNotice) : null) ?? previewNotice
  const value = useMemo<AudioSettingsContextType>(
    () => ({
      isNativeMode,
      devices,
      inputDevices,
      outputDevices,
      selectedInputDevice,
      config,
      issues,
      selectedPreset,
      updateConfig,
      applyPreset,
      refreshDevices,
      isLoading,
      error,
      isSaving,
      migrated,
      supportedDrivers,
      fallbackNotice,
      missingDevices,
      prepareRunConfig,
      engineThreadPolicy,
      isTesting,
      testStats,
      testError,
      startTest,
      stopTest,
      engineInUse,
      setEngineInUse,
    }),
    [
      isNativeMode, devices, inputDevices, outputDevices, selectedInputDevice, config, issues, selectedPreset, updateConfig,
      applyPreset, refreshDevices, isLoading, error, isSaving, migrated, supportedDrivers, fallbackNotice, missingDevices,
      prepareRunConfig, engineThreadPolicy, isTesting, testStats, testError, startTest, stopTest, engineInUse,
    ],
  )

  return <AudioSettingsContext.Provider value={value}>{children}</AudioSettingsContext.Provider>
}
