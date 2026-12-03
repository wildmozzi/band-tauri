import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { usePremium } from './usePremium'
import { usePlanPrices } from './planPrices'
import type { UserPlan } from './plans'
import { DowngradeConfirmDialog } from './components/DowngradeConfirmDialog'
import { PricingView, type PlanChangeNotice } from './components/PricingView'

/** 무료로 내리기: 닫힘 → 확인을 묻는 중 → 서버에 보내는 중 */
type Downgrade = 'closed' | 'confirming' | 'sending'

/**
 * 요금제 화면: 버튼마다 할 일(로그인 화면·결제 화면·무료로 내리기)을 정하고 모양은 PricingView가 그린다.
 * 무료로 내리기는 서버에서 구독을 해지한다 — 확인을 받은 뒤 보내고, 요금제는 서버가 답한 대로만 바뀐다.
 */
export function Pricing() {
  const { user } = useAuth()
  const { userPlan, downgradeToFree } = usePremium()
  const prices = usePlanPrices()
  const navigate = useNavigate()
  const [downgrade, setDowngrade] = useState<Downgrade>('closed')
  const [planChange, setPlanChange] = useState<PlanChangeNotice | null>(null)

  const handlePlanSelect = (plan: UserPlan) => {
    if (!user) {
      // 로그인 전: 유료 플랜은 로그인 뒤 결제 화면으로, 무료 플랜은 가입·로그인만 하면 된다(로그인 화면의 기본 도착지)
      navigate('/auth', plan === 'free' ? undefined : { state: { from: `/payment?plan=${plan}` } })
      return
    }

    if (plan === 'free') {
      setPlanChange(null)
      setDowngrade('confirming')
      return
    }

    // 유료 플랜은 결제 페이지로 이동
    navigate(`/payment?plan=${plan}`)
  }

  const confirmDowngrade = async () => {
    setDowngrade('sending')
    const result = await downgradeToFree()
    setDowngrade('closed')
    setPlanChange(result.ok ? { ok: true, message: '무료 플랜으로 변경되었습니다.' } : { ok: false, message: result.error })
  }

  return (
    <>
      <PricingView
        currentPlan={user ? userPlan : null}
        prices={prices}
        planChange={planChange}
        busy={downgrade === 'sending'}
        onSelect={handlePlanSelect}
      />
      {downgrade !== 'closed' && (
        <DowngradeConfirmDialog sending={downgrade === 'sending'} onConfirm={confirmDowngrade} onCancel={() => setDowngrade('closed')} />
      )}
    </>
  )
}
