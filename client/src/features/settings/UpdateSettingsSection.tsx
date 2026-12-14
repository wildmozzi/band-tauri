// 설정 화면용 앱 업데이트 절 (P2-1). 앱 루트 배너는 UpdateNotice.tsx
import { appUpdater, isUpdaterAvailable, useUpdateStatus } from '../../native/updater'
import { UpdateSection } from './components/UpdateSection'
import { useAppVersion } from './hooks/useAppVersion'

/** 데스크톱 앱에서만 그린다 */
export function UpdateSettingsSection() {
  const status = useUpdateStatus()
  const available = isUpdaterAvailable()
  const appVersion = useAppVersion(available)
  if (!available) return null
  return <UpdateSection status={status} appVersion={appVersion} onCheck={() => void appUpdater.checkForUpdate()} onInstall={() => void appUpdater.installUpdate()} />
}
