/**
 * 가짜 서버 HTTP API (Express 대신). 테스트가 필요한 경로만 답하고, 모르는 경로는 위반으로 기록한다.
 * 핸들러는 테스트가 on()으로 덮어쓸 수 있다(예: 결제 승인 503).
 */
import type { BrowserContext, Route } from '@playwright/test'
import { API_URL } from '../env'
import { STEM_HISTORY } from '../fixtures'
import { fulfillJson, fulfillPreflight, type Violations } from './http'
import type { MemoryPostgrest } from './postgrest'
import { userFromToken } from './supabase'

export interface ApiCall {
  method: string
  path: string
  body: unknown
  userId: string | null
}

export type ApiHandler = (call: ApiCall, route: Route) => Promise<void> | void

type Plan = 'free' | 'standard' | 'pro'
/** 서버 가격표(server/src/types/payment.ts의 PLAN_PRICES와 같은 값) — 시험은 setPlanPrices로 바꿔 본다 */
const PLAN_PRICES: Record<Plan, number> = { free: 0, standard: 2900, pro: 6900 }
const PLAN_NAMES: Record<Plan, string> = { free: '무료 플랜', standard: 'Standard 플랜', pro: 'Pro 플랜' }

interface FakeQuote {
  planType: 'standard' | 'pro'
  kind: string
  available: boolean
  code?: string
  reason?: string
  price: number
  amount: number
  credit: number
  startsAt: string
  endsAt: string
  scheduledMovesTo?: string
}

/** 지금부터 days일 뒤(앞)의 시각 */
const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

