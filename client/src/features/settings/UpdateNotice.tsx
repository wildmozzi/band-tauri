/**
 * 데스크톱 자동 업데이트 UI (P2-1).
 * - UpdateNotice(이 파일): 앱 시작 시 조용히 확인하고, 새 버전이 있으면 하단 배너로 알린다. 앱 루트용.
 * - UpdateSettingsSection(UpdateSettingsSection.tsx): 설정 화면의 "업데이트 확인" 버튼과 상태.
 * 로직과 연주 중 보류 규칙은 native/updater.ts. 합주실 입장 여부는 RoomProvider가 setUpdaterInRoom(native/updaterGate)으로 알린다.
 * 이 파일은 지연 청크다 — 앱 루트는 UpdateNoticeGate.tsx가 데스크톱에서만 불러온다.
 * 배너는 화면 아래 가운데에 떠 있다. 떠 있는 동안 차지한 높이(아래 여백 포함)를 --ui-bottom-notice에 적어 둔다 —
 * 미니 플레이어는 그 위로 올라가고, 창 하나를 꽉 쓰는 데스크톱 앱 합주실은 그만큼 아래를 비워 상태 줄·믹서가 가리지 않는다.
 */
import { useEffect, useRef } from 'react'
import { appUpdater, isUpdaterAvailable, useUpdateStatus } from '../../native/updater'
import { InstallButton } from './UpdateInstallButton'
import { statusText } from './updateStatusText'
import './UpdateNotice.css'

const BOTTOM_NOTICE_VAR = '--ui-bottom-notice'
/** 배너의 아래 여백(UpdateNotice.css의 bottom)과, 그 위에 놓이는 것과의 간격 */
const BOTTOM_OFFSET_PX = 24
const GAP_PX = 8

/** 앱 루트에 한 번 마운트. 시작 시 1회 확인. */
export function UpdateNotice() {
  const status = useUpdateStatus()
  useEffect(() => {
    // dev(`tauri dev`)에서는 자동 확인하지 않는다 — 설정 화면 버튼으로만.
    if (!isUpdaterAvailable() || import.meta.env.DEV) return
    void appUpdater.checkForUpdate({ silent: true })
  }, [])

  const ref = useRef<HTMLDivElement | null>(null)
  const show =
    status.kind === 'available' ||
    status.kind === 'deferred' ||
    status.kind === 'downloading' ||
    status.kind === 'installing'
  const visible = isUpdaterAvailable() && show
  useEffect(() => {
    const el = ref.current
    if (!visible || !el) return
    const root = document.documentElement
    const publish = () => root.style.setProperty(BOTTOM_NOTICE_VAR, `${el.offsetHeight + BOTTOM_OFFSET_PX + GAP_PX}px`)
    publish()
    // 글이 바뀌거나(내려받는 중…) 창 폭이 줄어 줄이 바뀌면 높이가 달라진다
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish)
    observer?.observe(el)
    return () => {
      observer?.disconnect()
      root.style.removeProperty(BOTTOM_NOTICE_VAR)
    }
  }, [visible])
  if (!visible) return null

  const closable = status.kind === 'available' || status.kind === 'deferred'
  return (
    <div ref={ref} className={`update-notice ${status.kind}`} role="status">
      <span className="update-notice-text">{statusText(status)}</span>
      <InstallButton status={status} />
      {closable && (
        <button type="button" className="update-btn" onClick={() => appUpdater.dismiss()}>
          나중에
        </button>
      )}
    </div>
  )
}
