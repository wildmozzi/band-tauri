import type { EngineStats } from '../../native/engineApi'

export type LevelListener = (input: number, output: number) => void

/**
 * 테스트 모니터의 엔진 통계(0.1초마다 읽는다)를 React 밖에 둔다 — 컨텍스트 값으로 두면 읽을 때마다 설정 화면 전체와
 * 컨텍스트를 쓰는 합주실까지 다시 그린다(docs/frontend-architecture.md 3절 실시간 세션 상태 규칙 2 "선택 구독").
 * - 레벨(입력·출력)은 읽을 때마다 `subscribeLevels`의 구독자에게 바로 넘긴다(레벨 막대가 리렌더 없이 그린다).
 * - 나머지 값은 `hooks/useTestStat`이 고른 값으로 읽는다. 실제 통계에는 읽을 때마다 달라지는 값(cpu·corePlacement 등)이
 *   있어 통계 전체를 구독하면 매번 다시 그리게 된다 — 자기가 보이는 값이 달라진 컴포넌트만 다시 그려야 한다.
 */
export class TestStatsStore {
  private stats: EngineStats | null = null
  private readonly listeners = new Set<() => void>()
  private readonly levelListeners = new Set<LevelListener>()

  /** 새 통계(테스트가 꺼졌으면 null — 레벨은 0이 된다) */
  set(next: EngineStats | null): void {
    this.stats = next
    this.levelListeners.forEach((paint) => paint(next?.inputLevel ?? 0, next?.outputLevel ?? 0))
    this.listeners.forEach((notify) => notify())
  }

  /** 마지막 통계. 읽을 때마다 새 객체이므로 그대로 구독하지 말고 값을 골라 읽는다(useTestStat) */
  get = (): EngineStats | null => this.stats

  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify)
    return () => this.listeners.delete(notify)
  }

  /** 레벨이 올 때마다 부른다. 구독하는 순간 지금 값으로 한 번 부른다 */
  subscribeLevels(paint: LevelListener): () => void {
    this.levelListeners.add(paint)
    paint(this.stats?.inputLevel ?? 0, this.stats?.outputLevel ?? 0)
    return () => this.levelListeners.delete(paint)
  }
}

/** 고른 값이 객체일 때 쓰는 비교(작은 값 묶음용) */
export const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** 엔진이 실제로 쓰는 리샘플러 품질(엔진 절의 안내) */
export const selectResamplerQuality = (stats: EngineStats | null) => stats?.resampler?.quality

/** 스레드 정책 적용 결과(고급 절). 첫 통계 전이면 null */
export const selectThreadPolicy = (stats: EngineStats | null): Pick<EngineStats, 'threadPolicy'> | null => (stats ? { threadPolicy: stats.threadPolicy } : null)

export type TestReadout = Pick<EngineStats, 'estLatencyMs' | 'sampleRate' | 'deviceBuffer' | 'resampler' | 'xruns'>

/** 테스트 모니터 절의 숫자들 */
export const selectReadout = (stats: EngineStats | null): TestReadout | null =>
  stats && { estLatencyMs: stats.estLatencyMs, sampleRate: stats.sampleRate, deviceBuffer: stats.deviceBuffer, resampler: stats.resampler, xruns: stats.xruns }