/** JSON 본문만 읽는다. 파일 올리기(multipart)는 본문을 보지 않는다 */
function jsonBody(text: string | null): unknown {
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export class FakeApi {
  readonly calls: ApiCall[] = []
  private handlers = new Map<string, ApiHandler>()
  /** 사용자별 활성 구독(서버 DB 역할, 맨 뒤가 가장 새것). 없으면 무료. 실제 서버처럼 한 사용자에게 여럿일 수 있다(Standard → Pro로 올린 사용자) */
  private subscriptions = new Map<string, Array<'standard' | 'pro'>>()
  private prices = { ...PLAN_PRICES }
  /** 사용자별 예약된(결제는 됐고 아직 시작하지 않은) 이용권 — 한 사용자에 하나 */
  private scheduled = new Map<string, 'standard' | 'pro'>()

  constructor(private readonly violations: Violations, private readonly db: MemoryPostgrest) {
    // 게시글 작성·수정 (P3-10d, server/src/routes/posts.ts의 응답 형태). 작성자는 토큰 사용자,
    // 이미지는 본인 폴더의 서버 조회 URL만(실제 검증 규칙은 server/test/posts.test.ts가 본다)
    const ownImage = (userId: string, url: string) => url.startsWith(`${API_URL}/api/storage/post-images/${userId}/`)
    this.on('POST /api/posts', (call, route) => {
      if (!call.userId) return fulfillJson(route, 401, { success: false, error: '로그인이 필요합니다.' })
      const body = call.body as { title: string; content: string; tags?: string[]; images?: string[]; instrument?: string; category?: string }
      const images = body.images ?? []
      const rejected = images.filter(u => !ownImage(call.userId!, u)).map(url => ({ url, reason: '이 서비스에 올린 이미지만 붙일 수 있습니다.' }))
      if (rejected.length) return fulfillJson(route, 422, { success: false, error: '저장할 수 없는 이미지가 있습니다.', rejected })
      const profile = this.db.table('profiles').find(p => p.id === call.userId)
      const post = {
        id: `e2e-post-${this.db.table('posts').length + 1}`,
        author_id: call.userId,
        author_name: (profile?.nickname as string | undefined) ?? 'User',
        author_role: 'Session Member',
        title: body.title.trim(),
        content: body.content.trim(),
        category: body.category ?? 'general',
        instrument: body.instrument ?? 'other',
        tags: body.tags ?? [],
        images,
        likes_count: 0,
        comments_count: 0,
        views_count: 0,
        created_at: new Date().toISOString(),
        updated_at: null,
      }
      this.db.table('posts').unshift(post)
      return fulfillJson(route, 201, { success: true, post })
    })
    this.on('PUT /api/posts/*', (call, route) => {
      if (!call.userId) return fulfillJson(route, 401, { success: false, error: '로그인이 필요합니다.' })
      const id = decodeURIComponent(call.path.slice('/api/posts/'.length))
      const post = this.db.table('posts').find(p => p.id === id)
      if (!post) return fulfillJson(route, 404, { success: false, error: '게시글을 찾을 수 없습니다.' })
      if (post.author_id !== call.userId) return fulfillJson(route, 403, { success: false, error: '작성자만 수정할 수 있습니다.' })
      Object.assign(post, call.body as object, { updated_at: new Date().toISOString() })
      return fulfillJson(route, 200, { success: true, post })
    })

    // 기본 응답들
    this.on('GET /api/payment/plans', (_call, route) =>
      fulfillJson(route, 200, {
        success: true,
        plans: Object.fromEntries((Object.keys(this.prices) as Plan[]).map(plan => [plan, { name: PLAN_NAMES[plan], price: this.prices[plan], features: [] }])),
      }),
    )
    this.on('GET /api/payment/subscription', (call, route) =>
      call.userId
        ? fulfillJson(route, 200, { success: true, user: { id: call.userId, planType: this.subscriptions.get(call.userId)?.at(-1) ?? 'free' } })
        : fulfillJson(route, 401, { success: false, error: '로그인이 필요합니다.' }),
    )
    // 무료로 내리기(구독 해지): 토큰의 사용자만 바꾼다. 유료로는 못 바꾼다(server/src/routes/payment.ts).
    // 실제 서버와 같게 가장 새 활성 구독 하나만 해지하고, 남은 구독이 있어도 newPlan: 'free'로 답한다
    this.on('POST /api/payment/change-plan', (call, route) => {
      if (!call.userId) return fulfillJson(route, 401, { success: false, error: '로그인이 필요합니다.' })
      if ((call.body as { newPlan?: string } | undefined)?.newPlan !== 'free') {
        return fulfillJson(route, 403, { success: false, error: '유료 플랜은 결제를 통해서만 변경할 수 있습니다.' })
      }
      this.subscriptions.get(call.userId)?.pop()
      return fulfillJson(route, 200, { success: true, message: '플랜이 변경되었습니다.', newPlan: 'free' })
    })
    // 요금제 변경 견적(server/src/services/planChange.ts와 같은 규칙, 지금 이용권은 늘 15일 남았다고 친다)
    this.on('GET /api/payment/quote', (call, route) => {
      if (!call.userId) return fulfillJson(route, 401, { success: false, error: '로그인이 필요합니다.' })
      const current = this.subscriptions.get(call.userId)?.at(-1) ?? 'free'
      const scheduled = this.scheduled.get(call.userId)
      return fulfillJson(route, 200, {
        success: true,
        user: { id: call.userId, planType: current, subscription: current === 'free' ? null : { id: 'sub_e2e_current', planType: current, status: 'active', startDate: iso(-15), endDate: iso(15) } },
        scheduled: scheduled ? { id: 'sub_e2e_scheduled', planType: scheduled, status: 'scheduled', startDate: iso(15), endDate: iso(45), amount: this.prices[scheduled] } : null,
        quotes: { standard: this.quote(call.userId, 'standard'), pro: this.quote(call.userId, 'pro') },
        freeDowngrade: { available: !scheduled },
      })
    })
    // 예약 취소(전액 환불)
    this.on('POST /api/payment/scheduled/cancel', (call, route) => {
      if (!call.userId) return fulfillJson(route, 401, { success: false, error: '로그인이 필요합니다.' })
      if (!this.scheduled.delete(call.userId)) return fulfillJson(route, 404, { success: false, code: 'NO_SCHEDULED', error: '예약된 이용권이 없습니다.' })
      return fulfillJson(route, 200, { success: true, message: '예약이 취소되었습니다. 결제 금액은 전액 환불됩니다.' })
    })
    // 주문: 금액은 견적대로 서버가 정한다(업그레이드는 크레딧을 뺀 금액)
    this.on('POST /api/payment/orders', (call, route) => {
      const planType = (call.body as { planType: 'standard' | 'pro' }).planType
      const quote = call.userId ? this.quote(call.userId, planType) : null
      if (quote && !quote.available) return fulfillJson(route, 409, { success: false, code: quote.code, error: quote.reason })
      return fulfillJson(route, 201, {
        success: true,
        order: {
          orderId: `order_e2e_${planType}_1`,
          planType,
          amount: quote?.amount ?? this.prices[planType],
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          ...(quote ? { kind: quote.kind, credit: quote.credit, startsAt: quote.startsAt, endsAt: quote.endsAt } : {}),
        },
      })
    })
    this.on('GET /api/music/stem-history', (call, route) =>
      call.userId
        ? fulfillJson(route, 200, { success: true, separations: STEM_HISTORY })
        : fulfillJson(route, 401, { success: false, error: '로그인이 필요합니다.' }),
    )
  }

  /** "METHOD /path" 핸들러 등록(덮어쓰기). path 끝의 `*`는 접두사 일치 */
  on(key: string, handler: ApiHandler) {
    this.handlers.set(key, handler)
  }

  /** 서버 DB에 있는 이 사용자의 활성 구독을 정한다(오래된 것부터 — 맨 뒤가 지금 요금제). 주지 않으면 무료 */
  setSubscriptions(userId: string, ...plans: Array<'standard' | 'pro'>) {
    this.subscriptions.set(userId, plans)
  }

  /** 서버 DB에 있는 이 사용자의 예약된 이용권을 정한다(null = 없음) */
  setScheduled(userId: string, plan: 'standard' | 'pro' | null) {
    if (plan) this.scheduled.set(userId, plan)
    else this.scheduled.delete(userId)
  }

  /** 이 사용자가 planType을 지금 고르면 일어나는 일(서버 견적). 지금 이용권은 15일 남았다 */
  private quote(userId: string, planType: 'standard' | 'pro'): FakeQuote {
    const current = this.subscriptions.get(userId)?.at(-1) ?? 'free'
    const price = this.prices[planType]
    const base = { planType, available: true, price, amount: price, credit: 0 }
    if (current === 'free') return { ...base, kind: 'new', startsAt: iso(0), endsAt: iso(30) }
    if (current === 'standard' && planType === 'pro') {
      // 결제 금액 = 새 가격 − 현재 가격 × 남은 15일/30일, 10원 올림
      const amount = Math.ceil((price - this.prices.standard / 2) / 10) * 10
      return { ...base, kind: 'upgrade', amount, credit: price - amount, startsAt: iso(0), endsAt: iso(30), ...(this.scheduled.has(userId) ? { scheduledMovesTo: iso(30) } : {}) }
    }
    const later = { ...base, kind: current === planType ? 'extend' : 'downgrade', startsAt: iso(15), endsAt: iso(45) }
    return this.scheduled.has(userId)
      ? { ...later, available: false, code: 'SCHEDULED_EXISTS', reason: '이미 예약된 이용권이 있습니다. 예약을 취소(전액 환불)한 뒤 다시 시도해 주세요.' }
      : later
  }

  /** 서버 가격표를 바꾼다(가격표와 주문 금액이 같이 바뀐다) */
  setPlanPrices(prices: Partial<Record<Plan, number>>) {
    Object.assign(this.prices, prices)
  }

  /** 지금 등록된 핸들러 — 시험이 덮어쓴 뒤에도 기본 답을 부를 수 있게 */
  handler(key: string): ApiHandler {
    const handler = this.handlers.get(key)
    if (!handler) throw new Error(`e2e mock: 등록되지 않은 핸들러 ${key}`)
    return handler
  }

  callsTo(method: string, path: string): ApiCall[] {
    return this.calls.filter(c => c.method === method && (path.endsWith('*') ? c.path.startsWith(path.slice(0, -1)) : c.path === path))
  }

  async install(context: BrowserContext) {
    const host = new URL(API_URL).host
    await context.route(url => url.host === host, route => this.handle(route))
  }

  private async handle(route: Route) {
    const req = route.request()
    if (req.method() === 'OPTIONS') return fulfillPreflight(route)
    const url = new URL(req.url())
    const auth = req.headers()['authorization']
    const call: ApiCall = {
      method: req.method(),
      path: url.pathname,
      body: jsonBody(req.postData()),
      userId: userFromToken(auth?.startsWith('Bearer ') ? auth.slice(7) : undefined)?.id ?? null,
    }
    this.calls.push(call)
    const exact = this.handlers.get(`${call.method} ${call.path}`)
    const prefix = [...this.handlers.entries()].find(
      ([k]) => k.endsWith('*') && `${call.method} ${call.path}`.startsWith(k.slice(0, -1)),
    )?.[1]
    const handler = exact ?? prefix
    if (handler) return handler(call, route)
    this.violations.push(`서버 API mock 미처리: ${call.method} ${call.path}`)
    return fulfillJson(route, 501, { success: false, error: 'e2e mock: unhandled' })
  }
}
