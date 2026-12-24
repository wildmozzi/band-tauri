/**
 * 종료 신호 처리 (P2-30 S1, 설계 docs/overhaul/audience-pa-design.md 1.2절).
 *
 * 전에는 SIGTERM·SIGINT 처리가 없었다: 배포(fly가 머신을 내릴 때)마다 메모리에만 있던 마지막 조작이 사라졌다.
 * 신호를 받으면 `flush`(바뀐 관객 PA 믹스 쓰기)를 한 번 부르고 끝낸다. flush는 자기 상한(2초) 안에 돌아오지만,
 * 그래도 돌아오지 않으면 `hardLimitMs` 뒤에 그냥 끝낸다 — 종료가 쓰기에 매달려 멈추지 않게.
 * 신호가 한 번 더 오면 기다리지 않고 바로 끝낸다(로컬에서 Ctrl+C 두 번).
 *
 * server/fly.toml은 `kill_signal`·`kill_timeout`을 적지 않았다. fly 문서의 기본값(SIGINT, 5초)이면 2초 쓰기는 그 안에 든다 —
 * 실제 머신 설정은 확인하지 않았다(그래서 두 신호를 모두 받는다). fly 설정은 바꾸지 않는다(바꿔야 하면 승인 대상).
 */
export interface ShutdownProcess {
  on(signal: NodeJS.Signals, listener: () => void): unknown
  exit(code?: number): void
}

export interface ShutdownOptions {
  /** 종료 전에 할 일. 실패해도 종료한다 */
  flush: () => Promise<{ rooms: number; failed: number; timedOut: boolean }>
  /** flush가 돌아오지 않을 때의 상한(ms) */
  hardLimitMs: number
  signals?: readonly NodeJS.Signals[]
  proc?: ShutdownProcess
  log?: (line: string) => void
}

export function installShutdown({ flush, hardLimitMs, signals = ['SIGTERM', 'SIGINT'], proc = process, log = console.log }: ShutdownOptions): void {
  let stopping = false
  const onSignal = (signal: NodeJS.Signals) => {
    if (stopping) {
      log(`[SHUTDOWN] ${signal} again - exiting now`)
      proc.exit(0)
      return
    }
    stopping = true
    log(`[SHUTDOWN] ${signal} received - saving audience PA mixes before exit`)
    const hard = setTimeout(() => {
      log(`[SHUTDOWN] save did not return within ${hardLimitMs}ms - exiting without it (the last operations may be lost)`)
      proc.exit(0)
    }, hardLimitMs)
    hard.unref?.()
    flush().then(
      ({ rooms, failed, timedOut }) => {
        // "saved"는 실제로 저장된 방 수만 적는다 — 배포 때 이 한 줄로 종료 쓰기를 확인한다
        if (timedOut) log(`[SHUTDOWN] saving ${rooms} audience PA mix(es) timed out${failed > 0 ? ` (${failed} failed)` : ''} - exiting (the last operations may be lost)`)
        else if (failed > 0) log(`[SHUTDOWN] saved ${rooms - failed} of ${rooms} audience PA mix(es), ${failed} FAILED - exiting (the last operations of those rooms are lost)`)
        else log(`[SHUTDOWN] saved ${rooms} audience PA mix(es) - exiting`)
      },
      (err) => log(`[SHUTDOWN] save failed: ${err instanceof Error ? err.message : err} - exiting`),
    ).finally(() => {
      clearTimeout(hard)
      proc.exit(0)
    })
  }
  for (const signal of signals) proc.on(signal, () => onSignal(signal))
}
