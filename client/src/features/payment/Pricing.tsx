import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../auth'
import { usePremium } from './usePremium'
import { usePlanPrices } from './planPrices'
import { PLAN_NAMES, type UserPlan } from './plans'
import { cardOffers, scheduledSummary, usePlanChange, useRefreshPlanChange } from './planChange'
import type { DowngradeResult } from './useUserPlan'
import { DowngradeConfirmDialog } from './components/DowngradeConfirmDialog'
import { PricingView, type MyPlan, type PlanChangeNotice } from './components/PricingView'

/** 무료로 내리기 확인 창: 닫힘, 또는 열림(서버에 보내는 중인지, 앞 시도가 거절된 이유) */
type Downgrade = { sending: boolean; error: string | null } | null

/**
 * 요금제 화면: 버튼마다 할 일(로그인 화면·결제 화면·무료로 내리기)을 정하고 모양은 PricingView가 그린다.
 * 무료로 내리기는 확인을 받은 뒤 서버에 해지를 요청하고, 결과는 서버에 요금제를 다시 물어 그 답대로만 알린다.
 * 내 요금제를 서버에서 아직 받지 못했으면 현재 플랜을 표시하지 않고 버튼을 막는다(같은 요금제를 또 결제하지 않게).
 * 유료 사용자의 카드는 서버 견적(usePlanChange)대로 그린다 — 상위는 "지금 업그레이드"(크레딧 차감 금액), 같은 요금제는 "30일 연장",
 * 하위 유료는 "예약". 금액·시작일은 서버가 계산한 값만 보이고, 견적을 받기 전에는 유료 사용자의 버튼을 켜지 않는다.
 */
export function Pricing() {
  const { user } = useAuth()
  const { userPlan, planStatus, refreshPlan, downgradeToFree } = usePremium()
  const prices = usePlanPrices()
  const navigate = useNavigate()
  const change = usePlanChange(user && planStatus === 'ready' ? user.id : null, userPlan)
  const refreshChange = useRefreshPlanChange()
  const [downgrade, setDowngrade] = useState<Downgrade>(null)
  const [planChange, setPlanChange] = useState<PlanChangeNotice | null>(null)
  // "확인하지 못했습니다" 안내는 요금제를 다시 받으면(다시 확인) 사실이 아니다 — 그때부터 보이지 않는다
  const [unverified, setUnverified] = useState(false)
  const shownPlanChange = unverified && planStatus === 'ready' ? null : planChange

  const myPlan: MyPlan = !user
    ? { status: 'guest' }
    : planStatus === 'ready' && userPlan
      ? { status: 'ready', current: userPlan }
      : planStatus === 'failed'
        ? { status: 'failed', retry: () => void refreshPlan() }
        : { status: 'loading' }

  const handlePlanSelect = (plan: UserPlan) => {
    if (!user) {
      // 로그인 전: 유료 플랜은 로그인 뒤 결제 화면으로, 무료 플랜은 가입·로그인만 하면 된다(로그인 화면의 기본 도착지)
      navigate('/auth', plan === 'free' ? undefined : { state: { from: `/payment?plan=${plan}` } })
      return
    }

    if (plan === 'free') {
      // 새로 시도하면 앞 결과 안내는 지운다
      setPlanChange(null)
      setDowngrade({ sending: false, error: null })
      return
    }

    // 유료 플랜은 결제 페이지로 이동
    navigate(`/payment?plan=${plan}`)
  }

  const confirmDowngrade = async () => {
    setDowngrade({ sending: true, error: null })
    const result = await downgradeToFree()
    if (result.outcome === 'rejected') {
      // 거절·실패는 확인 창 안에 남긴다 — 누른 자리에서 이유를 보고 다시 시도할 수 있다
      setDowngrade({ sending: false, error: result.error })
      return
    }
    setDowngrade(null)
    void refreshChange()
    setUnverified(result.outcome === 'unverified')
    setPlanChange(planChangeNotice(result))
  }

  return (
    <>
      <PricingView
        myPlan={myPlan}
        prices={prices}
        planChange={shownPlanChange}
        onDismissPlanChange={() => setPlanChange(null)}
        onSelect={handlePlanSelect}
        offers={myPlan.status === 'ready' ? cardOffers(myPlan.current, change) : undefined}
        scheduled={change.status === 'ready' && change.info.scheduled ? `예약된 이용권이 있습니다: ${scheduledSummary(change.info.scheduled)}` : null}
        onRetryOffers={myPlan.status === 'ready' && change.status === 'failed' ? change.retry : null}
      />
      {downgrade && (
        <DowngradeConfirmDialog sending={downgrade.sending} error={downgrade.error} onConfirm={confirmDowngrade} onCancel={() => setDowngrade(null)} />
      )}
    </>
  )
}

/** 해지 요청이 받아들여진 뒤의 안내 — 서버에 다시 물어 본 요금제만 말한다 */
function planChangeNotice(result: Exclude<DowngradeResult, { outcome: 'rejected' }>): PlanChangeNotice {
  switch (result.outcome) {
    case 'free':
      return { tone: 'info', message: `지금 요금제는 ${PLAN_NAMES.free}입니다.` }
    case 'still-paid':
      return {
        tone: 'warn',
        message: `요청은 처리됐지만 남은 구독이 있어 지금 요금제는 ${PLAN_NAMES[result.plan]}입니다. 다시 시도해 주세요. 그래도 바뀌지 않으면 문의해 주세요.`,
      }
    case 'unverified':
      return { tone: 'warn', message: '요청은 처리됐지만 지금 요금제를 확인하지 못했습니다. 요금제를 다시 확인해 주세요.' }
  }
}
