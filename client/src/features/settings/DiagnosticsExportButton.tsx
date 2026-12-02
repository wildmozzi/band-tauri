import { diagExport } from '../../native/engineApi'
import { UiButton } from '../../shared/ui/kit'
import { DIAG_EXPORT_TITLE, useDiagnosticsExport } from './useDiagnosticsExport'
import styles from './DiagnosticsExportButton.module.css'

/** 합주실 엔진 진단 안의 "진단 내보내기" 버튼(P2-5, 데스크톱 앱). 설정 화면의 절은 components/DiagnosticsSection */
export function DiagnosticsExportButton({ exportFn = diagExport }: { /** 테스트 주입용 */ exportFn?: () => Promise<string | null> }) {
  const { kind, busy, text, run } = useDiagnosticsExport(exportFn)
  return (
    <span className={styles.export}>
      <UiButton size="sm" onClick={run} disabled={busy} title={DIAG_EXPORT_TITLE}>
        {busy ? '내보내는 중…' : '진단 내보내기'}
      </UiButton>
      {text && (
        <span className={styles.status} role="status" data-kind={kind}>
          {text}
        </span>
      )}
    </span>
  )
}
