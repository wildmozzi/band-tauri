import type { EngineStats } from '../../../native/engineApi'
import { cpuStatsFixture, engineStatsFixture } from '../../../native/testing/engineStats'

/**
 * 테스트 도우미(테스트에서만 import): 실제 엔진처럼 읽을 때마다 레벨·콜백 부하·코어 배치 누적 비율·장치 주기가 달라지는 통계.
 * 화면이 보이는 값(지연·장치·리샘플러·xrun·스레드 정책)은 `over`로 바꾸지 않는 한 같다 (PR #279 리뷰 M-2).
 */
export function enginePoll(n: number, over: Partial<EngineStats> = {}): EngineStats {
  const placement = (pPct: number) => ({ samples: 100 + n, pPct, ePct: 100 - pPct, lpEPct: 0 })
  return engineStatsFixture({
    xruns: 0,
    estLatencyMs: 8,
    inputLevel: (n % 10) / 10,
    outputLevel: (n % 7) / 7,
    devicePeriodMs: 2.66 + n / 1000,
    resampler: { quality: 'lowLatency', inDelayMs: 0.3, outDelayMs: 0 },
    threadPolicy: { worker: { highQos: 'applied', pCores: 'off' }, netRecv: null, pCoreMode: 'off', adaptive: null },
    ...over,
    cpu: cpuStatsFixture({ callbackLoadPct: 10 + n, callbackP50Us: 100 + n, callbacks: 37 + n, windowMs: 100 + n }),
    corePlacement: { worker: placement(90 - n / 10), netRecv: null },
  })
}
