/**
 * RoomProvider 전용 배선: 연주 세션 → 스토어 (#308 M2). 새 로직 없이 Provider에서 옮겨 왔다.
 * - 엔진 세션 상태를 스토어에 미러한다(화면과 Provider 모두 스토어에서 읽는다)
 * - 연주 세션이 돌면 설정 화면의 테스트를 막는다
 * - 연주가 끝나거나 시작될 때 이미 서버에 없는 내 요청 상태를 비운다
 */
import { useEffect } from 'react'
import type { PerformSessionApi } from '../../../native/idleSession'
import { performRequestReducer } from './performRequestState'
import type { RoomSessionStore, RoomSnapshot } from './roomSessionStore'

export function usePerformWiring(
  store: RoomSessionStore,
  session: PerformSessionApi,
  phase: RoomSnapshot['perform']['phase'],
  setEngineInUse: (inUse: boolean) => void,
) {
  useEffect(() => {
    store.update({ perform: session.getState() })
    return session.subscribe((p) => store.update({ perform: p }))
  }, [store, session])

  useEffect(() => {
    setEngineInUse(phase !== 'idle')
  }, [phase, setEngineInUse])

  // 연주가 끝나면(직접 중단·엔진 정지·포기) 내 악기 변경 요청 상태를 비운다. 서버도 stop-performing에서 그 요청을 지운다 —
  // 남겨 두면 다시 연주를 시작했을 때 이미 없는 요청이 "변경 요청 중"으로 보인다(시그널링 상태 점검)
  useEffect(() => {
    if (phase !== 'idle') return
    const r = store.getSnapshot().requests
    if (r.myInstrumentChangeStatus !== 'none' || r.myNewInstrument !== null) {
      store.patch('requests', { myInstrumentChangeStatus: 'none', myNewInstrument: null })
    }
  }, [phase, store])

  // 연주가 시작되면(어느 경로든 — 연주 참여·승인 뒤 자동 시작·엔진 재시작) 내 참여 요청 상태를 비운다. 서버도 start-performing
  // 성공 때 내 대기 중 요청을 지운다(free_join에서 요청 뒤 바로 시작). 남겨 두면 연주를 멈췄을 때 서버에 없는 요청이
  // "방장 승인 대기 중"으로 보인다 (#199 리뷰 L-1)
  useEffect(() => {
    if (phase !== 'running') return
    const perform = store.getSnapshot().requests.perform
    if (perform.myStatus !== 'none' || perform.requestOutstanding) {
      store.patch('requests', (r) => ({ perform: performRequestReducer(r.perform, { type: 'started' }) }))
    }
  }, [phase, store])
}
