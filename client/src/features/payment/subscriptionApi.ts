/**
 * 앱 전역(PremiumProvider → useUserPlan)이 쓰는 결제 API: 내 구독 조회와 무료로 내리기. 첫 화면 묶음에 실린다.
 * 결제 화면·견적·예약 취소 API(paymentApi)는 그 화면들의 지연 묶음에만 실린다 — 첫 화면 JS 예산(e2e/bundle-budget).
 * Bearer 토큰 필요. userId는 서버가 토큰으로 결정한다
 */
import { getApiUrl } from '../../shared/lib/apiUrl'
import { authHeaders } from '../../shared/lib/authHeaders'
import { isUserPlan, type UserPlan } from './plans'

// VITE_API_URL 또는 (auto) 현재 호스트:8080 — shared/lib/apiUrl
const API_BASE_URL = getApiUrl()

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

/** 응답 본문 JSON (본문이 JSON이 아니면 빈 객체 — 프록시 오류 페이지 등) */
export async function jsonOrEmpty(response: Response): Promise<Record<string, unknown>> {
  try {
    const data = await response.json()
    return data && typeof data === 'object' ? data as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

// 내 구독 정보 조회 (누구의 구독인지는 서버가 토큰으로 정한다)
export async function getUserSubscription(): Promise<UserSubscription> {
  try {
    const response = await fetch(`${API_BASE_URL}/api/payment/subscription`, { headers: await authHeaders() })
    const data = await jsonOrEmpty(response)
    const user = data.user as UserSubscription['user'] | undefined
    // 모르는 요금제 값은 받지 않은 것으로 친다 — 화면이 요금제 이름으로 표를 찾는다
    if (!response.ok || data.success !== true || !user || !isUserPlan(user.planType)) {
      return { success: false, error: typeof data.error === 'string' ? data.error : '구독 정보 조회에 실패했습니다.' }
    }
    return { success: true, user }
  } catch {
    // 서버 미실행 시 조용히 실패 (저장해 둔 요금제를 그대로 쓴다)
    return {
      success: false,
      error: '구독 정보 조회에 실패했습니다.'
    }
  }
}

// 무료 플랜으로 변경 = 구독 해지 요청. 유료 플랜은 결제(confirm)로만 바뀐다
export async function downgradeToFree(): Promise<PlanChangeResponse> {
  try {
    const response = await fetch(`${API_BASE_URL}/api/payment/change-plan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await authHeaders()),
      },
      body: JSON.stringify({ newPlan: 'free' }),
    })
    const data = await jsonOrEmpty(response)
    if (!response.ok || data.success !== true) {
      return { success: false, error: typeof data.error === 'string' ? data.error : '플랜 변경에 실패했습니다. 잠시 후 다시 시도해 주세요.' }
    }
    return { success: true }
  } catch (error) {
    console.error('Plan change failed:', error)
    return {
      success: false,
      error: '플랜 변경 요청에 실패했습니다. 네트워크를 확인해 주세요.'
    }
  }
}
