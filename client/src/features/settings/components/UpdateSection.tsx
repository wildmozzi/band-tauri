import type { UpdateStatus } from '../../../native/updater'
import { UiButton } from '../../../shared/ui/kit'
import { statusText } from '../updateStatusText'
import { Hint, type HintProps } from './Hint'
import { SettingsSection } from './SettingsSection'
import { UpdateInstallButton } from './UpdateInstallButton'
import styles from './UpdateSection.module.css'

export interface UpdateSectionProps {
  status: UpdateStatus
  /** 설치된 앱 버전(모르면 빈 문자열) */
  appVersion: string
  onCheck: () => void
  onInstall: () => void
}

const STATUS_TONE: Partial<Record<UpdateStatus['kind'], HintProps['tone']>> = { error: 'bad', deferred: 'warn' }

/** 설정 화면의 앱 업데이트 절(P2-1): 지금 버전, 업데이트 확인, 설치. 화면 아래 배너는 UpdateNotice */
export function UpdateSection({ status, appVersion, onCheck, onInstall }: UpdateSectionProps) {
  const busy = status.kind === 'checking' || status.kind === 'downloading' || status.kind === 'installing'
  return (
    <SettingsSection title="앱 업데이트">
      <Hint>현재 버전 {appVersion || '알 수 없음'}</Hint>
      <div className={styles.actions}>
        <UiButton disabled={busy} onClick={onCheck}>
          업데이트 확인
        </UiButton>
        <UpdateInstallButton status={status} onInstall={onInstall} />
      </div>
      <div role="status">{status.kind !== 'idle' && <Hint tone={STATUS_TONE[status.kind] ?? 'sub'}>{statusText(status)}</Hint>}</div>
    </SettingsSection>
  )
}
