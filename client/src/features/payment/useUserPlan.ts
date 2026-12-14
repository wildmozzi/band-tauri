/**
 * 내 요금제 — 기준은 서버(DB)다. 화면은 서버가 답한 값만 믿고, 클라이언트가 요금제를 스스로 정하지 않는다.
 *
 * - 서버 답을 받기 전·받지 못했을 때는 "모름"이다(무료로 치지 않는다) — planStatus가 loading·failed.
 *   그동안 화면은 현재 플랜을 표시하지 않고 결제·무료로 내리기를 막는다(유료 사용자가 같은 요금제를 또 결제하지 않게).
 * - 저장소(localStorage)의 값은 서버 답을 기다리는 동안의 첫 그리기용일 뿐이다. 답이 오면 더 낮은 요금제라도 그 값으로 덮어쓰고,
 *   답을 받지 못하면 저장해 둔 값도 보이지 않는다.
 * - 로그아웃하면 무료(로그인 전), 다른 사용자로 바뀌면 그 사용자의 값만 쓴다 — 앞 사용자의 요금제나 늦게 온 답이 섞이지 않는다.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isApiUrlConfigured } from '../../shared/lib/apiUrl'
import * as subscriptionApi from './subscriptionApi'
import { isUserPlan, type UserPlan } from './plans'

const cacheKey = (userId: string) => `userPlan_${userId}`

/** 저장해 둔 요금제. 없거나, 요금제가 아닌 값이거나, 저장소를 못 쓰면 null */
function readCachedPlan(userId: string): UserPlan | null {
  try {
    const saved = window.localStorage.getItem(cacheKey(userId))
    return isUserPlan(saved) ? saved : null
  } catch {
    return null
  }
}

function writeCachedPlan(userId: string, plan: UserPlan) {
  try {
    window.localStorage.setItem(cacheKey(userId), plan)
  } catch {
    /* 저장 불가(프라이빗 모드 등): 다음 첫 그리기에 보일 값이 없을 뿐이다 */
  }
}

/** ready = 서버가 답함(로그인 전 포함) · loading = 답을 기다리는 중 · failed = 답을 받지 못함 */
export type PlanStatus = 'ready' | 'loading' | 'failed'

/**
 * 무료로 내리기의 결과 — 해지 요청 뒤 서버에 요금제를 다시 물어 본 것.
 * free = 서버가 무료라고 답함 · still-paid = 요청은 받아들여졌지만 서버가 여전히 유료라고 답함(남은 구독이 있다) ·
 * unverified = 요청은 받아들여졌지만 요금제를 다시 읽지 못함 · rejected = 요청이 거절·실패함(요금제는 그대로)
 */
export type DowngradeResult =
  | { outcome: 'free' }
  | { outcome: 'still-paid'; plan: UserPlan }
  | { outcome: 'unverified' }
  | { outcome: 'rejected'; error: string }

export interface UserPlanState {
  /** 지금 요금제. 로그인 사용자의 요금제를 모르면(서버 답 전이고 저장 값도 없음, 또는 답을 받지 못함) null */
  userPlan: UserPlan | null
  planStatus: PlanStatus
  /** 서버에 다시 묻는다. 답을 받았으면 true — 못 받으면 요금제는 "모름"이 된다 */
  refreshPlan: () => Promise<boolean>
  /** 서버에 구독 해지를 요청하고, 요금제를 다시 물어 그 답을 반영한다 */
  downgradeToFree: () => Promise<DowngradeResult>
}

/** 한 사용자에 대해 서버에 물은 결과. plan이 null이면 답을 받지 못한 것 */
interface ServerRead {
  userId: string
  plan: UserPlan | null
}

export function useUserPlan(userId: string | null): UserPlanState {
  const [read, setRead] = useState<ServerRead | null>(null)
  const cached = useMemo(() => (userId ? readCachedPlan(userId) : null), [userId])

  // 요청마다 번호를 매겨, 답이 돌아왔을 때 더 새로운 요청(다른 사용자의 조회, 로그아웃, 해지)이 있었으면 버린다
  const latestRequest = useRef(0)

  /** 서버에 요금제를 묻고 결과를 반영한다. 더 새로운 요청에 밀렸으면 아무것도 하지 않는다(undefined) */
  const ask = useCallback(async (forUserId: string, request: number): Promise<UserPlan | null | undefined> => {
    // 결제 서버가 설정되지 않았으면 묻지 못한다
    const result = await (isApiUrlConfigured() ? subscriptionApi.getUserSubscription() : null)
    if (latestRequest.current !== request) return undefined
    const plan = result?.success && result.user ? result.user.planType : null
    setRead({ userId: forUserId, plan })
    if (plan) writeCachedPlan(forUserId, plan)
    return plan
  }, [])

  const load = useCallback(async () => {
    // 로그아웃·사용자 전환에서도 번호가 올라, 앞 사용자의 늦은 답이 버려진다
    const request = ++latestRequest.current
    if (!userId) return false
    return Boolean(await ask(userId, request))
  }, [userId, ask])

  useEffect(() => {
    void load()
  }, [load])

  const refreshPlan = useCallback(() => {
    // 답을 못 받은 상태에서 다시 물으면 "기다리는 중"으로 돌아간다
    setRead((current) => (current?.userId === userId && current.plan === null ? null : current))
    return load()
  }, [userId, load])

  const downgradeToFree = useCallback(async (): Promise<DowngradeResult> => {
    if (!userId) return { outcome: 'rejected', error: '로그인이 필요합니다.' }
    // 먼저 보낸 조회의 답(해지 전 요금제)이 늦게 와도 버려지게 번호를 올린다
    const request = ++latestRequest.current
    const result = await subscriptionApi.downgradeToFree()
    if (!result.success) return { outcome: 'rejected', error: result.error }
    // 해지 응답의 요금제 값은 믿지 않는다(서버가 실제 구독 상태와 무관하게 답한다) — 지금 요금제를 다시 묻는다
    const plan = await ask(userId, request)
    if (!plan) return { outcome: 'unverified' }
    return plan === 'free' ? { outcome: 'free' } : { outcome: 'still-paid', plan }
  }, [userId, ask])

  if (!userId) return { userPlan: 'free', planStatus: 'ready', refreshPlan, downgradeToFree }
  if (read?.userId !== userId) return { userPlan: cached, planStatus: 'loading', refreshPlan, downgradeToFree }
  return { userPlan: read.plan, planStatus: read.plan ? 'ready' : 'failed', refreshPlan, downgradeToFree }
}
