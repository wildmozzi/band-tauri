import { useState } from 'react'
import { engineCancelMeasure, engineMeasureEchoPeer, engineSetEchoMode, type EchoReport } from '../../../native/engineApi'
import { engineErrorText } from '../../../native/engineErrors'
import { echoText } from '../../../native/measureFormat'
import { measureFileName } from '../audioSettingsView'

const ECHO_CLICKS = 8
/** 상대가 허용하기를 기다리는 시간 */
const ECHO_WAIT_MS = 30_000

export interface EchoResult {
  report: EchoReport
  /** 복사·저장용 글 */
  text: string
  fileName: string
}

export interface EchoMeasure {
  busy: boolean
  error: string | null
  result: EchoResult | null
  run: () => void
  cancel: () => void
}

/** 측정하는 쪽(P1-1): 상대에게 에코를 요청하고 클릭으로 네트워크 포함 왕복을 잰다(`engine_measure_echo_peer`) */
export function useEchoMeasure(peerId: string, peerName: string): EchoMeasure {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [measured, setMeasured] = useState<{ report: EchoReport; at: string } | null>(null)

  const run = async () => {
    setBusy(true)
    setError(null)
    setMeasured(null)
    try {
      const report = await engineMeasureEchoPeer(peerId, ECHO_CLICKS, ECHO_WAIT_MS)
      setMeasured({ report, at: new Date().toISOString() })
    } catch (err) {
      setError(engineErrorText(err))
    } finally {
      setBusy(false)
    }
  }

  return {
    busy,
    error,
    result: measured && {
      report: measured.report,
      text: echoText(measured.report, { at: measured.at, peerName }),
      fileName: measureFileName('echo', measured.at),
    },
    run: () => void run(),
    cancel: () => void engineCancelMeasure(),
  }
}

export interface EchoConsentControl {
  /** 이번 요청을 거절했는지(요청이 끝나면 다음 요청을 다시 묻는다) */
  dismissed: boolean
  error: string | null
  accept: () => void
  dismiss: () => void
  stop: () => void
}

/** 에코하는 쪽: 상대의 요청을 허용·거절하고, 응답 중이면 멈춘다(`engine_set_echo_mode`) */
export function useEchoConsent(peerId: string, requested: boolean): EchoConsentControl {
  const [dismissed, setDismissed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!requested && dismissed) setDismissed(false)

  const accept = async () => {
    setError(null)
    try {
      await engineSetEchoMode(peerId, true)
    } catch (err) {
      setError(engineErrorText(err))
    }
  }

  const stop = async () => {
    try {
      await engineSetEchoMode(peerId, false)
    } catch (err) {
      setError(engineErrorText(err))
    }
  }

  return { dismissed, error, accept: () => void accept(), dismiss: () => setDismissed(true), stop: () => void stop() }
}
