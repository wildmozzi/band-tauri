// 결제 API는 모두 Bearer 토큰 필요. userId는 서버가 토큰으로 결정한다(본문의 userId는 무시됨)
import { apiFetch, apiRequest } from '../../shared/lib/apiRequest'
import { parsePaidPass, type OrderStatus, type OrderStatusResult } from './paymentFlow'
import type { PaidPlan } from './plans'

export type { PlanChangeResponse, UserSubscription } from './subscriptionApi'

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

class PaymentApi {
  // 결제 주문 발급: orderId·금액은 서버가 정한다 (토스 결제창 호출 전에 먼저)
  async createOrder(planType: PaidPlan): Promise<CreateOrderResponse> {
    const reply = await apiRequest('/api/payment/orders', { method: 'POST', json: { planType } })
    if (!reply.reached) {
      console.error('Order creation failed:', reply.cause)
      return { success: false, error: '주문 생성 요청에 실패했습니다. 네트워크를 확인해 주세요.' }
    }
    if (!reply.httpOk || !reply.data.order) {
      return { success: false, error: reply.error ?? '주문 생성에 실패했습니다.' }
    }
    return { success: true, order: reply.data.order as PaymentOrder }
  }

  // 주문 상태 조회 ('결제 확인 중' 화면 폴링)
  async getOrderStatus(orderId: string): Promise<OrderStatusResult> {
    const reply = await apiRequest(`/api/payment/orders/${encodeURIComponent(orderId)}`)
    if (!reply.reached) return { httpStatus: 0 }
    const order = reply.data.order as { status?: OrderStatus; amount?: unknown; subscription?: unknown } | undefined
    return {
      httpStatus: reply.status,
      status: reply.httpOk ? order?.status : undefined,
      amount: reply.httpOk && typeof order?.amount === 'number' && Number.isInteger(order.amount) ? order.amount : undefined,
      pass: reply.httpOk ? parsePaidPass(order?.subscription) : null,
      error: reply.error ?? undefined,
    }
  }

  // 결제 승인. httpStatus로 결과 미확정(503 등)을 구분한다
  async confirmPayment(request: PaymentConfirmRequest): Promise<PaymentResponse> {
    const reply = await apiRequest('/api/payment/confirm', { method: 'POST', json: request })
    if (!reply.reached) {
      // 응답 유실: 서버에서는 승인됐을 수 있다 → 호출자가 주문 상태로 확인
      console.error('Payment confirmation failed:', reply.cause)
      return { success: false, httpStatus: 0, error: '결제 승인 요청에 실패했습니다.' }
    }
    return {
      ...(reply.data as Omit<PaymentResponse, 'httpStatus'>),
      success: reply.httpOk && reply.data.success === true,
      httpStatus: reply.status,
    }
  }

  // 요금제 변경 견적(지금 상태에서 각 유료 요금제를 고르면 얼마를 내고 언제부터 쓰는지). 응답 본문을 그대로 돌려준다 —
  // 검사는 planChange.ts. 못 받으면 던진다. 서버에 이 주소가 없으면(404 — 웹이 서버보다 먼저 배포된 동안의 예전 서버) null:
  // 화면은 견적 없이 예전 방식(가격표 금액의 새 결제)으로 동작한다
  async getPlanQuotes(): Promise<unknown | null> {
    const response = await apiFetch('/api/payment/quote')
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`요금제 변경 정보 조회 실패 (${response.status})`)
    return response.json()
  }

  // 예약된(아직 시작하지 않은) 이용권 취소 = 전액 환불
  async cancelScheduled(): Promise<CancelScheduledResponse> {
    const reply = await apiRequest('/api/payment/scheduled/cancel', { method: 'POST', json: {} })
    if (!reply.reached) {
      console.error('Scheduled pass cancellation failed:', reply.cause)
      return { success: false, error: '예약 취소 요청에 실패했습니다. 네트워크를 확인해 주세요.' }
    }
    if (!reply.httpOk || reply.data.success !== true) {
      return { success: false, error: reply.error ?? '예약 취소에 실패했습니다. 잠시 후 다시 시도해 주세요.' }
    }
    return { success: true }
  }

  // 요금제 정보(공개). 응답 본문을 그대로 돌려준다 — 가격 꺼내기·검사는 planPrices.ts. 못 받으면 던진다
  async getPlans(): Promise<unknown> {
    const response = await apiFetch('/api/payment/plans', { auth: false })
    if (!response.ok) throw new Error(`요금제 정보 조회 실패 (${response.status})`)
    return response.json()
  }
}

export const paymentApi = new PaymentApi()
