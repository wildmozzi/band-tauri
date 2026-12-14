import { useState } from 'react'
import { paymentApi } from './paymentApi'
import { usePlanChange, useRefreshPlanChange } from './planChange'
import type { UserPlan } from './plans'
import { ScheduledPassView, type ScheduledCancel } from './components/ScheduledPassView'

/**
 * 예약된 이용권 구역(프로필 요금제 탭): 서버 견적에서 예약을 읽어 보이고, 예약 취소(전액 환불)를 요청한다.
 * 취소 뒤에는 서버에 다시 물어 그 답대로만 그린다 — 화면이 스스로 예약을 지우지 않는다.
 * userId가 없거나 요금제를 아직 모르면(plan = null) 아무것도 그리지 않는다.
 */
export function ScheduledPass({ userId, plan }: { userId: string | null; plan: UserPlan | null }) {
  const change = usePlanChange(userId, plan)
  const refresh = useRefreshPlanChange()
  const [cancel, setCancel] = useState<ScheduledCancel>(null)
  const [cancelled, setCancelled] = useState(false)

  const confirmCancel = async () => {
    setCancel({ sending: true, error: null })
    const result = await paymentApi.cancelScheduled()
    if (!result.success) {
      // 거절·실패는 확인 창 안에 남긴다 — 이유를 보고 다시 시도할 수 있다. 그 사이 상태가 바뀌었을 수 있으니 다시 받는다
      setCancel({ sending: false, error: result.error })
      void refresh()
      return
    }
    await refresh()
    setCancel(null)
    setCancelled(true)
  }

  return (
    <ScheduledPassView
      pass={change.status === 'ready' ? change.info.scheduled : null}
      cancel={cancel}
      cancelled={cancelled}
      onAskCancel={() => { setCancelled(false); setCancel({ sending: false, error: null }) }}
      onConfirmCancel={() => void confirmCancel()}
      onCloseCancel={() => setCancel(null)}
    />
  )
}
