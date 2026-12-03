/**
 * 내 요금제 — 기준은 서버(DB)다. 화면은 서버가 답한 값만 보이고, 클라이언트가 요금제를 스스로 정하지 않는다.
 *
 * - 저장소(localStorage)의 값은 첫 그리기용 임시 값일 뿐이다. 서버 답이 오면 더 낮은 요금제라도 그 값으로 덮어쓴다.
 * - 서버에 닿지 못하면 저장해 둔 값을 그대로 둔다(요금제로 막는 기능이 없어 표시에만 쓰인다).
 * - 로그아웃하면 무료, 다른 사용자로 바뀌면 그 사용자의 값만 쓴다 — 앞 사용자의 요금제나 늦게 온 답이 섞이지 않는다.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isApiUrlConfigured } from '../../shared/lib/apiUrl'
import { paymentApi } from './paymentApi'
import { isUserPlan, type UserPlan } from './plans'

const cacheKey = (userId: string) => `userPlan_${userId}`

/** 저장해 둔 요금제. 없거나, 요금제가 아닌 값이거나, 저장소를 못 쓰면 null */
export function readCachedPlan(userId: string): UserPlan | null {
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
    /* 저장 불가(프라이빗 모드 등): 다음 첫 그리기가 무료로 시작할 뿐이다 */
  }
}

export type DowngradeResult = { ok: true } | { ok: false; error: string }

export interface UserPlanState {
  userPlan: UserPlan
  /** 서버에 다시 묻는다(결제 완료 뒤). 못 받으면 지금 값을 그대로 둔다 */
  refreshPlan: () => Promise<void>
  /** 서버에서 구독을 해지해 무료로 내린다. 실패하면 요금제는 그대로다 */
  downgradeToFree: () => Promise<DowngradeResult>
}

export function useUserPlan(userId: string | null): UserPlanState {
  /** 서버가 답한 요금제와 그 주인 */
  const [answered, setAnswered] = useState<{ userId: string; plan: UserPlan } | null>(null)
  const cached = useMemo(() => (userId ? readCachedPlan(userId) : null), [userId])

  // 요청마다 번호를 매겨, 답이 돌아왔을 때 더 새로운 요청(다른 사용자의 조회, 해지)이 있었으면 버린다
  const latestRequest = useRef(0)

  const accept = useCallback((forUserId: string, request: number, plan: UserPlan) => {
    if (latestRequest.current !== request) return
    setAnswered({ userId: forUserId, plan })
    writeCachedPlan(forUserId, plan)
  }, [])

  const refreshPlan = useCallback(async () => {
    // 사용자가 바뀌거나 로그아웃해도 번호가 올라, 앞 사용자의 늦은 답이 버려진다
    const request = ++latestRequest.current
    // 결제 서버가 설정되지 않았으면 묻지 않는다
    if (!userId || !isApiUrlConfigured()) return
    const result = await paymentApi.getUserSubscription()
    if (result.success && result.user) accept(userId, request, result.user.planType)
  }, [userId, accept])

  useEffect(() => {
    void refreshPlan()
  }, [refreshPlan])

  const downgradeToFree = useCallback(async (): Promise<DowngradeResult> => {
    if (!userId) return { ok: false, error: '로그인이 필요합니다.' }
    // 먼저 보낸 조회의 답(해지 전 요금제)이 늦게 와도 버려지게 번호를 올린다
    const request = ++latestRequest.current
    const result = await paymentApi.downgradeToFree()
    if (!result.success) return { ok: false, error: result.error }
    accept(userId, request, result.newPlan)
    return { ok: true }
  }, [userId, accept])

  // 지금 사용자에 대한 서버 답 → 저장해 둔 값 → 무료. 로그인 전(userId 없음)에는 둘 다 없어 무료다
  const userPlan = answered?.userId === userId ? answered.plan : cached ?? 'free'
  return { userPlan, refreshPlan, downgradeToFree }
}
