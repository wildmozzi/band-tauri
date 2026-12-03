import { useState, ReactNode } from 'react'
import { useAuth } from '../auth'
import { PremiumContext, PLAN_LIMITS, type FeatureLimit } from './usePremium'
import { useUserPlan } from './useUserPlan'

interface PremiumProviderProps {
  children: ReactNode
}

export function PremiumProvider({ children }: PremiumProviderProps) {
  const { user } = useAuth()
  // 요금제는 서버가 정한다 — 여기에는 요금제를 직접 바꾸는 함수가 없다(useUserPlan)
  const { userPlan, planStatus, refreshPlan, downgradeToFree } = useUserPlan(user?.id ?? null)
  const [premiumModal, setPremiumModal] = useState({
    isOpen: false,
    feature: '',
    requiredPlan: 'standard' as 'standard' | 'pro'
  })

  // 한도는 세 요금제가 같다 — 요금제를 모를 때는 무료의 한도를 보인다
  const planLimits = PLAN_LIMITS[userPlan ?? 'free']

  const checkFeatureAccess = (_feature: string, requiredPlan: 'standard' | 'pro'): boolean => {
    if (userPlan === null || userPlan === 'free') return false
    if (requiredPlan === 'standard') return userPlan === 'standard' || userPlan === 'pro'
    if (requiredPlan === 'pro') return userPlan === 'pro'
    return false
  }

  const getFeatureLimit = <K extends keyof FeatureLimit>(feature: K): FeatureLimit[K] => {
    return planLimits[feature]
  }

  const isFeatureDisabled = (feature: string, requiredPlan: 'standard' | 'pro'): boolean => {
    return !checkFeatureAccess(feature, requiredPlan)
  }

  const showPremiumModal = (feature: string, requiredPlan: 'standard' | 'pro') => {
    setPremiumModal({
      isOpen: true,
      feature,
      requiredPlan
    })
  }

  const closePremiumModal = () => {
    setPremiumModal(prev => ({ ...prev, isOpen: false }))
  }

  return (
    <PremiumContext.Provider value={{
      userPlan,
      planStatus,
      refreshPlan,
      downgradeToFree,
      planLimits,
      checkFeatureAccess,
      getFeatureLimit,
      isFeatureDisabled,
      showPremiumModal,
      premiumModal,
      closePremiumModal
    }}>
      {children}
    </PremiumContext.Provider>
  )
}
