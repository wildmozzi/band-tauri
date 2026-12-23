/**
 * 앱 전역(PremiumProvider → useUserPlan)이 쓰는 결제 API: 내 구독 조회와 무료로 내리기. 첫 화면 묶음에 실린다.
 * 결제 화면·견적·예약 취소 API(paymentApi)는 그 화면들의 지연 묶음에만 실린다 — 첫 화면 JS 예산(e2e/bundle-budget).
 * Bearer 토큰 필요. userId는 서버가 토큰으로 결정한다
 */
import { apiRequest } from '../../shared/lib/apiRequest'
import { isUserPlan, type UserPlan } from './plans'

export interface UserSubscription {
  success: boolean
  user?: {
    id: string
    planType: UserPlan
    subscription?: {
      id: string
      status: string
      startDate: string
      endDate: string
      amount: number
    }
  }
  error?: string
}

/** 무료로 내리기 요청의 답: 받아들여졌는지만. 지금 요금제는 구독 조회로 다시 확인한다(응답의 newPlan은 서버가 고정 값으로 답한다) */
export type PlanChangeResponse =
  | { success: true }
  | { success: false; error: string }

// 내 구독 정보 조회 (누구의 구독인지는 서버가 토큰으로 정한다)
export async function getUserSubscription(): Promise<UserSubscription> {
  const reply = await apiRequest('/api/payment/subscription')
  // 서버 미실행 시 조용히 실패 (저장해 둔 요금제를 그대로 쓴다)
  if (!reply.reached) return { success: false, error: '구독 정보 조회에 실패했습니다.' }
  const user = reply.data.user as UserSubscription['user'] | undefined
  // 모르는 요금제 값은 받지 않은 것으로 친다 — 화면이 요금제 이름으로 표를 찾는다
  if (!reply.httpOk || reply.data.success !== true || !user || !isUserPlan(user.planType)) {
    return { success: false, error: reply.error ?? '구독 정보 조회에 실패했습니다.' }
  }
  return { success: true, user }
}

// 무료 플랜으로 변경 = 구독 해지 요청. 유료 플랜은 결제(confirm)로만 바뀐다
export async function downgradeToFree(): Promise<PlanChangeResponse> {
  const reply = await apiRequest('/api/payment/change-plan', { method: 'POST', json: { newPlan: 'free' } })
  if (!reply.reached) {
    console.error('Plan change failed:', reply.cause)
    return { success: false, error: '플랜 변경 요청에 실패했습니다. 네트워크를 확인해 주세요.' }
  }
  if (!reply.httpOk || reply.data.success !== true) {
    return { success: false, error: reply.error ?? '플랜 변경에 실패했습니다. 잠시 후 다시 시도해 주세요.' }
  }
  return { success: true }
}
