import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth'
import { usePremium } from './usePremium'
import { paymentApi } from './paymentApi'
import {
  loadChecking,
  parsePaidPass,
  recheckOrder,
  runPaymentFlow,
  type ConfirmParams,
  type KeyValueStorage,
  type PaymentFlowDeps,
  type PaymentFlowResult,
} from './paymentFlow'
import { isPaidPlan, PLAN_NAMES } from './plans'
import { useRefreshPlanChange } from './planChange'
import { PaymentSuccessView, type PaymentSuccessViewState } from './components/PaymentSuccessView'

/** localStorage 접근이 막힌 환경(프라이빗 모드 등)이면 null — 새로고침 복원만 포기한다 */
function browserStorage(): KeyValueStorage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * confirming: 승인 요청 중 / checking: 결과 미확정(503) → 주문 상태 조회 중 / done: 결과 확정 또는 확인 지연
 */
type Phase = 'confirming' | 'checking' | 'done'

export function PaymentSuccess() {
  const { user, loading: authLoading } = useAuth()
  const { refreshPlan } = usePremium()
  const refreshPlanRef = useRef(refreshPlan)
  refreshPlanRef.current = refreshPlan
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const [phase, setPhase] = useState<Phase>('confirming')
  const [result, setResult] = useState<PaymentFlowResult | null>(null)
  /** '다시 확인' 횟수 — 0이면 승인부터, 이후는 상태 조회만 */
  const [recheck, setRecheck] = useState(0)
  /** 결제 완료 뒤 요금제 표시(머리글 등)를 서버에서 다시 받지 못했다 */
  const [planRefreshFailed, setPlanRefreshFailed] = useState(false)

  // 요금제는 화면이 스스로 정하지 않고 서버에 다시 물어 반영한다. 못 받으면 결제는 됐다고 알리고 다시 시도하게 한다
  const refreshPlanChange = useRefreshPlanChange()
  const refreshShownPlan = useCallback(async () => {
    setPlanRefreshFailed(false)
    // 예약 결제는 지금 요금제를 바꾸지 않는다 — 견적(예약 표시)도 함께 새로 받게 한다
    void refreshPlanChange()
    setPlanRefreshFailed(!(await refreshPlanRef.current()))
  }, [refreshPlanChange])

  // 토스 successUrl 파라미터 (paymentKey·orderId·amount는 토스가 붙인다)
  const paymentKey = searchParams.get('paymentKey')
  const orderId = searchParams.get('orderId')
  const amount = searchParams.get('amount')
  const planType = searchParams.get('planType')

  // URL 우선, 없으면 저장된 '결제 확인 중' 상태로 복원
  const params = useMemo<ConfirmParams | null>(() => {
    const n = Number(amount)
    if (paymentKey && orderId && amount && Number.isInteger(n) && isPaidPlan(planType)) {
      return { paymentKey, orderId, amount: n, planType }
    }
    return loadChecking(browserStorage())
  }, [paymentKey, orderId, amount, planType])

  const userId = user?.id ?? null

  useEffect(() => {
    if (authLoading) return
    if (!params || !userId) {
      setResult({ kind: 'failed', error: userId ? '결제 정보가 올바르지 않습니다.' : '로그인이 필요합니다. 로그인 후 다시 확인해 주세요.' })
      setPhase('done')
      return
    }

    let cancelled = false
    const deps: PaymentFlowDeps = {
      confirm: async (p) => {
        const r = await paymentApi.confirmPayment(p)
        return { httpStatus: r.httpStatus ?? 0, success: r.success, error: r.error, pass: parsePaidPass(r.subscription) }
      },
      getStatus: (id) => paymentApi.getOrderStatus(id),
      sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
      now: () => Date.now(),
      storage: browserStorage(),
      onChecking: () => { if (!cancelled) setPhase('checking') },
      isCancelled: () => cancelled,
    }

    const run = recheck > 0 ? recheckOrder(params, deps) : runPaymentFlow(params, deps)
    run.then((r) => {
      if (cancelled || r.kind === 'aborted') return
      if (r.kind === 'paid') void refreshShownPlan()
      setResult(r)
      setPhase('done')
    }).catch((error) => {
      if (cancelled) return
      console.error('Payment processing error:', error)
      setResult({ kind: 'failed', error: '결제 처리 중 오류가 발생했습니다.' })
      setPhase('done')
    })
    return () => { cancelled = true }
  }, [params, userId, authLoading, recheck, refreshShownPlan])

  /** 보이는 상태 — 위에서부터 먼저 맞는 것 */
  function viewState(): PaymentSuccessViewState {
    // 직접 진입: 확인할 결제 정보(토스가 붙이는 URL 파라미터, 저장된 '결제 확인 중' 상태)가 없다 (P3-12d)
    if (!params) return { kind: 'no-params' }
    // 결제 정보는 있는데 로그인하지 않음: 실패가 아니라 로그인 안내 (로그인 후 이 주소로 돌아와 이어서 확인)
    if (!authLoading && !userId) return { kind: 'login', from: location.pathname + location.search }
    // 승인 요청 중
    if (phase === 'confirming') return { kind: 'confirming' }
    // 결과 미확정 → 주문 상태 조회 중
    if (phase === 'checking') return { kind: 'checking' }
    // 로그인 만료: 확인 상태는 저장돼 있으므로 로그인 후 이 화면으로 돌아오면 이어서 확인한다
    if (result?.kind === 'unauthorized') return { kind: 'unauthorized' }
    // 확인 지연: 서버 재조정 작업이 마무리한다
    if (result?.kind === 'timeout') return { kind: 'timeout' }
    // 결제 실패
    if (result?.kind !== 'paid') return { kind: 'failed', error: result?.kind === 'failed' ? result.error : '결제 처리 중 오류가 발생했습니다.' }
    return {
      kind: 'paid',
      planType: result.planType,
      planName: PLAN_NAMES[result.planType],
      price: result.amount,
      pass: result.pass,
      planRefreshFailed,
    }
  }

  // '다시 확인하기': 승인은 다시 보내지 않고 주문 상태 조회만 새 확인 창으로 (recheckOrder)
  const recheckOrderStatus = () => { setPhase('checking'); setRecheck(n => n + 1) }
  return <PaymentSuccessView state={viewState()} onRecheck={recheckOrderStatus} onRetryPlan={() => void refreshShownPlan()} />
}
