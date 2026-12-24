import { useState } from 'react'
import { engineCancelMeasure, engineMeasureLoopback, type LoopbackReport } from '../../../native/engineApi'
import { engineErrorText } from '../../../native/engineErrors'
import { clearLoopbackOffset, rememberLoopbackOffset, storableOffset, tauriLoopbackOffsetDeps } from '../../../native/loopbackOffsetStore'
import { loopbackText } from '../../../native/measureFormat'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { measureFileName } from '../audioSettingsView'

export const LOOPBACK_RUN_OPTIONS = [5, 8, 10] as const
/** 테스트 엔진을 막 켰을 때 장치가 열리고 콜백이 안정될 때까지 기다리는 시간 */
const TEST_SETTLE_MS = 600

/** 끝난 측정 하나와 그 결과로 한 일 */
export interface LoopbackResult {
  report: LoopbackReport
  /** 복사·저장용 글 */
  text: string
  fileName: string
  /** 메트로놈 클릭 보정에 쓴 값(ms). 판정이 정상이 아니거나 범위 밖이면 null */
  usedOffset: number | null
  /** 보정값을 이 장치 구성에 저장했는지(앱을 다시 켜도 적용) */
  stored: boolean
  /** 사용자가 보정을 해제했는지 */
  cleared: boolean
}

export interface LoopbackMeasure {
  runs: number
  setRuns: (runs: number) => void
  busy: boolean
  error: string | null
  result: LoopbackResult | null
  run: () => void
  cancel: () => void
  clearOffset: () => void
}

type Settings = Pick<AudioSettingsContextType, 'isTesting' | 'startTest' | 'config' | 'selectedInputDevice'>

/**
 * 하드웨어 루프백 지연 측정(P1-1): 테스트 엔진에서 돈다(꺼져 있으면 먼저 켠다). 절차는 docs/MEASURE.md.
 * 정상 판정이면 엔진이 그 값으로 메트로놈 출력 지연을 보정한다(PR #57) — 엔진 기억은 앱 수명뿐이라 장치 구성별로 저장해 두고
 * 엔진 시작 때 다시 넣는다(P2-3c, native/loopbackOffsetStore).
 */
export function useLoopbackMeasure({ isTesting, startTest, config, selectedInputDevice }: Settings): LoopbackMeasure {
  const [runs, setRuns] = useState<number>(8)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [measured, setMeasured] = useState<{ report: LoopbackReport; at: string } | null>(null)
  /** 보정값을 저장한 장치 구성 키. null = 저장 안 됨 */
  const [appliedKey, setAppliedKey] = useState<string | null>(null)
  const [cleared, setCleared] = useState(false)

  const run = async () => {
    setError(null)
    setMeasured(null)
    setAppliedKey(null)
    setCleared(false)
    setBusy(true)
    try {
      if (!isTesting) {
        await startTest()
        await new Promise((resolve) => setTimeout(resolve, TEST_SETTLE_MS))
      }
      const report = await engineMeasureLoopback(runs)
      const at = new Date().toISOString()
      setMeasured({ report, at })
      setAppliedKey(await rememberLoopbackOffset(config, report, at, tauriLoopbackOffsetDeps()))
    } catch (err) {
      // 취소는 실패가 아니다(오류 줄 없음)
      setError(engineErrorText(err))
    } finally {
      setBusy(false)
    }
  }

  const clearOffset = async () => {
    const deps = tauriLoopbackOffsetDeps()
    if (appliedKey) clearLoopbackOffset(deps.storage, appliedKey)
    try {
      await deps.setOffset(null)
    } catch {
      // 엔진이 꺼져 있으면 엔진 기억은 앱 재시작 때 사라진다
    }
    setCleared(true)
  }

  const device = `${selectedInputDevice?.name ?? '기본 장치'} (${config.inputDriver}), 버퍼 ${config.bufferSize}, 프레임 ${config.frameMs}ms`
  return {
    runs,
    setRuns,
    busy,
    error,
    result: measured && {
      report: measured.report,
      text: loopbackText(measured.report, { at: measured.at, device }),
      fileName: measureFileName('loopback', measured.at),
      usedOffset: storableOffset(measured.report),
      stored: appliedKey !== null,
      cleared,
    },
    run: () => void run(),
    cancel: () => void engineCancelMeasure(),
    clearOffset: () => void clearOffset(),
  }
}
