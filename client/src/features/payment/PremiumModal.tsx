import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { reloadApp } from '../../native/reloadApp'
import { preloadableModule, type PreloadErrorContext } from '../../shared/lib/preloadable'
import { LoadFailedNotice } from '../../shared/ui/kit/core'
import styles from './PremiumModal.module.css'

interface PremiumModalProps {
  isOpen: boolean
  onClose: () => void
  feature: string
  requiredPlan: 'standard' | 'pro'
}

/**
 * 대화상자의 모양(kit Dialog)은 열 때 받는다 — 앱 전체(App)가 이 컴포넌트를 늘 그리므로, 바로 import하면 대화상자 부품이 첫 화면 묶음에 실린다.
 * 받지 못하면 화면 아래에 안내(다시 시도 · 닫기)를 띄운다(shared/lib/preloadable)
 */
const dialogView = preloadableModule(() => import('./components/PremiumDialogView'))
const PremiumDialogView = dialogView.component('PremiumDialogView', {
  renderError: ({ retry, repeated, props }: PreloadErrorContext) => (
    <LoadFailedNotice className={styles.loadFailed} onRetry={retry} onReload={repeated ? reloadApp : undefined} onClose={(props as { onClose: () => void }).onClose}>
      프리미엄 안내를 불러오지 못했습니다.
    </LoadFailedNotice>
  ),
})

/** 프리미엄 안내: 고른 플랜과 업그레이드가 가는 곳(로그인 전이면 로그인 화면)을 정하고 모양은 PremiumDialogView가 그린다 */
export function PremiumModal({ isOpen, onClose, feature, requiredPlan }: PremiumModalProps) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [selectedPlan, setSelectedPlan] = useState<'standard' | 'pro'>(requiredPlan)

  if (!isOpen) return null

  const handleUpgrade = () => {
    if (!user) {
      navigate('/auth', { state: { from: `/payment?plan=${selectedPlan}` } })
    } else {
      navigate(`/payment?plan=${selectedPlan}`)
    }
    onClose()
  }

  return <PremiumDialogView feature={feature} selectedPlan={selectedPlan} onSelectPlan={setSelectedPlan} onUpgrade={handleUpgrade} onClose={onClose} />
}
