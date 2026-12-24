import { useState } from 'react'
import { engineErrorText } from '../../native/engineErrors'
import { diagStatusText, type DiagExportStatus } from '../../native/diagFormat'

export const DIAG_EXPORT_TITLE = '끊김·지연 원인 분석용 자료(엔진 통계·설정·로그)를 zip으로 저장합니다'

export interface DiagnosticsExportControl {
  kind: DiagExportStatus['kind']
  busy: boolean
  /** 결과 글(저장 경로·취소·실패). 아직 없으면 null */
  text: string | null
  run: () => void
}

/** 진단 내보내기 실행과 결과 문구 — 설정 화면의 절과 합주실의 작은 버튼이 같이 쓴다 */
export function useDiagnosticsExport(exportFn: () => Promise<string | null>): DiagnosticsExportControl {
  const [status, setStatus] = useState<DiagExportStatus>({ kind: 'idle' })
  const run = async () => {
    setStatus({ kind: 'busy' })
    try {
      const path = await exportFn()
      setStatus(path ? { kind: 'saved', path } : { kind: 'cancelled' })
    } catch (err) {
      setStatus({ kind: 'error', message: engineErrorText(err) ?? '' })
    }
  }
  return { kind: status.kind, busy: status.kind === 'busy', text: diagStatusText(status), run: () => void run() }
}
