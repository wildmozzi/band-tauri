import type { UpdateStatus } from '../../../native/updater'
import { UiButton } from '../../../shared/ui/kit'

export interface UpdateInstallButtonProps {
  status: UpdateStatus
  onInstall: () => void
  size?: 'sm' | 'md'
}

/** 새 버전이 있을 때만 보이는 설치 버튼 — 화면 아래 배너와 설정 화면이 같이 쓴다. 연주 중이라 미뤘으면 "다시 시도" */
export function UpdateInstallButton({ status, onInstall, size }: UpdateInstallButtonProps) {
  if (status.kind !== 'available' && status.kind !== 'deferred') return null
  return (
    <UiButton variant="primary" size={size} onClick={onInstall}>
      {status.kind === 'deferred' ? '다시 시도' : status.ready ? '지금 설치' : '지금 업데이트'}
    </UiButton>
  )
}
