import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { priceLabel, usePlanPrices } from './planPrices'
import type { PaidPlan } from './plans'
import { PremiumDialogView } from './components/PremiumDialogView'

export interface PremiumDialogProps {
  onClose: () => void
  /** 막힌 기능 이름 */
  feature: string
  /** 처음 골라 둘 플랜 */
  requiredPlan: PaidPlan
}

/**
 * 열려 있는 프리미엄 안내: 고른 플랜, 서버 가격표, 업그레이드가 가는 곳(로그인 전이면 로그인 화면)을 정하고 모양은 PremiumDialogView가 그린다.
 * 열릴 때마다 새로 만들어진다(PremiumModal) — 고른 플랜은 그때의 requiredPlan에서 시작한다.
 */
export function PremiumDialog({ onClose, feature, requiredPlan }: PremiumDialogProps) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const prices = usePlanPrices()
  const [selectedPlan, setSelectedPlan] = useState<PaidPlan>(requiredPlan)

  const handleUpgrade = () => {
    if (!user) {
      navigate('/auth', { state: { from: `/payment?plan=${selectedPlan}` } })
    } else {
      navigate(`/payment?plan=${selectedPlan}`)
    }
    onClose()
  }

  return (
    <PremiumDialogView
      feature={feature}
      selectedPlan={selectedPlan}
      price={priceLabel(prices, selectedPlan)}
      onSelectPlan={setSelectedPlan}
      onUpgrade={handleUpgrade}
      onClose={onClose}
    />
  )
}
