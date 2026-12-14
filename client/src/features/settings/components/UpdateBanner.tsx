import { forwardRef } from 'react'
import type { UpdateStatus } from '../../../native/updater'
import { cx } from '../../../shared/ui/cx'
import { Icon, UiButton, uiText } from '../../../shared/ui/kit/core'
import { statusText } from '../updateStatusText'
import { UpdateInstallButton } from './UpdateInstallButton'
import styles from './UpdateBanner.module.css'

export interface UpdateBannerProps {
  status: UpdateStatus
  onInstall: () => void
  onDismiss: () => void
}

/** 화면 아래 가운데에 뜨는 앱 업데이트 알림의 모양. 띄울지와 높이 알리기는 UpdateNotice가 한다 */
export const UpdateBanner = forwardRef<HTMLDivElement, UpdateBannerProps>(function UpdateBanner({ status, onInstall, onDismiss }, ref) {
  const closable = status.kind === 'available' || status.kind === 'deferred'
  return (
    <div ref={ref} className={cx(uiText, styles.banner)} role="status" data-testid="update-notice" data-kind={status.kind}>
      <Icon name={status.kind === 'deferred' ? 'warning' : 'download'} className={styles.icon} />
      <span className={styles.text}>{statusText(status)}</span>
      <UpdateInstallButton status={status} onInstall={onInstall} size="sm" />
      {closable && (
        <UiButton size="sm" onClick={onDismiss}>
          나중에
        </UiButton>
      )}
    </div>
  )
})
