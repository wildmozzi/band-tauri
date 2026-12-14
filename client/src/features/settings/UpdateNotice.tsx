/**
 * 데스크톱 자동 업데이트 알림 (P2-1). 앱 시작 시 조용히 확인하고, 새 버전이 있으면 화면 아래 배너로 알린다. 앱 루트용.
 * 설정 화면의 "업데이트 확인"은 AudioSettingsPage. 로직과 연주 중 보류 규칙은 native/updater.ts,
 * 합주실 입장 여부는 RoomProvider가 setUpdaterInRoom(native/updaterGate)으로 알린다.
 * 이 파일은 지연 청크다 — 앱 루트는 UpdateNoticeGate.tsx가 데스크톱에서만 불러온다.
 * 떠 있는 동안 차지한 높이는 --ui-bottom-notice에 적어 둔다(hooks/useBottomNotice) — 미니 플레이어와 데스크톱 앱 합주실이 비켜 준다.
 */
import { useEffect, useRef } from 'react'
import { appUpdater, isUpdaterAvailable, useUpdateStatus } from '../../native/updater'
import { UpdateBanner } from './components/UpdateBanner'
import { useBottomNotice } from './hooks/useBottomNotice'
import { showsUpdateBanner } from './updateStatusText'

/** 앱 루트에 한 번 마운트. 시작 시 1회 확인. */
export function UpdateNotice() {
  const status = useUpdateStatus()
  useEffect(() => {
    // dev(`tauri dev`)에서는 자동 확인하지 않는다 — 설정 화면 버튼으로만.
    if (!isUpdaterAvailable() || import.meta.env.DEV) return
    void appUpdater.checkForUpdate({ silent: true })
  }, [])

  const ref = useRef<HTMLDivElement | null>(null)
  const visible = isUpdaterAvailable() && showsUpdateBanner(status)
  useBottomNotice(ref, visible)
  if (!visible) return null

  return <UpdateBanner ref={ref} status={status} onInstall={() => void appUpdater.installUpdate()} onDismiss={() => appUpdater.dismiss()} />
}
