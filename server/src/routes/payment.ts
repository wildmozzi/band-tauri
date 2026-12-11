import { Router, type Response } from 'express'
import { PLAN_PRICES } from '../types/payment'
import { requireAuth } from '../lib/auth'
import { StoreUnavailableError } from '../repositories/errors'
import { ServiceError } from '../services/errors'
import { getDefaultSubscriptionService, scheduledPassView, userSubscriptionView, type SubscriptionService } from '../services/subscriptionService'
import { createDefaultPaymentOrderService, type PaymentOrderService } from '../services/paymentOrderService'
import { cancelPaymentBody, changePlanBody, confirmPaymentBody, createOrderBody, orderIdParams } from './schemas'

/**
 * 결제/구독 API (H2) — HTTP 입출력과 입력 검증만. 업무 로직은 SubscriptionService.
 * - /plans 를 제외한 모든 라우트는 Authorization: Bearer <Supabase access token> 필수
 * - userId는 서버가 토큰으로 결정한다. body/URL의 userId는 무시한다.
 * - orderId는 서버가 발급한다(POST /orders). confirm은 본인 주문이고 플랜·금액이 주문과 같을 때만 진행한다.
 * - 결제 금액은 서버가 가격표(PLAN_PRICES)와 요금제 변경 규칙(services/planChange.ts)으로만 결정한다
 *   (body의 amount는 주문과 대조만 한다). GET /quote는 그 계산을 화면에 보여 주기 위한 것이고, 주문을 만들 때 다시 계산한다.
 * - 요금제 변경(016): 상위 = 지금부터 새 30일·남은 기간 크레딧 차감 / 같은 요금제 = 지금 기간 뒤 30일 연장 /
 *   하위 유료 = 지금 기간 뒤 시작하는 예약. 예약은 하나이고 시작 전 취소(POST /scheduled/cancel)는 전액 환불이다.
 * - 무료로 변경의 답은 해지 뒤 실제 상태다. 예약된 이용권이 있으면 409(SCHEDULED_EXISTS) — 예약을 먼저 취소한다.
 * - 결제 저장소(DB)를 쓸 수 없으면 503.
 */

const PLANS = {
  free: {
    name: '무료 플랜',
    price: PLAN_PRICES.free,
    features: [
      '합주실 최대 4명',
      '기본 녹음 기능',
      '로컬 저장만 가능'
    ]
  },
  standard: {
    name: 'Standard 플랜',
    price: PLAN_PRICES.standard,
    features: [
      '합주실 최대 6명',
      '비공개 방 생성',
      '클라우드 저장 30일',
      'Mix Lab 기본 기능'
    ]
  },
  pro: {
    name: 'Pro 플랜',
    price: PLAN_PRICES.pro,
    features: [
      '합주실 최대 8명',
      '자동 믹싱 기능',
      '클라우드 저장 무제한',
      'Mix Lab 고급 기능',
      '팀 관리 기능'
    ]
  }
}

/** service 오류를 HTTP 응답으로. 처리했으면 true */
function sendServiceError(res: Response, error: unknown): boolean {
  if (error instanceof ServiceError) {
    res.status(error.status).json(error.body)
    return true
  }
  if (error instanceof StoreUnavailableError) {
    res.status(503).json({ success: false, error: '결제 시스템을 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.' })
    return true
  }
  return false
}

