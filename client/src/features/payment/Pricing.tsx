import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { usePremium } from './usePremium'
import { PricingView } from './components/PricingView'

type PlanType = 'free' | 'standard' | 'pro'

/** 요금제 화면: 버튼마다 할 일(로그인 화면·결제 화면·무료 변경)을 정하고 모양은 PricingView가 그린다 */
export function Pricing() {
  const { user } = useAuth()
  const { userPlan, setUserPlan } = usePremium()
  const navigate = useNavigate()

  const handlePlanSelect = (plan: PlanType) => {
    if (!user) {
      // 로그인이 필요한 경우
      navigate('/auth', { state: { from: `/payment?plan=${plan}` } })
      return
    }

    // 무료 플랜은 바로 변경
    if (plan === 'free') {
      setUserPlan('free')
      alert('무료 플랜으로 변경되었습니다.')
      return
    }

    // 유료 플랜은 결제 페이지로 이동
    navigate(`/payment?plan=${plan}`)
  }

  return <PricingView userPlan={userPlan} onSelect={handlePlanSelect} />
}
