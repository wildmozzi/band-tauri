import { useRef, useSyncExternalStore } from 'react'
import type { EngineStats } from '../../../native/engineApi'
import type { TestStatsStore } from '../testStatsStore'

/**
 * 테스트 모니터 통계에서 고른 값 하나. 그 값이 달라질 때만 다시 그린다 — 통계는 0.1초마다 오고 그때마다 달라지는 값이 섞여 있다.
 * 객체를 고르면 `same`으로 비교를 준다(testStatsStore의 sameJson). 레벨은 여기가 아니라 store.subscribeLevels로 직접 그린다.
 */
export function useTestStat<T>(store: TestStatsStore, select: (stats: EngineStats | null) => T, same: (a: T, b: T) => boolean = Object.is): T {
  const last = useRef<{ value: T } | null>(null)
  return useSyncExternalStore(store.subscribe, () => {
    const value = select(store.get())
    if (last.current && same(last.current.value, value)) return last.current.value
    last.current = { value }
    return value
  })
}