export function createPaymentRouter(
  service: SubscriptionService = getDefaultSubscriptionService(),
  orders: PaymentOrderService = createDefaultPaymentOrderService(service),
) {
  const router = Router()

  // 플랜 정보 조회 (공개)
  router.get('/plans', (_req, res) => {
    res.json({ success: true, plans: PLANS })
  })

  // 이하 전부 인증 필요
  router.use(requireAuth)

  // 요금제별 견적: 지금 상태(활성·예약)에서 각 유료 요금제를 고르면 얼마를 내고 언제부터 쓰는지. 금액은 전부 서버 계산
  router.get('/quote', async (_req, res) => {
    try {
      const quotes = await orders.getQuotes(res.locals.userId as string)
      res.json({ success: true, ...quotes })
    } catch (error) {
      if (sendServiceError(res, error)) return
      console.error('Quote error:', error)
      res.status(500).json({ success: false, error: '요금제 변경 정보를 불러오는 중 오류가 발생했습니다.' })
    }
  })

  // 결제 주문 발급: orderId·금액은 서버가 정한다. 클라이언트는 이 orderId로만 토스 결제창을 연다
  router.post('/orders', async (req, res) => {
    const parsed = createOrderBody.safeParse(req.body ?? {})
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: '유효하지 않은 플랜입니다.' })
    }
    try {
      const order = await orders.createOrder(res.locals.userId as string, parsed.data.planType)
      res.status(201).json({ success: true, order })
    } catch (error) {
      if (sendServiceError(res, error)) return
      console.error('Order creation error:', error)
      res.status(500).json({ success: false, error: '주문 생성 중 오류가 발생했습니다.' })
    }
  })

  // 주문 상태 조회 ('결제 확인 중' 화면이 폴링). 본인 주문만, 남의 주문·없는 주문은 404
  router.get('/orders/:orderId', async (req, res) => {
    const parsed = orderIdParams.safeParse(req.params)
    if (!parsed.success) {
      return res.status(404).json({ success: false, error: '주문을 찾을 수 없습니다.' })
    }
    try {
      const order = await orders.getOrderStatus(res.locals.userId as string, parsed.data.orderId)
      res.json({ success: true, order })
    } catch (error) {
      if (sendServiceError(res, error)) return
      console.error('Order status error:', error)
      res.status(500).json({ success: false, error: '주문 상태 조회 중 오류가 발생했습니다.' })
    }
  })

  // 결제 승인: 서버 발급 주문만
  router.post('/confirm', async (req, res) => {
    const parsed = confirmPaymentBody.safeParse(req.body ?? {})
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: '필수 파라미터가 누락되었거나 올바르지 않습니다.'
      })
    }
    try {
      const subscription = await orders.confirm(res.locals.userId as string, parsed.data)
      res.json({
        success: true,
        subscription: {
          id: subscription.id,
          planType: subscription.planType,
          status: subscription.status,
          startDate: subscription.startDate,
          endDate: subscription.endDate
        }
      })
    } catch (error) {
      if (sendServiceError(res, error)) return
      console.error('Payment confirmation error:', error)
      res.status(500).json({
        success: false,
        error: '결제 처리 중 오류가 발생했습니다.'
      })
    }
  })

  // 결제 취소: 본인의 활성 구독에 속한 paymentKey만 취소 가능
  router.post('/cancel', async (req, res) => {
    const parsed = cancelPaymentBody.safeParse(req.body ?? {})
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: '잘못된 요청입니다.' })
    }
    try {
      const { paymentKey, cancelReason } = parsed.data
      const reason = cancelReason && cancelReason.trim() ? cancelReason.slice(0, 200) : '사용자 요청'
      await service.cancelPayment(res.locals.userId as string, paymentKey, reason)
      res.json({
        success: true,
        message: '결제가 취소되었습니다.'
      })
    } catch (error) {
      if (sendServiceError(res, error)) return
      console.error('Payment cancellation error:', error)
      res.status(500).json({
        success: false,
        error: '결제 취소 중 오류가 발생했습니다.'
      })
    }
  })

  // 예약된(아직 시작하지 않은) 이용권 취소 = 전액 환불
  router.post('/scheduled/cancel', async (_req, res) => {
    try {
      await service.cancelScheduled(res.locals.userId as string, '예약 취소(사용자 요청)')
      res.json({ success: true, message: '예약을 취소했습니다. 결제 금액은 전액 환불됩니다.' })
    } catch (error) {
      if (sendServiceError(res, error)) return
      console.error('Scheduled cancellation error:', error)
      res.status(500).json({ success: false, error: '예약 취소 중 오류가 발생했습니다.' })
    }
  })

  // 내 구독 정보 조회. user의 형태는 그대로이고, 예약된 이용권은 옆에 scheduled로 붙인다(없으면 null)
  async function sendSubscription(userId: string, res: Response) {
    try {
      const state = await service.getPlanState(userId)
      res.json({ success: true, user: userSubscriptionView(userId, state.current), scheduled: scheduledPassView(state.scheduled) })
    } catch (error) {
      if (sendServiceError(res, error)) return
      console.error('Subscription lookup error:', error)
      res.status(500).json({ success: false, error: '구독 정보 조회 중 오류가 발생했습니다.' })
    }
  }

  router.get('/subscription', async (_req, res) => {
    await sendSubscription(res.locals.userId as string, res)
  })

  // 하위 호환: URL의 userId는 본인일 때만 허용
  router.get('/subscription/:userId', async (req, res) => {
    const userId = res.locals.userId as string
    if (req.params.userId !== userId) {
      return res.status(403).json({ success: false, error: '본인의 구독 정보만 조회할 수 있습니다.' })
    }
    await sendSubscription(userId, res)
  })

  // 플랜 변경: 무료로의 변경(구독 해지)만 허용. 유료 플랜은 /confirm 결제를 통해서만.
  router.post('/change-plan', async (req, res) => {
    const parsed = changePlanBody.safeParse(req.body ?? {})
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: '유효하지 않은 플랜입니다.'
      })
    }
    if (parsed.data.newPlan !== 'free') {
      return res.status(403).json({
        success: false,
        error: '유료 플랜은 결제를 통해서만 변경할 수 있습니다.'
      })
    }
    try {
      const userId = res.locals.userId as string
      // 답은 해지 뒤 다시 읽은 실제 상태다 (고정 값으로 답하지 않는다)
      const user = await service.downgradeToFree(userId)
      if (user.planType !== 'free') {
        // 해지와 겹쳐 새 결제가 기록됐거나 해지가 끝나지 않았다 → "무료로 변경됨"이라고 답하지 않는다
        console.error(`[PAYMENT] 무료로 변경 요청 뒤에도 유료 (userId=${userId} plan=${user.planType})`)
        return res.status(409).json({
          success: false,
          error: '구독이 아직 남아 있습니다. 잠시 후 다시 시도해 주세요.',
          currentPlan: user.planType
        })
      }
      res.json({
        success: true,
        message: '플랜이 변경되었습니다.',
        newPlan: user.planType
      })
    } catch (error) {
      if (sendServiceError(res, error)) return
      console.error('Plan change error:', error)
      res.status(500).json({
        success: false,
        error: '플랜 변경 중 오류가 발생했습니다.'
      })
    }
  })

  return router
}
