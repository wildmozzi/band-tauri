// 결제 API는 모두 Bearer 토큰 필요. userId는 서버가 토큰으로 결정한다(본문의 userId는 무시됨)
import { getApiUrl } from '../../shared/lib/apiUrl'
import { authHeaders } from '../../shared/lib/authHeaders'
import type { OrderStatus, OrderStatusResult } from './paymentFlow'
import { isUserPlan, type PaidPlan, type UserPlan } from './plans'

// VITE_API_URL 또는 (auto) 현재 호스트:8080 — shared/lib/apiUrl
const API_BASE_URL = getApiUrl()

/** orderId는 createOrder로 서버에서 받은 것. amount는 토스 successUrl의 금액(서버가 주문 금액과 대조) */
export interface PaymentConfirmRequest {
  paymentKey: string
  orderId: string
  amount: number
  planType: PaidPlan
}

/** 서버 발급 결제 주문 */
export interface PaymentOrder {
  orderId: string
  planType: PaidPlan
  amount: number
  expiresAt: string
}

export interface CreateOrderResponse {
  success: boolean
  order?: PaymentOrder
  error?: string
}

export interface PaymentResponse {
  success: boolean
  /** HTTP 상태 (응답을 못 받았으면 0). 503이면 결과 미확정 → 주문 상태 조회 */
  httpStatus?: number
  subscription?: {
    id: string
    planType: string
    status: string
    startDate: string
    endDate: string
  }
  error?: string
}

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

/** 무료로 내리기의 답: 성공이면 서버가 정한 요금제 */
export type PlanChangeResponse =
  | { success: true; newPlan: UserPlan }
  | { success: false; error: string }

/** 응답 본문 JSON (본문이 JSON이 아니면 빈 객체 — 프록시 오류 페이지 등) */
async function jsonOrEmpty(response: Response): Promise<Record<string, unknown>> {
  try {
    const data = await response.json()
    return data && typeof data === 'object' ? data as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

class PaymentApi {
  // 결제 주문 발급: orderId·금액은 서버가 정한다 (토스 결제창 호출 전에 먼저)
  async createOrder(planType: PaidPlan): Promise<CreateOrderResponse> {
    try {
      const response = await fetch(`${API_BASE_URL}/api/payment/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(await authHeaders()),
        },
        body: JSON.stringify({ planType }),
      })
      const data = await jsonOrEmpty(response)
      if (!response.ok || !data.order) {
        return { success: false, error: typeof data.error === 'string' ? data.error : '주문 생성에 실패했습니다.' }
      }
      return { success: true, order: data.order as PaymentOrder }
    } catch (error) {
      console.error('Order creation failed:', error)
      return { success: false, error: '주문 생성 요청에 실패했습니다. 네트워크를 확인해 주세요.' }
    }
  }

  // 주문 상태 조회 ('결제 확인 중' 화면 폴링)
  async getOrderStatus(orderId: string): Promise<OrderStatusResult> {
    try {
      const response = await fetch(`${API_BASE_URL}/api/payment/orders/${encodeURIComponent(orderId)}`, {
        headers: await authHeaders(),
      })
      const data = await jsonOrEmpty(response)
      const order = data.order as { status?: OrderStatus } | undefined
      return {
        httpStatus: response.status,
        status: response.ok ? order?.status : undefined,
        error: typeof data.error === 'string' ? data.error : undefined,
      }
    } catch {
      return { httpStatus: 0 }
    }
  }

  // 결제 승인. httpStatus로 결과 미확정(503 등)을 구분한다
  async confirmPayment(request: PaymentConfirmRequest): Promise<PaymentResponse> {
    try {
      const response = await fetch(`${API_BASE_URL}/api/payment/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(await authHeaders()),
        },
        body: JSON.stringify(request),
      })

      const data = await jsonOrEmpty(response)
      return {
        ...(data as Omit<PaymentResponse, 'httpStatus'>),
        success: response.ok && data.success === true,
        httpStatus: response.status,
      }
    } catch (error) {
      // 응답 유실: 서버에서는 승인됐을 수 있다 → 호출자가 주문 상태로 확인
      console.error('Payment confirmation failed:', error)
      return {
        success: false,
        httpStatus: 0,
        error: '결제 승인 요청에 실패했습니다.'
      }
    }
  }

  // 결제 취소
  async cancelPayment(paymentKey: string, userId: string, cancelReason?: string): Promise<PaymentResponse> {
    try {
      const response = await fetch(`${API_BASE_URL}/api/payment/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(await authHeaders()),
        },
        body: JSON.stringify({
          paymentKey,
          userId,
          cancelReason
        }),
      })

      const data = await response.json()
      return data
    } catch (error) {
      console.error('Payment cancellation failed:', error)
      return {
        success: false,
        error: '결제 취소 요청에 실패했습니다.'
      }
    }
  }

  // 내 구독 정보 조회 (누구의 구독인지는 서버가 토큰으로 정한다)
  async getUserSubscription(): Promise<UserSubscription> {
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

  // 무료 플랜으로 변경 = 구독 해지. 유료 플랜은 결제(confirm)로만 바뀐다 — 서버가 답한 요금제를 돌려준다
  async downgradeToFree(): Promise<PlanChangeResponse> {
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
      if (!response.ok || data.success !== true || !isUserPlan(data.newPlan)) {
        return { success: false, error: typeof data.error === 'string' ? data.error : '플랜 변경에 실패했습니다. 잠시 후 다시 시도해 주세요.' }
      }
      return { success: true, newPlan: data.newPlan }
    } catch (error) {
      console.error('Plan change failed:', error)
      return {
        success: false,
        error: '플랜 변경 요청에 실패했습니다. 네트워크를 확인해 주세요.'
      }
    }
  }

  // 요금제 정보(공개). 응답 본문을 그대로 돌려준다 — 가격 꺼내기·검사는 planPrices.ts. 못 받으면 던진다
  async getPlans(): Promise<unknown> {
    const response = await fetch(`${API_BASE_URL}/api/payment/plans`)
    if (!response.ok) throw new Error(`요금제 정보 조회 실패 (${response.status})`)
    return response.json()
  }
}

export const paymentApi = new PaymentApi()
