/**
 * RoomProvider 전용 배선: 방송 담당 (관람자 브릿지, #308 M2). 새 로직 없이 Provider에서 옮겨 왔다.
 * 내가 방송 담당이 되면 엔진 믹스를 관람자에게 보내기 시작하고, 관람자 목록을 맞추고, 실패한 연결을 주기적으로 다시 시도한다.
 */
import { useEffect, useRef } from 'react'
import { engineErrorMessage } from '../../../native/engineApi'
import type { MixBroadcasterApi } from '../../../native/idleSession'
import type { JoinLifecycle } from './joinLifecycle'
import type { RoomSessionStore, RoomSnapshot } from './roomSessionStore'

const BROADCAST_RESYNC_MS = 5000

export function useBroadcastWiring(
  store: RoomSessionStore,
  broadcaster: MixBroadcasterApi,
  lifecycle: Pick<JoinLifecycle, 'holdsBroadcast'>,
  isBroadcaster: boolean,
  viewers: RoomSnapshot['derived']['viewers'],
) {
  // 시작·주기 재시도가 쓰는 최신 관람자 목록 — 아래 effect들보다 먼저 같은 커밋에서 맞춘다
  const viewersRef = useRef(viewers)
  useEffect(() => {
    viewersRef.current = viewers
  })

  useEffect(() => {
    if (isBroadcaster) {
      broadcaster.start(viewersRef.current).catch((err) => {
        console.error('[MixBridge] 방송 시작 실패:', err)
        store.patch('local', { localError: `관람자 방송 시작 실패: ${engineErrorMessage(err)}` })
      })
    } else if (!lifecycle.holdsBroadcast()) {
      // 끊겨 재개를 기다리는 동안(clientId가 비어 isBroadcaster=false)은 멈추지 않는다 — 재개 판정은 JoinLifecycle.ready
      broadcaster.stop()
    }
  }, [isBroadcaster, broadcaster, store, lifecycle])

  useEffect(() => {
    if (isBroadcaster) broadcaster.syncViewers(viewers)
  }, [isBroadcaster, viewers, broadcaster])

  // 실패/시간 초과한 관람자 연결 재시도
  useEffect(() => {
    if (!isBroadcaster) return
    const timer = setInterval(() => broadcaster.syncViewers(viewersRef.current), BROADCAST_RESYNC_MS)
    return () => clearInterval(timer)
  }, [isBroadcaster, broadcaster])

  useEffect(() => () => {
    broadcaster.stop()
  }, [broadcaster])
}
