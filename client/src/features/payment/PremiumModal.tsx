import { reloadApp } from '../../native/reloadApp'
import { preloadableModule, preloadErrorText, type PreloadErrorContext } from '../../shared/lib/preloadable'
import { LoadFailedNotice } from '../../shared/ui/kit/core'
import type { PremiumDialogProps } from './PremiumDialog'
import styles from './PremiumModal.module.css'

interface PremiumModalProps extends PremiumDialogProps {
  isOpen: boolean
}

/**
 * 대화상자(고른 플랜·가격표·kit Dialog)는 열 때 받는다 — 앱 전체(App)가 이 컴포넌트를 늘 그리므로, 바로 import하면 그 코드가 첫 화면 묶음에 실린다.
 * 받지 못하면 화면 아래에 안내(다시 시도 · 닫기)를 띄운다(shared/lib/preloadable)
 */
const dialog = preloadableModule(() => import('./PremiumDialog'))
const PremiumDialog = dialog.component('PremiumDialog', {
  renderError: ({ kind, retry, repeated, props }: PreloadErrorContext) => (
    <LoadFailedNotice className={styles.loadFailed} onRetry={retry} onReload={repeated ? reloadApp : undefined} onClose={(props as { onClose: () => void }).onClose}>
      {preloadErrorText(kind, '프리미엄 안내를 불러오지 못했습니다.')}
    </LoadFailedNotice>
  ),
})

/**
 * 프리미엄 안내. 닫혀 있을 때는 아무것도 그리지 않고, 열릴 때마다 안쪽을 새로 만든다 —
 * 고른 플랜이 앞서 열었을 때의 값으로 남지 않는다(가격표도 열 때만 받는다).
 */
export function PremiumModal({ isOpen, ...open }: PremiumModalProps) {
  return isOpen ? <PremiumDialog {...open} /> : null
}
