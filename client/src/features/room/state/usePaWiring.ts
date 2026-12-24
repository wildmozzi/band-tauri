/**
 * RoomProvider 전용 배선: 관객 PA 세션(native/paSession, P2-30) ↔ 스토어·엔진 피어. 로직은 만들지 않는다.
 * - 세션의 화면용 상태를 스토어 `pa` 슬라이스에 미러한다
 * - 화면이 뜰 때 "관객 소리 듣기" 표시를 엔진(`engine_stats.paMonitor`)에 맞춘다 — 화면만 다시 그려졌는데 엔진은 듣는 중인 경우
 * - 엔진에 붙은 피어가 바뀌면 세션에 알린다(새로 붙은 피어에 PA 값을 넣는다 — 개인 믹서의 useMixerWiring과 같은 방식)
 *
 * 개인 믹서(useMixerWiring — `engine_set_peer_gain`·모니터·마스터)와는 값도 길도 따로다: 여기는 `mixer` 슬라이스를 읽지 않는다.
 * 세션은 데스크톱 앱에만 있다(웹은 null — 아무 일도 하지 않는다).
 */
import { useEffect } from 'react'
import type { PaSessionApi } from '../../../native/paSession'
import type { RoomSessionStore } from './roomSessionStore'

export function usePaWiring(store: RoomSessionStore, pa: () => PaSessionApi | null, running: boolean, enginePeerIds: string) {
  // 엔진 런타임을 늦게 불러온 데스크톱 앱은 그 뒤의 렌더에서 세션이 생긴다
  const session = pa()

  useEffect(() => {
    if (!session) return
    store.update({ pa: session.getView() })
    const off = session.subscribe((view) => store.update({ pa: view }))
    session.syncListening()
    return off
  }, [store, session])

  useEffect(() => {
    session?.engineChanged(running ? enginePeerIds.split(',').filter(Boolean) : [])
  }, [session, running, enginePeerIds])

  useEffect(() => () => session?.dispose(), [session])
}
