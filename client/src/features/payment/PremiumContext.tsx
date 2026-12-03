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
  const { userPlan, refreshPlan, downgradeToFree } = useUserPlan(user?.id ?? null)
  const [premiumModal, setPremiumModal] = useState({
    isOpen: false,
    feature: '',
    requiredPlan: 'standard' as 'standard' | 'pro'
  })

  const planLimits = PLAN_LIMITS[userPlan]

  const checkFeatureAccess = (_feature: string, requiredPlan: 'standard' | 'pro'): boolean => {
    if (userPlan === 'free') return false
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
