import { Icon, UiButton } from '../../../shared/ui/kit'
import { DIAG_EXPORT_TITLE, type DiagnosticsExportControl } from '../useDiagnosticsExport'
import { Hint } from './Hint'
import { SettingsSection } from './SettingsSection'

/**
 * 진단 내보내기 절(P2-5). 저장 위치는 Rust 쪽 대화상자(diag_export)에서 고른다.
 * zip 내용: 엔진 통계 타임라인(최근 60분, 1초 간격), 엔진 설정·장치, 앱/OS 정보, 마스킹된 앱 로그.
 * 합주실 엔진 진단의 작은 버튼은 DiagnosticsExportButton.
 */
export function DiagnosticsSection({ diagnostics }: { diagnostics: DiagnosticsExportControl }) {
  return (
    <SettingsSection title="진단 내보내기">
      <Hint>
        합주 중 끊김·지연이 있었다면 바로 눌러 저장한 뒤 개발자에게 보내 주세요. 최근 60분의 엔진 통계(버퍼·은닉·손실·RTT·경로·xrun), 오디오 설정·장치, 앱/OS
        버전, 앱 로그가 들어갑니다. 토큰·이메일은 빼고, IP는 대역만, 사용자 id는 가명으로 바꿉니다.
      </Hint>
      <div>
        <UiButton icon={<Icon name="download" />} onClick={diagnostics.run} disabled={diagnostics.busy} title={DIAG_EXPORT_TITLE}>
          {diagnostics.busy ? '내보내는 중…' : '진단 내보내기'}
        </UiButton>
      </div>
      <div role="status">{diagnostics.text && <Hint tone={diagnostics.kind === 'error' ? 'bad' : 'sub'}>{diagnostics.text}</Hint>}</div>
    </SettingsSection>
  )
}
