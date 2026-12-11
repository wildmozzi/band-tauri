// 결제 API는 모두 Bearer 토큰 필요. userId는 서버가 토큰으로 결정한다(본문의 userId는 무시됨)
import { getApiUrl } from '../../shared/lib/apiUrl'
import { authHeaders } from '../../shared/lib/authHeaders'
import { parsePaidPass, type OrderStatus, type OrderStatusResult } from './paymentFlow'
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

/** 서버 발급 결제 주문. amount는 서버가 요금제 변경 규칙으로 계산해 주문에 잠근 결제 금액이다 */
export interface PaymentOrder {
  orderId: string
  planType: PaidPlan
  amount: number
  expiresAt: string
  /** 이 결제가 하는 일(new·upgrade·extend·downgrade·replace)과 업그레이드 크레딧 — 예전 서버의 답에는 없다 */
  kind?: string
  credit?: number
}

/** 예약 취소 요청의 답 */
export type CancelScheduledResponse =
  | { success: true }
  | { success: false; error: string }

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

/** 무료로 내리기 요청의 답: 받아들여졌는지만. 지금 요금제는 구독 조회로 다시 확인한다(응답의 newPlan은 서버가 고정 값으로 답한다) */
export type PlanChangeResponse =
  | { success: true }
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
      const order = data.order as { status?: OrderStatus; amount?: unknown; subscription?: unknown } | undefined
      return {
        httpStatus: response.status,
        status: response.ok ? order?.status : undefined,
        amount: response.ok && typeof order?.amount === 'number' && Number.isInteger(order.amount) ? order.amount : undefined,
        pass: response.ok ? parsePaidPass(order?.subscription) : null,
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

  // 무료 플랜으로 변경 = 구독 해지 요청. 유료 플랜은 결제(confirm)로만 바뀐다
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

  // 요금제 변경 견적(지금 상태에서 각 유료 요금제를 고르면 얼마를 내고 언제부터 쓰는지). 응답 본문을 그대로 돌려준다 —
  // 검사는 planChange.ts. 못 받으면 던진다. 서버에 이 주소가 없으면(404 — 웹이 서버보다 먼저 배포된 동안의 예전 서버) null:
  // 화면은 견적 없이 예전 방식(가격표 금액의 새 결제)으로 동작한다
  async getPlanQuotes(): Promise<unknown | null> {
    const response = await fetch(`${API_BASE_URL}/api/payment/quote`, { headers: await authHeaders() })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`요금제 변경 정보 조회 실패 (${response.status})`)
    return response.json()
  }

  // 예약된(아직 시작하지 않은) 이용권 취소 = 전액 환불
  async cancelScheduled(): Promise<CancelScheduledResponse> {
    try {
      const response = await fetch(`${API_BASE_URL}/api/payment/scheduled/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(await authHeaders()),
        },
        body: '{}',
      })
      const data = await jsonOrEmpty(response)
      if (!response.ok || data.success !== true) {
        return { success: false, error: typeof data.error === 'string' ? data.error : '예약 취소에 실패했습니다. 잠시 후 다시 시도해 주세요.' }
      }
      return { success: true }
    } catch (error) {
      console.error('Scheduled pass cancellation failed:', error)
      return { success: false, error: '예약 취소 요청에 실패했습니다. 네트워크를 확인해 주세요.' }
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
