import type { EngineStats } from '../../native/engineApi'

/** 테스트 모니터 통계에서 레벨을 뺀 것 — 레벨은 구독(subscribeLevels)으로만 읽는다 */
export type TestStats = Omit<EngineStats, 'inputLevel' | 'outputLevel'>

function withoutLevels(stats: EngineStats): TestStats {
  const rest: TestStats & Partial<Pick<EngineStats, 'inputLevel' | 'outputLevel'>> = { ...stats }
  delete rest.inputLevel
  delete rest.outputLevel
  return rest
}

export type LevelListener = (input: number, output: number) => void

/**
 * 테스트 모니터의 엔진 통계(0.1초마다 읽는다)를 React 밖에 둔다 — 컨텍스트 값으로 두면 읽을 때마다 설정 화면 전체와
 * 컨텍스트를 쓰는 합주실까지 다시 그린다(docs/frontend-architecture.md 3절 "선택 구독").
 * - 레벨(입력·출력)은 읽을 때마다 `subscribeLevels`의 구독자에게 바로 넘긴다(레벨 막대가 리렌더 없이 그린다).
 * - 나머지 값(지연·장치·리샘플러·xrun·스레드 정책)은 실제로 달라졌을 때만 스냅샷이 새 참조가 된다(`useSyncExternalStore`용).
 */
export class TestStatsStore {
  private stats: TestStats | null = null
  private signature = 'null'
  private input = 0
  private output = 0
  private readonly listeners = new Set<() => void>()
  private readonly levelListeners = new Set<LevelListener>()

  /** 새 통계(테스트가 꺼졌으면 null — 레벨은 0이 된다) */
  set(next: EngineStats | null): void {
    this.input = next?.inputLevel ?? 0
    this.output = next?.outputLevel ?? 0
    this.levelListeners.forEach((paint) => paint(this.input, this.output))

    const rest = next ? withoutLevels(next) : null
    const signature = JSON.stringify(rest)
    if (signature === this.signature) return
    this.signature = signature
    this.stats = rest
    this.listeners.forEach((notify) => notify())
  }

  getSnapshot = (): TestStats | null => this.stats

  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify)
    return () => this.listeners.delete(notify)
  }

  /** 레벨이 올 때마다 부른다. 구독하는 순간 지금 값으로 한 번 부른다 */
  subscribeLevels(paint: LevelListener): () => void {
    this.levelListeners.add(paint)
    paint(this.input, this.output)
    return () => this.levelListeners.delete(paint)
  }
}
