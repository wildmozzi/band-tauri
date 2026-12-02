import { useSyncExternalStore } from 'react'
import type { TestStats, TestStatsStore } from '../testStatsStore'

/** 테스트 모니터 통계 중 레벨이 아닌 값. 그 값이 달라질 때만 다시 그린다(레벨은 store.subscribeLevels로 직접 그린다) */
export function useTestStats(store: TestStatsStore): TestStats | null {
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}
